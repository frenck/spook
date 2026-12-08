"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.lovelace import DOMAIN
from homeassistant.core import SupportsResponse
from homeassistant.helpers import config_validation as cv

from ....dashboards.lifecycle import async_get_config
from ....services import AbstractSpookAdminService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookAdminService):
    """Lovelace service that hands out the configuration of a dashboard.

    What the raw configuration editor of a dashboard shows, by hand. With
    it, an automation can keep a copy before it changes a dashboard, and
    put it back after.
    """

    domain = DOMAIN
    service = "get_config"
    schema = {vol.Optional("url_path"): vol.Any(None, cv.string)}
    supports_response = SupportsResponse.ONLY

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""
        return await async_get_config(self.hass, call.data.get("url_path"))
