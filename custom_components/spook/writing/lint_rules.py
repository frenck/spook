"""Spook - Your homie. The linter: how a configuration is written, held to Home Assistant.

The reference check asks whether what a configuration names exists. This
asks whether it is written the way Home Assistant reads it today: a step
that fails every time it runs, a setting that does nothing, a key that was
removed, deprecated or renamed. Each rule is one thing Home Assistant's own
code does, and says where: the `core` of every rule points at the lines in
Home Assistant that make it true, or in its frontend for a dashboard. A rule
that cannot point there is no rule. And the `docs` of every rule is the page
of Home Assistant's documentation that says how to write it.

Five families. A *mistake* does not do what it says, whatever the version.
*Removed* is no longer read at all. *Deprecated* still works, and Home
Assistant says it stops. *Renamed* is an older name Home Assistant still
reads as the new one, and its editor writes the new one. *Advice* works,
and Home Assistant's documentation recommends writing it another way: its
`core` names the lines behind the reason, its `docs` the page that says so.

The guide (`guide.py`) tells every rule in the rule's own words, next to
the advice no check can hold, so the two cannot disagree.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from enum import StrEnum
from functools import cached_property
from typing import TYPE_CHECKING, Any, Final, Literal

from jinja2 import nodes
import probatio

from homeassistant.const import (
    ATTR_DEVICE_CLASS,
    CONF_ACTION,
    CONF_ALIAS,
    CONF_CONDITION,
    CONF_DESCRIPTION,
    CONF_ENABLED,
    CONF_SERVICE,
    CONF_VALUE_TEMPLATE,
    STATE_ON,
)
from homeassistant.core import SupportsResponse, valid_entity_id
from homeassistant.helpers import config_validation as cv
from homeassistant.loader import IntegrationNotLoaded, async_get_loaded_integration

from ..dashboards.extraction import cards_of_type, is_view_node
from ..dry_run.verdicts import not_safe_to_repeat, repeat_safe
from ..references.extraction import (
    VALUE_KEYS,
    is_switched_off,
    names_given_to_templates,
    without_disabled_steps,
    without_never_rendered,
)
from ..templates.reading import (
    FunctionUse,
    every_node,
    functions_used_in_reading,
    is_template_string,
    read_template,
    template_tree,
    templates_in_configuration,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

type LintKind = Literal["automation", "script", "scene", "dashboard"]

# What a markdown card hands its template, the way the dashboard readers
# know it: the card's own configuration, and who looks at it.
_MARKDOWN_NAMES = frozenset({"config", "user"})


class Family(StrEnum):
    """How bad it is, and how sure: what kind of rule a rule is."""

    MISTAKE = "mistake"
    REMOVED = "removed"
    DEPRECATED = "deprecated"
    RENAMED = "renamed"
    # Last, so it sorts after everything that is wrong.
    ADVICE = "advice"


@dataclass(frozen=True, slots=True)
class Place:
    """One part of a configuration a rule looks at, and where it sits."""

    path: str
    node: dict[str, Any]
    # Of an automation or script, or of a dashboard. An action config is
    # what a tap, a hold or a double tap on a dashboard does.
    role: Literal[
        "trigger", "condition", "step", "view", "section", "card", "action config"
    ]


@dataclass(frozen=True, slots=True)
class Hit:
    """One thing a rule found: where, and what, as written."""

    where: str
    found: str


@dataclass
class Draft:
    """A configuration being linted, with what the rules share of it."""

    hass: HomeAssistant
    kind: LintKind
    config: dict[str, Any]
    places: list[Place]

    # Read on first use: the repairs run only a few rules, and none of them
    # looks at templates, while finding them walks the whole configuration.
    @cached_property
    def given(self) -> frozenset[str]:
        """The names the configuration gives its templates.

        They hide what Home Assistant offers by the same name.
        """
        return _names_given(self.kind, self.config)

    @cached_property
    def templates(self) -> list[tuple[str, str, frozenset[str]]]:
        """Each template with where it sits, and the names it is given."""
        return _templates_of(self.kind, self.config, self.given)


@dataclass(frozen=True, slots=True)
class Rule:  # pylint: disable=too-many-instance-attributes
    """One way of writing something that Home Assistant reads differently."""

    id: str
    family: Family
    topic: str
    applies_to: frozenset[LintKind]
    # What is wrong, in one sentence.
    says: str
    # The way it is written now, and the way to write it today.
    avoid: str
    instead: str
    # Where in Home Assistant this is true, as file and line.
    core: str
    # The page of Home Assistant's documentation that says how to write it.
    docs: str
    check: Callable[[Draft], Iterator[Hit]]
    # The release that made it so, where that is known.
    since: str | None = None
    # Whether a saved configuration still shows it. Home Assistant rewrites
    # some old names in place while it loads, so a saved one never does.
    seen_when_saved: bool = True

    def as_dict(self) -> dict[str, Any]:
        """Return the rule the way a tool hands it out."""
        described: dict[str, Any] = {
            "family": self.family,
            "says": self.says,
            "instead": self.instead,
            "docs": self.docs,
        }
        if self.since:
            described["since"] = self.since
        return described


# Reading a configuration into what the rules look at.


def _items(value: Any, path: str) -> Iterator[tuple[str, Any]]:
    """Yield the items of a part with where each sits.

    A part written as a list has its items at an index. One written as a
    single item, like `then:` holding one step, sits at the path itself:
    an index there would point at nothing in the configuration as written.
    """
    if isinstance(value, list):
        for index, item in enumerate(value):
            yield f"{path}[{index}]", item
    elif value is not None:
        yield path, value


def _runs(part: Any) -> bool:
    """Return whether a trigger, condition or step is one that runs.

    A disabled one is left out, the way the repairs leave it out
    (`without_disabled_steps`), also when it says so as text, like
    `enabled: "off"`. Skipped here rather than read from that copy: the
    copy drops items from lists, and every place after one would then
    point at the wrong item of the configuration as written.
    """
    return isinstance(part, dict) and not is_switched_off(part)


def _walk_triggers(value: Any, path: str, places: list[Place]) -> None:
    """Collect the triggers of a list, the nested `triggers:` lists too."""
    for here, trigger in _items(value, path):
        if not _runs(trigger):
            continue

        if "triggers" in trigger and not ({"trigger", "platform"} & set(trigger)):
            _walk_triggers(trigger["triggers"], f"{here}.triggers", places)
            continue

        places.append(Place(here, trigger, "trigger"))


def _template_condition(template: str, written: dict[str, Any]) -> dict[str, Any]:
    """Return a template condition written in short, the way Home Assistant reads it.

    As the template condition it is (`cv.dynamic_template_condition` and
    `cv.dynamic_template_condition_action`), with what else was written.
    """
    return {**written, CONF_CONDITION: "template", CONF_VALUE_TEMPLATE: template}


def _walk_conditions(value: Any, path: str, places: list[Place]) -> None:
    """Collect the conditions of a list, and the ones `and`, `or` and `not` hold.

    A condition written as a bare template is a template condition to Home
    Assistant, and collected as one. It cannot be disabled.
    """
    for here, condition in _items(value, path):
        if is_template_string(condition):
            places.append(Place(here, _template_condition(condition, {}), "condition"))
            continue

        if not _runs(condition):
            continue

        _add_condition(condition, here, places)


def _add_condition(condition: dict[str, Any], here: str, places: list[Place]) -> None:
    """Collect one condition, and the conditions it holds."""
    places.append(Place(here, condition, "condition"))

    # Written out (`condition: or` with `conditions:`) or short (`or:`).
    for key in ("conditions", "and", "or", "not"):
        if isinstance(condition.get(key), list | dict):
            _walk_conditions(condition[key], f"{here}.{key}", places)

    # A list under `condition` is short for `and` (`cv._condition_shorthand`).
    if isinstance(condition.get(CONF_CONDITION), list):
        _walk_conditions(condition[CONF_CONDITION], f"{here}.condition", places)


def _walk_steps(value: Any, path: str, places: list[Place]) -> None:
    """Collect the steps of a sequence, and what each of them nests.

    What kind of step a step is, Home Assistant decides by its keys
    (`cv.determine_script_action`). Asked here the same way, so a step is
    never read as something Home Assistant does not take it for.
    """
    for here, step in _items(value, path):
        if not _runs(step):
            continue

        try:
            kind = cv.determine_script_action(step)
        except ValueError:
            continue

        # A condition as a step is a condition like any other. Only as a step
        # can `condition:` hold a template, as a template condition in short.
        if kind == cv.SCRIPT_ACTION_CHECK_CONDITION:
            condition = step
            if is_template_string(template := step.get(CONF_CONDITION)):
                condition = _template_condition(template, step)
            _add_condition(condition, here, places)
            continue

        places.append(Place(here, step, "step"))
        _walk_nested(step, kind, here, places)


def _walk_nested(
    step: dict[str, Any], kind: str, here: str, places: list[Place]
) -> None:
    """Collect what one step holds: its sequences, conditions and triggers."""
    if kind == cv.SCRIPT_ACTION_CHOOSE:
        for option_path, option in _items(step.get("choose"), f"{here}.choose"):
            if isinstance(option, dict):
                _walk_conditions(
                    option.get("conditions"), f"{option_path}.conditions", places
                )
                _walk_steps(option.get("sequence"), f"{option_path}.sequence", places)
        _walk_steps(step.get("default"), f"{here}.default", places)

    elif kind == cv.SCRIPT_ACTION_IF:
        _walk_conditions(step.get("if"), f"{here}.if", places)
        _walk_steps(step.get("then"), f"{here}.then", places)
        _walk_steps(step.get("else"), f"{here}.else", places)

    elif kind == cv.SCRIPT_ACTION_REPEAT and isinstance(step.get("repeat"), dict):
        repeat = step["repeat"]
        _walk_conditions(repeat.get("while"), f"{here}.repeat.while", places)
        _walk_conditions(repeat.get("until"), f"{here}.repeat.until", places)
        _walk_steps(repeat.get("sequence"), f"{here}.repeat.sequence", places)

    elif kind == cv.SCRIPT_ACTION_PARALLEL:
        # Each branch is a step of its own, or a list of steps as written.
        for branch_path, branch in _items(step.get("parallel"), f"{here}.parallel"):
            _walk_steps(branch, branch_path, places)

    elif kind == cv.SCRIPT_ACTION_SEQUENCE:
        _walk_steps(step.get("sequence"), f"{here}.sequence", places)

    elif kind == cv.SCRIPT_ACTION_WAIT_FOR_TRIGGER:
        _walk_triggers(step.get("wait_for_trigger"), f"{here}.wait_for_trigger", places)


def _places_of(kind: LintKind, config: dict[str, Any]) -> list[Place]:
    """Return the triggers, conditions and steps of an automation or script."""
    places: list[Place] = []

    if kind == "automation":
        # The old names first, the way Home Assistant reads either.
        for new, old, walk in (
            ("triggers", "trigger", _walk_triggers),
            ("conditions", "condition", _walk_conditions),
            ("actions", "action", _walk_steps),
        ):
            key = new if new in config else old
            walk(config.get(key), key, places)

    elif kind == "script":
        _walk_steps(config.get("sequence"), "sequence", places)

    elif kind == "dashboard":
        _dashboard_places(config, places)

    return places


def _at(path: str, key: Any) -> str:
    """Return where a key sits under a path, the path itself being the root."""
    return f"{path}.{key}" if path else str(key)


def _is_custom(node: dict[str, Any]) -> bool:
    """Return whether a dashboard node is a custom one, which has keys of its own."""
    return isinstance(node_type := node.get("type"), str) and node_type.startswith(
        "custom:"
    )


def _dashboard_places(config: dict[str, Any], places: list[Place]) -> None:
    """Collect the views, sections, cards and action configs of a dashboard draft.

    A draft is one card, one view, or a whole dashboard, told apart the way
    the reference check tells them apart: a dashboard has `views` or a
    strategy and no `type`, a view has no `type` or a view's. A dashboard a
    strategy makes never shows the views stored next to it. Nothing custom
    is looked into: a custom card or view says what its keys mean.
    """
    if "type" not in config and ("views" in config or "strategy" in config):
        if "strategy" in config:
            return

        for here, view in _items(config.get("views"), "views"):
            _walk_view(view, here, places)
            _walk_action_configs(view, here, places)
        return

    if "views" not in config and is_view_node(config):
        _walk_view(config, "", places)
    else:
        _walk_card(config, "", places)
    _walk_action_configs(config, "", places)


def _walk_view(view: Any, here: str, places: list[Place]) -> None:
    """Collect a view, and its sections and cards."""
    # A view a strategy makes has nothing written of its own.
    if not isinstance(view, dict) or _is_custom(view) or "strategy" in view:
        return

    places.append(Place(here, view, "view"))
    _walk_card_list(view.get("cards"), _at(here, "cards"), places)
    for section_path, section in _items(view.get("sections"), _at(here, "sections")):
        _walk_section(section, section_path, places)


def _walk_section(section: Any, here: str, places: list[Place]) -> None:
    """Collect a section, and its cards and the sections it holds."""
    if not isinstance(section, dict) or _is_custom(section) or "strategy" in section:
        return

    places.append(Place(here, section, "section"))
    _walk_card_list(section.get("cards"), _at(here, "cards"), places)
    for inner_path, inner in _items(section.get("sections"), _at(here, "sections")):
        _walk_section(inner, inner_path, places)


def _walk_card(card: Any, here: str, places: list[Place]) -> None:
    """Collect a card, and the cards it holds: a stack's, a grid's, a conditional's."""
    if not isinstance(card, dict) or not isinstance(card.get("type"), str):
        return
    if _is_custom(card):
        return

    places.append(Place(here, card, "card"))
    _walk_card_list(card.get("cards"), _at(here, "cards"), places)
    if isinstance(inner := card.get("card"), dict):
        _walk_card(inner, _at(here, "card"), places)


