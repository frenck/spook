"""Tests for resolving ESPHome devices to node names."""

from __future__ import annotations

import sys
from types import SimpleNamespace
from typing import TYPE_CHECKING

from homeassistant.helpers import device_registry as dr
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook.writing.esphome import async_builder_apps, async_nodes

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_MAC = "aa:bb:cc:dd:ee:01"
_OTHER = "aa:bb:cc:dd:ee:02"


def _entry(hass: HomeAssistant, mac: str = _MAC) -> MockConfigEntry:
    """Add an ESPHome config entry whose display name differs from its node."""
    entry = MockConfigEntry(
        domain="esphome",
        unique_id=mac,
        title="Living room",
        data={"device_name": "lamp-01", "host": "other.local", "noise_psk": "secret"},
    )
    entry.add_to_hass(hass)
    return entry


async def test_primary_device(hass: HomeAssistant) -> None:
    """Only the physical device resolves, even while offline."""
    registry = dr.async_get(hass)
    entry = _entry(hass)
    primary = registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        connections={(dr.CONNECTION_NETWORK_MAC, _MAC.upper())},
        name="Lamp",
    )
    registry.async_get_or_create_child(
        config_entry_id=entry.entry_id,
        identifiers={("esphome", f"{_MAC.upper()}_1")},
        parent_device_id=primary.id,
        name="Channel 1",
    )
    registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("esphome", f"{_MAC.upper()}_2")},
        via_device_id=primary.id,
    )
    assert async_nodes(hass) == {primary.id: "lamp-01"}
    entry.runtime_data = SimpleNamespace(
        main_device_entry_id=primary.id,
        device_info=SimpleNamespace(name="lamp-01", mac_address=_MAC.upper()),
    )
    assert async_nodes(hass) == {primary.id: "lamp-01"}
    entry.runtime_data.device_info.name = "renamed"
    assert async_nodes(hass) == {}
    entry.runtime_data.device_info.name = "lamp-01"
    entry.runtime_data.device_info.mac_address = _OTHER
    assert async_nodes(hass) == {}
    entry.runtime_data.device_info.mac_address = _MAC
    entry.runtime_data.main_device_entry_id = "another"
    assert async_nodes(hass) == {}


async def test_same_name(hass: HomeAssistant) -> None:
    """A name shared by two nodes resolves neither."""
    for mac in (_MAC, _OTHER):
        dr.async_get(hass).async_get_or_create(
            config_entry_id=_entry(hass, mac).entry_id,
            connections={(dr.CONNECTION_NETWORK_MAC, mac)},
        )
    assert async_nodes(hass) == {}


async def test_wrong_owner(hass: HomeAssistant) -> None:
    """The MAC and integration must match on the same entry."""
    other = MockConfigEntry(
        domain="test", unique_id=_MAC, data={"device_name": "other"}
    )
    other.add_to_hass(hass)
    registry = dr.async_get(hass)
    registry.async_get_or_create(
        config_entry_id=other.entry_id, connections={(dr.CONNECTION_NETWORK_MAC, _MAC)}
    )
    registry.async_get_or_create(
        config_entry_id=_entry(hass).entry_id,
        connections={(dr.CONNECTION_NETWORK_MAC, _OTHER)},
    )
    assert async_nodes(hass) == {}


@pytest.mark.parametrize(
    "name", [None, "", "Living room", "../lamp", "a_b", "-lamp", "lamp-", "a" * 32, 42]
)
async def test_no_node_name(hass: HomeAssistant, name: object) -> None:
    """Never infer a node name from the title, host or registry name."""
    entry = _entry(hass)
    hass.config_entries.async_update_entry(
        entry, data={**entry.data, "device_name": name}
    )
    dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        connections={(dr.CONNECTION_NETWORK_MAC, _MAC)},
        name="lamp",
    )
    assert async_nodes(hass) == {}


async def test_builder_apps(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Only devices known to the Supervisor app get its slug."""
    nodes = {"primary": "lamp-01", "missing": "lamp-02", "wrong": "lamp-03"}
    slug = "5c53de3b_esphome"
    dashboard = SimpleNamespace(
        last_update_success=True,
        addon_slug=slug,
        url="http://internal",
        data={
            "lamp-01": {"name": "lamp-01", "configuration": "private.yaml"},
            "lamp-03": {"name": "another"},
        },
    )
    module = "homeassistant.components.esphome.dashboard"
    monkeypatch.setitem(
        sys.modules,
        module,
        SimpleNamespace(async_get_dashboard=lambda _hass: dashboard),
    )
    assert async_builder_apps(hass, nodes) == {}
    hass.config.components.add("hassio")
    assert async_builder_apps(hass, nodes) == {"primary": slug}
    dashboard.last_update_success = False
    assert async_builder_apps(hass, nodes) == {}
    dashboard.last_update_success = True
    dashboard.addon_slug = "5c53de3b_esphome/../other"
    assert async_builder_apps(hass, nodes) == {}
    dashboard.addon_slug = slug
    dashboard.data = None
    assert async_builder_apps(hass, nodes) == {}
    monkeypatch.setitem(sys.modules, module, None)
    assert async_builder_apps(hass, nodes) == {}
