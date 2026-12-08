"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.core import SupportsResponse

from ....house.inventory import async_get_inventory
from ....services import AbstractSpookService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookService):
    """Home Assistant service to list every device and entity, one row each.

    The rows of the export in Spook's panel, for an automation or a script:
    names, where each is, what provides it, and whether it is switched off.
    `homeassistant.search_entities` finds entity IDs to act on; this tells
    what they are. Open to every user, as templates show the same to anyone.
    """

    domain = DOMAIN
    service = "list_devices_and_entities"
    supports_response = SupportsResponse.ONLY

    async def async_handle_service(
        self,
        call: ServiceCall,  # noqa: ARG002
    ) -> ServiceResponse:
        """Handle the service call."""
        return async_get_inventory(self.hass)
