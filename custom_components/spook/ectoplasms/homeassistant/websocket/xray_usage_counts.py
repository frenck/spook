"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ....xray.model import async_get_xray
from ....xray.usage import async_get_xray_usage, async_usage_counts

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Count what uses each thing, area and floor of the home in X-ray.

    For administrators only, like the overview it goes with.
    """

    command = "spook/xray/usage_counts"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with how many places use each thing, area and floor.

        `things` by the device that stands for each physical thing, the way
        the overview draws twins as one. `areas` by area, `floors` by
        floor. Each has `direct`: places that name it, or for an area or
        floor something in it (an entity by the room it is in itself), and
        `through`: places that only reach it through an area, floor or
        label. Naming the area or floor itself is through, unless the same
        place also names something in it. A floor counts each place once, however many of its rooms
        it uses: the rooms do not add up to it. One that nothing uses is
        left out. Each has `kinds`: how many of those places, direct and through
        together, are an `automation`, `script`, `scene`, `group`,
        `helper`, `template` or `dashboard`, only the kinds that occur.
        `places` is how many places there are in all, `kinds` how many of
        each kind. `not_read` says what was not read, like
        `spook/xray/impact` does: a count that is not there may be one that
        was not read.

        Apart from the overview, so that stays the size it is. Ask again on
        a tick of `spook/xray/subscribe`.
        """
        # The usages first: the model read after them is the one of now, and
        # nothing else is awaited before the answer.
        usages = await async_get_xray_usage(hass).async_usages()
        model = await async_get_xray(hass).async_index()
        connection.send_result(msg["id"], async_usage_counts(hass, model, usages))
