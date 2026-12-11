"""Tests for the spook__esphome_logs tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
import logging
from typing import TYPE_CHECKING

import probatio

from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import device_registry as dr
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook.ectoplasms.esphome import logs
from custom_components.spook.ectoplasms.esphome.tools.esphome_logs import SpookTool

from .conftest import HOST, MAC, NAME

if TYPE_CHECKING:
    from collections.abc import Callable

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool, FakeClient

_NAME = "spook__esphome_logs"


async def test_the_lines_come_back_plain_and_without_secrets(
    call: CallTool,
    client: FakeClient,
    hass_admin_user: MockUser,
    make_device: Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Colours go, a message of several lines splits, and a password is scrubbed."""
    # Enough is enough at three lines: the test does not wait out the clock.
    monkeypatch.setattr(logs, "MAX_LINES", 3)
    client.messages = [
        b"\x1b[0;32m[I][app:100]: Running through setup()...\x1b[0m",
        b"[C][wifi:500]: WiFi:\n  SSID: 'home'\n  password=hunter2",
        b"[D][sensor:094]: never read: the cap is reached",
    ]
    _, device = make_device()

    result = await call(
        _NAME, hass_admin_user, device_id=device.id, level="config", dump_config=True
    )

    assert not result.error
    data = result.data
    assert data["lines"] == [
        "[I][app:100]: Running through setup()...",
        "[C][wifi:500]: WiFi:",
        "  SSID: 'home'",
    ]
    assert data["stopped_early"].startswith("Stopped listening at 3 lines.")
    assert data["level"] == "config"
    assert data["device_id"] == device.id
    assert data["host"] == HOST
    assert data["name"] == NAME
    assert data["mac_address"] == MAC
    assert data["esphome_version"] == "2026.11.2"
    assert data["available"] is True
    assert "configuration dump asked for, not a reboot" in data["next"]

    # Asked at the level and with the dump, then put back to nothing: ESPHome
    # does not listen itself on this device. Nobody listens anymore.
    assert client.subscriptions == [
        {"log_level": 4, "dump_config": True},
        {"log_level": 0, "dump_config": None},
    ]
    assert not client.listeners


async def test_a_secret_on_a_line_is_scrubbed(
    call: CallTool,
    client: FakeClient,
    hass_admin_user: MockUser,
    make_device: Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A key=value pair named like a secret does not leave the house."""
    monkeypatch.setattr(logs, "MAX_LINES", 1)
    client.messages = [b"[D][mqtt:200]: password=hunter2", b"[D][x:1]: more"]
    _, device = make_device()

    result = await call(_NAME, hass_admin_user, device_id=device.id)

    assert result.data["lines"] == ["[D][mqtt:200]: password=**REDACTED**"]


async def test_the_level_esphome_listens_at_is_put_back(
    call: CallTool,
    client: FakeClient,
    hass_admin_user: MockUser,
    make_device: Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """With ESPHome's own log option on, its level is what the device goes back to."""
    monkeypatch.setattr(logs, "MAX_LINES", 1)
    monkeypatch.setattr(
        logging.getLogger("homeassistant.components.esphome.manager"),
        "level",
        logging.INFO,
    )
    client.messages = [b"[W][component:200]: took a long time", b"[D][x:1]: more"]
    _, device = make_device(options={"subscribe_logs": True})

    await call(_NAME, hass_admin_user, device_id=device.id, level="very_verbose")

    assert client.subscriptions == [
        {"log_level": 7, "dump_config": False},
        {"log_level": 4, "dump_config": None},
    ]


async def test_a_device_that_logs_nothing_says_so(
    call: CallTool,
    client: FakeClient,
    hass_admin_user: MockUser,
    make_device: Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]],
) -> None:
    """Nothing heard in the time asked is an empty list, with why it can be."""
    _, device = make_device()

    result = await call(
        _NAME, hass_admin_user, device_id=device.id, seconds=1, level="debug"
    )

    assert not result.error
    assert result.data["lines"] == []
    assert "logged nothing" in result.data["note"]
    assert "stopped_early" not in result.data
    assert not client.listeners

    # No errors or warnings is no riddle about the logger: it is good news.
    result = await call(
        _NAME, hass_admin_user, device_id=device.id, seconds=1, level="warn"
    )

    assert result.data["lines"] == []
    assert "No errors or warnings" in result.data["note"]

    # At error, warnings were never asked for: nothing said of them.
    result = await call(
        _NAME, hass_admin_user, device_id=device.id, seconds=1, level="error"
    )

    assert result.data["note"].startswith("No errors while")


