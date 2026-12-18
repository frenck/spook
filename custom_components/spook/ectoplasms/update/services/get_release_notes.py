"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

from homeassistant.components.update import (
    DOMAIN as UPDATE_DOMAIN,
    UpdateEntityFeature,
    UpdateEntityStateAttribute,
)
from homeassistant.const import STATE_UNAVAILABLE
from homeassistant.core import SupportsResponse
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv

from ....services import AbstractSpookAdminService
from ....system.updates import (
    async_fetch_release_notes,
    async_get_update_entity,
    features,
)
from ..targeting import async_update_entity_ids

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse
    from homeassistant.util.json import JsonObjectType


class SpookService(AbstractSpookAdminService):
    """Update service to get the release notes of updates.

    The update dialog shows the full release notes, through a websocket
    command an automation cannot call. This gets them, for one update or
    every update in a target, to read before installing, or to send along
    in a notification.

    An admin action, as that websocket command is for administrators only.
    """

    domain = UPDATE_DOMAIN
    service = "get_release_notes"
    schema = cv.make_entity_service_schema({})
    supports_response = SupportsResponse.ONLY

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call.

        Release notes are often fetched from the internet, so all at once.
        One that cannot be fetched is told for that update, and leaves the
        others standing.
        """
        entity_ids = async_update_entity_ids(self.hass, call)
        rows = await asyncio.gather(
            *(self._async_release_notes(entity_id) for entity_id in entity_ids)
        )
        return dict(zip(entity_ids, rows, strict=True))

    async def _async_release_notes(self, entity_id: str) -> JsonObjectType:
        """Return what there is to read about the update of one entity."""
        state = self.hass.states.get(entity_id)
        attributes = {} if state is None else state.attributes
        row: JsonObjectType = {
            "available": False,
            "installed_version": attributes.get(
                UpdateEntityStateAttribute.INSTALLED_VERSION
            ),
            "latest_version": attributes.get(UpdateEntityStateAttribute.LATEST_VERSION),
            "release_summary": attributes.get(
                UpdateEntityStateAttribute.RELEASE_SUMMARY
            ),
            "release_url": attributes.get(UpdateEntityStateAttribute.RELEASE_URL),
            "release_notes": None,
            "error": None,
        }

        # Not asked: it cannot answer, and the update dialog does not ask it
        # either.
        if state is None or state.state == STATE_UNAVAILABLE:
            return row

        # Gone, or unavailable before its state says so.
        entity = async_get_update_entity(self.hass, entity_id)
        if entity is None or not entity.available:
            return row

        row["available"] = True

        # Without them, the summary and the link are all there is.
        if UpdateEntityFeature.RELEASE_NOTES not in features(state):
            return row

        try:
            row["release_notes"] = await async_fetch_release_notes(entity)
        except HomeAssistantError as err:
            row["error"] = str(err) or type(err).__name__

        return row
