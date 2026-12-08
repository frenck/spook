"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.lovelace import DOMAIN
from homeassistant.helpers import config_validation as cv

from ....dashboards.resource_changes import RESOURCE_TYPES, async_add_resources
from ....services import AbstractSpookAdminService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall


class SpookService(AbstractSpookAdminService):
    """Lovelace service that adds dashboard resources.

    What adding one on the Resources page under Settings > Dashboards does,
    by hand: the file of a custom card, right after it was put in place.
    One listed already is no change, so asked again, nothing changes.
    """

    domain = DOMAIN
    service = "add_resource"
    schema = {
        vol.Required("url"): vol.All(cv.ensure_list, [cv.string], vol.Length(min=1)),
        vol.Optional("resource_type", default="module"): vol.In(RESOURCE_TYPES),
    }

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call."""
        await async_add_resources(
            self.hass, call.data["url"], call.data["resource_type"]
        )