async def test_a_disabled_device_is_not_called_offline(
    call: CallTool,
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    make_device: Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]],
) -> None:
    """A device put aside on purpose is said to be, not sent to check its Wi-Fi."""
    _, device = make_device(available=False)
    dr.async_get(hass).async_update_device(
        device.id, disabled_by=dr.DeviceEntryDisabler.USER
    )

    result = await call(_NAME, hass_admin_user, device_id=device.id)

    assert result.data["disabled_by"] == "user"
    assert result.data["lines"] is None
    assert "disabled in Home Assistant" in result.data["lines_reason"]


async def test_an_offline_device_is_not_listened_to(
    call: CallTool,
    client: FakeClient,
    hass_admin_user: MockUser,
    make_device: Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]],
) -> None:
    """No connection, no logs: None with the reason, and what it last told."""
    _, device = make_device(available=False)

    result = await call(_NAME, hass_admin_user, device_id=device.id)

    assert not result.error
    data = result.data
    assert data["available"] is False
    assert data["lines"] is None
    assert "not connected" in data["lines_reason"]
    assert data["esphome_version"] == "2026.11.2"
    assert not client.subscriptions


async def test_an_entry_that_does_not_run(
    call: CallTool,
    hass_admin_user: MockUser,
    make_device: Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]],
) -> None:
    """A config entry that failed to set up has nothing to listen on."""
    _, device = make_device(state=ConfigEntryState.SETUP_RETRY)

    result = await call(_NAME, hass_admin_user, device_id=device.id)

    assert result.data["available"] is None
    assert result.data["lines"] is None
    assert "setup_retry" in result.data["lines_reason"]


async def test_a_connection_that_fails_is_told(
    call: CallTool,
    client: FakeClient,
    hass_admin_user: MockUser,
    make_device: Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]],
) -> None:
    """The library's own error, when the connection is not there after all."""
    client.fails = ConnectionError("Not connected")
    _, device = make_device()

    result = await call(_NAME, hass_admin_user, device_id=device.id)

    assert result.data["lines"] is None
    assert "Not connected" in result.data["lines_reason"]


async def test_one_listener_per_device_at_a_time(
    call: CallTool,
    hass_admin_user: MockUser,
    make_device: Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]],
) -> None:
    """A second listener would set the level under the first."""
    _, device = make_device()

    first, second = await asyncio.gather(
        call(_NAME, hass_admin_user, device_id=device.id, seconds=1),
        call(_NAME, hass_admin_user, device_id=device.id, seconds=1),
    )

    assert not first.error
    assert second.error
    assert "already listens" in second.data["error"]

    # Once done, it can be asked again.
    again = await call(_NAME, hass_admin_user, device_id=device.id, seconds=1)
    assert not again.error


async def test_a_device_not_of_esphome(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    spook_tools: None,
) -> None:
    """Another integration's device, or no device at all, is refused."""
    _ = spook_tools
    other = MockConfigEntry(domain="hue")
    other.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=other.entry_id, identifiers={("hue", "lamp")}
    )

    result = await call(_NAME, hass_admin_user, device_id=device.id)
    assert result.error
    assert "not an ESPHome device" in result.data["error"]

    result = await call(_NAME, hass_admin_user, device_id="nope")
    assert result.error
    assert "no device" in result.data["error"]


def test_a_level_that_is_not_one_is_refused() -> None:
    """The levels are ESPHome's own names, nothing else."""
    with pytest.raises(probatio.Invalid):
        SpookTool.parameters({"device_id": "x", "level": "loud"})
    with pytest.raises(probatio.Invalid):
        SpookTool.parameters({"device_id": "x", "seconds": 61})
