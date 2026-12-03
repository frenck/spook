"""Spook - Your homie. The linter: how a configuration is written, held to Home Assistant.

The reference check asks whether what a configuration names exists. This
asks whether it is written the way Home Assistant reads it today: a step
that fails every time it runs, a setting that does nothing, a key that was
removed, deprecated or renamed. Each rule is one thing Home Assistant's own
code does, and says where: the `core` of every rule points at the lines in
Home Assistant that make it true. A rule that cannot point there is no rule.

Four families. A *mistake* does not do what it says, whatever the version.
*Removed* is no longer read at all. *Deprecated* still works, and Home
Assistant says it stops. *Renamed* is an older name Home Assistant still
reads as the new one, and its editor writes the new one.

The guide is made from the same rules, so the two cannot disagree.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from enum import StrEnum
from typing import TYPE_CHECKING, Any, Literal

from jinja2 import nodes

from homeassistant.const import CONF_ACTION, CONF_ENABLED, CONF_SERVICE
from homeassistant.core import SupportsResponse
from homeassistant.helpers import config_validation as cv

from .dashboard_extraction import cards_of_type
from .reference_extraction import (
    VALUE_KEYS,
    names_given_to_templates,
    without_disabled_steps,
    without_never_rendered,
)
from .template_reading import (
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


@dataclass(frozen=True, slots=True)
class Place:
    """One part of a configuration a rule looks at, and where it sits."""

    path: str
    node: dict[str, Any]
    role: Literal["trigger", "condition", "step"]


@dataclass(frozen=True, slots=True)
class Hit:
    """One thing a rule found: where, and what, as written."""

    where: str
    found: str


@dataclass(slots=True)
class Draft:
    """A configuration being linted, with what the rules share of it."""

    hass: HomeAssistant
    kind: LintKind
    config: dict[str, Any]
    places: list[Place]
    templates: list[tuple[str, str, frozenset[str]]]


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
    (`without_disabled_steps`). Skipped here rather than read from that
    copy: the copy drops items from lists, and every place after one would
    then point at the wrong item of the configuration as written.
    """
    return isinstance(part, dict) and part.get(CONF_ENABLED) is not False


def _walk_triggers(value: Any, path: str, places: list[Place]) -> None:
    """Collect the triggers of a list, the nested `triggers:` lists too."""
    for here, trigger in _items(value, path):
        if not _runs(trigger):
            continue

        if "triggers" in trigger and not ({"trigger", "platform"} & set(trigger)):
            _walk_triggers(trigger["triggers"], f"{here}.triggers", places)
            continue

        places.append(Place(here, trigger, "trigger"))


def _walk_conditions(value: Any, path: str, places: list[Place]) -> None:
    """Collect the conditions of a list, and the ones `and`, `or` and `not` hold.

    A condition written as a bare template is a string: nothing a rule here
    looks at, and its template is read with the others.
    """
    for here, condition in _items(value, path):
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

        # A condition as a step is a condition like any other.
        if kind == cv.SCRIPT_ACTION_CHECK_CONDITION:
            _add_condition(step, here, places)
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

    return places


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
    kind: LintKind, config: dict[str, Any]
) -> list[tuple[str, str, frozenset[str]]]:
    """Return each template with where it sits, and the names it is given.

    For an automation or a script, the templates Home Assistant renders, as
    the configuration readers find them, placed by walking the strings. For
    a dashboard, what its markdown cards render.
    """
    if kind == "dashboard":
        return [
            (f"markdown card {index}", content, _MARKDOWN_NAMES)
            for index, card in enumerate(cards_of_type(config, "markdown"))
            if is_template_string(content := card.get("content"))
        ]

    if kind not in ("automation", "script"):
        return []

    # What is never rendered, like an alias or a description, is left out
    # of both, so an example in a description is not mistaken for the same
    # template used for real. The names a script gives its templates come
    # from all of it: its fields shadow what Home Assistant offers.
    running = without_never_rendered(config)
    rendered = {
        template
        for template, _ in templates_in_configuration(without_disabled_steps(running))
    }
    given = names_given_to_templates(config)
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


