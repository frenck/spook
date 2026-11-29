"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.components import websocket_api
from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr, label_registry as lr

from ....device_availability import async_get_device_availability
from ....exclusions import async_get_exclusions, async_label_id
from ....websocket import AbstractSpookWebSocketCommand

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

    from ....device_availability import DeviceAvailability


@callback
def _async_parent_id(hass: HomeAssistant, device_id: str) -> str | None:
    """Return the device this one hangs off: its hub, or the device it is part of.

    A device behind a hub that went is gone because the hub is. A part of a
    device that went is gone because the device is.
    """
    device = dr.async_get(hass).async_get(device_id)
    if device is None:
        return None

    if isinstance(device, dr.ChildDeviceEntry):
        return device.parent_device_id

    return device.via_device_id


# Every device of one integration gone, from this many on, is one row for
# the integration. One device gone on its own is a device.
_A_WHOLE_INTEGRATION: Final = 2


class _Folding:
    """What one frontend gets: the gone devices, folded.

    - A device every own entity of which carries Spook's label, or gets it
      from its device or area, is left out.
    - A device behind a hub that went too is on the hub's row, `behind`.
      The hub left out by the label, they are too: off on purpose.
    - Every device of one integration gone at once, two or more, is one
      row for the integration, not one per device.

    `may_read` says whether this user may read an entity. A device is there
    for them when they may read one of its own entities.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        availability: DeviceAvailability,
        may_read: Callable[[str], bool],
    ) -> None:
        """Take the gone devices this user may see."""
        self._hass = hass
        self._availability = availability
        self._may_read = may_read
        self._exclusions = async_get_exclusions(hass)
        self.gone = {
            device_id: device
            for device_id, device in availability.gone.items()
            if self._visible(device.entity_ids)
        }

        #: The gone devices on a row, by the device whose row it is.
        self.rows: dict[str, list[str]] = {}

        #: Gone, and left out by the label.
        self.left_out: set[str] = set()

    def _visible(self, entity_ids: tuple[str, ...]) -> bool:
        return any(self._may_read(entity_id) for entity_id in entity_ids)

    def _excluded(self, entity_ids: tuple[str, ...]) -> bool:
        return all(
            self._exclusions.is_excluded("entity", entity_id)
            for entity_id in entity_ids
        )

    def _root(self, device_id: str) -> str:
        """Return the device up the chain, for as long as that one is gone too."""
        visited = {device_id}
        while (
            parent_id := _async_parent_id(self._hass, device_id)
        ) in self.gone and parent_id not in visited:
            visited.add(parent_id)
            device_id = parent_id
        return device_id

    def fold_behind_hubs(self) -> None:
        """Put each gone device on the row of the device it hangs off."""
        members_of: dict[str, list[str]] = {}
        for device_id in self.gone:
            members_of.setdefault(self._root(device_id), []).append(device_id)

        for root_id, members in members_of.items():
            if self._excluded(self.gone[root_id].entity_ids):
                self.left_out.update(members)
                continue

            behind = [
                member
                for member in members
                if member != root_id
                and not self._excluded(self.gone[member].entity_ids)
            ]
            self.left_out.update(set(members) - {root_id, *behind})
            self.rows[root_id] = behind

    def fold_integrations(self) -> list[dict[str, Any]]:
        """Take the integrations with every device gone off the device rows."""
        on_a_row = {
            member
            for root_id, behind in self.rows.items()
            for member in (root_id, *behind)
        }

        integrations: list[dict[str, Any]] = []
        for config_entry_id, judged in self._availability.judged.items():
            devices = [
                device.device_id
                for device in judged
                if self._visible(device.entity_ids)
                and device.device_id not in self.left_out
                and not self._excluded(device.entity_ids)
            ]
            if len(devices) < _A_WHOLE_INTEGRATION or not on_a_row.issuperset(devices):
                continue

            for device_id in devices:
                self.rows.pop(device_id, None)

            integrations.append(
                {
                    "config_entry_id": config_entry_id,
                    "domain": self.gone[devices[0]].domain,
                    # When the last of them went: from then on, the whole
                    # integration is gone.
                    "since": max(
                        self.gone[device_id].since for device_id in devices
                    ).isoformat(),
                    "devices": devices,
                }
            )

        return sorted(
            integrations, key=lambda row: (row["since"], row["config_entry_id"])
        )

    def devices(self) -> list[dict[str, Any]]:
        """Return the device rows, longest gone first."""
        rows = [
            {
                "device_id": root_id,
                "domain": self.gone[root_id].domain,
                "since": self.gone[root_id].since.isoformat(),
                "behind": behind,
            }
            for root_id, behind in self.rows.items()
        ]
        return sorted(rows, key=lambda row: (row["since"], row["device_id"]))


@callback
def async_unavailable_devices(
    hass: HomeAssistant,
    availability: DeviceAvailability,
    may_read: Callable[[str], bool],
) -> dict[str, Any]:
    """Return what one frontend gets, see `_Folding`."""
    folding = _Folding(hass, availability, may_read)
    folding.fold_behind_hubs()
    integrations = folding.fold_integrations()

    label: dict[str, str] | None = None
    if (label_id := async_label_id(hass)) is not None and (
        entry := lr.async_get(hass).async_get_label(label_id)
    ) is not None:
        label = {"label_id": label_id, "name": entry.name}

    return {
        "settled": availability.settled,
        "label": label,
        "devices": folding.devices(),
        "integrations": integrations,
    }


class _UnavailableDevicesSubscription:
    """One frontend following the devices that dropped off."""

    def __init__(
        self,
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg_id: int,
        availability: DeviceAvailability,
    ) -> None:
        """Follow nothing yet."""
        self._hass = hass
        self._connection = connection
        self._msg_id = msg_id
        self._availability = availability
        self._last_sent: dict[str, Any] | None = None
        self._stop_listening: CALLBACK_TYPE | None = None

    @callback
    def async_start(self) -> None:
        """Send what is gone, and keep sending it, until told to stop."""
        self._connection.subscriptions[self._msg_id] = self.async_stop
        self._connection.send_result(self._msg_id)
        self._async_send()

        # Listened to last: one that has already stopped calls back
        # straight away, and that has to come after the first event.
        self._stop_listening = self._availability.async_listen(
            self._async_send, self._async_spook_went
        )

    @callback
    def async_stop(self) -> None:
        """Stop following, the frontend having gone or asked."""
        if self._stop_listening is not None:
            self._stop_listening()
            self._stop_listening = None

    @callback
    def _async_spook_went(self) -> None:
        """Tell the frontend Spook went, so it waits for it, and stop."""
        self._stop_listening = None
        self._connection.subscriptions.pop(self._msg_id, None)
        self._connection.send_message(
            websocket_api.event_message(self._msg_id, {"not_loaded": True})
        )

    @callback
    def _async_send(self) -> None:
        """Send the gone devices, if that changed since last time.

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

        message = async_unavailable_devices(self._hass, self._availability, may_read)
        if message == self._last_sent:
            return

        self._last_sent = message
        self._connection.send_message(
            websocket_api.event_message(self._msg_id, message)
        )


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Follow the devices that dropped off, for the unavailable devices card.

    Not for administrators only: dashboards are for everybody in the house.
    A user without admin rights gets the devices they may read an entity of,
    which already tell them they are unavailable.
    """

    command = "spook/unavailable_devices/subscribe"
    admin_only = False

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Send the devices that dropped off, and again whenever that changes.

        An event holds:

        - `settled`: false while Home Assistant is starting. Nothing is gone
          then, and a frontend shows nothing rather than an empty list.
        - `label`: Spook's label, `label_id` and `name`, or null without one.
        - `devices`: each with `device_id`, `domain`, `since` (when Spook saw
          it go, in UTC) and `behind`, the devices behind it that went too.
        - `integrations`: an integration with every device of it gone, two
          or more: `config_entry_id`, `domain`, `since` and `devices`.

        Longest gone first. When Spook unloads, a last event holds
        `not_loaded` and the subscription ends: subscribe again once it is
        back.
        """
        if (availability := async_get_device_availability(hass)) is None:
            connection.send_error(
                msg["id"], "not_loaded", "Spook does not follow devices right now."
            )
            return

        _UnavailableDevicesSubscription(
            hass, connection, msg["id"], availability
        ).async_start()
