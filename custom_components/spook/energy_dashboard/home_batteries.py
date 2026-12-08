"""Spook - Your homie. The home batteries: the ones the energy dashboard stores energy in.

A home battery stores solar or grid energy, and is run down on purpose. At
10 percent it does what it was bought for, and nobody goes out to replace
it. So it is never a low battery, wherever Spook judges one.

Which batteries those are, the energy dashboard knows: its battery sources.
Read once, again whenever the energy settings are saved or the energy
integration loads after Spook, and their devices again whenever one of
those entities moves to another device or comes or goes. A battery that
stores energy but is not in the energy dashboard is not known as one, and
is judged like any other battery.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from homeassistant.components.energy.data import async_get_manager
from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.dispatcher import (
    async_dispatcher_connect,
    async_dispatcher_send,
)
from homeassistant.util.hass_dict import HassKey

from .preferences import SIGNAL_ENERGY_SETTINGS_SAVED, async_follow_energy_settings

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant

#: Sent when the home batteries, or their devices, are others than before.
SIGNAL_HOME_BATTERIES_CHANGED = "spook_home_batteries_changed"


@dataclass(frozen=True, slots=True)
class HomeBatteries:
    """What the battery sources of the energy settings name, and their devices."""

    names: frozenset[str] = frozenset()
    devices: frozenset[str] = frozenset()


# Empty until read, and without an energy dashboard.
DATA_HOME_BATTERIES: HassKey[HomeBatteries] = HassKey("spook_home_batteries")


def _named_in(value: Any) -> set[str]:
    """Return every entity and statistic a part of the energy settings names.

    By the names of the settings: a key beginning `stat_` holds a statistic
    ID, one beginning `entity_` an entity ID. Also inside `power_config`, so
    a meter Home Assistant adds to a battery later is found without a change
    here.
    """
    found: set[str] = set()
    if isinstance(value, list):
        for item in value:
            found |= _named_in(item)
    elif isinstance(value, dict):
        for key, setting in value.items():
            if key.startswith(("stat_", "entity_")) and isinstance(setting, str):
                found.add(setting)
            else:
                found |= _named_in(setting)
    return found


def home_battery_names(preferences: Mapping[str, Any]) -> frozenset[str]:
    """Return what the battery sources of the energy settings name."""
    return frozenset(
        name
        for source in preferences.get("energy_sources") or []
        if source.get("type") == "battery"
        for name in _named_in(source)
    )


@callback
def _async_known(hass: HomeAssistant) -> HomeBatteries:
    """Return the home batteries as last read, none before that."""
    return hass.data.get(DATA_HOME_BATTERIES, HomeBatteries())


@callback
def _async_note(hass: HomeAssistant, names: frozenset[str]) -> None:
    """Keep the home batteries and their devices, and say so when they changed.

    The device of anything a battery source names, so every battery sensor of
    that device counts, not only the meters. A statistic that is no entity,
    like one an integration imports, has no device to give.
    """
    registry = er.async_get(hass)
    devices = frozenset(
        entry.device_id
        for name in names
        if (entry := registry.async_get(name)) is not None
        and entry.device_id is not None
    )

    known = HomeBatteries(names, devices)
    if known == _async_known(hass):
        return

    hass.data[DATA_HOME_BATTERIES] = known
    async_dispatcher_send(hass, SIGNAL_HOME_BATTERIES_CHANGED)


async def _async_read(hass: HomeAssistant) -> None:
    """Read the energy settings again for the home batteries.

    Without the energy integration there is no energy dashboard, and no
    home battery in it.
    """
    preferences: Mapping[str, Any] = {}
    if "energy" in hass.config.components:
        preferences = (await async_get_manager(hass)).data or {}

    _async_note(hass, home_battery_names(preferences))


async def async_setup_home_batteries(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Read the home batteries, and again whenever they can have changed.

    Returns what stops that, and forgets them.
    """

    async def _async_follow() -> None:
        await _async_read(hass)
        await async_follow_energy_settings(hass)

    @callback
    def _async_energy_loaded(event: Event[Mapping[str, Any]]) -> None:
        """Read what the energy integration has, once it loads after Spook."""
        if event.data["component"] == "energy":
            hass.async_create_task(_async_follow(), eager_start=True)

    @callback
    def _async_names_moved(data: Mapping[str, Any]) -> bool:
        """Return whether a change to an entity is one the batteries name."""
        names = _async_known(hass).names
        return data["entity_id"] in names or data.get("old_entity_id") in names

    @callback
    def _async_entity_changed(_event: Event[Mapping[str, Any]]) -> None:
        """Find the devices again: one of the meters moved, came or went."""
        _async_note(hass, _async_known(hass).names)

    async def _async_settings_saved() -> None:
        await _async_read(hass)

    stops = [
        async_dispatcher_connect(
            hass, SIGNAL_ENERGY_SETTINGS_SAVED, _async_settings_saved
        ),
        hass.bus.async_listen(EVENT_COMPONENT_LOADED, _async_energy_loaded),
        hass.bus.async_listen(
            er.EVENT_ENTITY_REGISTRY_UPDATED,
            _async_entity_changed,
            event_filter=_async_names_moved,
        ),
    ]

    if "energy" in hass.config.components:
        await _async_follow()

    @callback
    def _async_stop() -> None:
        while stops:
            stops.pop()()
        hass.data.pop(DATA_HOME_BATTERIES, None)

    return _async_stop


@callback
def async_home_batteries(hass: HomeAssistant) -> dict[str, list[str]]:
    """Return the home batteries the way a frontend reads them, sorted.

    `devices`, and `entities` for what the energy settings name: an entity
    without a device is a home battery on its own.
    """
    known = _async_known(hass)
    return {"devices": sorted(known.devices), "entities": sorted(known.names)}


@callback
def async_home_battery_devices(hass: HomeAssistant) -> frozenset[str]:
    """Return the devices that are a home battery.

    Cheap: kept, not read from the energy settings or the registry per ask.
    """
    return _async_known(hass).devices
