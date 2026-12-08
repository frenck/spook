"""Spook - Your homie. What a step can touch through an area, floor or label.

An automation with a moisture trigger on the kitchen does not touch the
kitchen lamp. Home Assistant hands that trigger only the moisture sensors
in the kitchen, and `light.turn_on` on the kitchen only its lights. What
each one takes is in what it says about itself: the entity filter of its
target, a domain and maybe a device class. A generic `homeassistant.turn_on`
says nothing there, yet hands each entity to the action of the same name
in its own domain: it only touches the domains that have one.

Only an area, floor or label that every step naming it holds to such a
filter is held to one. Named anywhere else, by a template, an action that
takes any entity, or a step Spook does not know, it reaches everything in
it, the way it did before.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from homeassistant.components.homeassistant import DOMAIN as HOMEASSISTANT_DOMAIN
from homeassistant.const import SERVICE_TOGGLE, SERVICE_TURN_OFF, SERVICE_TURN_ON
from homeassistant.core import callback, split_entity_id
from homeassistant.helpers import (
    condition as condition_helper,
    trigger as trigger_helper,
)
from homeassistant.helpers.entity import get_device_class_or_undefined

from ..references.action_extraction import (
    ActionDescriptionsUnavailableError,
    async_get_entity_action_domains,
)
from ..references.extraction import EXCLUDED_KEYS, VALUE_KEYS, collect_ids

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# What a step can touch: each a domain, and the device class it must have,
# or None for any of that domain.
type Touches = frozenset[tuple[str, str | None]]

# The keys a step names an area, floor, label or device in, and their kind.
_WAY_KEYS = {
    "area_id": "area",
    "floor_id": "floor",
    "label_id": "label",
    "device_id": "device",
}

# The generic actions of Home Assistant that pass each entity on to the
# action of the same name in its own domain, see `generic_action_domains`.
_GENERIC_ACTIONS = (SERVICE_TURN_ON, SERVICE_TURN_OFF, SERVICE_TOGGLE)


def _description_touches(description: Any) -> Touches | None:
    """Return what a trigger or condition description holds its target to.

    None when that is anything: no target, or an entity filter without a
    domain.
    """
    if not isinstance(description, Mapping):
        return None
    target = description.get("target")
    if not isinstance(target, Mapping) or not (entity := target.get("entity")):
        return None

    touches: set[tuple[str, str | None]] = set()
    for entity_filter in entity if isinstance(entity, list) else [entity]:
        if not isinstance(entity_filter, Mapping) or "domain" not in entity_filter:
            return None
        domains = entity_filter["domain"]
        device_classes = entity_filter.get("device_class") or [None]
        for domain in domains if isinstance(domains, list) else [domains]:
            touches.update(
                (domain, device_class)
                for device_class in (
                    device_classes
                    if isinstance(device_classes, list)
                    else [device_classes]
                )
            )
    return frozenset(touches)


@dataclass(frozen=True, slots=True)
class StepTouches:
    """What each action, trigger and condition can touch, by its name."""

    actions: Mapping[str, Touches]
    triggers: Mapping[str, Touches]
    conditions: Mapping[str, Touches]

    def of(self, step: Mapping[str, Any]) -> Touches | None:
        """Return what one step can touch, None for anything or not a step."""
        action = step.get("action", step.get("service"))
        if isinstance(action, str):
            return self.actions.get(action.lower())
        trigger = step.get("trigger", step.get("platform"))
        if isinstance(trigger, str):
            return self.triggers.get(trigger)
        condition = step.get("condition")
        if isinstance(condition, str):
            return self.conditions.get(condition)
        return None


NOTHING_KNOWN = StepTouches({}, {}, {})


async def async_get_step_touches(hass: HomeAssistant) -> StepTouches:
    """Return what each action, trigger and condition can touch.

    Read from what each says about itself. An action only when it acts on
    entities of its own kind, see `async_get_entity_action_domains`: Home
    Assistant drops the rest. Home Assistant holds a trigger and a
    condition to the domain and device class it says, see
    `filter_by_domain_specs`.
    """
    try:
        action_domains = await async_get_entity_action_domains(hass)
    except ActionDescriptionsUnavailableError:
        action_domains = {}
    triggers = await trigger_helper.async_get_all_descriptions(hass)
    conditions = await condition_helper.async_get_all_descriptions(hass)

    def known(descriptions: Mapping[str, Any]) -> dict[str, Touches]:
        return {
            name: touches
            for name, description in descriptions.items()
            if (touches := _description_touches(description)) is not None
        }

    actions = {
        action: frozenset((domain, None) for domain in domains)
        for action, domains in action_domains.items()
    }
    actions.update(generic_action_domains(hass))

    return StepTouches(
        actions=actions,
        triggers=known(triggers),
        conditions=known(conditions),
    )


@callback
def generic_action_domains(hass: HomeAssistant) -> dict[str, Touches]:
    """Return what `homeassistant.turn_on`, `turn_off` and `toggle` can touch.

    Home Assistant groups what they are given by domain, and calls the
    action of the same name of each domain that has one. An entity of a
    domain without one is passed over, so is one of its own domain: that
    would call itself. That changes as integrations set up: whoever keeps
    what a place touches reads it again when this changed.
    """
    # Only read, never changed: no copy of every action of the house.
    services = hass.services.async_services_internal()
    return {
        f"{HOMEASSISTANT_DOMAIN}.{service}": frozenset(
            (domain, None)
            for domain, actions in services.items()
            if service in actions and domain != HOMEASSISTANT_DOMAIN
        )
        for service in _GENERIC_ACTIONS
    }


def _walk(
    config: Any,
    step_touches: StepTouches,
    here: Touches | None,
    found: dict[tuple[str, str], Touches | None],
    *,
    in_values: bool = False,
) -> None:
    """Collect what each area, floor and label is named for, see `touched_through`."""
    if isinstance(config, list):
        for item in config:
            _walk(item, step_touches, here, found, in_values=in_values)
        return
    if not isinstance(config, dict):
        return

    # Below a key that holds values, nothing is a step: it is the payload of
    # the step above.
    if not in_values and _is_step(config):
        here = step_touches.of(config)

    for key, kind in _WAY_KEYS.items():
        if key not in config:
            continue
        for value in collect_ids(config[key]):
            way = (kind, value)
            known = found.get(way, frozenset())
            found[way] = None if here is None or known is None else known | here

    for key, value in config.items():
        if key in EXCLUDED_KEYS:
            continue
        _walk(
            value, step_touches, here, found, in_values=in_values or key in VALUE_KEYS
        )


def _is_step(config: Mapping[str, Any]) -> bool:
    """Return whether a part of a configuration is an action, trigger or condition."""
    return any(
        isinstance(config.get(key), str)
        for key in ("action", "service", "trigger", "platform", "condition")
    )


def touched_through(
    config: Any, step_touches: StepTouches
) -> dict[tuple[str, str], Touches]:
    """Return the areas, floors, labels and devices only named for steps that hold to a filter.

    By kind and the value as written, with what those steps can touch
    there. One named anywhere else is left out: it reaches everything in
    it.
    """
    found: dict[tuple[str, str], Touches | None] = {}
    _walk(config, step_touches, None, found)
    return {way: touches for way, touches in found.items() if touches is not None}


@callback
def async_touches(hass: HomeAssistant, touches: Touches, entity_id: str) -> bool:
    """Return whether a step that holds to `touches` can touch an entity."""
    domain = split_entity_id(entity_id)[0]
    if (domain, None) in touches:
        return True
    return (domain, get_device_class_or_undefined(hass, entity_id)) in touches
