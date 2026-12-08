"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.weather import DOMAIN, VALID_UNITS
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.helpers import config_validation as cv

from ....controls.entity_settings import (
    AbstractSpookEntitySettingService,
    Changes,
    weather_unit_not_valid,
    weather_units_nothing_to_set,
)

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.helpers import entity_registry as er


class SpookService(AbstractSpookEntitySettingService):
    """Weather service to set the units a weather entity is shown in.

    The same five units as in the entity settings dialog, for many weather
    entities at once. Home Assistant converts to any of them from whatever
    the integration reports, so only the unit itself is checked.
    """

    domain = DOMAIN
    service = "set_units"
    schema = {
        vol.Required(ATTR_ENTITY_ID): cv.entity_ids,
        **{
            vol.Optional(option): vol.Any(None, vol.In(sorted(units)))
            for option, units in VALID_UNITS.items()
        },
    }

    def changes_for(
        self,
        entry: er.RegistryEntry,
        data: Mapping[str, Any],
    ) -> Changes:
        """Return the units given, the ones left out stay as they are.

        Checked here, not only in the schema, so everything that plans with
        this action, like Spook's tool for assistants, refuses the same.
        Home Assistant would store a unit it does not know, and ignore it.
        """
        if not (changes := {key: data[key] for key in VALID_UNITS if key in data}):
            raise weather_units_nothing_to_set()

        for option, unit in changes.items():
            if unit is not None and unit not in VALID_UNITS[option]:
                raise weather_unit_not_valid(
                    entity_id=entry.entity_id,
                    option=option,
                    unit=str(unit),
                    units=", ".join(sorted(VALID_UNITS[option], key=str.casefold)),
                )

        return changes