def _walk_card_list(cards: Any, path: str, places: list[Place]) -> None:
    """Collect the cards of a list of cards."""
    if not isinstance(cards, list):
        return

    for card_path, card in _items(cards, path):
        _walk_card(card, card_path, places)


# Where the frontend reads what a tap, a hold or a double tap does.
_ACTION_CONFIG_KEYS = frozenset(
    {
        "tap_action",
        "hold_action",
        "double_tap_action",
        "icon_tap_action",
        "icon_hold_action",
        "icon_double_tap_action",
        "image_tap_action",
    }
)


def _walk_action_configs(node: Any, path: str, places: list[Place]) -> None:
    """Collect every action config under a dashboard node, wherever it sits.

    On a card, an entity row, a badge, a picture element, a heading entity:
    the frontend reads them by these keys everywhere. Not inside anything
    custom, and not a view or section a strategy makes: what is stored next
    to a strategy is never shown.
    """
    if isinstance(node, list):
        for index, item in enumerate(node):
            _walk_action_configs(item, f"{path}[{index}]", places)
        return

    if not isinstance(node, dict) or _is_custom(node) or "strategy" in node:
        return

    for key, value in node.items():
        here = _at(path, key)

        # What an action config holds is what it sends along, not more of
        # the dashboard: a script can take a field called tap_action too.
        if key in _ACTION_CONFIG_KEYS and isinstance(value, dict):
            places.append(Place(here, value, "action config"))
            continue

        _walk_action_configs(value, here, places)


def _paths_of_strings(
    value: Any, path: str, *, in_payload: bool = False
) -> Iterator[tuple[str, str]]:
    """Yield every string of a configuration with where it sits.

    Not the strings of a disabled step: an `enabled: false` in a payload is
    just data, so only outside one.
    """
    if isinstance(value, str):
        yield path, value
    elif isinstance(value, dict):
        if not in_payload and value.get(CONF_ENABLED) is False:
            return
        for key, item in value.items():
            here = f"{path}.{key}" if path else str(key)

            # A key can be a template too, in the data of an action. Whether
            # it is one Home Assistant renders, the reader says.
            if isinstance(key, str):
                yield here, key

            yield from _paths_of_strings(
                item,
                here,
                in_payload=in_payload or key in VALUE_KEYS,
            )
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from _paths_of_strings(
                item, f"{path}[{index}]", in_payload=in_payload
            )


def _templates_of(
    kind: LintKind, config: dict[str, Any], given: frozenset[str]
) -> list[tuple[str, str, frozenset[str]]]:
    """Return each template with where it sits, and the names it is given.

    For an automation or a script, the templates Home Assistant renders, as
    the configuration readers find them, placed by walking the strings. For
    a dashboard, what its markdown cards render.
    """
    if kind == "dashboard":
        return [
            (f"markdown card {index}", content, given)
            for index, card in enumerate(cards_of_type(config, "markdown"))
            if is_template_string(content := card.get("content"))
        ]

    if kind not in ("automation", "script"):
        return []

    # What is never rendered, like an alias or a description, is left out
    # of both, so an example in a description is not mistaken for the same
    # template used for real.
    running = without_never_rendered(config)
    rendered = {
        template
        for template, _ in templates_in_configuration(without_disabled_steps(running))
    }
    return [
        (path, text, given)
        for path, text in _paths_of_strings(running, "")
        if text in rendered
    ]


# The rules. Each check yields what it finds, and where.


def _top_level_renamed(draft: Draft) -> Iterator[Hit]:
    """Find the singular names of an automation's triggers, conditions and actions."""
    for old, new in (
        ("trigger", "triggers"),
        ("condition", "conditions"),
        ("action", "actions"),
    ):
        if old in draft.config and new not in draft.config:
            yield Hit(old, f"{old} (now {new})")


def _trigger_platform(draft: Draft) -> Iterator[Hit]:
    """Find triggers that say what they are under `platform`."""
    for place in draft.places:
        if place.role == "trigger" and "platform" in place.node:
            yield Hit(place.path, f"platform: {place.node['platform']}")


def _service_renamed(draft: Draft) -> Iterator[Hit]:
    """Find steps that name their action under `service`."""
    for place in draft.places:
        if place.role == "step" and CONF_SERVICE in place.node:
            yield Hit(place.path, f"service: {place.node[CONF_SERVICE]}")


# The keys from before templates worked everywhere, by what they are now.
_TEMPLATE_KEYS = {
    "service_template": "action",
    "data_template": "data",
    "event_data_template": "event_data",
}


def _template_keys(draft: Draft) -> Iterator[Hit]:
    """Find steps using the old `_template` names of their keys."""
    for place in draft.places:
        if place.role != "step":
            continue
        for old, new in _TEMPLATE_KEYS.items():
            if old in place.node:
                yield Hit(place.path, f"{old} (now {new})")


def _hide_entity(draft: Draft) -> Iterator[Hit]:
    """Find `hide_entity` on an automation."""
    if "hide_entity" in draft.config:
        yield Hit("hide_entity", "hide_entity")


