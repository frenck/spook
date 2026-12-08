"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.lovelace import DOMAIN
from homeassistant.helpers import config_validation as cv

from ....dashboards.resource_changes import async_remove_resources
from ....services import AbstractSpookAdminService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall


class SpookService(AbstractSpookAdminService):
    """Lovelace service that removes dashboard resources.

    What deleting one on the Resources page under Settings > Dashboards
    does, by hand: the file of a custom card that went. One that is not
    listed is no change, so asked again, nothing changes.
    """

    domain = DOMAIN
    service = "remove_resource"
    schema = {
        vol.Required("url"): vol.All(cv.ensure_list, [cv.string], vol.Length(min=1)),
    }

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call."""
        await async_remove_resources(self.hass, call.data["url"])
