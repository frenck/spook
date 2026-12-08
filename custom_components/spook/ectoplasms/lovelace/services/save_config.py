"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.lovelace import DOMAIN
from homeassistant.core import SupportsResponse
from homeassistant.helpers import config_validation as cv

from ....dashboards.lifecycle import async_save_config
from ....services import AbstractSpookAdminService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookAdminService):
    """Lovelace service that replaces the configuration of a dashboard.

    What saving the raw configuration editor of a dashboard does, by hand.
    It hands back the configuration it replaced, so an automation can put
    that back later, also when that was none at all: a seasonal dashboard for December, and the usual one
    again in January.
    """

    domain = DOMAIN
    service = "save_config"
    schema = {
        vol.Optional("url_path"): vol.Any(None, cv.string),
        # Null takes it away again: the dashboard Home Assistant makes up.
        vol.Required("config"): vol.Any(None, dict),
    }
    supports_response = SupportsResponse.OPTIONAL

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""
        return await async_save_config(
            self.hass, call.data.get("url_path"), call.data["config"]
        )
