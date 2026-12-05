"""Spook - Your homie. The automations of a house that already do what an idea does.

A draft started from an idea can be one the house has already: a leak
alert somebody wrote by hand years ago. Saving the draft next to it sends
every warning twice.

Kept narrow on purpose, since a person reads this as "you have this
already". An automation counts only when one of its own triggers names an
entity the draft is about, and it calls an action of the same kind as the
draft: of the same domain, or one that says something (a notification,
speech) when the draft says something too. Templates are not read: what
they render to is only known once they run.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.const import ATTR_ENTITY_ID, CONF_ACTION, CONF_SERVICE, CONF_TARGET
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.template import is_template_string

from .dry_run.verdicts import says_something

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator

    from homeassistant.core import HomeAssistant

# What every action that only says something is, as a kind.
_SAYS_SOMETHING: Final = "says something"

# What a draft of an idea notifies with, before it is filled in.
_NOTIFY: Final = "${notify}"

# Where a step holds more steps. Anything else, like data or event_data,
# is a payload: an "action" in there is a value, not a call.
_HOLDS_STEPS: Final = frozenset(
    {"choose", "default", "else", "parallel", "repeat", "sequence", "then"}
)


def _entity_ids(value: Any) -> set[str]:
    """Return the entity IDs written out in a value, a string or a list.

    Home Assistant also takes one string with the IDs split by commas.
    """
    values = value if isinstance(value, list) else [value]
    return {
        entity_id.strip().lower()
        for found in values
        if isinstance(found, str) and not is_template_string(found)
        for entity_id in found.split(",")
        if entity_id.strip()
    }


def _triggers(config: dict[str, Any]) -> Iterator[dict[str, Any]]:
    """Yield the triggers of an automation, the ones nested in a list too."""
    pending = list(_as_list(config.get("triggers", config.get("trigger"))))
    while pending:
        trigger = pending.pop()
        if not isinstance(trigger, dict) or trigger.get("enabled") is False:
            continue
        if "triggers" in trigger and not ({"trigger", "platform"} & set(trigger)):
            pending.extend(_as_list(trigger["triggers"]))
            continue
        yield trigger


def _as_list(value: Any) -> list[Any]:
    """Return a value as a list, the way a configuration may hold one item."""
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


def watched(config: dict[str, Any]) -> set[str]:
    """Return the entities the triggers of an automation name themselves."""
    found: set[str] = set()
    for trigger in _triggers(config):
        found |= _entity_ids(trigger.get(ATTR_ENTITY_ID))
        if isinstance(target := trigger.get(CONF_TARGET), dict):
            found |= _entity_ids(target.get(ATTR_ENTITY_ID))
    return found


def _actions(value: Any) -> Iterator[str]:
    """Yield every action an automation calls, as written, wherever it sits."""
    if isinstance(value, list):
        for item in value:
            yield from _actions(item)
        return
    if not isinstance(value, dict) or value.get("enabled") is False:
        return

    action = value.get(CONF_ACTION, value.get(CONF_SERVICE))
    if action == _NOTIFY or (
        isinstance(action, str) and "." in action and not is_template_string(action)
    ):
        yield action.strip().lower()
    for key, nested in value.items():
        if key in _HOLDS_STEPS:
            yield from _actions(nested)


def kinds_of(actions: Iterable[str]) -> set[str]:
    """Return the kinds of actions: their domain, or that they say something."""
    kinds = set()
    for action in actions:
        if action == _NOTIFY:
            kinds.add(_SAYS_SOMETHING)
            continue
        domain, _, service = action.partition(".")
        kinds.add(_SAYS_SOMETHING if says_something(domain, service) else domain)
    return kinds


def already_covered_by(
    hass: HomeAssistant, draft: dict[str, Any], about: set[str]
) -> list[dict[str, Any]]:
    """Return the automations that already do what a draft does, and why.

    `about` is the entities the draft was filled in with, or could be. A
    draft not filled in yet notifies with its placeholder, which counts as
    a notification.
    """
    component = hass.data.get(DATA_INSTANCES, {}).get(AUTOMATION_DOMAIN)
    if component is None or not about:
        return []

    wanted = kinds_of(_actions(draft.get("actions", draft.get("action"))))
    covered = []
    for automation in list(component.entities):
        config = getattr(automation, "raw_config", None)
        if not isinstance(config, dict):
            continue
        if not (shared := watched(config) & about):
            continue
        actions = list(_actions(config.get("actions", config.get("action"))))
        if not (same := kinds_of(actions) & wanted):
            continue

        called = sorted(action for action in set(actions) if kinds_of([action]) & same)
        covered.append(
            {
                ATTR_ENTITY_ID: automation.entity_id,
                "name": automation.name,
                "why": (
                    f"It triggers on {', '.join(sorted(shared))} and calls "
                    f"{', '.join(called)}, like this draft."
                ),
            }
        )

    covered.sort(key=lambda found: found[ATTR_ENTITY_ID])
    return covered
