"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.scene import DOMAIN
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN as SPOOK_DOMAIN
from ....services import AbstractSpookService
from ....targets import async_ensure_may_control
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
        snapshots = async_get_scene_snapshots(self.hass)

        # Said out loud: a typo in the ID would otherwise leave the snapshot
        # stored, with nothing to tell that it still is.
        if (recorded := snapshots.async_get(snapshot_id)) is None:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="scene_snapshot_unknown",
                translation_placeholders={"snapshot_id": snapshot_id},
            )

        # Gone for good once forgotten, so only somebody who may move all it
        # recorded throws it away, the same as who may take or restore it.
        await async_ensure_may_control(
            self.hass, call, (state.entity_id for state in recorded)
        )

        await snapshots.async_forget(snapshot_id)