def _called_action(step: dict[str, Any]) -> str | None:
    """Return the action a step calls, when it is written out and not a template."""
    # `service_template` takes a plain action name too, and calls it.
    action = step.get(CONF_ACTION, step.get(CONF_SERVICE, step.get("service_template")))
    if not isinstance(action, str) or is_template_string(action) or "." not in action:
        return None
    return action.strip().lower()


def _response_unsupported(draft: Draft) -> Iterator[Hit]:
    """Find `response_variable` on actions that never give a response."""
    for place in draft.places:
        if place.role != "step" or "response_variable" not in place.node:
            continue
        if (action := _called_action(place.node)) is None:
            continue

        domain, _, service = action.partition(".")
        # An action that is not there is the reference check's to report.
        if not draft.hass.services.has_service(domain, service):
            continue
        if draft.hass.services.supports_response(domain, service) is (
            SupportsResponse.NONE
        ):
            yield Hit(place.path, action)


def _response_required(draft: Draft) -> Iterator[Hit]:
    """Find actions that only give a response, called without taking it."""
    for place in draft.places:
        if place.role != "step" or "response_variable" in place.node:
            continue
        if (action := _called_action(place.node)) is None:
            continue

        domain, _, service = action.partition(".")
        if not draft.hass.services.has_service(domain, service):
            continue
        if draft.hass.services.supports_response(domain, service) is (
            SupportsResponse.ONLY
        ):
            yield Hit(place.path, action)


# The light actions that take Home Assistant's light turn on schema.
_LIGHT_TURN_ON_ACTIONS = frozenset({"light.turn_on", "light.toggle"})
_MIREDS_KEYS = ("color_temp", "kelvin")


def _light_mireds(draft: Draft) -> Iterator[Hit]:
    """Find the colour temperature keys Home Assistant removed from lights."""
    if draft.kind == "scene":
        yield from _scene_light_mireds(draft)
        return

    for place in draft.places:
        if place.role != "step" or _called_action(place.node) not in (
            _LIGHT_TURN_ON_ACTIONS
        ):
            continue

        for data_key in ("data", "data_template"):
            if not isinstance(data := place.node.get(data_key), dict):
                continue
            for key in _MIREDS_KEYS:
                if key in data:
                    yield Hit(f"{place.path}.{data_key}", key)


# The colours Home Assistant falls back to for a light without a saved colour
# mode, other than `color_temp_kelvin` (`COLOR_GROUP` of reproduce_state).
_SCENE_COLORS: Final = (
    "hs_color",
    "rgb_color",
    "rgbw_color",
    "rgbww_color",
    "xy_color",
)


def _scene_light_mireds(draft: Draft) -> Iterator[Hit]:
    """Find lights a scene turns on by `color_temp` only.

    Matches how Home Assistant restores a light (`light/reproduce_state.py`).
    A light the scene turns off is only turned off. With a saved colour mode,
    only that mode's attribute is read: a leftover `color_temp` next to
    another mode does nothing, and `color_mode: color_temp` without a
    `color_temp_kelvin` leaves the light alone. Without a mode, the first
    colour that is set wins, so the light is fine as long as one is.
    """
    entities = draft.config.get("entities")
    if not isinstance(entities, Mapping):
        return

    for entity_id, state in entities.items():
        if not isinstance(entity_id, str) or not entity_id.startswith("light."):
            continue
        if not isinstance(state, Mapping) or state.get("state") != STATE_ON:
            continue
        # The scene editor of 2021.4 to 2022.10 kept `color_temp: null` for a
        # light that was off or in another colour mode: that sets nothing.
        if state.get("color_temp") is None:
            continue
        if state.get("color_temp_kelvin") is not None:
            continue

        color_mode = state.get("color_mode")
        if color_mode in (None, "unknown"):
            if any(state.get(color) is not None for color in _SCENE_COLORS):
                continue
        elif color_mode != "color_temp":
            continue

        yield Hit(f"entities.{entity_id}", "color_temp")


def _threshold(value: Any) -> float | None:
    """Return a numeric state threshold as Home Assistant compares it.

    A number, or text that is one (Home Assistant coerces it). An entity or
    a template is only known when it runs.
    """
    if isinstance(value, bool) or not isinstance(value, int | float | str):
        return None

    # Text that is no number, and a whole number too large to be a float: a
    # draft is linted before Home Assistant validated it.
    try:
        return float(value)
    except ValueError, OverflowError:
        return None


def _numeric_state_never(draft: Draft) -> Iterator[Hit]:
    """Find numeric state triggers and conditions no value can ever meet."""
    for place in draft.places:
        node = place.node
        if place.role == "trigger":
            if node.get("trigger", node.get("platform")) != "numeric_state":
                continue
        elif place.role != "condition" or node.get("condition") != "numeric_state":
            continue

        above = _threshold(node.get("above"))
        below = _threshold(node.get("below"))
        if above is not None and below is not None and above >= below:
            yield Hit(place.path, f"above {node['above']}, below {node['below']}")


def _mode_setting_unused(draft: Draft) -> Iterator[Hit]:
    """Find `max` where the mode never reads it.

    A `max_exceeded` with the restart mode is never read either, but nobody
    expects anything of it. The motion light blueprint that Home Assistant
    brings has it, too.
    """
    mode = draft.config.get("mode", "single")

    if "max" in draft.config and mode in ("single", "restart"):
        yield Hit("max", f"max with mode {mode}")


def _is_false(value: Any) -> bool:
    """Return whether Home Assistant takes a value as false, like `"off"` or 0."""
    try:
        return not cv.boolean(value)
    except probatio.Invalid:
        return False


def _wait_without_timeout(draft: Draft) -> Iterator[Hit]:
    """Find waits that say to go on after a timeout, without having one.

    One that says not to waits for as long as it takes, with or without that
    setting. That is what it reads like, so there is nothing to tell.
    """
    for place in draft.places:
        if place.role != "step":
            continue
        if not ({"wait_template", "wait_for_trigger"} & set(place.node)):
            continue
        if (
            "continue_on_timeout" in place.node
            and "timeout" not in place.node
            and not _is_false(place.node["continue_on_timeout"])
        ):
            yield Hit(place.path, "continue_on_timeout without timeout")


def _relative_time(draft: Draft) -> Iterator[Hit]:
    """Find templates that use `relative_time`."""
    for where, template, given in draft.templates:
        # Reading a template is not free, and nearly all of them never say it.
        if "relative_time" not in template:
            continue

        used = functions_used_in_reading(read_template(template, given))
        if {
            (FunctionUse.CALLED, "relative_time"),
            (FunctionUse.FILTER, "relative_time"),
        } & used:
            yield Hit(where, "relative_time")


# The device attributes Home Assistant still answers in a template, and warns
# about: it works them out from `config_entry_id` and `config_subentry_id`.
_DEPRECATED_DEVICE_ATTRIBUTES = frozenset(
    {"config_entries", "config_entries_subentries", "primary_config_entry"}
)


# How each is written as a filter or a test, the attribute then first.
_ATTRIBUTE_FIRST: dict[type[nodes.Node], str] = {
    nodes.Filter: "device_attr",
    nodes.Test: "is_device_attr",
}


def _device_attribute_read(node: nodes.Node, called: frozenset[str]) -> str | None:
    """Return the attribute a `device_attr` or `is_device_attr` reads, as written.

    Called (`device_attr(x, 'a')`), as a filter (`x | device_attr('a')`), or
    as a test (`x is is_device_attr('a', v)`), and by its name too
    (`attr_name='a'`). Only a literal says which.

    A call only counts when it is Home Assistant's: `called` holds the names
    the reader says the template calls without giving them a value itself,
    so a macro or a variable of that name is the template's own. A filter
    or test no name in the template can hide.
    """
    # The attribute is the second argument of a call, and the first of a
    # filter or test: the value they work on comes before them.
    position: int | None = None
    if (
        isinstance(node, nodes.Call)
        and isinstance(node.node, nodes.Name)
        and node.node.name in ("device_attr", "is_device_attr")
        and node.node.name in called
    ):
        position = 1
    elif (
        isinstance(node, nodes.Filter | nodes.Test)
        and _ATTRIBUTE_FIRST[type(node)] == node.name
    ):
        position = 0

    if position is None:
        return None

    argument: nodes.Node | None = None
    if len(node.args) > position:
        argument = node.args[position]
    else:
        argument = next(
            (keyword.value for keyword in node.kwargs if keyword.key == "attr_name"),
            None,
        )

    if isinstance(argument, nodes.Const) and isinstance(argument.value, str):
        return argument.value
    return None


def _device_attributes(draft: Draft) -> Iterator[Hit]:
    """Find templates that read device attributes Home Assistant deprecated."""
    for where, template, given in draft.templates:
        if "device_attr" not in template or (tree := template_tree(template)) is None:
            continue

        called = frozenset(read_template(template, given).called)
        found = {
            attribute
            for node in every_node(tree)
            if (attribute := _device_attribute_read(node, called))
            in _DEPRECATED_DEVICE_ATTRIBUTES
        }
        for attribute in sorted(found):
            yield Hit(where, f"device_attr {attribute}")


def _kind_of_trigger(trigger: dict[str, Any]) -> Any:
    """Return what a trigger is, under its name of today or the old one."""
    return trigger.get("trigger", trigger.get("platform"))


# The old names of a trigger's behavior, by what they are now.
_RENAMED_BEHAVIORS = {"any": "each", "last": "all"}


