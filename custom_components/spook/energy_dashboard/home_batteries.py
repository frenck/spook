"""Spook - Your homie. The home batteries: the ones the energy dashboard stores energy in.

A home battery stores solar or grid energy, and is run down on purpose. At
10 percent it does what it was bought for, and nobody goes out to replace
it. So it is never a low battery, wherever Spook judges one.

Which batteries those are, the energy dashboard knows: its battery sources.
Read once, and again whenever the energy settings are saved. A battery that
stores energy but is not in the energy dashboard is not known as one, and
is judged like any other battery.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.energy.data import async_get_manager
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

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

#: Sent when the energy settings name other home batteries than before.
SIGNAL_HOME_BATTERIES_CHANGED = "spook_home_batteries_changed"

# What the battery sources of the energy settings name, entities and
# statistics alike. Empty until read, and without an energy dashboard.
DATA_HOME_BATTERIES: HassKey[frozenset[str]] = HassKey("spook_home_batteries")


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


async def _async_read(hass: HomeAssistant) -> None:
    """Read the home batteries again, and say so when they changed.

    Without the energy integration there is no energy dashboard, and no
    home battery in it.
    """
    preferences: Mapping[str, Any] = {}
    if "energy" in hass.config.components:
        preferences = (await async_get_manager(hass)).data or {}

    names = home_battery_names(preferences)
    if names == hass.data.get(DATA_HOME_BATTERIES, frozenset()):
        return

    hass.data[DATA_HOME_BATTERIES] = names
    async_dispatcher_send(hass, SIGNAL_HOME_BATTERIES_CHANGED)


async def async_setup_home_batteries(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Read the home batteries, and again whenever the energy settings are saved.

    Returns what stops that, and forgets them.
    """
    await _async_read(hass)

    async def _async_settings_saved() -> None:
        await _async_read(hass)

    stop = async_dispatcher_connect(
        hass, SIGNAL_ENERGY_SETTINGS_SAVED, _async_settings_saved
    )
    if "energy" in hass.config.components:
        await async_follow_energy_settings(hass)

    @callback
    def _async_stop() -> None:
        stop()
        hass.data.pop(DATA_HOME_BATTERIES, None)

    return _async_stop


@callback
def async_home_batteries(hass: HomeAssistant) -> dict[str, list[str]]:
    """Return the home batteries the way a frontend reads them, sorted.

    `devices`, and `entities` for what the energy settings name: an entity
    without a device is a home battery on its own.
    """
    return {
        "devices": sorted(async_home_battery_devices(hass)),
        "entities": sorted(hass.data.get(DATA_HOME_BATTERIES, frozenset())),
    }


@callback
def async_home_battery_devices(hass: HomeAssistant) -> frozenset[str]:
    """Return the devices that are a home battery.

    The device of anything a battery source of the energy settings names, so
    every battery sensor of that device counts, not only the meters. A
    statistic that is no entity, like one an integration imports, has no
    device to give.

    Cheap: a registry lookup per name, of the handful the settings hold, and
    no reading of the energy settings themselves.
    """
    registry = er.async_get(hass)
    return frozenset(
        entry.device_id
        for name in hass.data.get(DATA_HOME_BATTERIES, frozenset())
        if (entry := registry.async_get(name)) is not None
        and entry.device_id is not None
    )
