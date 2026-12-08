"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.components import websocket_api
from homeassistant.core import callback
from homeassistant.util.hass_dict import HassKey

from ....base.websocket import ERR_NOT_LOADED, AbstractSpookWebSocketCommand
from ....const import DOMAIN
from ....icons.local_icons import (
    DATA_LOCAL_ICONS,
    LocalIcons,
    async_follow_local_icons,
    async_get_local_icons,
    describe_local_icon,
)

if TYPE_CHECKING:
    import asyncio

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

# How long a change waits for the next one before it is sent. Twenty files
# dropped on the upload page are twenty writes, and one event.
SEND_AFTER: Final = 1.0

# What ends every subscription of a loaded Spook, by its config entry, the
# same way the settings subscription does it.
DATA_LOCAL_ICONS_SUBSCRIPTIONS: HassKey[dict[str, set[CALLBACK_TYPE]]] = HassKey(
    "spook_local_icons_subscriptions"
)


@callback
def _async_end_with_spook(
    hass: HomeAssistant, entry: ConfigEntry, end: CALLBACK_TYPE
) -> CALLBACK_TYPE:
    """Call `end` once Spook unloads. Returns what calls that off."""
    subscriptions = hass.data.setdefault(DATA_LOCAL_ICONS_SUBSCRIPTIONS, {})

    if entry.entry_id not in subscriptions:
        subscriptions[entry.entry_id] = set()

        @callback
        def _async_spook_went() -> None:
            """End every subscription of the Spook that went."""
            for end_one in list(subscriptions.pop(entry.entry_id, ())):
                end_one()

        entry.async_on_unload(_async_spook_went)

    ending = subscriptions[entry.entry_id]
    ending.add(end)
    return lambda: ending.discard(end)


def _describe(found: LocalIcons) -> dict[str, Any]:
    """Return the set the way `spook/local_icons/list` answers with it."""
    return {
        "icons": [
            describe_local_icon(name, icon)
            for name, icon in sorted(found.icons.items())
        ]
    }


class _LocalIconsSubscription:
    """One page following the `my:` icons, over one connection."""

    def __init__(
        self,
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg_id: int,
    ) -> None:
        """Follow nothing yet."""
        self._hass = hass
        self._connection = connection
        self._msg_id = msg_id
        self._stops: list[CALLBACK_TYPE] = []
        self._sending: asyncio.TimerHandle | None = None
        self._last_sent: dict[str, Any] | None = None

    @callback
    def async_start(self, entry: ConfigEntry) -> None:
        """Follow the folder, until the page or Spook stops it."""
        self._stops = [
            async_follow_local_icons(self._hass, self._async_send_soon),
            self._async_stop_sending,
            _async_end_with_spook(self._hass, entry, self._async_spook_went),
        ]
        self._connection.subscriptions[self._msg_id] = self.async_stop
        self._connection.send_result(self._msg_id)

    @callback
    def async_stop(self) -> None:
        """Stop following, for the page that asked, or for Spook going."""
        while self._stops:
            self._stops.pop()()

    @callback
    def _async_spook_went(self) -> None:
        """Tell the page Spook went, so it waits for it, and stop."""
        self._connection.send_message(
            websocket_api.event_message(self._msg_id, {"not_loaded": True})
        )
        self._connection.subscriptions.pop(self._msg_id, None)
        self.async_stop()

    @callback
    def _async_send_soon(self) -> None:
        """Send the set once changes stopped coming for a moment."""
        if self._sending is not None:
            self._sending.cancel()
        self._sending = self._hass.loop.call_later(SEND_AFTER, self._async_send_now)

    @callback
    def _async_send_now(self) -> None:
        """Send the set as the folder holds it now."""
        self._sending = None
        if (reader := self._hass.data.get(DATA_LOCAL_ICONS)) is not None:
            self.async_send(reader.current)

    @callback
    def _async_stop_sending(self) -> None:
        """Call off sending what waits, for a subscription that ended."""
        if self._sending is not None:
            self._sending.cancel()
            self._sending = None

    @callback
    def async_send(self, found: LocalIcons) -> None:
        """Send the whole set, if it differs from what was sent last.

        The folder changes in ways a page does not see, like a file that
        cannot be used. That sends nothing.
        """
        described = _describe(found)
        if described == self._last_sent:
            return

        self._last_sent = described
        self._connection.send_message(
            websocket_api.event_message(self._msg_id, described)
        )


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Follow the icons in `spook/icons/`, so a page draws a change.

    For everybody, like `spook/local_icons/list`: a dashboard is seen by
    users without admin rights too. Sends what the list sends, path data
    and names, never a file.
    """

    command = "spook/local_icons/subscribe"
    admin_only = False

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Send the set, and again after it changed.

        An event holds `icons`, all of them, like the list does: one event
        on its own is the full picture, so a page that subscribes again
        after a reconnect has everything at once. When Spook unloads, a
        last event holds `not_loaded` and the subscription ends: subscribe
        again once it is back.
        """
        # The folder first, then following. What the reader holds once this
        # read is done, not what it returned: a write can finish before this
        # carries on, and its change went out before anyone here listened.
        found = await async_get_local_icons(hass)
        if (reader := hass.data.get(DATA_LOCAL_ICONS)) is not None:
            found = reader.current

        if not (entries := hass.config_entries.async_loaded_entries(DOMAIN)):
            # Called in the moment Spook sets up or goes.
            connection.send_error(
                msg["id"], ERR_NOT_LOADED, "Spook is not loaded right now."
            )
            return

        subscription = _LocalIconsSubscription(hass, connection, msg["id"])
        subscription.async_start(entries[0])
        subscription.async_send(found)