def _scene_light_mireds(draft: Draft) -> Iterator[Hit]:
    """Find lights a scene sets by `color_temp` only.

    A scene that also has `color_temp_kelvin`, as one captured before the
    change has, is set by that, and is fine.
    """
    entities = draft.config.get("entities")
    if not isinstance(entities, Mapping):
        return

    for entity_id, state in entities.items():
        if not isinstance(entity_id, str) or not entity_id.startswith("light."):
            continue
        if not isinstance(state, Mapping):
            continue
        # The scene editor of 2021.4 to 2022.10 kept `color_temp: null` for a
        # light that was off or in another colour mode: that sets nothing.
        if state.get("color_temp") is not None and "color_temp_kelvin" not in state:
            yield Hit(f"entities.{entity_id}", "color_temp")


def _threshold(value: Any) -> float | None:
    """Return a numeric state threshold as Home Assistant compares it.

    A number, or text that is one (Home Assistant coerces it). An entity or
    a template is only known when it runs.
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float):
        return float(value)
    if isinstance(value, str):
        try:
            return float(value)
        except ValueError:
            return None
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
    """Find `max` and `max_exceeded` where the mode never reads them."""
    mode = draft.config.get("mode", "single")

    if "max" in draft.config and mode in ("single", "restart"):
        yield Hit("max", f"max with mode {mode}")

    # A restart never refuses a run, so there is nothing to log.
    if "max_exceeded" in draft.config and mode == "restart":
        yield Hit("max_exceeded", "max_exceeded with mode restart")


def _wait_without_timeout(draft: Draft) -> Iterator[Hit]:
    """Find waits that say what to do on a timeout, without having one."""
    for place in draft.places:
        if place.role != "step":
            continue
        if not ({"wait_template", "wait_for_trigger"} & set(place.node)):
            continue
        if "continue_on_timeout" in place.node and "timeout" not in place.node:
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
        check=_numeric_state_never,
    ),
    Rule(
        id="mode_setting_unused",
        family=Family.MISTAKE,
        topic="modes",
        applies_to=_AUTOMATIONS_AND_SCRIPTS,
        says=(
            "max only counts for the queued and parallel modes, and "
            "max_exceeded never comes up with restart: the setting does nothing."
        ),
        avoid="mode: single with max: 10",
        instead="Set max only with mode: queued or mode: parallel.",
        core="homeassistant/helpers/script.py:2172-2183",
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
        avoid="wait_for_trigger with continue_on_timeout and no timeout",
        instead="Give the wait a timeout, or leave continue_on_timeout out.",
        core="homeassistant/helpers/script.py:1475-1486",
        check=_wait_without_timeout,
    ),
    Rule(
        id="light_mireds",
        family=Family.REMOVED,
        topic="lights",
        applies_to=frozenset({"automation", "script", "scene"}),
        says=(
            "Lights no longer take a colour temperature in mireds (color_temp) "
            "or under kelvin. A light action with either fails, and a scene "
            "with only color_temp does not set the colour temperature."
        ),
        avoid="light.turn_on with color_temp: 370, or kelvin: 2700",
        instead="Use color_temp_kelvin: 2700 (in kelvin).",
        core=(
            "homeassistant/components/light/const.py:193; "
            "homeassistant/components/light/services.py:80,98; "
            "homeassistant/components/light/reproduce_state.py:30"
        ),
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
        check=_relative_time,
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
        check=_hide_entity,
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
        core="homeassistant/helpers/config_validation.py:1930-1952",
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
        check=_template_keys,
    ),
)

RULES_BY_ID: dict[str, Rule] = {rule.id: rule for rule in RULES}

FAMILIES: tuple[str, ...] = tuple(family.value for family in Family)

TOPICS: tuple[str, ...] = tuple(sorted({rule.topic for rule in RULES}))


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
        templates=_templates_of(kind, config),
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


def guide(topic: str) -> list[dict[str, Any]]:
    """Return how to write the things of one topic today, from the rules."""
    return [
        {
            "write": rule.instead,
            "not": rule.avoid,
            "why": rule.says,
            "family": rule.family,
            **({"since": rule.since} if rule.since else {}),
        }
        for rule in RULES
        if rule.topic == topic
    ]
