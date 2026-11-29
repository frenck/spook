"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.scene import DOMAIN
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN as SPOOK_DOMAIN
from ....services import AbstractSpookService
from ..snapshots import ATTR_SNAPSHOT_ID, async_get_scene_snapshots

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall


class SpookService(AbstractSpookService):
    """Scene service that removes a snapshot taken with `scene.snapshot`."""

    domain = DOMAIN
    service = "forget"
    schema = {vol.Required(ATTR_SNAPSHOT_ID): cv.slug}

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Remove the snapshot, or say there is none by that ID."""
        snapshot_id = call.data[ATTR_SNAPSHOT_ID]

        # Said out loud: a typo in the ID would otherwise leave the snapshot
        # stored, with nothing to tell that it still is.
        if not await async_get_scene_snapshots(self.hass).async_forget(snapshot_id):
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="scene_snapshot_unknown",
                translation_placeholders={"snapshot_id": snapshot_id},
            )
