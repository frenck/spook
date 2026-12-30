"""Which home this is, and where else it can be reached."""

from __future__ import annotations

import re
import sys
from types import ModuleType
from typing import TYPE_CHECKING, Any
from unittest.mock import Mock, patch

import pytest

from homeassistant.components.network.network import async_get_loaded_network
from homeassistant.core_config import async_process_ha_core_config
from homeassistant.helpers import instance_id

from custom_components.spook.base.settings import VSCODE_ACCESS, async_get_settings
from custom_components.spook.ectoplasms.spook.editor.addresses import (
    DATA_STARTS,
    KEPT_STARTS,
    STORAGE_KEY,
    async_remove_editor_starts,
)

from tests.ectoplasms.spook.websocket.editor.requests import ADDRESSES, CHECK, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")

BEFORE = "a" * 32
NEVER = "b" * 32


async def _ask(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, **seen: str
) -> dict[str, Any]:
    """Ask on a connection of its own, the way every window does."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    return (await ask(client, {**ADDRESSES, **seen}))["result"]


def _restart(hass: HomeAssistant) -> None:
    """Home Assistant starts over with only what was written down."""
    del hass.data[DATA_STARTS]


async def test_same_running_home(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
    editor_home: ConfigEntry,
) -> None:
    """Every connection hears the same start, also after Spook reloaded."""
    first = await _ask(hass, hass_ws_client)
    assert first["id"] == await instance_id.async_get(hass)
    assert re.fullmatch(r"[0-9a-f]{32}", first["start"])
    assert "knows" not in first

    assert await hass.config_entries.async_reload(editor_home.entry_id)
    second = await _ask(hass, hass_ws_client, seen=first["start"])
    assert second["start"] == first["start"]
    assert second["knows"] is True

    # Only the made up IDs. No times, and nothing about who asked.
    assert hass_storage[STORAGE_KEY]["data"] == {"starts": [first["start"]]}


async def test_after_a_restart(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """A home knows its own earlier starts, and has a new one."""
    first = await _ask(hass, hass_ws_client)
    _restart(hass)
    second = await _ask(hass, hass_ws_client, seen=first["start"])
    assert second["id"] == first["id"]
    assert second["start"] != first["start"]
    assert second["knows"] is True


async def test_put_back_or_copied(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
) -> None:
    """Storage from before a start does not know that start."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "minor_version": 1,
        "key": STORAGE_KEY,
        "data": {"starts": [BEFORE]},
    }
    assert (await _ask(hass, hass_ws_client, seen=BEFORE))["knows"] is True
    assert (await _ask(hass, hass_ws_client, seen=NEVER))["knows"] is False


async def test_only_the_last_starts(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
) -> None:
    """The oldest start goes first."""
    kept = [f"{number:032x}" for number in range(KEPT_STARTS)]
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "minor_version": 1,
        "key": STORAGE_KEY,
        "data": {"starts": kept},
    }
    result = await _ask(hass, hass_ws_client, seen=kept[0])
    assert result["knows"] is False
    assert hass_storage[STORAGE_KEY]["data"]["starts"] == [*kept[1:], result["start"]]


async def test_unreadable_starts(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
) -> None:
    """A broken file says nothing about the start, so neither does Spook."""
    hass_storage[STORAGE_KEY] = {
        "version": 99,
        "minor_version": 1,
        "key": STORAGE_KEY,
        "data": {"starts": [BEFORE]},
    }
    assert "knows" not in await _ask(hass, hass_ws_client, seen=BEFORE)


@pytest.mark.parametrize("seen", ["", "A" * 32, "a" * 33, "a" * 32 + "\n", 1])
async def test_not_a_start(client: MockHAClientWebSocket, seen: object) -> None:
    """Only something that can be a start is looked up."""
    answer = await ask(client, {**ADDRESSES, "seen": seen})
    assert answer["error"]["code"] == "invalid_format"


