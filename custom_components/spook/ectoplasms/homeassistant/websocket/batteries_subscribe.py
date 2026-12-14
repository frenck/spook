"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.auth import EVENT_USER_UPDATED
from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.components import websocket_api
from homeassistant.components.binary_sensor import DOMAIN as BINARY_SENSOR_DOMAIN
from homeassistant.components.sensor import DOMAIN as SENSOR_DOMAIN
from homeassistant.const import ATTR_DEVICE_CLASS, EVENT_STATE_CHANGED
from homeassistant.core import callback, split_entity_id
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.debounce import Debouncer
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util.hass_dict import HassKey

from ....base.websocket import (
    ERR_NOT_LOADED,
    AbstractSpookWebSocketCommand,
    async_end_with_spook,
)
from ....const import DOMAIN, LOGGER
from ....energy_dashboard.home_batteries import (
    SIGNAL_HOME_BATTERIES_CHANGED,
    async_home_battery_devices,
)
from ....happiness.sources.batteries import async_doubtful_levels
from ....issues.exclusions import SIGNAL_EXCLUDED_CHANGED, async_get_exclusions

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import CALLBACK_TYPE, EventStateChangedData, HomeAssistant

# What ends every subscription of a loaded Spook, by its config entry. See
# `async_end_with_spook`.
DATA_BATTERIES_SUBSCRIPTIONS: HassKey[dict[str, set[CALLBACK_TYPE]]] = HassKey(
    "spook_batteries_subscriptions"
)

# The domains of a battery, the way Home Assistant's Maintenance view reads
# them (frontend `src/panels/maintenance/strategies/`).
_BATTERY_DOMAINS: Final = (SENSOR_DOMAIN, BINARY_SENSOR_DOMAIN)

# Phones and tablets: somebody carries those around and charges them.
_MOBILE_APP: Final = "mobile_app"

# What of an entity decides whether it counts, see `_entity_changed`.
_DECIDING_FIELDS: Final = frozenset(
    {
        "device_class",
        "device_id",
        "disabled_by",
        "entity_category",
        "hidden_by",
        "original_device_class",
        "platform",
        "unit_of_measurement",
    }
)

# A start adds thousands of states in a few seconds. Working the list out at
# most once a second makes that a handful of looks, not one per state.
_COOLDOWN: Final = 1


@callback
def _may_change_batteries(event_data: EventStateChangedData) -> bool:
    """Return whether a state change can make a battery come or go.

    One that comes or goes, or gets another device class. A level that
    changes cannot: the frontend reads that from the states itself. Called
    for every state change in the house, so it reads no registry.
    """
    if split_entity_id(event_data["entity_id"])[0] not in _BATTERY_DOMAINS:
        return False

    old_state = event_data["old_state"]
    new_state = event_data["new_state"]
    if old_state is None or new_state is None:
        return True

    return old_state.attributes.get(ATTR_DEVICE_CLASS) != new_state.attributes.get(
        ATTR_DEVICE_CLASS
    )


@callback
def _entity_changed(event_data: Mapping[str, Any]) -> bool:
    """Return whether an entity changed in a way that decides what counts.

    It was hidden or shown, or moved to a device: one of the things Home
    Assistant grants reading by. Or it is a battery sensor that came, went or
    changed, which tells the level next to it from a limit. That one may have
    no state, so the states do not always tell.

    What else of the registry decides it, like the labels, Spook's exclusions
    follow, and say so when that changes what is out.
    """
    if split_entity_id(event_data["entity_id"])[0] not in _BATTERY_DOMAINS:
        return False

    if event_data["action"] != "update":
        return True

    return not _DECIDING_FIELDS.isdisjoint(event_data["changes"])


@callback
def _device_area_changed(event_data: Mapping[str, Any]) -> bool:
    """Return whether a device moved to another area.

    Home Assistant grants reading by area as well, the one of the device. A
    move changes what a user may read, also when Spook keeps nothing out. A
    device without an area of its own is in the area of the device it is
    part of, so becoming part of one is a move too.
    """
    if event_data["action"] != "update":
        return False

    changes = event_data["changes"]
    return "area_id" in changes or "parent_device_id" in changes


