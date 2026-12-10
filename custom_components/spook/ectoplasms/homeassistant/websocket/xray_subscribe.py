"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.components import websocket_api
from homeassistant.core import callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util.hass_dict import HassKey

from ....base.websocket import ERR_NOT_LOADED, AbstractSpookWebSocketCommand
from ....const import DOMAIN
from ....xray.model import SIGNAL_XRAY_CHANGED, async_get_xray

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

# What ends every subscription of a loaded Spook, by its config entry, the
# same way the rules subscription does it.
DATA_XRAY_SUBSCRIPTIONS: HassKey[dict[str, set[CALLBACK_TYPE]]] = HassKey(
    "spook_xray_subscriptions"
)


@callback
def _async_end_with_spook(
    hass: HomeAssistant, entry: ConfigEntry, end: CALLBACK_TYPE
) -> CALLBACK_TYPE:
    """Call `end` once Spook unloads. Returns what calls that off."""
    subscriptions = hass.data.setdefault(DATA_XRAY_SUBSCRIPTIONS, {})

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


class _XraySubscription:
    """One frontend following the home in X-ray, over one connection."""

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
        """Tick on every change of the home, until told to stop.

        Starts the model following the registries, if nothing asked for it
        yet, so no change goes unheard.
        """
        async_get_xray(self._hass)
        self._stops = [
            async_dispatcher_connect(self._hass, SIGNAL_XRAY_CHANGED, self._async_tick),
            _async_end_with_spook(self._hass, entry, self._async_spook_went),
        ]
        self._connection.subscriptions[self._msg_id] = self.async_stop
        self._connection.send_result(self._msg_id)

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
    def _async_tick(self, changed: list[str], areas: set[str | None]) -> None:
        """Say what changed, so the frontend asks again for what it shows."""
        self._connection.send_message(
            websocket_api.event_message(
                self._msg_id,
                {
                    "changed": changed,
                    # Null first, the areas by ID after, the same every time.
                    "areas": sorted(areas, key=lambda area: (area is not None, area)),
                },
            )
        )


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Hear when the home in X-ray changed.

    For administrators only, like the overview it is for.
    """

    command = "spook/xray/subscribe"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Send an event a moment after the home changed, saying what changed.

        An event holds `changed`: which of floors, areas, devices and
        entities changed. And `areas`: the areas whose content changed,
        with null for the devices in no room yet. A change to a floor
        changes the overview, not an area. What a device is doing, like
        being unavailable, is no change here: that is its state. A floor
        marked outside, or no longer, is `floors`, with the areas on it.
        An area marked so is `areas`, with that area.

        `usages` in `changed` says what uses what may have changed: an
        automation, script, scene, group, helper or dashboard, or what an
        area, floor or label reaches. It names no areas: ask
        `spook/xray/impact`, `spook/xray/usage_counts` and
        `spook/xray/problems` again, a repair can sit by what an automation
        names. Only once one of those was asked since Spook started.

        `energy` in `changed` says what measures power and energy, or how
        the energy settings count it, may have changed: the energy settings
        were saved, a power or energy sensor came, went or moved, or a
        device became meant to be always on, or stopped being it. Ask
        `spook/xray/energy`, `spook/xray/energy_today` and
        `spook/xray/always_on` again. Only once one of those was asked since
        Spook started. Never for a value that changed: that is a state.

        `problems` in `changed` says a repair came, went or was ignored.
        It names no areas: ask `spook/xray/problems` again. A device that
        became reachable or not, or a battery, is `states`, as always. A
        repair that moved with what its automation names is `usages`.

        `zigbee2mqtt_routes` in `changed` says a request for Zigbee2MQTT's
        routes started or ended, given up or not. It names no areas: ask
        `spook/xray/zigbee2mqtt_routes` again. Routes an answer changed tick
        as `links`, a moment later. The same routes, only newer, do not:
        their age is no change. Ask `spook/xray/links` again on this tick to
        show how old they are now.

        When Spook unloads, a last event holds `not_loaded` and the
        subscription ends: subscribe again once it is back.
        """
        if not (entries := hass.config_entries.async_loaded_entries(DOMAIN)):
            # Called in the moment Spook sets up or goes.
            connection.send_error(
                msg["id"], ERR_NOT_LOADED, "Spook is not loaded right now."
            )
            return

        _XraySubscription(hass, connection, msg["id"]).async_start(entries[0])
