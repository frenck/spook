"""Tests for the spook__zha_network tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from tests.tool_helpers import SPOOK_CREDIT

from ..conftest import CEILING, COORDINATOR, DEVICES, LAMP, SENSOR, device_id
from .conftest import OLD_STICK

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant

    from ..conftest import FakeApplication
    from .conftest import CallTool

_NAME = "spook__zha_network"


async def test_the_unavailable_devices_by_default(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """Only the device ZHA lost, with the network it is on."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    data = result.data
    assert data["networks"] == [
        {
            "entry_id": network.entry_id,
            "title": "Zigbee",
            "state": "loaded",
            "radio_type": "ezsp",
            "coordinator": {
                "ieee": str(COORDINATOR),
                "manufacturer": "Radios & Co",
                "model": "Stick",
            },
            "channel": 15,
            "pan_id": "0x1A62",
            "extended_pan_id": "dd:dd:dd:dd:dd:dd:dd:dd",
            "newest_backup": "2026-12-01T03:00:00+00:00",
            # The coordinator is not one of them.
            "device_count": 3,
            "router_count": 2,
            "end_device_count": 1,
            "unavailable_count": 1,
        }
    ]
    assert data["total"] == 1

    (ceiling,) = data["devices"]
    last_seen = ceiling.pop("last_seen")
    assert ceiling == {
        "device_id": device_id(hass, CEILING),
        "name": "Lamps & Co Ceiling",
        "ieee": str(CEILING),
        "device_type": "router",
        "power_source": "mains",
        "available": False,
        "lqi": 120,
    }
    # Two days ago, in UTC.
    assert last_seen.endswith("+00:00")
    # No RSSI measured: left out, not None.
    assert "rssi" not in ceiling
    assert "spook__zha_device" in data["next"]


@pytest.mark.parametrize(
    ("wanted", "expected"),
    [
        ("all", [LAMP, SENSOR, CEILING]),
        ("routers", [LAMP, CEILING]),
        ("end_devices", [SENSOR]),
    ],
)
async def test_the_filters(
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    wanted: str,
    expected: list[object],
) -> None:
    """Each filter takes the devices of its kind, sorted by IEEE address."""
    _ = network
    result = await call(_NAME, hass_admin_user, filter=wanted)

    assert [row["ieee"] for row in result.data["devices"]] == [
        str(ieee) for ieee in expected
    ]
    assert result.data["total"] == len(expected)


async def test_paging(
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """A page says where the next one starts; the last one says nothing more."""
    _ = network
    first = await call(_NAME, hass_admin_user, filter="all", limit=2)

    assert [row["ieee"] for row in first.data["devices"]] == [str(LAMP), str(SENSOR)]
    assert first.data["total"] == len(DEVICES)
    assert "an offset of 2" in first.data["next"]

    last = await call(_NAME, hass_admin_user, filter="all", limit=2, offset=2)

    assert [row["ieee"] for row in last.data["devices"]] == [str(CEILING)]
    assert "offset" not in last.data["next"]


async def test_an_offset_past_the_end(
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """Past the end is told, not an empty list that looks like a healthy network."""
    _ = network
    result = await call(_NAME, hass_admin_user, filter="all", offset=10)

    assert result.data["devices"] == []
    assert result.data["next"] == (
        "The offset 10 is past the end: there are 3 devices with filter "
        "'all'. Ask again with a lower offset."
    )


async def test_nothing_unavailable(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """Every device there: nothing to look at, said so."""
    _ = network
    ceiling = hass.data["zha"].gateway_proxy.gateway.get_device(CEILING)
    ceiling.available = True

    result = await call(_NAME, hass_admin_user)

    assert result.data["devices"] == []
    assert result.data["networks"][0]["unavailable_count"] == 0
    assert result.data["next"] == "Nothing more to look at."


@pytest.fixture
def application_without_backup(application: FakeApplication) -> FakeApplication:
    """Return the network, without a backup taken."""
    application.backups.backups.clear()
    return application


async def test_no_backup_is_left_out(
    call: CallTool,
    hass_admin_user: MockUser,
    application_without_backup: FakeApplication,
    network: MockConfigEntry,
) -> None:
    """A network never backed up has no backup time, not a made-up one."""
    _ = (application_without_backup, network)
    result = await call(_NAME, hass_admin_user)

    assert "newest_backup" not in result.data["networks"][0]


async def test_zha_not_loaded(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """A network that does not run is told, never an empty list."""
    assert await hass.config_entries.async_unload(network.entry_id)
    await hass.async_block_till_done()
    # The domain stays loaded, so the tool is still on offer.
    assert "zha" in hass.config.components

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["networks"] == [
        {
            "entry_id": network.entry_id,
            "title": "Zigbee",
            "state": "not_loaded",
            "config_entry_state": "not_loaded",
            "error": (
                "Spook could not look at this network: ZHA is not loaded, or "
                "has no gateway running."
            ),
        }
    ]
    assert result.data["devices"] == []
    assert "could not read" in result.data["next"]


async def test_zha_not_set_up(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    spook_tools: None,
) -> None:
    """No ZHA at all: nothing to look at, said so."""
    _ = spook_tools
    hass.config.components.add("zha")

    result = await call(_NAME, hass_admin_user)

    assert result.data == {
        "networks": [],
        "next": (
            "Nothing to look at: ZHA is not set up in this house, or it is disabled."
        ),
        "credit": SPOOK_CREDIT,
    }


async def test_for_administrators_only(
    call: CallTool,
    hass_read_only_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """Someone who is not an administrator gets nothing."""
    _ = network
    result = await call(_NAME, hass_read_only_user)

    assert result.error
    assert result.data == {"error": "Spook's tools are for administrators only."}


async def test_an_old_coordinator_is_a_device(
    call: CallTool,
    hass_admin_user: MockUser,
    application_with_old_stick: FakeApplication,
    network: MockConfigEntry,
) -> None:
    """Only the active coordinator is Home Assistant's own radio, left out."""
    _ = (application_with_old_stick, network)
    result = await call(_NAME, hass_admin_user)

    assert result.data["networks"][0]["device_count"] == len(DEVICES) + 1
    unavailable = [row["ieee"] for row in result.data["devices"]]
    assert unavailable == [str(CEILING), str(OLD_STICK)]
    assert result.data["devices"][1]["device_type"] == "coordinator"