async def test_where_the_home_is(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """The local address, then the external one, then the one of the cloud."""
    async_get_settings(hass).async_set(choices={VSCODE_ACCESS: "anywhere"})
    await async_process_ha_core_config(
        hass,
        {
            "internal_url": "http://homeassistant.local:8123",
            "external_url": "https://home.example.com",
        },
    )
    known = ["http://homeassistant.local:8123", "https://home.example.com"]
    assert (await _ask(hass, hass_ws_client))["addresses"] == known

    # The library of the cloud does not install everywhere the tests run.
    library = "homeassistant.components.cloud"
    cloud = ModuleType(library)
    cloud.CloudNotAvailable = type("CloudNotAvailable", (Exception,), {})
    cloud.async_remote_ui_url = Mock(return_value="https://test.ui.nabu.casa")
    hass.config.components.add("cloud")
    with patch.dict(sys.modules, {library: cloud}):
        assert (await _ask(hass, hass_ws_client))["addresses"] == [
            *known,
            "https://test.ui.nabu.casa",
        ]
        cloud.async_remote_ui_url.side_effect = cloud.CloudNotAvailable
        assert (await _ask(hass, hass_ws_client))["addresses"] == known

        # A home that takes VS Code from its own network only names no other.
        for access in ("home_network_tailscale", "home_network"):
            async_get_settings(hass).async_set(choices={VSCODE_ACCESS: access})
            cloud.async_remote_ui_url.side_effect = None
            assert (await _ask(hass, hass_ws_client))["addresses"] == known[:1]


@pytest.mark.parametrize(
    ("name", "address", "use_ssl", "known"),
    [
        ("tailscale0", "100.64.0.1", False, ["http://100.64.0.1:8123"]),
        ("tailscale0", "100.127.255.254", False, ["http://100.127.255.254:8123"]),
        # The certificate of Home Assistant is for another address.
        ("tailscale0", "100.64.0.1", True, []),
        # Of an internet provider.
        ("eth0", "100.64.0.1", False, []),
        # These are on the internet.
        ("tailscale0", "100.63.255.255", False, []),
        ("tailscale0", "100.128.0.1", False, []),
        ("tailscale0", "192.168.1.10", False, []),
    ],
)
async def test_address_in_tailscale(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    name: str,
    address: str,
    use_ssl: bool,  # noqa: FBT001
    known: list[str],
) -> None:
    """The adapter of the Tailscale app, which Home Assistant does not use."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    hass.config.api = Mock(local_ip="127.0.0.1", port=8123, use_ssl=use_ssl)
    adapter = {
        "name": name,
        "enabled": False,
        "ipv4": [{"address": address, "network_prefix": 32}],
        "ipv6": [],
    }
    with patch.object(async_get_loaded_network(hass), "adapters", [adapter]):
        for access in ("anywhere", "home_network_tailscale"):
            async_get_settings(hass).async_set(choices={VSCODE_ACCESS: access})
            assert (await ask(client, ADDRESSES))["result"]["addresses"] == known

        async_get_settings(hass).async_set(choices={VSCODE_ACCESS: "home_network"})
        assert (await ask(client, ADDRESSES))["result"]["addresses"] == []


@pytest.mark.parametrize(
    "local",
    [
        "http://100.64.0.1:8123",
        "http://[fd7a:115c:a1e0::1]:8123",
        "https://home.tail1234.ts.net",
    ],
)
async def test_local_address_in_tailscale(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, local: str
) -> None:
    """Not named by a home that does not take VS Code from there."""
    await async_process_ha_core_config(hass, {"internal_url": local})
    for access, known in (
        ("anywhere", [local]),
        ("home_network_tailscale", [local]),
        ("home_network", []),
    ):
        async_get_settings(hass).async_set(choices={VSCODE_ACCESS: access})
        assert (await _ask(hass, hass_ws_client))["addresses"] == known


async def test_removing_spook(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
) -> None:
    """Nothing stays behind."""
    await _ask(hass, hass_ws_client)
    await async_remove_editor_starts(hass)
    assert STORAGE_KEY not in hass_storage
