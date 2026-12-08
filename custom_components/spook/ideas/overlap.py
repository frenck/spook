"""Spook - Your homie. The automations of a house that already do what an idea does.

A draft started from an idea can be one the house has already: a leak
alert somebody wrote by hand years ago. Saving the draft next to it sends
every warning twice.

Kept narrow on purpose, since a person reads this as "you have this
already". An automation counts only when one of its own triggers watches an
entity the draft is about, and it calls an action of the same kind as the
draft: of the same domain, or one that says something (a notification,
speech, the person's own notification script, a repair) when the draft
says something too. Templates are not read: what they render to is only
known once they run.

A trigger watches what it names, and what its target holds: an area, a
floor, a label or a device stands for their entities, the way Home
Assistant works them out. An idea can also say what else does its job,
by the words in what a trigger watches: a washing machine that says it is
done by its operation state needs no power sensor read.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.const import (
    ATTR_ENTITY_ID,
    CONF_ACTION,
    CONF_DEVICE_ID,
    CONF_SERVICE,
    CONF_TARGET,
)
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.target import (
    TargetSelection,
    async_extract_referenced_entity_ids,
)
from homeassistant.helpers.template import is_template_string

from ..dry_run.verdicts import says_something
from .notification_scripts import named_as_notifying

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator

    from homeassistant.core import HomeAssistant

# What every action that only says something is, as a kind.
_SAYS_SOMETHING: Final = "says something"

# What a draft of an idea notifies with, before it is filled in.
_NOTIFY: Final = "${notify}"

# What says something to the person too, besides what the dry run counts:
# a repair raised for them to fix, and their own notification script.
_RAISES_A_REPAIR: Final = ("repairs", "create")
_SCRIPT: Final = "script"

# What a target can name. An area, device, floor or label stands for its
# entities.
_TARGET_KEYS: Final = ("area_id", "device_id", "entity_id", "floor_id", "label_id")

# What an event trigger waits for.
_EVENT_TYPE: Final = "event_type"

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


def _in_target(hass: HomeAssistant, target: dict[str, Any]) -> set[str]:
    """Return the entities a target stands for: named, or by area, floor, label or device.

    Worked out by Home Assistant's own helper. Template values are left out:
    what they render to is only known once they run.
    """
    written = {
        key: sorted(_entity_ids(target[key])) for key in _TARGET_KEYS if key in target
    }
    try:
        selected = async_extract_referenced_entity_ids(
            hass, TargetSelection(written), expand_group=False
        )
    except AttributeError, KeyError, TypeError, ValueError:
        return set(written.get(ATTR_ENTITY_ID, []))
    return selected.referenced | selected.indirectly_referenced


def _of_a_device_trigger(hass: HomeAssistant, trigger: dict[str, Any]) -> set[str]:
    """Return the entity a device trigger watches.

    The editor writes the entity's registry ID there, not its entity ID.
    """
    if CONF_DEVICE_ID not in trigger or not isinstance(
        written := trigger.get(ATTR_ENTITY_ID), str
    ):
        return set()
    resolved = er.async_resolve_entity_id(er.async_get(hass), written)
    return {resolved} if resolved else set()


def watched(hass: HomeAssistant, config: dict[str, Any]) -> set[str]:
    """Return the entities the triggers of an automation watch.

    Those named, and those their target stands for.
    """
    found: set[str] = set()
    for trigger in _triggers(config):
        found |= _entity_ids(trigger.get(ATTR_ENTITY_ID))
        found |= _of_a_device_trigger(hass, trigger)
        if isinstance(target := trigger.get(CONF_TARGET), dict):
            found |= _in_target(hass, target)
    return found


def _event_types(config: dict[str, Any]) -> set[str]:
    """Return the types of the events the triggers of an automation wait for."""
    found: set[str] = set()
    for trigger in _triggers(config):
        found |= _entity_ids(trigger.get(_EVENT_TYPE))
    return found


def _says_the_same(watching: set[str], words: tuple[str, ...]) -> list[str]:
    """Return what is watched that an idea says does its job too, by its words.

    Whole words in the entity ID or event type, underscores read as spaces.
    """
    return sorted(
        found
        for found in watching
        if any(
            re.search(rf"\b{re.escape(word)}\b", found.replace("_", " "))
            for word in words
        )
    )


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
        says = (
            says_something(domain, service)
            or (domain, service) == _RAISES_A_REPAIR
            or (domain == _SCRIPT and named_as_notifying(service))
        )
        kinds.add(_SAYS_SOMETHING if says else domain)
    return kinds


def already_covered_by(
    hass: HomeAssistant,
    draft: dict[str, Any],
    about: set[str],
    also_watching: tuple[str, ...] = (),
) -> list[dict[str, Any]]:
    """Return the automations that already do what a draft does, and why.

    `about` is the entities the draft was filled in with, or could be. A
    draft not filled in yet notifies with its placeholder, which counts as
    a notification. `also_watching` is the words of what else does the job
    of the idea, like the operation state of a washing machine.
    """
    component = hass.data.get(DATA_INSTANCES, {}).get(AUTOMATION_DOMAIN)
    if component is None or not (about or also_watching):
        return []

    wanted = kinds_of(_actions(draft.get("actions", draft.get("action"))))
    covered = []
    for automation in list(component.entities):
        config = getattr(automation, "raw_config", None)
        if not isinstance(config, dict):
            continue

        watching = watched(hass, config)
        shared = sorted(
            {
                *(watching & about),
                *_says_the_same(watching | _event_types(config), also_watching),
            }
        )
        if not shared:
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
                    f"It triggers on {', '.join(shared)} and calls "
                    f"{', '.join(called)}, like this draft."
                ),
            }
        )

    covered.sort(key=lambda found: found[ATTR_ENTITY_ID])
    return covered