def _is_core_trigger(hass: HomeAssistant, trigger: dict[str, Any]) -> bool:
    """Return whether a trigger comes from an integration that ships with Home Assistant.

    Those all take their behavior through the one schema that renames the
    old values. A custom integration's trigger can give the same words a
    meaning of its own, and one that is not loaded cannot be told apart.
    """
    if not isinstance(kind := _kind_of_trigger(trigger), str):
        return False

    try:
        integration = async_get_loaded_integration(hass, kind.partition(".")[0])
    except IntegrationNotLoaded:
        return False
    return integration.is_built_in


def _trigger_behavior_renamed(draft: Draft) -> Iterator[Hit]:
    """Find triggers whose behavior has the old name of each or all."""
    for place in draft.places:
        if place.role != "trigger":
            continue
        if not isinstance(options := place.node.get("options"), dict):
            continue

        # Checked for a string first: a list cannot be looked up in a dict.
        behavior = options.get("behavior")
        if not isinstance(behavior, str) or behavior not in _RENAMED_BEHAVIORS:
            continue
        if _is_core_trigger(draft.hass, place.node):
            yield Hit(
                f"{place.path}.options.behavior",
                f"behavior: {behavior} (now {_RENAMED_BEHAVIORS[behavior]})",
            )


# What of a state object a function reads just as well: the state, by
# `states`, and an attribute, by `state_attr`.
_STATE = "state"
_ATTRIBUTES = "attributes"


def _entity_of(node: nodes.Node) -> tuple[str, str] | None:
    """Return the domain and object ID of `states.<domain>.<object ID>`, as written."""
    if not isinstance(node, nodes.Getattr) or not isinstance(
        domain := node.node, nodes.Getattr
    ):
        return None
    if not isinstance(root := domain.node, nodes.Name) or root.name != "states":
        return None
    return domain.attr, node.attr


def _attribute_name(node: nodes.Node) -> str | None:
    """Return the attribute a step reads by its name: `.y` or `['y']`."""
    if isinstance(node, nodes.Getattr):
        return node.attr
    if (
        isinstance(node, nodes.Getitem)
        and isinstance(node.arg, nodes.Const)
        and isinstance(node.arg.value, str)
    ):
        return node.arg.value
    return None


def _state_object_read(node: nodes.Node) -> tuple[tuple[str, str], str] | None:
    """Return the entity and what a node reads of its state object, if a function could.

    `states.sensor.x.state`, and `states.sensor.x.attributes.y`. Nothing
    else of it: no function gives `last_changed`, `name` or the rest.
    """
    if not isinstance(node, nodes.Getattr | nodes.Getitem):
        return None

    if (
        isinstance(node, nodes.Getattr)
        and node.attr == _STATE
        and (entity := _entity_of(node.node)) is not None
    ):
        return entity, _STATE

    if (
        (attribute := _attribute_name(node)) is not None
        and isinstance(holder := node.node, nodes.Getattr)
        and holder.attr == _ATTRIBUTES
        and (entity := _entity_of(holder.node)) is not None
    ):
        return entity, f"{_ATTRIBUTES}.{attribute}"
    return None


def _states_object(draft: Draft) -> Iterator[Hit]:
    """Find templates that read a state or an attribute through the states object."""
    for where, template, given in draft.templates:
        if "states." not in template or (tree := template_tree(template)) is None:
            continue

        # Only Home Assistant's `states`: the reader says which reads of it
        # are, and a macro argument, a `set` or a variable of that name is
        # the template's own.
        read_deep = frozenset(read_template(template, given).read_deep)

        # What is called is a method, like `attributes.items()`, not a read.
        called = {
            id(node.node) for node in every_node(tree) if isinstance(node, nodes.Call)
        }

        found = set()
        for node in every_node(tree):
            if id(node) in called or (read := _state_object_read(node)) is None:
                continue

            (domain, object_id), what = read
            if f"states.{domain}.{object_id}" in read_deep:
                found.add(f"states.{domain}.{object_id}.{what}")

        for read in sorted(found):
            yield Hit(where, read)


def _literal_text(node: nodes.Node) -> str | None:
    """Return the text a node is, when it is written as one."""
    if isinstance(node, nodes.Const) and isinstance(node.value, str):
        return node.value
    return None


def _one_call(
    node: nodes.Node, name: str, called: frozenset[str]
) -> list[nodes.Node] | None:
    """Return the arguments of a call of Home Assistant's function by this name.

    Only one handed its arguments by position, and only where no name the
    template gives a value hides the function.
    """
    if not isinstance(node, nodes.Call) or not isinstance(node.node, nodes.Name):
        return None
    if node.node.name != name or name not in called:
        return None

    if node.kwargs or node.dyn_args is not None or node.dyn_kwargs is not None:
        return None
    return list(node.args)


def _wanted_states(node: nodes.Node) -> list[str] | None:
    """Return the states `is_state` is held against, as written: text, or a list of it."""
    if (text := _literal_text(node)) is not None:
        return [text]
    if isinstance(node, nodes.List) and node.items:
        states = [_literal_text(item) for item in node.items]
        if all(state is not None for state in states):
            return states  # type: ignore[return-value]
    return None


# What `is_state` is handed: the entity, and the state.
_IS_STATE_ARGUMENTS = 2


def _state_check(
    expression: nodes.Node, called: frozenset[str]
) -> tuple[str, list[str]] | None:
    """Return the entity and states a template only checks the state of.

    `is_state('light.x', 'on')`, with a list of states too, or
    `states('light.x') == 'on'`, either way round. Literals only.
    """
    if (arguments := _one_call(expression, "is_state", called)) is not None:
        if len(arguments) != _IS_STATE_ARGUMENTS:
            return None
        entity = _literal_text(arguments[0])
        states = _wanted_states(arguments[1])
        return None if entity is None or states is None else (entity, states)

    if (
        not isinstance(expression, nodes.Compare)
        or len(expression.ops) != 1
        or expression.ops[0].op != "eq"
    ):
        return None

    for lookup, other in (
        (expression.expr, expression.ops[0].expr),
        (expression.ops[0].expr, expression.expr),
    ):
        arguments = _one_call(lookup, "states", called)
        if arguments is None or len(arguments) != 1:
            continue
        entity = _literal_text(arguments[0])
        state = _literal_text(other)
        # `states` gives unknown for an entity that is not there, where a
        # state condition says it is not there: those differ.
        if entity is not None and state is not None and state != "unknown":
            return entity, [state]
    return None


def _template_condition_is_state(draft: Draft) -> Iterator[Hit]:
    """Find template conditions that only check the state of one entity."""
    for place in draft.places:
        node = place.node
        if place.role != "condition" or node.get(CONF_CONDITION) != "template":
            continue
        if not isinstance(template := node.get(CONF_VALUE_TEMPLATE), str):
            continue

        # Home Assistant strips a template before it renders it.
        written = template.strip()
        if "state" not in written or (tree := template_tree(written)) is None:
            continue

        # One output of one expression, and nothing around it.
        if len(tree.body) != 1 or not isinstance(output := tree.body[0], nodes.Output):
            continue
        if len(output.nodes) != 1:
            continue

        called = frozenset(read_template(written, draft.given).called)
        if (check := _state_check(output.nodes[0], called)) is None:
            continue

        entity, states = check
        # A state condition reads a state shaped like an input helper's entity
        # ID as that helper's state, and needs an entity ID it can validate.
        if not valid_entity_id(entity) or any(
            cv.INPUT_ENTITY_ID.match(state) for state in states
        ):
            continue
        yield Hit(place.path, written)


def _top_level_triggers(draft: Draft) -> list[Place]:
    """Return the triggers of an automation itself, not the ones its waits wait for."""
    triggers: list[Place] = []
    key = "triggers" if "triggers" in draft.config else "trigger"
    _walk_triggers(draft.config.get(key), key, triggers)
    return triggers


def _is_start(trigger: dict[str, Any]) -> bool:
    """Return whether a trigger is Home Assistant starting."""
    return (
        _kind_of_trigger(trigger) == "homeassistant" and trigger.get("event") == "start"
    )


def _event_types(trigger: dict[str, Any]) -> list[Any]:
    """Return the event types an event trigger listens for, as written."""
    if _kind_of_trigger(trigger) != "event":
        return []
    event_type = trigger.get("event_type")
    return event_type if isinstance(event_type, list) else [event_type]


_AUTOMATION_RELOADED = "automation_reloaded"


def _start_without_reload(draft: Draft) -> Iterator[Hit]:
    """Find automations that look again at start, but not after a reload."""
    triggers = _top_level_triggers(draft)
    starts = [place for place in triggers if _is_start(place.node)]
    if not starts:
        return

    # Only Home Assistant's own triggers is something else: a notification
    # that Home Assistant started, say.
    if all(_kind_of_trigger(place.node) == "homeassistant" for place in triggers):
        return

    # A templated event type may well be the reload.
    for place in triggers:
        if any(
            event_type == _AUTOMATION_RELOADED or is_template_string(event_type)
            for event_type in _event_types(place.node)
        ):
            return

    for place in starts:
        yield Hit(place.path, "homeassistant start, without automation_reloaded")


_TIME_PATTERN = "time_pattern"


def _looks_again(triggers: list[Place]) -> bool:
    """Return whether an automation also runs without anything having happened.

    At start and after a reload, always. On a time pattern only next to
    another trigger, where it is the second look at the house. A time pattern
    on its own is a clock: blinking a light every minute is a toggle on
    purpose.
    """
    if any(
        _is_start(place.node) or _AUTOMATION_RELOADED in _event_types(place.node)
        for place in triggers
    ):
        return True

    # A draft is linted before Home Assistant validated it: what a trigger
    # is can be anything then, a list too.
    kinds = [_kind_of_trigger(place.node) for place in triggers]
    return _TIME_PATTERN in kinds and any(kind != _TIME_PATTERN for kind in kinds)


