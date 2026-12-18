"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.climate import ClimateServiceArgument, HVACMode
from homeassistant.core import callback
from homeassistant.helpers import config_validation as cv

from ....controls.holding import CONF_DURATION
from ....controls.timed_states import a_stretch_of_time
from ..holding import AbstractClimateHoldService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall


class SpookService(AbstractClimateHoldService):
    """Climate service that puts thermostats in a mode for a while.

    Heat for eight hours, and then back in the mode each had.
    """

    service = "set_hvac_mode_for"
    schema = cv.make_entity_service_schema(
        {
            vol.Required(ClimateServiceArgument.HVAC_MODE): vol.Coerce(HVACMode),
            vol.Required(CONF_DURATION): a_stretch_of_time,
        }
    )

    @callback
    def _async_state_asked(self, call: ServiceCall) -> str:
        """Return the mode the call asks for."""
        return HVACMode(call.data[ClimateServiceArgument.HVAC_MODE]).value
