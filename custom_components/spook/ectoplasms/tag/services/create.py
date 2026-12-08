"""Spook - Your homie."""

from __future__ import annotations

from typing import Any

from homeassistant.components.tag import DOMAIN
from homeassistant.components.tag.const import TAG_ID
from homeassistant.const import CONF_ENTITY_ID, CONF_ID
from homeassistant.exceptions import ServiceValidationError

from ....const import DOMAIN as SPOOK_DOMAIN
from ....ui_helpers.managing import (
    AbstractSpookCreateHelperService,
    async_get_storage_collection,
)
from ..fields import TAG_FIELDS, TAG_ID_FIELD


class SpookService(AbstractSpookCreateHelperService):
    """Tag service to create a new tag on the fly.

    The entity ID follows the name, as in the UI: `tag_id` is the ID of
    the tag itself, the one a phone reads from it.
    """

    domain = DOMAIN
    fields = {**TAG_ID_FIELD, **TAG_FIELDS}
    picks_entity_id = False

    async def _async_checked(self, data: dict[str, Any]) -> dict[str, Any]:
        """Return the new tag, with an ID that is free.

        Without one, Home Assistant makes one up, as the tag dialog has it.
        One that is taken, Home Assistant refuses, but only after it gave
        the entity of the tag that has it the new name.
        """
        tag_id = data.get(TAG_ID) or ""
        if tag_id in async_get_storage_collection(self.hass, DOMAIN).data:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="tag_id_taken",
                translation_placeholders={"tag_id": tag_id},
            )

        return {**data, TAG_ID: tag_id}

    def _response(self, item: dict[str, Any], entity_id: str | None) -> dict[str, Any]:
        """Return the entity ID of the new tag, and the ID to write on it."""
        return {CONF_ENTITY_ID: entity_id, TAG_ID: item[CONF_ID]}
