"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.components.weather import VALID_UNITS as WEATHER_UNITS
from homeassistant.const import ATTR_ENTITY_ID, CONF_UNIT_OF_MEASUREMENT
from homeassistant.core import split_entity_id, valid_entity_id
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....base.errors import entity_not_found
from ....controls.entity_settings import CONF_DEFAULT_CODE
from ....llm_tools.base import DEFAULT_LIMIT, AbstractSpookTool, ToolGroup, error
from ...alarm_control_panel.services import (
    set_default_code as alarm_control_panel_default_code,
)
from ...lock.services import set_default_code as lock_default_code
from ...number.services import set_unit_of_measurement as number_unit
from ...sensor.services import set_unit_of_measurement as sensor_unit
from ...weather.services import set_units as weather_units
from ..services import set_entity_device_class

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....controls.entity_settings import AbstractSpookEntitySettingService, Plan

_MAX_ENTITIES: Final = DEFAULT_LIMIT
_DEVICE_CLASS: Final = "device_class"

# Each action behind this tool, and the settings it takes. The tool checks
# and writes with them, so it refuses exactly what the actions refuse.
_ACTIONS: Final[
    tuple[tuple[type[AbstractSpookEntitySettingService], tuple[str, ...]], ...]
] = (
    (sensor_unit.SpookService, (CONF_UNIT_OF_MEASUREMENT,)),
    (number_unit.SpookService, (CONF_UNIT_OF_MEASUREMENT,)),
    (weather_units.SpookService, tuple(WEATHER_UNITS)),
    (lock_default_code.SpookService, (CONF_DEFAULT_CODE,)),
    (alarm_control_panel_default_code.SpookService, (CONF_DEFAULT_CODE,)),
    (set_entity_device_class.SpookService, (_DEVICE_CLASS,)),
)
_SETTINGS: Final = tuple(
    dict.fromkeys(setting for _, settings in _ACTIONS for setting in settings)
)

_NULL_CLEARS: Final = "null goes back to the unit Home Assistant picks"


class _RefusedError(Exception):
    """Nothing may change, and this says why."""


def _nothing_changed(err: Exception) -> str:
    """Return why, once, with what that meant.

    Home Assistant hands a translated message over without its last full
    stop, so one is put back before the sentence that follows.
    """
    return f"{str(err).rstrip('.')}. Nothing was changed."


def _ids_for(
    action: AbstractSpookEntitySettingService, entity_ids: list[str]
) -> list[str]:
    """Return the entities of the domains this action is for."""
    domains = action.entity_domains or frozenset({action.domain})
    return [
        entity_id
        for entity_id in entity_ids
        if split_entity_id(entity_id)[0] in domains
    ]


def _refuse_malformed(entity_ids: list[str]) -> None:
    """Raise for something that is not an entity ID at all.

    No entity can have it, so it is refused like an unknown one.
    """
    if malformed := next(
        (entity_id for entity_id in entity_ids if not valid_entity_id(entity_id)),
        None,
    ):
        msg = _nothing_changed(entity_not_found(malformed))
        raise _RefusedError(msg)


def _refuse_leftovers(
    entity_ids: list[str], given: set[str], taken: dict[str, set[str]]
) -> None:
    """Raise for an entity no setting was for, or a setting no entity takes.

    Skipping either would report success for something that did not happen.
    """
    if untaken := [entity_id for entity_id in entity_ids if entity_id not in taken]:
        msg = (
            f"Not one of the settings given ({', '.join(sorted(given))}) is for "
            f"{', '.join(untaken)}. Nothing was changed."
        )
        raise _RefusedError(msg)
    if unused := given - set().union(*taken.values()):
        msg = (
            f"None of these entities has {', '.join(sorted(unused))}. "
            "Nothing was changed."
        )
        raise _RefusedError(msg)