def _tells_triggers_apart(draft: Draft) -> bool:
    """Return whether an automation does anything by which trigger started it.

    A trigger condition anywhere, or a template that reads the trigger at
    all. Read wide on purpose: a toggle behind it may only run for the
    trigger that means it.
    """
    if any(
        place.role == "condition" and place.node.get(CONF_CONDITION) == "trigger"
        for place in draft.places
    ):
        return True
    return any("trigger" in template for _, template, _ in draft.templates)


def _toggle_when_reevaluating(draft: Draft) -> Iterator[Hit]:
    """Find toggles in automations that also run to look at the house again."""
    if not _looks_again(_top_level_triggers(draft)):
        return
    if _tells_triggers_apart(draft):
        return

    for place in draft.places:
        if place.role != "step":
            continue
        if (action := _called_action(place.node)) is not None and action.endswith(
            ".toggle"
        ):
            yield Hit(place.path, action)


# What sends a notification. Its own rule, in the topic of notifications.
_NOTIFYING_DOMAINS = frozenset({"notify", "persistent_notification"})


def _only_looks_again(triggers: list[Place]) -> bool:
    """Return whether an automation only runs at start or after a reload.

    Then the start is the event: a notification that Home Assistant
    started, or a chime.
    """
    return all(
        _is_start(place.node) or _AUTOMATION_RELOADED in _event_types(place.node)
        for place in triggers
    )


# What makes a template give something else on every run: the time, and
# chance. A notification ID or tag made with them is a new notification on
# every run, not one that replaces itself.
_NEW_EACH_RUN = frozenset(
    {
        (FunctionUse.CALLED, "now"),
        (FunctionUse.CALLED, "utcnow"),
        (FunctionUse.FILTER, "random"),
    }
)


def _new_identity_each_run(draft: Draft, data: Any) -> bool:
    """Return whether a notification's ID or tag is a template that changes every run."""
    if not isinstance(data, dict):
        return False

    inner = data.get("data")
    for identity in (
        data.get("notification_id"),
        inner.get("tag") if isinstance(inner, dict) else None,
    ):
        if not isinstance(identity, str) or not is_template_string(identity):
            continue
        used = functions_used_in_reading(read_template(identity, draft.given))
        if _NEW_EACH_RUN & used:
            return True
    return False


def _phone_tag(data: Any) -> str | None:
    """Return the fixed tag of a phone notification, None if it has none.

    A template is no fixed tag: what it gives is not known before it runs.
    """
    inner = data.get("data") if isinstance(data, dict) else None
    tag = inner.get("tag") if isinstance(inner, dict) else None
    if not isinstance(tag, str) or is_template_string(tag):
        return None
    return tag


def _cleared_tags(draft: Draft) -> set[tuple[str, str]]:
    """Return the phones and tags the draft clears a notification of."""
    cleared: set[tuple[str, str]] = set()
    for place in draft.places:
        if place.role != "step" or (action := _called_action(place.node)) is None:
            continue
        data = place.node.get("data")
        if not isinstance(data, dict) or data.get("message") != "clear_notification":
            continue
        if (tag := _phone_tag(data)) is not None:
            cleared.add((action, tag))
    return cleared


def _kept_as_state(action: str, data: Any, cleared: set[tuple[str, str]]) -> bool:
    """Return whether a phone notification is written as a state.

    What the rule itself says to write: a fixed tag, so it replaces itself,
    alert_once, and cleared by that tag once the reason is gone. A phone
    that reads no alert_once still alerts again on a look; the dry run says
    so. The rule is about how it is written, and this is written the way
    the guide says, on purpose: an alert that matters, like a leak, that is
    told again after a restart while it is still true.
    """
    if not action.startswith("notify.mobile_app_"):
        return False
    if (tag := _phone_tag(data)) is None or (action, tag) not in cleared:
        return False
    return (data.get("data") or {}).get("alert_once") is True


def _repeated_on_another_look(
    draft: Draft, *, notifications: bool
) -> Iterator[tuple[Place, str]]:
    """Yield the steps that do something new on every run of an automation that looks again.

    What counts is the dry run's own table (`not_safe_to_repeat`, and
    `repeat_safe` for a notification that replaces itself), so a check of a
    draft and a dry run say the same about a call. A toggle has a rule of
    its own. One exception: a phone notification written as a state, the
    way the rule says to write it, is left alone even on a phone that still
    alerts again.
    """
    triggers = _top_level_triggers(draft)
    if not _looks_again(triggers) or _only_looks_again(triggers):
        return
    if _tells_triggers_apart(draft):
        return

    cleared = _cleared_tags(draft) if notifications else set()
    for place in draft.places:
        if place.role != "step":
            continue
        if (action := _called_action(place.node)) is None:
            continue
        domain, _, service = action.partition(".")
        if service == "toggle" or (domain in _NOTIFYING_DOMAINS) != notifications:
            continue
        if not not_safe_to_repeat(domain, service):
            continue
        data = place.node.get("data")
        if repeat_safe(
            draft.hass, domain, service, data
        ) and not _new_identity_each_run(draft, data):
            continue
        if _kept_as_state(action, data, cleared):
            continue
        yield place, action


def _not_safe_to_repeat_when_reevaluating(draft: Draft) -> Iterator[Hit]:
    """Find actions that do something new on every run, in automations that look again."""
    for place, action in _repeated_on_another_look(draft, notifications=False):
        yield Hit(place.path, action)


def _notification_when_reevaluating(draft: Draft) -> Iterator[Hit]:
    """Find notifications sent again on every look, in automations that look again."""
    for place, action in _repeated_on_another_look(draft, notifications=True):
        yield Hit(place.path, action)


def _dashboard_call_service(draft: Draft) -> Iterator[Hit]:
    """Find action configs that perform an action under the old names."""
    for place in draft.places:
        if place.role != "action config":
            continue

        action = place.node.get("action")
        if action == "call-service":
            yield Hit(place.path, "action: call-service")
        if action not in ("call-service", "perform-action"):
            continue

        if "service" in place.node:
            yield Hit(place.path, f"service: {place.node['service']}")
        if "service_data" in place.node:
            yield Hit(place.path, "service_data")


def _card_layout_options(draft: Draft) -> Iterator[Hit]:
    """Find cards that size themselves with `layout_options`."""
    for place in draft.places:
        if place.role == "card" and "layout_options" in place.node:
            yield Hit(_at(place.path, "layout_options"), "layout_options")


def _view_panel(draft: Draft) -> Iterator[Hit]:
    """Find views that are a panel by `panel: true`."""
    for place in draft.places:
        # With a type, the frontend goes by the type, and `panel` is not read.
        if (
            place.role == "view"
            and place.node.get("panel") is True
            and "type" not in place.node
        ):
            yield Hit(_at(place.path, "panel"), "panel: true")


def _section_title(draft: Draft) -> Iterator[Hit]:
    """Find sections with a title of their own."""
    for place in draft.places:
        if place.role == "section" and place.node.get("title"):
            yield Hit(_at(place.path, "title"), f"title: {place.node['title']}")


# The notify action of a notify platform set up without a name. The
# companion app sets its platform up that way, and sends to every phone.
_NOTIFY_WITHOUT_NAME = "notify.notify"


def _notify_notify(draft: Draft) -> Iterator[Hit]:
    """Find steps that notify through the notify action without a name."""
    for place in draft.places:
        if place.role == "step" and _called_action(place.node) == _NOTIFY_WITHOUT_NAME:
            yield Hit(place.path, _NOTIFY_WITHOUT_NAME)


def _without_alias_or_description(draft: Draft) -> Iterator[Hit]:
    """Find automations without an alias, or without a description.

    Empty is missing too: the editor saves an empty description for one
    that was never given any.
    """
    for key in (CONF_ALIAS, CONF_DESCRIPTION):
        written = draft.config.get(key)
        if not isinstance(written, str) or not written.strip():
            yield Hit(key, f"no {key}")


# What `default` is called as: Jinja's filter, and its short name.
_DEFAULT_FILTERS = frozenset({"default", "d"})

# What `default` is handed: the value, and whether it replaces what is false.
_DEFAULT_BOOLEAN_AT = 1


def _replaces_false(default: nodes.Filter) -> bool | None:
    """Return whether a `default` replaces what is false, None when only rendering tells."""
    boolean: nodes.Node | None = None
    if len(default.args) > _DEFAULT_BOOLEAN_AT:
        boolean = default.args[_DEFAULT_BOOLEAN_AT]
    for keyword in default.kwargs:
        if keyword.key == "boolean":
            boolean = keyword.value

    if boolean is None:
        return False
    if isinstance(boolean, nodes.Const):
        return bool(boolean.value)
    return None


def _default_never_used(draft: Draft) -> Iterator[Hit]:
    """Find a `default` after state_attr or states, where it is never used.

    `state_attr` gives none for what is not there, and `default` without
    `true` only replaces what is undefined. `states` gives text, unknown
    for what is not there, which neither form replaces.
    """
    for where, template, given in draft.templates:
        if "state" not in template or (tree := template_tree(template)) is None:
            continue

        called = frozenset(read_template(template, given).called)
        found = set()
        for node in every_node(tree):
            if not isinstance(node, nodes.Filter) or node.name not in _DEFAULT_FILTERS:
                continue
            if node.node is None or node.dyn_args or node.dyn_kwargs:
                continue

            if _one_call(node.node, "states", called) is not None:
                found.add(f"states(...) | {node.name}(...)")
            elif (
                _one_call(node.node, "state_attr", called) is not None
                and _replaces_false(node) is False
            ):
                found.add(f"state_attr(...) | {node.name}(...)")

        for written in sorted(found):
            yield Hit(where, written)


