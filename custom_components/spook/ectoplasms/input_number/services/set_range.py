"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.input_number import (
    CONF_MAX,
    CONF_MIN,
    CONF_STEP,
    DOMAIN,
    InputNumber,
)
from homeassistant.const import CONF_ID
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from ....const import DOMAIN as SPOOK_DOMAIN
from ....services import AbstractSpookEntityComponentService
from ....ui_helpers.managing import async_get_storage_collection
from . import finite

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall


class SpookService(AbstractSpookEntityComponentService[InputNumber]):
    """Input number entity service, changing its range: min, max and step.

    The helper as it is stored, the same as editing it in the UI. A value
    that falls outside the new range is moved inside it by Home Assistant.
    """

    domain = DOMAIN
    service = "set_range"
    # This changes the helper as it is stored, which editing it in the UI
    # only lets an admin do. Setting its value is somebody using it, this is
    # somebody changing it.
    admin_only = True
    schema = {
        vol.Optional(CONF_MIN): finite,
        vol.Optional(CONF_MAX): finite,
        vol.Optional(CONF_STEP): vol.All(finite, vol.Range(min=1e-9)),
    }

    async def async_handle_service(
        self,
        entity: InputNumber,
        call: ServiceCall,
    ) -> None:
        """Handle the service call."""
        changes = {
            key: call.data[key]
            for key in (CONF_MIN, CONF_MAX, CONF_STEP)
            if key in call.data
        }
        if not changes:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="set_range_nothing_to_change",
            )

        collection = async_get_storage_collection(self.hass, DOMAIN)
        if (
            not entity.editable
            or not (item_id := entity.unique_id)
            or item_id not in collection.data
        ):
            raise HomeAssistantError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="input_number_not_editable",
                translation_placeholders={
                    "entity_id": entity.entity_id,
                },
            )

        # Home Assistant checks the whole helper when it is updated, so the
        # change goes on top of what is stored, not on its own.
        updates = {**collection.data[item_id], **changes}
        updates.pop(CONF_ID, None)

        # Home Assistant checks this too, but which library raises for it
        # differs between versions, so it is checked here first, and said
        # plainly.
        if updates[CONF_MAX] <= updates[CONF_MIN]:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="maximum_not_above_minimum",
                translation_placeholders={
                    "maximum": str(updates[CONF_MAX]),
                    "minimum": str(updates[CONF_MIN]),
                },
            )

        try:
            await collection.async_update_item(item_id, updates)
        except vol.Invalid as err:
            # Anything else Home Assistant's own check refuses, with nothing
            # stored.
            raise ServiceValidationError(str(err)) from err
