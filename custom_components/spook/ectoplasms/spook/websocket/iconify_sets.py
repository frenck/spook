"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ....icons.iconify import IconifyError, async_get_sets, describe_set

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Hand out the sets Spook takes icons from, from Iconify.

    With their licence and maker, for the filters of the Iconify search on
    the Icons tab. Colour and emoji sets are left out. Asked of Iconify
    once a day; the panel asks only once somebody searches.
    """

    command = "spook/iconify/sets"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with the sets, by name. Or why Iconify gave none."""
        try:
            sets = await async_get_sets(hass)
        except IconifyError as err:
            connection.send_error(msg["id"], err.code, str(err))
            return

        connection.send_result(
            msg["id"],
            {
                "sets": [
                    describe_set(found)
                    for found in sorted(
                        sets.values(), key=lambda found: found.name.casefold()
                    )
                ]
            },
        )
