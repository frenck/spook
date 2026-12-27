"""Spook - Your homie. What an automation or script acts on, as written.

Read from its configuration, without running anything: the actions its steps
call, the entities those reach, and the scripts they run.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.script import DOMAIN as SCRIPT_DOMAIN
from homeassistant.const import (
    ATTR_AREA_ID,
    ATTR_DEVICE_ID,
    ATTR_ENTITY_ID,
    ATTR_FLOOR_ID,
    ATTR_LABEL_ID,
    CONF_ACTION,
    CONF_DOMAIN,
    CONF_ENABLED,
    CONF_EXCLUDE,
    CONF_SERVICE,
    CONF_SERVICE_DATA,
    CONF_TARGET,
    CONF_TYPE,
    ENTITY_MATCH_ALL,
)
from homeassistant.core import DOMAIN as HOMEASSISTANT_DOMAIN
from homeassistant.helpers import config_validation as cv, entity_registry as er
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.target import (
    TargetSelection,
    async_extract_excluded_entity_ids,
    async_extract_referenced_entity_ids,
)

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.core import HomeAssistant

_TARGET_KEYS: Final = (
    CONF_EXCLUDE,
    ATTR_ENTITY_ID,
    ATTR_DEVICE_ID,
    ATTR_AREA_ID,
    ATTR_FLOOR_ID,
    ATTR_LABEL_ID,
)


def entities_targeted(
    hass: HomeAssistant, target: dict[str, Any], action: str | None = None
) -> set[str]:
    """Return the entities a target reaches, the way an action call reads it.

    Through Home Assistant's own helper: an area reaches the entities in it
    and on its devices, and so on, as the registries are now. An action of
    an entity domain, like `switch.turn_on`, only reaches the entities of
    that domain. Other actions, like `homeassistant.turn_on` or those of an
    integration, are taken to reach whatever they target.
    """
    domain = None if action is None else action.partition(".")[0]
    entity_domain = domain in hass.data.get(DATA_INSTANCES, {})

    # All of them: Home Assistant reads this itself, before its target
    # helper, as every entity of the action's domain.
    # What an exclusion takes out, Home Assistant resolves with rules of its
    # own: hidden entities in an excluded area go too.
    if ENTITY_MATCH_ALL in as_list(target.get(ATTR_ENTITY_ID)):
        try:
            excluded = async_extract_excluded_entity_ids(
                hass,
                TargetSelection(
                    {key: target[key] for key in _TARGET_KEYS if key in target}
                ),
            )
        except TypeError, ValueError:
            excluded = set()
        return (
            set(hass.states.async_entity_ids(domain if entity_domain else None))
            - excluded
        )

    entity_ids = _targeted(hass, target)
    if entity_domain:
        return {
            entity_id for entity_id in entity_ids if entity_id.startswith(f"{domain}.")
        }
    return entity_ids


def _targeted(hass: HomeAssistant, target: dict[str, Any]) -> set[str]:
    """Return every entity a target reaches, of any domain."""
    selection = TargetSelection(
        {key: target[key] for key in _TARGET_KEYS if key in target}
    )
    if not selection.has_any_target:
        return set()
    try:
        selected = async_extract_referenced_entity_ids(hass, selection)
    except TypeError, ValueError:
        return set()
    return selected.referenced | selected.indirectly_referenced


def as_list(value: Any) -> list[Any]:
    """Return a value from a configuration as a list."""
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


# What the device actions of Home Assistant call on their entity, by domain
# and type, as their own device_action modules call them. A type that turns
# its entity on, off or over calls the action of that name in any domain.
# Any other device action is not named: guessed, it would be an action that
# does not exist, or one that does not act on an entity at all, like a
# notification to a phone.
_DEVICE_ACTIONS: Final[dict[tuple[str, str], str]] = {
    ("light", "brightness_decrease"): "turn_on",
    ("light", "brightness_increase"): "turn_on",
    ("light", "flash"): "turn_on",
    ("cover", "open"): "open_cover",
    ("cover", "close"): "close_cover",
    ("cover", "stop"): "stop_cover",
    ("cover", "open_tilt"): "open_cover_tilt",
    ("cover", "close_tilt"): "close_cover_tilt",
    ("cover", "set_position"): "set_cover_position",
    ("cover", "set_tilt_position"): "set_cover_tilt_position",
    ("lock", "lock"): "lock",
    ("lock", "unlock"): "unlock",
    ("lock", "open"): "open",
}
_TOGGLE_TYPES: Final = frozenset({"turn_on", "turn_off", "toggle"})

# What a call of a script by its own action name does not run.
_NOT_A_RUN: Final = frozenset({"turn_off", "reload"})


def step_kind(step: dict[str, Any]) -> str | None:
    """Return what kind of step a step is, the way Home Assistant tells."""
    try:
        return cv.determine_script_action(step)
    except ValueError:
        return None


def call_of(
    hass: HomeAssistant, step: dict[str, Any]
) -> tuple[str, dict[str, Any]] | None:
    """Return the action a step calls and its target, as written.

    An action call, or a device action, the kind the automation editor
    writes: it names its entity by the ID of its registry entry, and calls
    the action of its domain all the same. Not an action named by a
    template: what that calls is only known once it runs.
    """
    kind = step_kind(step)
    if kind == cv.SCRIPT_ACTION_CALL_SERVICE:
        action = step.get(CONF_ACTION, step.get(CONF_SERVICE))
        if not isinstance(action, str):
            return None
        target: dict[str, Any] = {}
        for part in (step.get(CONF_SERVICE_DATA), step.get(CONF_TARGET)):
            if isinstance(part, dict):
                target.update(part)
        if ATTR_ENTITY_ID in step:
            target[ATTR_ENTITY_ID] = step[ATTR_ENTITY_ID]
        return action, target

    if kind != cv.SCRIPT_ACTION_DEVICE_AUTOMATION:
        return None
    return _device_call(hass, step)


def _device_call(
    hass: HomeAssistant, step: dict[str, Any]
) -> tuple[str, dict[str, Any]] | None:
    """Return the action a device action calls on its entity, if it is known."""
    domain, action_type = step.get(CONF_DOMAIN), step.get(CONF_TYPE)
    if not isinstance(domain, str) or not isinstance(action_type, str):
        return None
    if action_type in _TOGGLE_TYPES:
        called = action_type
    elif (called := _DEVICE_ACTIONS.get((domain, action_type))) is None:
        return None

    # The actions above call their action on the one entity named.
    if not isinstance(entity := step.get(ATTR_ENTITY_ID), str):
        return None
    target = {
        ATTR_ENTITY_ID: er.async_resolve_entity_id(er.async_get(hass), entity) or entity
    }
    return f"{domain}.{called}", target


def _nested(step: dict[str, Any], kind: str | None) -> Iterator[Any]:
    """Yield the sequences a step runs, as Home Assistant's script schema has them.

    Only those: variables, event data and the data of an action are values,
    whatever they look like.
    """
    if kind == cv.SCRIPT_ACTION_CHOOSE:
        for option in as_list(step.get("choose")):
            if isinstance(option, dict):
                yield option.get("sequence")
        yield step.get("default")
    elif kind == cv.SCRIPT_ACTION_IF:
        yield step.get("then")
        yield step.get("else")
    elif kind == cv.SCRIPT_ACTION_PARALLEL:
        # Each branch is a step of its own, which can be disabled, or a list
        # of steps as written.
        yield as_list(step.get("parallel"))
    elif kind == cv.SCRIPT_ACTION_REPEAT and isinstance(step.get("repeat"), dict):
        yield step["repeat"].get("sequence")
    elif kind == cv.SCRIPT_ACTION_SEQUENCE:
        yield step.get("sequence")


def _calls(hass: HomeAssistant, sequence: Any) -> Iterator[tuple[str, dict[str, Any]]]:
    """Yield the actions a sequence calls, with their targets, as written.

    Every step, also the ones nested in a choose, an if, a repeat or a
    parallel. Not a disabled step. Conditions are left alone: a condition
    reads an entity, it does not act on it.
    """
    stack = [sequence]
    while stack:
        for step in as_list(stack.pop()):
            if not isinstance(step, dict) or step.get(CONF_ENABLED) is False:
                continue
            if (called := call_of(hass, step)) is not None:
                yield called
            stack.extend(_nested(step, step_kind(step)))


def _scripts_called(
    hass: HomeAssistant, action: str, target: dict[str, Any]
) -> set[str]:
    """Return the scripts an action call runs, by entity ID.

    `script.turn_on` reaches its scripts the way any action reaches its
    target: by entity, and through areas, devices, floors and labels. So
    does `homeassistant.turn_on`, which starts the scripts it targets.
    """
    domain, _, name = action.partition(".")
    if domain == HOMEASSISTANT_DOMAIN and name in ("turn_on", "toggle"):
        # Home Assistant calls script.turn_on for the scripts among them.
        return {
            entity_id
            for entity_id in entities_targeted(hass, target, action)
            if entity_id.startswith(f"{SCRIPT_DOMAIN}.")
        }
    if domain != SCRIPT_DOMAIN or name in _NOT_A_RUN:
        return set()
    if name in ("turn_on", "toggle"):
        return {
            entity_id
            for entity_id in entities_targeted(hass, target, action)
            if entity_id.startswith(f"{SCRIPT_DOMAIN}.")
        }
    return {f"{SCRIPT_DOMAIN}.{name}"}


def _sequence_reaches(
    hass: HomeAssistant, entity_id: str, sequence: Any
) -> tuple[bool, set[str]]:
    """Return whether a sequence acts on the entity, and the scripts it runs."""
    acts, runs = False, set()
    for action, target in _calls(hass, sequence):
        acts = acts or entity_id in entities_targeted(hass, target, action)
        runs |= _scripts_called(hass, action, target)
    return acts, runs


def automations_acting_on(
    hass: HomeAssistant, entity_id: str
) -> list[tuple[Any, str | None]]:
    """Return the automations whose actions reach the entity, and through what.

    Read from the actions they call, as written: entities, devices, areas,
    floors and labels, resolved the way an action call resolves them, its
    exclusions too. A script that acts on it, itself or through the scripts
    it calls, counts for every automation that calls it. Templates are not
    read: what they render to is only known once they run.
    """
    instances = hass.data.get(DATA_INSTANCES, {})

    scripts: dict[str, tuple[bool, set[str]]] = {}
    if (script_component := instances.get(SCRIPT_DOMAIN)) is not None:
        scripts = {
            script.entity_id: _sequence_reaches(hass, entity_id, loaded.sequence)
            for script in list(script_component.entities)
            if (loaded := getattr(script, "script", None)) is not None
        }

    # A script calling a script calling a script: followed until nothing new
    # turns up. Each round adds at least one, so a loop of scripts ends too.
    acting_scripts = {script for script, (acts, _runs) in scripts.items() if acts}
    while added := {
        script
        for script, (_acts, runs) in scripts.items()
        if script not in acting_scripts and runs & acting_scripts
    }:
        acting_scripts |= added

    acting: list[tuple[Any, str | None]] = []
    if (automations := instances.get(AUTOMATION_DOMAIN)) is None:
        return acting

    for automation in list(automations.entities):
        if (action_script := getattr(automation, "action_script", None)) is None:
            continue
        acts, runs = _sequence_reaches(hass, entity_id, action_script.sequence)
        if acts:
            acting.append((automation, None))
        elif via := sorted(runs & acting_scripts):
            acting.append((automation, via[0]))

    acting.sort(key=lambda found: (found[0].name or found[0].entity_id).casefold())
    return acting
