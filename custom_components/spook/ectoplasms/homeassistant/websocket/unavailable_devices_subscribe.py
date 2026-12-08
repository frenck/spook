"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.components import websocket_api
from homeassistant.core import callback
from homeassistant.helpers import (
    device_registry as dr,
    label_registry as lr,
)

from ....base.settings import async_get_settings
from ....base.websocket import AbstractSpookWebSocketCommand
from ....issues.exclusions import async_get_exclusions, async_label_id
from ....xray.device_availability import async_get_device_availability

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

    from ....xray.device_availability import DeviceAvailability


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


class _Folding:  # pylint: disable=too-many-instance-attributes
    """What one frontend gets: the gone devices, folded.

    - A device Spook's list or label keeps out is left out: every own
      entity of it excluded, or the device, a device up its chain (its hub,
      or the device it is part of), or the area of any of those. A hub that
      is off on purpose takes what is behind it along, gone or not.
    - Every device of one integration gone at once, two or more, is one
      row for the integration, not one per device. That goes first: a
      device is on one row only.
    - A device behind a hub that went too is on the hub's row, `behind`.

    Every member keeps its own `since`, so a frontend that waits longer
    than a group is gone can still show the members that are gone longer.

    `may_read` says whether this user may read an entity. A device is there
    for them when they may read one of its own entities.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        availability: DeviceAvailability,
        may_read: Callable[[str], bool],
    ) -> None:
        """Take the gone devices this user may see, minus what is left out."""
        self._hass = hass
        self._availability = availability
        self._may_read = may_read
        self._exclusions = async_get_exclusions(hass)
        self._label_id = async_label_id(hass)
        self._listed_device_ids = async_get_settings(hass).excluded("device")
        self.gone = {
            device_id: device
            for device_id, device in availability.gone.items()
            if self._visible(device.entity_ids)
            and not self._excluded(device_id, device.entity_ids)
        }

        #: The gone devices on a row, by the device whose row it is.
        self.rows: dict[str, list[str]] = {}

    def _visible(self, entity_ids: tuple[str, ...]) -> bool:
        return any(self._may_read(entity_id) for entity_id in entity_ids)

    def _kept_out_itself(self, device: dr.DeviceEntry | dr.ChildDeviceEntry) -> bool:
        """Return whether a device, or the area it is in, is excluded itself.

        On Spook's own list, or carrying Spook's label.
        """
        if device.id in self._listed_device_ids or (
            self._label_id is not None and self._label_id in device.labels
        ):
            return True

        area_id = device.area_id
        if area_id is None and isinstance(device, dr.ChildDeviceEntry):
            parent = dr.async_get(self._hass).async_get(device.parent_device_id)
            area_id = parent.area_id if parent is not None else None

        # The list and the label on areas are worked out already.
        return area_id is not None and self._exclusions.is_excluded("area", area_id)

    def _excluded(self, device_id: str, entity_ids: tuple[str, ...]) -> bool:
        """Return whether Spook's list or label keeps a device out."""
        if all(
            self._exclusions.is_excluded("entity", entity_id)
            for entity_id in entity_ids
        ):
            return True

        # Up the chain, whether those are gone or not, and whether this user
        # may see them or not: they are excluded either way.
        device_registry = dr.async_get(self._hass)
        visited: set[str] = set()
        current: str | None = device_id
        while current is not None and current not in visited:
            visited.add(current)
            if (device := device_registry.async_get(current)) is None:
                break
            if self._kept_out_itself(device):
                return True
            current = _async_parent_id(self._hass, current)

        return False

    def _member(self, device_id: str) -> dict[str, str]:
        # Its own domain: a device behind a hub can be of another integration.
        device = self.gone[device_id]
        return {
            "device_id": device_id,
            "domain": device.domain,
            "since": device.since.isoformat(),
        }

    def fold_integrations(self) -> list[dict[str, Any]]:
        """Take the integrations with every device gone out of the devices.

        Every device counts for whether all are gone, also one this user may
        not see: one that still reports means the integration is not gone
        as a whole. The row lists only what this user may see.
        """
        integrations: list[dict[str, Any]] = []
        for config_entry_id, judged in self._availability.judged.items():
            kept_in = [
                device.device_id
                for device in judged
                if not self._excluded(device.device_id, device.entity_ids)
            ]
            if len(kept_in) < _A_WHOLE_INTEGRATION or not all(
                device_id in self._availability.gone for device_id in kept_in
            ):
                continue

            devices = [device_id for device_id in kept_in if device_id in self.gone]
            if not devices:
                continue

            integrations.append(
                {
                    "config_entry_id": config_entry_id,
                    "domain": self.gone[devices[0]].domain,
                    # When the last of them went: from then on, the whole
                    # integration is gone. Also one this user may not see.
                    "since": max(
                        self._availability.gone[device_id].since
                        for device_id in kept_in
                    ).isoformat(),
                    "devices": [self._member(device_id) for device_id in devices],
                }
            )
            for device_id in devices:
                del self.gone[device_id]

        return sorted(
            integrations, key=lambda row: (row["since"], row["config_entry_id"])
        )

    def _root(self, device_id: str) -> str:
        """Return the device up the chain, for as long as that one is gone too.

        A chain that loops, hubs behind each other, has no top. Every device
        in or below the loop then gets the same one, so none is counted twice.
        """
        chain = [device_id]
        while (parent_id := _async_parent_id(self._hass, chain[-1])) in self.gone:
            if parent_id in chain:
                return min(chain[chain.index(parent_id) :])
            chain.append(parent_id)
        return chain[-1]

    def fold_behind_hubs(self) -> None:
        """Put each gone device on the row of the device it hangs off."""
        for device_id in self.gone:
            root_id = self._root(device_id)
            behind = self.rows.setdefault(root_id, [])
            if device_id != root_id:
                behind.append(device_id)

    def devices(self) -> list[dict[str, Any]]:
        """Return the device rows, longest gone first."""
        rows = [
            {
                "device_id": root_id,
                "domain": self.gone[root_id].domain,
                "since": self.gone[root_id].since.isoformat(),
                "behind": [self._member(device_id) for device_id in behind],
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
    integrations = folding.fold_integrations()
    folding.fold_behind_hubs()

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
          it go, in UTC) and `behind`, the devices behind it that went too,
          each with its `device_id`, `domain` and `since`.
        - `integrations`: an integration with every device of it gone, two
          or more: `config_entry_id`, `domain`, `since` (when the last went)
          and `devices`, each with its `device_id`, `domain` and `since`.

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
