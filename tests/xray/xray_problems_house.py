"""A home with every kind of problem Rooms marks, for X-ray's Problems.

Shared by the tests of the backend and, through
`tests/xray/xray_problems_cases.json`, by the panel's: both read this very home,
so Rooms and Problems cannot count it apart.

The ground floor has the kitchen, the hall and the porch, the first floor
the attic:

- Kitchen: a lamp; a sensor whose battery is low; a plug that is switched
  off while the router's twin of it is not reachable; a Zigbee stick that is
  not reachable, with a bulb behind it.
- Hall: a TV that is not reachable while its twin says its battery is low,
  both at once; a door sensor that is not reachable.
- Porch, marked outside: a doorbell that is not reachable. Outside is a
  room all the same: it counts like any other.
- Attic: a switched off heater; a thermostat whose twin says low on its own.
- No room yet: a remote whose battery is low, and a weather service that
  is down. A service is drawn nowhere, so it is never one not reachable.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.const import PERCENTAGE, STATE_ON, STATE_UNAVAILABLE
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
)

from custom_components.spook.base.settings import async_get_settings

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

#: What Rooms counts in each room, by area ID, `null` for no room yet.
EXPECTED: Final[dict[str, dict[str, int]]] = {
    "kitchen": {"total": 5, "unreachable": 2, "low": 1},
    "hall": {"total": 2, "unreachable": 2, "low": 0},
    "porch": {"total": 1, "unreachable": 1, "low": 0},
    "attic": {"total": 2, "unreachable": 0, "low": 1},
    "null": {"total": 1, "unreachable": 0, "low": 1},
}

#: What Rooms counts on each floor, by floor ID: the sum of its rooms.
EXPECTED_FLOORS: Final[dict[str, dict[str, int]]] = {
    "ground": {"total": 8, "unreachable": 5, "low": 1},
    "first": {"total": 2, "unreachable": 0, "low": 1},
}


def _mac(number: int) -> set[tuple[str, str]]:
    """Return a network connection, the same for the twins that share it."""
    return {(dr.CONNECTION_NETWORK_MAC, f"aa:bb:cc:dd:ee:{number:02x}")}


# The home is its registries: nothing to ask it but its devices.
# pylint: disable-next=too-few-public-methods
class ProblemsHouse:
    """The home, put in the registries, with its devices by name."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Put the home in the registries, and its states in place.

        Await `hass.async_block_till_done()` after: the entities of a switched
        off device follow it a turn of the event loop later.
        """
        self._hass = hass
        self._entries: dict[str, MockConfigEntry] = {}
        self._domains: dict[str, str] = {}
        self.devices: dict[str, str] = {}

        floors = fr.async_get(hass)
        ground = floors.async_create("Ground", level=0).floor_id
        first = floors.async_create("First", level=1).floor_id
        areas = ar.async_get(hass)
        areas.async_create("Kitchen", floor_id=ground)
        areas.async_create("Hall", floor_id=ground)
        porch = areas.async_create("Porch", floor_id=ground).id
        areas.async_create("Attic", floor_id=first)
        async_get_settings(hass).async_set_outside("area", porch, outside=True)

        self._device("Lamp", "zha", area="kitchen")
        self._entity("Lamp", "light", "lamp", STATE_ON)
        self._device("Sensor", "zha", area="kitchen")
        self._battery("Sensor", "sensor_battery", "10")

        # Switched off, while the router's twin of it is not reachable.
        self._device("Plug", "shelly", area="kitchen", connections=_mac(1))
        self._entity("Plug", "switch", "plug", STATE_ON)
        self._device("Plug router", "unifi", connections=_mac(1))
        self._entity("Plug router", "sensor", "plug_router", STATE_UNAVAILABLE)

        self._device("Stick", "zha", area="kitchen")
        self._entity("Stick", "sensor", "stick", STATE_UNAVAILABLE)
        self._device("Bulb", "zha", area="kitchen", via=self.devices["Stick"])
        self._entity("Bulb", "light", "bulb", STATE_ON)

        # Not reachable, while its twin says its battery is low.
        self._device("TV", "esphome", area="hall", connections=_mac(2))
        self._entity("TV", "media_player", "tv", STATE_UNAVAILABLE)
        self._device("TV remote", "unifi", connections=_mac(2))
        self._battery("TV remote", "tv_remote_battery", "8")
        self._device("Door", "zha", area="hall")
        self._entity("Door", "binary_sensor", "door", STATE_UNAVAILABLE)

        self._device("Doorbell", "zha", area="porch")
        self._entity("Doorbell", "binary_sensor", "doorbell", STATE_UNAVAILABLE)

        self._device("Heater", "zha", area="attic")
        self._entity("Heater", "climate", "heater", "heat")
        # The thermostat's twin says low on its own, without a level.
        self._device("Thermostat", "shelly", area="attic", connections=_mac(3))
        self._entity("Thermostat", "climate", "thermostat", "heat")
        self._device("Thermostat radio", "unifi", connections=_mac(3))
        self._entity(
            "Thermostat radio",
            "binary_sensor",
            "thermostat_battery",
            STATE_ON,
            original_device_class="battery",
        )

        self._device("Remote", "zha")
        self._battery("Remote", "remote_battery", "5")
        self._device("Weather", "met", entry_type=dr.DeviceEntryType.SERVICE)
        self._entity("Weather", "weather", "home", STATE_UNAVAILABLE)

        # Switched off the way the device page does it. Its entities follow
        # once the event loop had a turn.
        registry = dr.async_get(hass)
        for name in ("Plug", "Heater"):
            registry.async_update_device(
                self.devices[name], disabled_by=dr.DeviceEntryDisabler.USER
            )

    def _entry(self, domain: str) -> MockConfigEntry:
        if domain not in self._entries:
            self._entries[domain] = MockConfigEntry(domain=domain)
            self._entries[domain].add_to_hass(self._hass)
        return self._entries[domain]

    def _device(
        self,
        name: str,
        domain: str,
        *,
        area: str | None = None,
        via: str | None = None,
        **kwargs: Any,
    ) -> None:
        registry = dr.async_get(self._hass)
        device = registry.async_get_or_create(
            config_entry_id=self._entry(domain).entry_id,
            identifiers={(domain, name.lower().replace(" ", "_"))},
            name=name,
            via_device_id=via,
            **kwargs,
        )
        if area is not None:
            registry.async_update_device(device.id, area_id=area)
        self.devices[name] = device.id
        self._domains[name] = domain

    def _entity(
        self, device: str, domain: str, key: str, state: str, **kwargs: Any
    ) -> str:
        integration = self._domains[device]
        entry = er.async_get(self._hass).async_get_or_create(
            domain,
            integration,
            key,
            config_entry=self._entry(integration),
            device_id=self.devices[device],
            suggested_object_id=key,
            **kwargs,
        )
        self._hass.states.async_set(entry.entity_id, state)
        return entry.entity_id

    def _battery(self, device: str, key: str, level: str) -> None:
        self._entity(
            device,
            "sensor",
            key,
            level,
            original_device_class="battery",
            unit_of_measurement=PERCENTAGE,
        )


def by_name(overview: dict[str, Any], devices: dict[str, str]) -> dict[str, Any]:
    """Return an overview with every device ID its name: the same every run.

    What the panel's half of the cases reads.
    """
    names = {device_id: name for name, device_id in devices.items()}

    def named(value: Any) -> Any:
        if isinstance(value, str):
            return names.get(value, value)
        if isinstance(value, list):
            return [named(item) for item in value]
        if isinstance(value, dict):
            # Problems keys its devices by ID: those keys get the name too.
            return {names.get(key, key): named(item) for key, item in value.items()}
        return value

    return named(overview)
