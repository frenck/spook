"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.lovelace import DOMAIN
from homeassistant.core import SupportsResponse
from homeassistant.helpers import config_validation as cv

from ....dashboards.lifecycle import async_delete_dashboards
from ....services import AbstractSpookAdminService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookAdminService):
    """Lovelace service that deletes dashboards.

    What deleting a dashboard under Settings > Dashboards does, by hand,
    one at a time. It hands back what it deleted, configuration and all,
    so lovelace.create_dashboard can make it again. One that is not there
    is no change, so asked again, nothing changes.
    """

    domain = DOMAIN
    service = "delete_dashboard"
    schema = {
        # Named, it has to name something: an empty list from a template
        # that found nothing is a mistake, not a delete of no dashboards.
        vol.Required("url_path"): vol.All(
            cv.ensure_list, [cv.string], vol.Length(min=1)
        ),
    }
    supports_response = SupportsResponse.OPTIONAL

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""
        return await async_delete_dashboards(self.hass, call.data["url_path"])
