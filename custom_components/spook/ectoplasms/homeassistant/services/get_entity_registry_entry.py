"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import SupportsResponse
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv, entity_registry as er
from homeassistant.helpers.json import json_bytes
from homeassistant.util.json import json_loads_object

from ....base.errors import entity_not_found
from ....const import DOMAIN as SPOOK_DOMAIN
from ....services import AbstractSpookService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookService):
    """Home Assistant service to get the registry entry of an entity.

    What the settings dialog of an entity is built on: its unique ID, the
    integration, device and area it belongs to, the name and icon set by
    hand next to the ones of the integration. Templates reach a few of
    those, not all. Open to every user, like Home Assistant's own lookup.
    """

    domain = DOMAIN
    service = "get_entity_registry_entry"
    schema = {vol.Required(ATTR_ENTITY_ID): cv.entity_id}
    supports_response = SupportsResponse.ONLY

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""
        entity_id: str = call.data[ATTR_ENTITY_ID]

        # The registry, not the states: a disabled entity has no state, and
        # its settings are exactly what somebody may want to read.
        if (entry := er.async_get(self.hass).async_get(entity_id)) is None:
            if self.hass.states.get(entity_id) is not None:
                raise ServiceValidationError(
                    translation_domain=SPOOK_DOMAIN,
                    translation_key="entity_without_registry_entry",
                    translation_placeholders={"entity_id": entity_id},
                )
            raise entity_not_found(entity_id)

        # Through Home Assistant's own JSON, the way its websocket sends the
        # same entry: sets and tuples become lists, the read-only options
        # plain mappings, and enums their values. What an integration put
        # in the capabilities comes out the same way.
        return json_loads_object(
            json_bytes(
                {
                    **entry.extended_dict,
                    "created_at": entry.created_at.isoformat(),
                    "modified_at": entry.modified_at.isoformat(),
                }
            )
        )
