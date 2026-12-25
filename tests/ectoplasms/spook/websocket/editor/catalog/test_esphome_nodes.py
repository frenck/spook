"""ESPHome navigation does not need connection details or firmware contents."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.helpers import device_registry as dr
from pytest_homeassistant.common import MockConfigEntry

from tests.ectoplasms.spook.websocket.editor.requests import ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket

    from homeassistant.core import HomeAssistant


async def test_esphome_nodes(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Resolve each request from the current registry without leaking secrets."""
    request = {"type": "spook/editor/esphome_nodes"}
    assert (await ask(client, request))["result"] == {"nodes": {}, "builders": {}}
    mac = "aa:bb:cc:dd:ee:ff"
    entry = MockConfigEntry(
        domain="esphome",
        unique_id=mac,
        data={"device_name": "lamp", "host": "hidden.local", "noise_psk": "private"},
    )
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        connections={(dr.CONNECTION_NETWORK_MAC, mac)},
        name="Desk light",
    )
    assert (await ask(client, request))["result"] == {
        "nodes": {device.id: "lamp"},
        "builders": {},
    }
    hass.config_entries.async_update_entry(entry, data={"device_name": "desk"})
    assert (await ask(client, request))["result"]["nodes"] == {device.id: "desk"}
