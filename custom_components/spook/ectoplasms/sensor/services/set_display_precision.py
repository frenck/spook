"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.sensor import DOMAIN
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.helpers import config_validation as cv

from ....controls.entity_settings import AbstractSpookEntitySettingService, Changes

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.helpers import entity_registry as er

CONF_DISPLAY_PRECISION = "display_precision"

# The frontend hands this to Intl.NumberFormat as maximumFractionDigits, which
# ECMA-402 caps at 100 and which throws outside that range. A sensor that
# cannot be rendered is a worse outcome than a rejected action call.
MAX_DISPLAY_PRECISION = 100


class SpookService(AbstractSpookEntitySettingService):
    """Sensor service to set how many decimals a sensor shows.

    Home Assistant offers this per entity in the UI only. This is the same
    setting, so it can be applied to a pile of sensors at once.
    """

    domain = DOMAIN
    service = "set_display_precision"
    schema = {
        vol.Required(ATTR_ENTITY_ID): cv.entity_ids,
        vol.Required(CONF_DISPLAY_PRECISION): vol.All(
            vol.Coerce(int), vol.Range(min=0, max=MAX_DISPLAY_PRECISION)
        ),
    }

    def changes_for(
        self,
        entry: er.RegistryEntry,  # noqa: ARG002  # pylint: disable=unused-argument
        data: Mapping[str, Any],
    ) -> Changes:
        """Return the precision, which every sensor with a registry entry takes."""
        return {CONF_DISPLAY_PRECISION: data[CONF_DISPLAY_PRECISION]}
