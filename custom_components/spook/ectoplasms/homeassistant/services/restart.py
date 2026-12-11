"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import RESTART_EXIT_CODE
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN as SPOOK_DOMAIN, LOGGER
from ....services import AbstractSpookAdminService, ReplaceExistingService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall


class SpookService(AbstractSpookAdminService, ReplaceExistingService):
    """Home Assistant service to restart Home Assistant.

    It overrides the built-in restart service to add a force option.
    """

    domain = DOMAIN
    service = "restart"
    schema = {
        vol.Optional("safe_mode", default=False): cv.boolean,
        vol.Optional("force", default=False): cv.boolean,
    }

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call."""
        # A forced restart stops Home Assistant right away, without anything
        # that would start it in safe mode. Refused, instead of a restart
        # that quietly leaves out what was asked for.
        if call.data["force"] and call.data["safe_mode"]:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="restart_force_safe_mode",
            )

        if call.data["force"]:
            LOGGER.warning("!! Forcing an Home Assistant restart !!")
            self.hass.data["homeassistant_stop"] = asyncio.create_task(
                self.hass.async_stop(RESTART_EXIT_CODE),
            )
            return

        if not self.overriden_service:
            raise HomeAssistantError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="restart_failed",
            )

        # Waited on, the way calling Home Assistant's own restart is. It
        # checks the configuration first and refuses when that is broken, and
        # without waiting that refusal went nowhere: the automation carried
        # on as if Home Assistant was on its way back up.
        if (
            running := self.hass.async_run_hass_job(self.overriden_service.job, call)
        ) is not None:
            await running
