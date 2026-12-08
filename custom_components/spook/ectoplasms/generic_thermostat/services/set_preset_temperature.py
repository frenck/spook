"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.generic_thermostat.const import (
    CONF_PRESETS,
    DOMAIN as GENERIC_THERMOSTAT_DOMAIN,
)
from homeassistant.const import ATTR_TEMPERATURE, CONF_ENTITY_ID
from homeassistant.helpers import config_validation as cv

from ....ui_helpers.options import AbstractSpookHelperOptionsService

if TYPE_CHECKING:
    from collections.abc import Mapping

ATTR_PRESET = "preset"


class SpookService(AbstractSpookHelperOptionsService):
    """Generic thermostat service to change the temperature of one preset.

    What the second page of the options dialog of a generic thermostat
    changes, from an automation: the temperature of a preset like away or
    eco. The dialog keeps one setting per preset, so the preset picks which
    setting the temperature changes. Null removes the preset from the
    thermostat, the way leaving it empty in the dialog does.
    """

    domain = GENERIC_THERMOSTAT_DOMAIN
    service = "set_preset_temperature"
    schema = {
        vol.Required(CONF_ENTITY_ID): cv.entity_ids,
        vol.Required(ATTR_PRESET): vol.In(list(CONF_PRESETS)),
        vol.Required(ATTR_TEMPERATURE): vol.Any(None, vol.Coerce(float)),
    }

    def _settings(self, data: Mapping[str, Any]) -> dict[str, Any]:
        """Return the setting of the preset, with its new temperature."""
        return {CONF_PRESETS[data[ATTR_PRESET]]: data[ATTR_TEMPERATURE]}