@callback
def async_batteries(hass: HomeAssistant, may_read: Callable[[str], bool]) -> list[str]:
    """Return the battery entities that count, for one user.

    A battery is a `sensor` or a `binary_sensor` with device class
    `battery`, like in Home Assistant's Maintenance view, and not hidden,
    like there. What Spook leaves out besides:

    - Phones and tablets, the batteries of the companion app.
    - What Spook's list or label keeps out: the entity, its device, the
      device that one is part of, its area or its floor. The same as
      Spook's repairs, see `issues/exclusions.py`.
    - A level that may be none, like a limit next to the real one, see
      `async_doubtful_levels`. Of a home battery they stay: it is never low,
      and they say whether it went silent.
    - What this user may not read.

    Which is low, and which charges, the frontend works out from the states:
    that is up to each card.
    """
    entity_registry = er.async_get(hass)
    exclusions = async_get_exclusions(hass)
    home_batteries = async_home_battery_devices(hass)
    doubtful: dict[str, set[str]] = {}
    batteries: list[str] = []
    for state in hass.states.async_all(_BATTERY_DOMAINS):
        entity_id = state.entity_id
        if state.attributes.get(ATTR_DEVICE_CLASS) != "battery":
            continue

        if (entry := entity_registry.async_get(entity_id)) is not None and (
            entry.hidden or entry.platform == _MOBILE_APP
        ):
            continue

        if exclusions.is_excluded("entity", entity_id) or not may_read(entity_id):
            continue

        device_id = entry.device_id if entry is not None else None
        if device_id is not None and device_id not in home_batteries:
            if device_id not in doubtful:
                doubtful[device_id] = async_doubtful_levels(hass, device_id)
            if entity_id in doubtful[device_id]:
                continue

        batteries.append(entity_id)

    return sorted(batteries)


class _BatteriesSubscription:
    """One frontend following the batteries that count, over one connection."""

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
        self._last_sent: list[str] | None = None
        self._stops: list[CALLBACK_TYPE] = []
        self._debouncer: Debouncer[None] = Debouncer(
            hass,
            LOGGER,
            cooldown=_COOLDOWN,
            immediate=True,
            function=self._async_send,
        )

    @callback
    def async_start(self, entry: ConfigEntry) -> None:
        """Send the batteries, and again whenever that changes."""
        self._stops = [
            self._hass.bus.async_listen(
                EVENT_STATE_CHANGED,
                self._async_changed,
                event_filter=_may_change_batteries,
            ),
            self._hass.bus.async_listen(
                er.EVENT_ENTITY_REGISTRY_UPDATED,
                self._async_changed,
                event_filter=_entity_changed,
            ),
            self._hass.bus.async_listen(
                dr.EVENT_DEVICE_REGISTRY_UPDATED,
                self._async_changed,
                event_filter=_device_area_changed,
            ),
            # Another group, or admin rights: what this user may read changed.
            self._hass.bus.async_listen(
                EVENT_USER_UPDATED,
                self._async_changed,
                event_filter=self._is_this_user,
            ),
            # Another home battery: that keeps every level it has.
            async_dispatcher_connect(
                self._hass, SIGNAL_HOME_BATTERIES_CHANGED, self._async_changed
            ),
            # Spook's list or label, and what is in what: sent after Spook
            # worked out again what that keeps out.
            async_dispatcher_connect(
                self._hass, SIGNAL_EXCLUDED_CHANGED, self._async_changed
            ),
            self._debouncer.async_shutdown,
            async_end_with_spook(
                self._hass, DATA_BATTERIES_SUBSCRIPTIONS, entry, self._async_spook_went
            ),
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
    def _is_this_user(self, event_data: Mapping[str, Any]) -> bool:
        """Return whether the user that changed is the one following."""
        return event_data["user_id"] == self._connection.user.id

    @callback
    def _async_changed(self, *_: Any) -> None:
        """Work the batteries out again, once things are quiet for a moment."""
        self._debouncer.async_schedule_call()

    @callback
    def _async_send(self) -> None:
        """Send the batteries that count, if that changed since last time.

        The whole list every time, so one event on its own is always the full
        picture.
        """
        # The same check Home Assistant makes before it hands this user the
        # states. Asked again for every event: a user moved to another group
        # keeps the connection.
        user = self._connection.user
        permissions = user.permissions
        if user.is_admin or permissions.access_all_entities(POLICY_READ):

            def may_read(_: str) -> bool:
                return True

        else:

            def may_read(entity_id: str) -> bool:
                return permissions.check_entity(entity_id, POLICY_READ)

        batteries = async_batteries(self._hass, may_read)
        if batteries == self._last_sent:
            return

        self._last_sent = batteries
        self._connection.send_message(
            websocket_api.event_message(self._msg_id, {"batteries": batteries})
        )


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Follow the batteries that count, for the batteries card and badge.

    Not for administrators only: dashboards are for everybody in the house.
    A user without admin rights gets the batteries they may read, which their
    frontend has the states of already. What Spook's list holds is not sent,
    to anybody: only what is left once it is applied.
    """

    command = "spook/batteries/subscribe"
    admin_only = False

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Send the batteries that count, and again whenever that changes.

        An event holds `batteries`: the entity IDs of the batteries that
        count, see `async_batteries`. Not their levels: a level changes all
        the time, and the frontend has the states. When Spook unloads, a
        last event holds `not_loaded` and the subscription ends: subscribe
        again once it is back.
        """
        if not (entries := hass.config_entries.async_loaded_entries(DOMAIN)):
            # Called in the moment Spook sets up or goes.
            connection.send_error(
                msg["id"], ERR_NOT_LOADED, "Spook is not loaded right now."
            )
            return

        _BatteriesSubscription(hass, connection, msg["id"]).async_start(entries[0])
