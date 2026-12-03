"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.logger.const import DOMAIN

# The integration page sets the level through a websocket command only.
# These are what that command hands the logger, so the page shows the same
# "debug logging enabled" as when it was set there.
from homeassistant.components.logger.helpers import (
    DATA_LOGGER,
    LoggerSetting,
    LogPersistance,
    LogSettingsType,
)
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.loader import IntegrationNotFound, async_get_integration

from ....const import DOMAIN as SPOOK_DOMAIN
from ....services import AbstractSpookAdminService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall

CONF_INTEGRATION = "integration"
CONF_LEVEL = "level"
CONF_PERSISTENCE = "persistence"

# Most chatty first. Not set is what the integration page sends to stop
# debug logging: the integration goes back to the level it would have had.
LEVELS = ["debug", "info", "warning", "error", "critical", "notset"]
PERSISTENCES = [persistence.value for persistence in LogPersistance]


class SpookService(AbstractSpookAdminService):
    """Logger service to set the log level of an integration.

    What "Enable debug logging" on the integration page does, from an
    automation: switch it on when an integration fails, off again later.
    An admin action, like the websocket command behind that button.
    """

    domain = DOMAIN
    service = "set_integration_level"
    schema = {
        vol.Required(CONF_INTEGRATION): vol.All(cv.string, vol.Strip, vol.Lower),
        vol.Optional(CONF_LEVEL, default="debug"): vol.All(
            cv.string, vol.Lower, vol.In(LEVELS)
        ),
        vol.Optional(CONF_PERSISTENCE, default=LogPersistance.ONCE.value): vol.All(
            cv.string, vol.Lower, vol.In(PERSISTENCES)
        ),
    }

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call."""
        integration = call.data[CONF_INTEGRATION]

        # The same check the integration page goes through: a typo would
        # otherwise be stored, and change nothing anybody can see.
        try:
            await async_get_integration(self.hass, integration)
        except IntegrationNotFound as err:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="logger_integration_not_found",
                translation_placeholders={"integration": integration},
            ) from err

        await self.hass.data[DATA_LOGGER].settings.async_update(
            self.hass,
            integration,
            LoggerSetting(
                level=call.data[CONF_LEVEL].upper(),
                persistence=LogPersistance(call.data[CONF_PERSISTENCE]),
                type=LogSettingsType.INTEGRATION,
            ),
        )
