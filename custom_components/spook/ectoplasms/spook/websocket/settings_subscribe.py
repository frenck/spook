"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.components import websocket_api
from homeassistant.core import callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util.hass_dict import HassKey

from ....base.settings import (
    NUMBER_SETTINGS,
    SIGNAL_SETTINGS_CHANGED,
    SWITCH_SETTINGS,
    TEXT_SETTINGS,
    async_get_settings,
)
from ....base.websocket import ERR_NOT_LOADED, AbstractSpookWebSocketCommand
from ....const import DOMAIN
from ....energy_dashboard.home_batteries import (
    SIGNAL_HOME_BATTERIES_CHANGED,
    async_home_batteries,
)

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

# What ends every subscription of a loaded Spook, by its config entry, the
# same way the rules subscription does it.
DATA_SETTINGS_SUBSCRIPTIONS: HassKey[dict[str, set[CALLBACK_TYPE]]] = HassKey(
    "spook_settings_subscriptions"
)


@callback
def _async_end_with_spook(
    hass: HomeAssistant, entry: ConfigEntry, end: CALLBACK_TYPE
) -> CALLBACK_TYPE:
    """Call `end` once Spook unloads. Returns what calls that off."""
    subscriptions = hass.data.setdefault(DATA_SETTINGS_SUBSCRIPTIONS, {})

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


@callback
def async_describe_settings(hass: HomeAssistant) -> dict[str, Any]:
    """Return Spook's own settings, the way a frontend reads them."""
    settings = async_get_settings(hass)
    return {
        **{key: settings.number(key) for key in NUMBER_SETTINGS},
        **{key: settings.switch(key) for key in SWITCH_SETTINGS},
        **{key: settings.text(key) for key in TEXT_SETTINGS},
    }


@callback
def async_settings_event(hass: HomeAssistant) -> dict[str, Any]:
    """Return every setting, so one event on its own is the full picture.

    With the home batteries of the energy dashboard: no setting, but what
    the level a battery is low at never applies to.
    """
    return {
        "settings": async_describe_settings(hass),
        "home_batteries": async_home_batteries(hass),
    }


class _SettingsSubscription:
    """One frontend following Spook's settings, over one connection."""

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

    @callback
    def async_start(self, entry: ConfigEntry) -> None:
        """Send the settings, and again whenever they change."""
        self._stops = [
            async_dispatcher_connect(
                self._hass, SIGNAL_SETTINGS_CHANGED, self._async_send
            ),
            async_dispatcher_connect(
                self._hass, SIGNAL_HOME_BATTERIES_CHANGED, self._async_send
            ),
            _async_end_with_spook(self._hass, entry, self._async_spook_went),
        ]
        self._connection.subscriptions[self._msg_id] = self.async_stop
        self._connection.send_result(self._msg_id)
        self._async_send()

    @callback
    def async_stop(self) -> None:
        """Stop following, for the frontend that asked, or for Spook going."""
        while self._stops:
            self._stops.pop()()

    @callback
    def _async_spook_went(self) -> None:
        """Tell the frontend Spook went, so it waits for it, and stop."""
        self._connection.send_message(
            websocket_api.event_message(self._msg_id, {"not_loaded": True})
        )
        self._connection.subscriptions.pop(self._msg_id, None)
        self.async_stop()

    @callback
    def _async_send(self) -> None:
        """Send every setting, and the home batteries."""
        self._connection.send_message(
            websocket_api.event_message(self._msg_id, async_settings_event(self._hass))
        )


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Follow Spook's own settings, like the level a battery is low at.

    Open to everybody: a card on a dashboard reads them for whoever looks at
    it. Nothing in them is more than what that card shows anyway.
    """

    command = "spook/settings/subscribe"
    admin_only = False

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Send the settings, and again whenever one changes.

        An event holds `settings`, all of them, and `home_batteries`: the
        devices and entities of the energy dashboard's batteries, never low.
        When Spook unloads, a last event holds `not_loaded` and the
        subscription ends: subscribe again once it is back.
        """
        if not (entries := hass.config_entries.async_loaded_entries(DOMAIN)):
            # Called in the moment Spook sets up or goes.
            connection.send_error(
                msg["id"], ERR_NOT_LOADED, "Spook is not loaded right now."
            )
            return

        _SettingsSubscription(hass, connection, msg["id"]).async_start(entries[0])
