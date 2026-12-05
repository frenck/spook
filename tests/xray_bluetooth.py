"""A home that hears Bluetooth, for X-ray's link tests.

Home Assistant's Bluetooth is real: its manager, its pick of the best
scanner, and a config entry per scanner made by its own flow. Its local
adapter is the one Home Assistant's own tests stand in for (the
`enable_bluetooth` fixture). The proxies are Home Assistant's own fake
remote scanner, registered the way ESPHome registers one, and they hear
the advertisements Home Assistant's own Bluetooth tests inject.
"""

from __future__ import annotations

import time
from typing import TYPE_CHECKING

from pytest_homeassistant.common import MockConfigEntry
from pytest_homeassistant.components.bluetooth import (
    FakeRemoteScanner,
    generate_advertisement_data,
    generate_ble_device,
)

from homeassistant.components import bluetooth
from homeassistant.helpers import device_registry as dr

if TYPE_CHECKING:
    from habluetooth import BaseHaScanner

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

#: The local adapter of the `enable_bluetooth` fixture.
LOCAL_ADAPTER = "00:00:00:00:00:01"


class Bluetooth:
    """Proxies, devices, and what each proxy hears."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Get ready. Bluetooth itself is set up by `enable_bluetooth`."""
        self.hass = hass
        self.registry = dr.async_get(hass)
        self._devices_entry = MockConfigEntry(domain="test", title="Sensors")
        self._devices_entry.add_to_hass(hass)
        # What ESPHome calls when a proxy disconnects, per proxy.
        self._disconnect: dict[str, list[CALLBACK_TYPE]] = {}
        # The ESPHome entry and device of each proxy, by its address.
        self._esphome: dict[str, tuple[str, str]] = {}

    async def proxy(self, source: str, name: str) -> FakeRemoteScanner:
        """Add a Bluetooth proxy, the way ESPHome adds one.

        Its own ESPHome entry and device, and its scanner registered with
        both, so Home Assistant's Bluetooth makes it an entry of its own.
        Again for a proxy that went offline: it comes back online, on the
        same entries.
        """
        if (known := self._esphome.get(source)) is None:
            esphome = MockConfigEntry(domain="esphome", title=name)
            esphome.add_to_hass(self.hass)
            esphome_device = self.registry.async_get_or_create(
                config_entry_id=esphome.entry_id,
                identifiers={("esphome", name)},
                name=name,
            )
            known = self._esphome[source] = (esphome.entry_id, esphome_device.id)
        esphome_entry_id, esphome_device_id = known
        scanner = FakeRemoteScanner(source, name, None, connectable=True)
        self._disconnect[source] = [
            bluetooth.async_register_scanner(
                self.hass,
                scanner,
                source_domain="esphome",
                source_model="ESP32",
                source_config_entry_id=esphome_entry_id,
                source_device_id=esphome_device_id,
            ),
            scanner.async_setup(),
        ]
        await self.hass.async_block_till_done(wait_background_tasks=True)
        return scanner

    def device(
        self,
        address: str,
        name: str,
        *,
        connection: str | None = None,
        integration: str | None = None,
    ) -> str:
        """Add a device Home Assistant has, by its Bluetooth address.

        Of the sensors' integration, or of an integration of its own.
        """
        entry = self._devices_entry
        if integration is not None:
            entry = MockConfigEntry(domain=integration, title=name)
            entry.add_to_hass(self.hass)
        return self.registry.async_get_or_create(
            config_entry_id=entry.entry_id,
            connections={(dr.CONNECTION_BLUETOOTH, connection or address)},
            name=name,
        ).id

    def entry_of(self, source: str) -> str:
        """Return the entry Home Assistant's Bluetooth made for a scanner."""
        entry = self.hass.config_entries.async_entry_for_domain_unique_id(
            "bluetooth", source
        )
        assert entry is not None
        return entry.entry_id

    def device_of(self, source: str) -> str:
        """Return the device of a scanner, as Home Assistant's Bluetooth made it."""
        device = self.registry.async_get_device_by_connection(
            (dr.CONNECTION_BLUETOOTH, source), self.entry_of(source)
        )
        assert device is not None
        return device.id

    @staticmethod
    def hears(
        scanner: BaseHaScanner, address: str, rssi: int, *, at: float | None = None
    ) -> None:
        """Have a scanner hear one advertisement of an address.

        Through Home Assistant's own injection, which takes the local
        adapter as well as a proxy: both hear through the same method.
        """
        FakeRemoteScanner.inject_advertisement(
            scanner,  # type: ignore[arg-type]
            generate_ble_device(address, None),
            # Nothing in it an integration of Home Assistant would match.
            generate_advertisement_data(rssi=rssi),
            time.monotonic() if at is None else at,
        )

    def offline(self, source: str) -> None:
        """Have a proxy go offline, the way ESPHome lets go of its scanner.

        Its entry of Home Assistant's Bluetooth stays: the proxy is set up,
        only not there.
        """
        for disconnect in self._disconnect.pop(source):
            disconnect()

    def stop(self) -> None:
        """Have every proxy go offline."""
        for source in list(self._disconnect):
            self.offline(source)