# What turns a state into a number, as a filter and as a function.
_NUMBER_CASTS = frozenset({"float", "int"})

# How a comparison is written in the tree, and what it does.
_COMPARISONS: dict[str, tuple[str, Callable[[float, float], bool]]] = {
    "lt": ("<", lambda left, right: left < right),
    "lteq": ("<=", lambda left, right: left <= right),
    "gt": (">", lambda left, right: left > right),
    "gteq": (">=", lambda left, right: left >= right),
    "eq": ("==", lambda left, right: left == right),
    "ne": ("!=", lambda left, right: left != right),
}

# What a template, or the automation around it, says it knows about a
# sensor that is gone. Any of it, and the default is not the only guard.
_GUARDS = ("has_value", "is_number", "unavailable", "unknown")

_TEMPERATURE = "temperature"


def _literal_number(node: nodes.Node) -> float | None:
    """Return the number a node is, when it is written as one."""
    sign = 1
    if isinstance(node, nodes.Neg):
        sign, node = -1, node.node
    if (
        isinstance(node, nodes.Const)
        and isinstance(node.value, int | float)
        and not isinstance(node.value, bool)
    ):
        return sign * node.value
    return None


def _cast_with_zero(node: nodes.Node, called: frozenset[str]) -> tuple[str, str] | None:
    """Return the entity and the cast of `states(entity) | float(0)`, if a node is one.

    As a filter, or as a function: `float(states('sensor.x'), 0)`. The
    default by position or by name, and only zero.
    """
    if isinstance(node, nodes.Filter) and node.name in _NUMBER_CASTS:
        cast, value, arguments = node.name, node.node, list(node.args)
    elif (
        isinstance(node, nodes.Call)
        and isinstance(node.node, nodes.Name)
        and node.node.name in _NUMBER_CASTS
        and node.node.name in called
        and node.args
    ):
        cast, value, arguments = node.node.name, node.args[0], list(node.args[1:])
    else:
        return None

    default = arguments[0] if arguments else None
    for keyword in node.kwargs:
        if keyword.key == "default":
            default = keyword.value
    if default is None or _literal_number(default) != 0:
        return None

    if value is None or (handed := _one_call(value, "states", called)) is None:
        return None
    if len(handed) != 1 or (entity := _literal_text(handed[0])) is None:
        return None
    return entity, cast