def _plan(
    hass: HomeAssistant, entity_ids: list[str], args: dict[str, Any]
) -> list[tuple[AbstractSpookEntitySettingService, Plan]]:
    """Return what each action changes, or raise why nothing may change at all."""
    _refuse_malformed(entity_ids)

    given = {setting for setting in _SETTINGS if setting in args}
    taken: dict[str, set[str]] = {}
    plans = []

    for action_class, settings in _ACTIONS:
        action = action_class(hass)
        asked = [setting for setting in settings if setting in given]
        if not asked or not (ids := _ids_for(action, entity_ids)):
            continue

        for entity_id in ids:
            taken.setdefault(entity_id, set()).update(asked)

        # Checked like the action checks it: every entity before any change.
        try:
            plan = action.async_plan(ids, {setting: args[setting] for setting in asked})
        except HomeAssistantError as err:
            msg = _nothing_changed(err)
            raise _RefusedError(msg) from err
        plans.append((action, plan))

    _refuse_leftovers(entity_ids, given, taken)
    return plans


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Change settings of the entity settings dialog, on many entities at once."""

    domain = DOMAIN
    name = "spook__update_entity_settings"
    group = ToolGroup.ORGANIZING
    icon = "mdi:tune-variant"
    title = "Update entity settings"
    description = (
        "Change settings of the entity settings dialog for many entities at "
        "once: the unit a sensor or number is shown in, the units of a weather "
        "entity, the default code of a lock or alarm control panel, or what a "
        "binary sensor, cover or switch is shown as (its device class, like "
        "outlet for a switch, garage for a cover, garage_door for a binary "
        "sensor). Use it when someone wants a sensor in "
        "another unit, like °F instead of °C or kWh instead of Wh, a switch "
        "shown as an outlet, a cover as a garage door, or a default code for "
        "a lock or alarm. Each entity gets the settings its domain "
        "has. Home Assistant only converts a sensor or number to units of its "
        "device class; anything else is refused. Null takes a setting away. "
        "All or nothing: one entity that cannot take it and nothing changes. "
        "A default code is a secret: it is never read back or repeated, so "
        "ask the person for it and do not echo it."
    )
    # Setting the same again changes nothing. A default code written over is
    # gone, but it is a setting, not a thing removed.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_ids",
                description=f"The entities to change (at most {_MAX_ENTITIES}).",
            ): probatio.All([str], probatio.Length(min=1, max=_MAX_ENTITIES)),
            probatio.Optional(
                CONF_UNIT_OF_MEASUREMENT,
                description=(
                    f"For sensors and numbers: the unit to show, like kW; {_NULL_CLEARS}."
                ),
            ): probatio.Any(None, str),
            **{
                probatio.Optional(
                    setting,
                    description=(
                        f"For weather entities: one of {', '.join(sorted(units))}; "
                        f"{_NULL_CLEARS}."
                    ),
                ): probatio.Any(None, str)
                for setting, units in WEATHER_UNITS.items()
            },
            probatio.Optional(
                CONF_DEFAULT_CODE,
                description=(
                    "For locks and alarm control panels: the code used when an "
                    "action gives none. Empty or null takes it away."
                ),
            ): probatio.Any(None, str),
            probatio.Optional(
                _DEVICE_CLASS,
                description=(
                    "For binary sensors, covers and switches: what to show them "
                    "as, like outlet or window; null goes back to the "
                    "integration's own."
                ),
            ): probatio.Any(None, str),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Check every entity against every setting, then change them all."""
        if not any(setting in args for setting in _SETTINGS):
            return error(
                f"Nothing to change: give at least one of {', '.join(_SETTINGS)}."
            )

        # Planned and written with nothing awaited in between: what is
        # checked is what is written over.
        entity_ids = list(dict.fromkeys(args["entity_ids"]))
        try:
            plans = _plan(hass, entity_ids, args)
        except _RefusedError as err:
            return error(str(err))

        changed: dict[str, list[str]] = {}
        for action, plan in plans:
            action.async_apply(plan)
            for entry, changes in plan:
                changed.setdefault(entry.entity_id, []).extend(changes)

        # The setting by name only. A default code is never sent back.
        data: JsonObjectType = {
            "changed": [
                {ATTR_ENTITY_ID: entity_id, "settings": sorted(settings)}
                for entity_id, settings in changed.items()
            ]
        }
        return ToolResult(data=data)
