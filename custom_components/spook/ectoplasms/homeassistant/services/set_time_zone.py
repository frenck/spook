"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.core import SupportsResponse
from homeassistant.core_config import ConfigSource
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN as SPOOK_DOMAIN
from ....services import AbstractSpookAdminService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookAdminService):
    """Home Assistant service to change the time zone of Home Assistant.

    Home Assistant's own set_location moves the home, but leaves the time
    zone where it was. Somebody in a camper or on a boat crosses into another
    one, and has to go to the settings by hand. An admin action: it changes
    the clock everything in the house runs on.
    """

    domain = DOMAIN
    service = "set_time_zone"
    # Not checked with `cv.time_zone` here: looking a time zone up reads it
    # from disk, which must not happen in the event loop. Home Assistant's
    # own settings screen skips it for the same reason, and leaves the check
    # to updating the configuration, which does it in the executor.
    schema = {vol.Required("time_zone"): cv.string}
    supports_response = SupportsResponse.OPTIONAL

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""
        time_zone: str = call.data["time_zone"]
        previous_time_zone = self.hass.config.time_zone

        # The settings live in configuration.yaml then. Home Assistant's own
        # settings screen does not touch them either, and updating them from
        # here would quietly mark them as stored instead.
        if self.hass.config.config_source == ConfigSource.YAML:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="time_zone_in_yaml",
                translation_placeholders={"time_zone": time_zone},
            )

        # Nothing to store and nothing to tell everything listening. An
        # automation following a GPS position can ask for the same zone often.
        if time_zone != previous_time_zone:
            try:
                await self.hass.config.async_update(time_zone=time_zone)
            except ValueError as err:
                # Raised for an unknown time zone, before anything changed.
                raise ServiceValidationError(
                    translation_domain=SPOOK_DOMAIN,
                    translation_key="time_zone_unknown",
                    translation_placeholders={"time_zone": time_zone},
                ) from err

        if not call.return_response:
            return None

        return {"time_zone": time_zone, "previous_time_zone": previous_time_zone}