def _is_temperature(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether an entity is a temperature, the way it says so now."""
    state = hass.states.get(entity_id)
    return state is not None and state.attributes.get(ATTR_DEVICE_CLASS) == (
        _TEMPERATURE
    )


def _guarded(draft: Draft, entity_id: str) -> bool:
    """Return whether a draft looks at whether a sensor is gone, anywhere.

    Read wide on purpose: a guard can sit in another condition, another
    branch, or a trigger that leaves unavailable out. A numeric state
    condition on the entity is one too: it fails when the sensor is gone.
    """
    if any(
        guard in text
        for _, text in _paths_of_strings(draft.config, "")
        for guard in _GUARDS
    ):
        return True

    for place in draft.places:
        if (
            place.role == "condition"
            and place.node.get(CONF_CONDITION) == "numeric_state"
            and entity_id in cv.ensure_list(place.node.get("entity_id"))
        ):
            return True
    return False


def _passing_at_zero(
    node: nodes.Compare, called: frozenset[str]
) -> tuple[str, str] | None:
    """Return the entity and short form of a comparison a zero default passes.

    One comparison, `states(entity) | float(0)` on one side and a number
    on the other, either way round.
    """
    if len(node.ops) != 1 or (operand := node.ops[0]).op not in _COMPARISONS:
        return None
    symbol, compare = _COMPARISONS[operand.op]

    for sensor, other, sensor_first in (
        (node.expr, operand.expr, True),
        (operand.expr, node.expr, False),
    ):
        if (cast := _cast_with_zero(sensor, called)) is None:
            continue
        if (number := _literal_number(other)) is None:
            continue

        entity, how = cast
        written = f"states('{entity}') | {how}(0)"
        if sensor_first and compare(0, number):
            return entity, f"{written} {symbol} {number:g}"
        if not sensor_first and compare(number, 0):
            return entity, f"{number:g} {symbol} {written}"
    return None


def _zero_degrees_passes(draft: Draft) -> Iterator[Hit]:
    """Find comparisons a gone temperature sensor passes, read as zero degrees."""
    for where, template, given in draft.templates:
        if "states" not in template or (tree := template_tree(template)) is None:
            continue

        called = frozenset(read_template(template, given).called)
        found = set()
        for node in every_node(tree):
            if not isinstance(node, nodes.Compare):
                continue
            if (passing := _passing_at_zero(node, called)) is None:
                continue

            entity, written = passing
            if _is_temperature(draft.hass, entity) and not _guarded(draft, entity):
                found.add(written)

        for written in sorted(found):
            yield Hit(where, written)


_AUTOMATIONS_AND_SCRIPTS: frozenset[LintKind] = frozenset({"automation", "script"})
_WITH_TEMPLATES: frozenset[LintKind] = frozenset({"automation", "script", "dashboard"})

RULES: tuple[Rule, ...] = (
    Rule(
        id="response_not_given",
        family=Family.MISTAKE,
        topic="actions",
        applies_to=_AUTOMATIONS_AND_SCRIPTS,
        says=(
            "This action gives no response, and a step that asks it for one "
            "with response_variable fails every time it runs."
        ),
        avoid="response_variable on an action that gives no response",
        instead="Leave response_variable out for an action that gives no response.",
        core="homeassistant/helpers/script.py:1313",
        docs="https://www.home-assistant.io/docs/automation/action/#required-and-optional-response-data",
        check=_response_unsupported,
    ),
    Rule(
        id="response_required",
        family=Family.MISTAKE,
        topic="actions",
        applies_to=_AUTOMATIONS_AND_SCRIPTS,
        says=(
            "This action only gives a response, and a step that calls it "
            "without response_variable fails every time it runs."
        ),
        avoid="An action that only gives a response, called without response_variable",
        instead="Add response_variable: <name> to the step, and use what it holds.",
        core="homeassistant/helpers/script.py:1308",
        docs="https://www.home-assistant.io/docs/automation/action/#required-and-optional-response-data",
        check=_response_required,
    ),
    Rule(
        id="numeric_state_never",
        family=Family.MISTAKE,
        topic="conditions",
        applies_to=_AUTOMATIONS_AND_SCRIPTS,
        says=(
            "A value has to be above `above` and below `below` at once, both "
            "strictly, so with above at or over below this never passes."
        ),
        avoid="numeric_state with above: 30 and below: 20",
        instead=(
            "Keep above lower than below for a range. For below one value or "
            "above another, use two triggers, or an or condition."
        ),
        core=(
            "homeassistant/helpers/condition/conditions.py:401,432; "
            "homeassistant/components/homeassistant/triggers/numeric_state.py:70"
        ),
        docs="https://www.home-assistant.io/conditions/numeric_state/#good-to-know",
        check=_numeric_state_never,
    ),
    Rule(
        id="mode_setting_unused",
        family=Family.MISTAKE,
        topic="modes",
        applies_to=_AUTOMATIONS_AND_SCRIPTS,
        says=(
            "max only counts for the queued and parallel modes. With another "
            "mode, it does nothing."
        ),
        avoid="mode: single with max: 10",
        instead="Set max only with mode: queued or mode: parallel.",
        core="homeassistant/helpers/script.py:2172-2183",
        docs="https://www.home-assistant.io/docs/automation/modes/#setting-the-maximum-number-of-runs",
        check=_mode_setting_unused,
    ),
    Rule(
        id="wait_without_timeout",
        family=Family.MISTAKE,
        topic="waits",
        applies_to=_AUTOMATIONS_AND_SCRIPTS,
        says=(
            "continue_on_timeout only counts when the wait has a timeout. "
            "Without one, the wait waits for good and this does nothing."
        ),
        avoid="wait_for_trigger with continue_on_timeout: true and no timeout",
        instead="Give the wait a timeout, or leave continue_on_timeout out.",
        core="homeassistant/helpers/script.py:1475-1486",
        docs="https://www.home-assistant.io/building-blocks/wait_for_trigger/#options-in-yaml",
        check=_wait_without_timeout,
    ),
    Rule(
        id="light_mireds",
        family=Family.REMOVED,
        topic="lights",
        applies_to=frozenset({"automation", "script", "scene"}),
        says=(
            "Lights no longer take a color temperature in mireds (color_temp) "
            "or under kelvin. A light action with either fails, and a scene "
            "with only color_temp does not set the color temperature."
        ),
        avoid="light.turn_on with color_temp: 370, or kelvin: 2700",
        instead="Use color_temp_kelvin: 2700 (in kelvin).",
        core=(
            "homeassistant/components/light/const.py:193; "
            "homeassistant/components/light/services.py:80,98; "
            "homeassistant/components/light/reproduce_state.py:30"
        ),
        docs="https://www.home-assistant.io/actions/light.turn_on/#options-in-yaml",
        since="2026.3",
        check=_light_mireds,
    ),
    Rule(
        id="device_attr_config_entries",
        family=Family.DEPRECATED,
        topic="templates",
        applies_to=_WITH_TEMPLATES,
        says=(
            "A template reading config_entries, config_entries_subentries or "
            "primary_config_entry of a device is deprecated, and stops working "
            "in Home Assistant 2027.10."
        ),
        avoid="device_attr(device_id, 'config_entries')",
        instead=(
            "Read device_attr(device_id, 'config_entry_id'), and "
            "'config_subentry_id' for the subentry."
        ),
        core="homeassistant/helpers/template/extensions/devices.py:33-46,161-172",
        docs="https://www.home-assistant.io/template-functions/device_attr/#function-parameters",
        check=_device_attributes,
    ),
    Rule(
        id="relative_time",
        family=Family.DEPRECATED,
        topic="templates",
        applies_to=_WITH_TEMPLATES,
        says="The relative_time template function is deprecated.",
        avoid="{{ relative_time(states.sensor.x.last_changed) }}",
        instead=(
            "Use time_since, which does the same, and takes a precision: "
            "{{ time_since(states.sensor.x.last_changed) }}."
        ),
        core="homeassistant/helpers/template/extensions/datetime.py:301-316",
        docs="https://www.home-assistant.io/template-functions/relative_time/#migrating-to-time_since",
        check=_relative_time,
    ),
    Rule(
        id="trigger_behavior_renamed",
        family=Family.DEPRECATED,
        topic="triggers",
        applies_to=_AUTOMATIONS_AND_SCRIPTS,
        says=(
            "any and last are the old names of a trigger's behavior each and "
            "all. Home Assistant still reads them, raises a repair, and stops "
            "in 2027.1."
        ),
        avoid="options: {behavior: last} on a trigger",
        instead=(
            "Write behavior: each for any, and behavior: all for last. A "
            "condition's behavior: any stays any."
        ),
        core="homeassistant/helpers/trigger/entity_trigger.py:61-93,103-113",
        docs="https://www.home-assistant.io/docs/automation/targets/#triggers-each-first-and-all",
        since="2026.6",
        check=_trigger_behavior_renamed,
    ),
    Rule(
        id="hide_entity",
        family=Family.DEPRECATED,
        topic="automations",
        applies_to=frozenset({"automation"}),
        says="hide_entity on an automation is deprecated and does nothing.",
        avoid="hide_entity: true",
        instead="Leave hide_entity out. Hide the entity in its entity settings.",
        core="homeassistant/components/automation/config.py:87",
        docs="https://www.home-assistant.io/docs/configuration/customizing-entities/#hiding-an-entity",
        check=_hide_entity,
    ),
    Rule(
        id="section_title",
        family=Family.DEPRECATED,
        topic="dashboards",
        applies_to=frozenset({"dashboard"}),
        says=(
            "title on a section is deprecated. The frontend turns it into a "
            "heading card at the top of the section as it loads."
        ),
        avoid="A section with title: Living room",
        instead=(
            "Make the first card of the section a heading card: "
            "type: heading, heading: Living room."
        ),
        core=(
            "frontend: src/data/lovelace/config/section.ts:21-24; "
            "src/data/lovelace/config/normalize.ts:55-69"
        ),
        docs="https://www.home-assistant.io/dashboards/sections/#adding-sections-and-cards-to-a-sections-view",
        check=_section_title,
    ),
    Rule(
        id="card_layout_options",
        family=Family.DEPRECATED,
        topic="dashboards",
        applies_to=frozenset({"dashboard"}),
        says=(
            "layout_options on a card is deprecated. The frontend reads it as "
            "grid_options, and its editor writes grid_options."
        ),
        avoid="layout_options: {grid_columns: 2, grid_rows: 1}",
        instead=(
            "Write grid_options, with columns of 12, not 4: "
            "grid_options: {columns: 6, rows: 1}."
        ),
        core=(
            "frontend: src/data/lovelace/config/card.ts:11-13; "
            "src/panels/lovelace/cards/hui-card.ts:121-129; "
            "src/panels/lovelace/common/compute-card-grid-size.ts:11-28; "
            "src/panels/lovelace/editor/card-editor/hui-card-layout-editor.ts:408-410"
        ),
        docs="https://www.home-assistant.io/dashboards/cards/#resizing-a-card",
        check=_card_layout_options,
    ),
    Rule(
        id="top_level_renamed",
        family=Family.RENAMED,
        topic="automations",
        applies_to=frozenset({"automation"}),
        says=(
            "trigger, condition and action at the top of an automation are "
            "the old names of triggers, conditions and actions."
        ),
        avoid="trigger:, condition:, action: at the top of an automation",
        instead="Write triggers:, conditions: and actions:.",
        core="homeassistant/components/automation/config.py:61-82",
        docs="https://www.home-assistant.io/docs/automation/yaml/#older-yaml-syntax",
        since="2024.10",
        check=_top_level_renamed,
    ),
    Rule(
        id="trigger_platform",
        family=Family.RENAMED,
        topic="triggers",
        applies_to=_AUTOMATIONS_AND_SCRIPTS,
        says="platform is the old name of what a trigger is: trigger.",
        avoid="- platform: state",
        instead="Write - trigger: state.",
        core="homeassistant/helpers/config_validation.py:1932-1953",
        docs="https://www.home-assistant.io/docs/automation/yaml/#older-yaml-syntax",
        since="2024.10",
        check=_trigger_platform,
    ),
    Rule(
        id="service_renamed",
        family=Family.RENAMED,
        topic="actions",
        applies_to=_AUTOMATIONS_AND_SCRIPTS,
        says="service is the old name of action in a step.",
        avoid="- service: light.turn_on",
        instead="Write - action: light.turn_on.",
        core="homeassistant/helpers/config_validation.py:1570-1582",
        docs="https://www.home-assistant.io/docs/automation/yaml/#older-yaml-syntax",
        since="2024.8",
        # Home Assistant swaps the key in place as it loads, so what it
        # keeps of a saved one already says action.
        seen_when_saved=False,
        check=_service_renamed,
    ),
    Rule(
        id="template_keys",
        family=Family.RENAMED,
        topic="actions",
        applies_to=_AUTOMATIONS_AND_SCRIPTS,
        says=(
            "service_template, data_template and event_data_template are "
            "from before templates worked everywhere. action, data and "
            "event_data take templates the same way."
        ),
        avoid="data_template: {brightness: '{{ level }}'}",
        instead="Write data: {brightness: '{{ level }}'}, and action: for service_template.",
        core=(
            "homeassistant/helpers/config_validation.py:1563,1595,1601; "
            "homeassistant/helpers/service.py:331"
        ),
        docs="https://www.home-assistant.io/docs/automation/action/#templates-in-actions",
        check=_template_keys,
    ),
    Rule(
        id="dashboard_call_service",
        family=Family.RENAMED,
        topic="dashboards",
        applies_to=frozenset({"dashboard"}),
        says=(
            "call-service, service and service_data are the old names of "
            "perform-action, perform_action and data in a tap, hold or double "
            "tap action."
        ),
        avoid="tap_action: {action: call-service, service: light.toggle}",
        instead=(
            "Write tap_action: {action: perform-action, perform_action: "
            "light.toggle, data: ...}."
        ),
        core=(
            "frontend: src/data/lovelace/config/action.ts:7-16; "
            "src/panels/lovelace/common/handle-action.ts:180-195; "
            "src/panels/lovelace/components/hui-action-editor.ts:351-369"
        ),
        docs="https://www.home-assistant.io/dashboards/actions/#tap-action",
        check=_dashboard_call_service,
    ),
    Rule(
        id="view_panel",
        family=Family.RENAMED,
        topic="dashboards",
        applies_to=frozenset({"dashboard"}),
        says=(
            "panel: true on a view is the old way of saying type: panel. The "
            "view editor only writes the type."
        ),
        avoid="A view with panel: true",
        instead="Write type: panel on the view.",
        core=(
            "frontend: src/panels/lovelace/views/get-view-type.ts:8-14; "
            "src/panels/lovelace/editor/view-editor/hui-view-editor.ts:61-80"
        ),
        docs="https://www.home-assistant.io/dashboards/views/#changing-the-view-type-in-yaml",
        check=_view_panel,
    ),
    Rule(
        id="states_object",
        family=Family.ADVICE,
        topic="templates",
        applies_to=_WITH_TEMPLATES,
        says=(
            "Read through the states object, an entity that is not there is "
            "none: its state is empty, and an attribute of it fails the "
            "template. states() gives unknown, and state_attr() gives none."
        ),
        avoid="{{ states.sensor.x.state }} or {{ states.sensor.x.attributes.unit }}",
        instead="Write {{ states('sensor.x') }} and {{ state_attr('sensor.x', 'unit') }}.",
        core=(
            "homeassistant/helpers/template/states.py:148-157,257-259; "
            "homeassistant/helpers/template/extensions/state.py:360-364"
        ),
        docs="https://www.home-assistant.io/docs/templating/states/#reading-the-state-object",
        check=_states_object,
    ),
    Rule(
        id="template_condition_is_state",
        family=Family.ADVICE,
        topic="conditions",
        applies_to=_AUTOMATIONS_AND_SCRIPTS,
        says=(
            "This template condition only checks the state of one entity. A "
            "state condition does that, is checked when it loads, and its "
            "trace says which state the entity had."
        ),
        avoid="- \"{{ is_state('light.x', 'on') }}\"",
        instead='Write - condition: state, entity_id: light.x, state: "on".',
        core=(
            "homeassistant/helpers/config_validation.py:1673-1699,1795-1802; "
            "homeassistant/helpers/condition/conditions.py:237-238,277,449-465"
        ),
        docs="https://www.home-assistant.io/conditions/template/",
        check=_template_condition_is_state,
    ),
    Rule(
        id="start_without_reload",
        family=Family.ADVICE,
        topic="idempotent",
        applies_to=frozenset({"automation"}),
        says=(
            "The Home Assistant start trigger does not fire when automations "
            "reload or this one is saved. An automation that looks at the "
            "house again at start does not do so after a reload."
        ),
        avoid="- trigger: homeassistant, event: start, next to other triggers",
        instead=(
            "Add - trigger: event, event_type: automation_reloaded next to "
            "the start trigger."
        ),
        core=(
            "homeassistant/components/homeassistant/triggers/homeassistant.py:66-68; "
            "homeassistant/components/automation/services.py:44-54"
        ),
        docs="https://www.home-assistant.io/docs/automation/how-automations-react-to-changes/#startup-reload-and-restart",
        check=_start_without_reload,
    ),
    Rule(
        id="toggle_when_reevaluating",
        family=Family.ADVICE,
        topic="idempotent",
        applies_to=frozenset({"automation"}),
        says=(
            "This automation also runs when nothing happened: at start, after "
            "a reload, or on a time pattern next to its other triggers. A "
            "toggle then flips the entity once more each time."
        ),
        avoid=(
            "A light.toggle step in an automation that also starts at "
            "homeassistant start, on automation_reloaded, or on a time_pattern "
            "next to another trigger"
        ),
        instead=(
            "Turn it on or off for the state you want, like light.turn_on, "
            "so every run ends the same."
        ),
        core="homeassistant/helpers/entity.py:1973-1982",
        docs="https://www.home-assistant.io/actions/light.toggle/#good-to-know",
        check=_toggle_when_reevaluating,
    ),
    Rule(
        id="not_safe_to_repeat_when_reevaluating",
        family=Family.ADVICE,
        topic="idempotent",
        applies_to=frozenset({"automation"}),
        says=(
            "This automation also runs when nothing happened: at start, after "
            "a reload, or on a time pattern next to its other triggers. This "
            "action does something new on every run: it speaks, plays, "
            "presses, counts or starts again each time."
        ),
        avoid=(
            "tts, media_player.play_media, an increment, timer.start, "
            "button.press or vacuum.start in an automation that also starts at "
            "homeassistant start, on automation_reloaded, or on a time_pattern "
            "next to another trigger"
        ),
        instead=(
            "Gate that branch on the one trigger it belongs to with a "
            "condition: trigger, or move it to an automation of its own for "
            "that event."
        ),
        core=(
            "homeassistant/components/homeassistant/triggers/homeassistant.py:66-68; "
            "homeassistant/components/automation/services.py:44-54"
        ),
        docs="https://www.home-assistant.io/docs/automation/how-automations-react-to-changes/#startup-reload-and-restart",
        check=_not_safe_to_repeat_when_reevaluating,
    ),
    Rule(
        id="notification_when_reevaluating",
        family=Family.ADVICE,
        topic="notifications",
        applies_to=frozenset({"automation"}),
        says=(
            "This automation also runs when nothing happened: at start, after "
            "a reload, or on a heartbeat next to its other triggers. A "
            "notification without its own identity is a new message on every "
            "run, and a tagged one on a phone still alerts again."
        ),
        avoid=(
            "A notification without a fixed tag or notification_id in an "
            "automation that also starts at homeassistant start, on "
            "automation_reloaded, or on a time_pattern next to another trigger"
        ),
        instead=(
            "Gate it on the one trigger it belongs to with a condition: "
            "trigger. Or make it a state: a persistent notification with a "
            "fixed notification_id, or a phone notification with a fixed tag "
            "and alert_once, cleared once the reason is gone."
        ),
        core=(
            "homeassistant/components/homeassistant/triggers/homeassistant.py:66-68; "
            "homeassistant/components/automation/services.py:44-54"
        ),
        docs="https://www.home-assistant.io/actions/persistent_notification.create/",
        check=_notification_when_reevaluating,
    ),
    Rule(
        id="notify_notify",
        family=Family.ADVICE,
        topic="notifications",
        applies_to=_AUTOMATIONS_AND_SCRIPTS,
        says=(
            "notify.notify is the action of whichever notify platform was set "
            "up without a name. The companion app is one: it sends to every "
            "phone at once. Where the message goes depends on what is "
            "installed, not on what the automation says."
        ),
        avoid="- action: notify.notify",
        instead=(
            "Send with notify.send_message to a notify entity, or with the "
            "action of one phone, notify.mobile_app_ followed by its name. "
            "Look it up first."
        ),
        core=(
            "homeassistant/components/notify/legacy.py:126-128; "
            "homeassistant/components/mobile_app/__init__.py:109; "
            "homeassistant/components/mobile_app/notify.py:212-213"
        ),
        docs="https://www.home-assistant.io/actions/notify.notify/",
        check=_notify_notify,
    ),
    Rule(
        id="without_alias_or_description",
        family=Family.ADVICE,
        topic="automations",
        applies_to=frozenset({"automation"}),
        says=(
            "Without an alias, Home Assistant names the automation by its "
            "number, and that is what people search for and what a trace "
            "shows. Without a description, nobody knows why it is there. Home "
            "Assistant writes the file from the parsed data, so a YAML comment "
            "is gone after the next save. A description stays."
        ),
        avoid=(
            "An automation without an alias or a description, an alias like "
            '"Automation 3", and a YAML comment for the reason'
        ),
        instead=(
            "Give every automation an alias that says what it does, and a "
            'description that says why and which kind it is: "Idempotent. '
            'Keeps..." or "Event. When...".'
        ),
        core=(
            "homeassistant/components/automation/util.py:89; "
            "homeassistant/components/automation/config.py:54-55"
        ),
        docs="https://www.home-assistant.io/docs/automation/yaml/",
        check=_without_alias_or_description,
    ),
    Rule(
        id="default_never_used",
        family=Family.ADVICE,
        topic="templates",
        applies_to=_WITH_TEMPLATES,
        says=(
            "default alone only replaces a value that is undefined. state_attr "
            "gives none for what is not there, which is defined, and states "
            "gives the text unknown, which default never replaces. The default "
            "is never used."
        ),
        avoid=(
            "state_attr('sensor.x', 'y') | default(0), and states('sensor.x') "
            "| default('off')"
        ),
        instead=(
            "Use state_attr('sensor.x', 'y') | default(0, true), and "
            "has_value('sensor.x') for a state."
        ),
        core=(
            "homeassistant/helpers/template/extensions/state.py:360-364; "
            "homeassistant/helpers/template/states.py:148-161"
        ),
        docs="https://www.home-assistant.io/docs/templating/patterns/#handling-missing-values",
        check=_default_never_used,
    ),
    Rule(
        id="zero_degrees_passes",
        family=Family.ADVICE,
        topic="templates",
        applies_to=_WITH_TEMPLATES,
        says=(
            "When this temperature sensor is unavailable, float(0) reads it "
            "as zero degrees, and this comparison passes on that. Zero degrees "
            "is a real reading: the template decides as if it were that cold."
        ),
        avoid="states('sensor.temperature') | float(0) < 18",
        instead=(
            "Guard with has_value('sensor.temperature') first, or give float "
            "a default that fails the comparison."
        ),
        core="homeassistant/helpers/template/extensions/type_cast.py:61-70",
        docs="https://www.home-assistant.io/docs/templating/patterns/#safe-numbers-from-a-sensor",
        check=_zero_degrees_passes,
    ),
)

RULES_BY_ID: dict[str, Rule] = {rule.id: rule for rule in RULES}

FAMILIES: tuple[str, ...] = tuple(family.value for family in Family)


def _names_given(kind: LintKind, config: dict[str, Any]) -> frozenset[str]:
    """Return the names a configuration gives its templates.

    For an automation or script, taken from all of it: a script's fields
    shadow what Home Assistant offers. For a dashboard, what a markdown
    card hands its template.
    """
    if kind in ("automation", "script"):
        return names_given_to_templates(config)
    if kind == "dashboard":
        return _MARKDOWN_NAMES
    return frozenset()


def lint(
    hass: HomeAssistant,
    kind: LintKind,
    config: dict[str, Any],
    rules: tuple[Rule, ...] = RULES,
) -> list[tuple[Rule, Hit]]:
    """Return what the rules find in one configuration, rule by rule.

    An automation or script made from a blueprint, as written, is only its
    inputs: there is nothing of how it is written to judge until those are
    filled in. Disabled steps, triggers and conditions are left out, like
    the repairs leave them out: they never run.

    What is read from the configuration is remembered per configuration.
    The caller says for how long: `reading_for` the automation or script it
    belongs to, or `read_once` for one nobody hands in again, like a draft.
    """
    if kind in ("automation", "script") and "use_blueprint" in config:
        return []

    draft = Draft(
        hass=hass,
        kind=kind,
        config=config,
        places=_places_of(kind, config),
    )
    return [
        (rule, hit)
        for rule in rules
        if kind in rule.applies_to
        for hit in rule.check(draft)
    ]


def lint_rows(found: list[tuple[Rule, Hit]]) -> dict[str, Any]:
    """Return what the linter found the way a tool hands it out.

    Each rule's sentences once, under `rules`, and a short row per finding:
    one rule found forty times is still one explanation.
    """
    return {
        "lint": [
            {"rule": rule.id, "where": hit.where, "found": hit.found}
            for rule, hit in found
        ],
        "rules": {rule.id: rule.as_dict() for rule in {rule for rule, _ in found}},
    }
