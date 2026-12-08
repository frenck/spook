"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.lovelace import DOMAIN
from homeassistant.core import SupportsResponse
from homeassistant.helpers import config_validation as cv

from ....dashboards.lifecycle import SETTINGS, async_create_dashboard
from ....services import AbstractSpookAdminService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookAdminService):
    """Lovelace service that makes a new dashboard.

    What adding a dashboard under Settings > Dashboards does, by hand. With
    a configuration to save into it right away, or without one, for the one
    Home Assistant makes up as it opens. One there already is no change,
    so asked again, nothing changes.
    """

    domain = DOMAIN
    service = "create_dashboard"
    schema = {
        vol.Required("url_path"): cv.string,
        vol.Required("title"): cv.string,
        vol.Optional("icon"): vol.Any(None, cv.string),
        vol.Optional("show_in_sidebar", default=True): cv.boolean,
        vol.Optional("require_admin", default=False): cv.boolean,
        vol.Optional("config"): vol.Any(None, dict),
    }
    supports_response = SupportsResponse.OPTIONAL

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""
        return await async_create_dashboard(
            self.hass,
            {
                "url_path": call.data["url_path"],
                **{field: call.data[field] for field in SETTINGS if field in call.data},
            },
            call.data.get("config"),
        )
