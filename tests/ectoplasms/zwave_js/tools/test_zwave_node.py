"""Tests for the spook__zwave_node tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.helpers import device_registry as dr
import pytest

from ..conftest import device_id
from .conftest import ASLEEP, DEAD, QUIET_STATISTICS, set_node

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

_NAME = "spook__zwave_node"
FRONT_DOOR, KITCHEN, GARDEN = 2, 3, 4

# A node that left the network since a route went through it.
GONE = 9

BATTERY = 128
NOTIFICATION = 113
MAINS_DISCONNECTED, MAINS_RECONNECTED = 2, 3
COMMANDS_TX = 12
RSSI = -71
RTT = 35.5

BATTERY_CLASS = {"id": BATTERY, "name": "Battery", "version": 1, "isSecure": False}


def _battery_level(level: int) -> dict[str, object]:
    """Return the battery level value, as Z-Wave JS sends it."""
    return {
        "commandClass": BATTERY,
        "commandClassName": "Battery",
        "endpoint": 0,
        "property": "level",
        "propertyName": "level",
        "metadata": {"type": "number", "readable": True, "writeable": False},
        "value": level,
    }


async def test_one_node_in_depth(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """What the node is, how it is powered, and how the network reaches it."""
    set_node(
        network,
        GARDEN,
        firmwareVersion="1.2",
        highestSecurityClass=1,
        isListening=False,
        isRouting=True,
        deviceConfig={"manufacturer": "Aeotec", "label": "ZW100"},
        values=[_battery_level(87)],
        endpoints=[{"nodeId": GARDEN, "index": 0, "commandClasses": [BATTERY_CLASS]}],
        statistics={
            **QUIET_STATISTICS,
            "commandsTX": COMMANDS_TX,
            "rssi": RSSI,
            "rtt": RTT,
            "lwr": {"protocolDataRate": 3, "repeaters": [KITCHEN, GONE]},
        },
    )

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, GARDEN))

    assert not result.error
    data = result.data
    assert data["device_id"] == device_id(hass, GARDEN)
    assert data["node_id"] == GARDEN
    assert data["status"] == "alive"
    assert data["interview_complete"] is True
    assert data["manufacturer"] == "Aeotec"
    assert data["product_label"] == "ZW100"
    assert data["firmware_version"] == "1.2"
    assert data["highest_security_class"] == "s2_authenticated"
    assert data["is_listening"] is False
    assert data["is_routing"] is True
    # A battery and no mains status: it runs on that battery.
    assert data["power_source"] == "battery"
    assert data["battery"] == {"level": 87}

    statistics = data["statistics"]
    assert statistics["commands_tx"] == COMMANDS_TX
    assert statistics["rssi"] == RSSI
    assert statistics["rtt"] == RTT
    assert statistics["last_working_route"] == {
        "protocol_data_rate": "zwave_100k",
        "repeaters": [
            {
                "device_id": device_id(hass, KITCHEN),
                "node_id": KITCHEN,
                "name": "Kitchen light",
            },
            {"node_id": GONE},
        ],
    }
    assert "next_to_last_working_route" not in statistics

    assert "spook__zwave_ping" in data["next"]
    assert "zwave_js.reinterview_node" in data["next"]
    assert "spook__zwave_config_parameters" in data["next"]


def _mains_status(status: int) -> dict[str, object]:
    """Return the mains status of a node that can run on both, as sent."""
    return {
        "commandClass": NOTIFICATION,
        "commandClassName": "Notification",
        "endpoint": 0,
        "property": "Power Management",
        "propertyKey": "Mains status",
        "propertyName": "Power Management",
        "propertyKeyName": "Mains status",
        "metadata": {"type": "number", "readable": True, "writeable": False},
        "value": status,
    }


@pytest.mark.parametrize(
    "mains",
    [(MAINS_RECONNECTED, "mains"), (MAINS_DISCONNECTED, "battery")],
)
async def test_the_mains_status_settles_the_power_source(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    mains: tuple[int, str],
) -> None:
    """A mains status beats the battery and the listening, both ways."""
    mains_status, power_source = mains
    set_node(
        network,
        KITCHEN,
        # Listening says the opposite of the mains status, which wins.
        isListening=power_source == "battery",
        values=[_battery_level(60), _mains_status(mains_status)],
        endpoints=[{"nodeId": KITCHEN, "index": 0, "commandClasses": [BATTERY_CLASS]}],
    )

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, KITCHEN))

    assert result.data["power_source"] == power_source
    assert result.data["power_source_derived_from"] == "mains_status"


@pytest.mark.parametrize(
    "signs",
    [
        (True, False, "battery", "battery_and_sleeps"),
        (False, True, "mains", "no_battery_and_always_listening"),
        # The signs disagree: told as not known, rather than guessed.
        (True, True, "unknown", "battery_and_always_listening"),
    ],
)
async def test_the_power_source_says_what_it_is_worked_out_from(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    signs: tuple[bool, bool, str, str],
) -> None:
    """Without a mains status, the battery and the listening decide."""
    has_battery, is_listening, power_source, derived_from = signs
    classes = [BATTERY_CLASS] if has_battery else []
    set_node(
        network,
        KITCHEN,
        isListening=is_listening,
        endpoints=[{"nodeId": KITCHEN, "index": 0, "commandClasses": classes}],
    )

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, KITCHEN))

    assert result.data["power_source"] == power_source
    assert result.data["power_source_derived_from"] == derived_from


async def test_a_failed_route_and_repeater_signal(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """Where a route broke, and each repeater's signal, an error by its name."""
    set_node(
        network,
        GARDEN,
        statistics={
            **QUIET_STATISTICS,
            "nlwr": {
                "protocolDataRate": 2,
                "repeaters": [KITCHEN],
                "repeaterRSSI": [RSSI, 127],
                "routeFailedBetween": [KITCHEN, GONE],
            },
        },
    )

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, GARDEN))

    route = result.data["statistics"]["next_to_last_working_route"]
    assert route["repeater_rssi"] == [RSSI, "not_available"]
    assert route["route_failed_between"] == [
        {
            "device_id": device_id(hass, KITCHEN),
            "node_id": KITCHEN,
            "name": "Kitchen light",
        },
        {"node_id": GONE},
    ]


async def test_next_leaves_out_what_would_not_help(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """No ping for a sleeper, no re-interview mid-interview, nothing for the stick."""
    set_node(network, GARDEN, status=ASLEEP)
    set_node(network, KITCHEN, ready=False, interviewStage="ProtocolInfo")
    set_node(network, 1, isControllerNode=True)

    asleep = await call(_NAME, hass_admin_user, device_id=device_id(hass, GARDEN))
    interviewing = await call(
        _NAME, hass_admin_user, device_id=device_id(hass, KITCHEN)
    )
    stick = await call(_NAME, hass_admin_user, device_id=device_id(hass, 1))

    assert "spook__zwave_ping" not in asleep.data["next"]
    assert "zwave_js.reinterview_node" in asleep.data["next"]
    assert interviewing.data["interview_in_progress"] is True
    assert "zwave_js.reinterview_node" not in interviewing.data["next"]
    assert "spook__zwave_ping" in interviewing.data["next"]
    assert "controller" in stick.data["next"]
    assert "spook__zwave_ping" not in stick.data["next"]
    assert "reinterview" not in stick.data["next"]


async def test_an_rssi_error_is_told(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """No signal is a fact, not a missing number."""
    set_node(network, KITCHEN, statistics={**QUIET_STATISTICS, "rssi": 125})

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, KITCHEN))

    assert result.data["statistics"]["rssi_error"] == "no_signal_detected"
    assert "rssi" not in result.data["statistics"]


async def test_an_unfinished_interview_is_not_trusted(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """Without a complete interview, no power source is guessed."""
    set_node(
        network,
        FRONT_DOOR,
        ready=False,
        status=DEAD,
        interviewStage="Failed",
        values=[_battery_level(5)],
    )

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, FRONT_DOOR))

    data = result.data
    assert data["interview_complete"] is False
    assert data["interview_stage"] == "Failed"
    assert data["interview_in_progress"] is False
    assert "power_source" not in data
    assert "battery" not in data
    assert "whether it answers now" in data["next"]
    assert "once the person agrees" in data["next"]


async def test_an_unknown_device_is_refused(
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """A device ID that is not there is said to be not there."""
    _ = network

    result = await call(_NAME, hass_admin_user, device_id="nope")

    assert result.error
    assert result.data == {"error": "There is no device with ID nope."}


async def test_a_device_of_another_integration_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """A device that is not Z-Wave has no node to tell about."""
    _ = network
    other = MockConfigEntry(domain="hue")
    other.add_to_hass(hass)
    bulb = dr.async_get(hass).async_get_or_create(
        config_entry_id=other.entry_id, identifiers={("hue", "bulb")}
    )

    result = await call(_NAME, hass_admin_user, device_id=bulb.id)

    assert result.error
    assert result.data == {"error": f"Device {bulb.id} is not a Z-Wave device."}


async def test_a_disconnected_network_is_told(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """Spook could not look, and says so."""
    network.runtime_data.client.connected = False

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, KITCHEN))

    assert result.error
    assert "Spook could not look" in result.data["error"]
    assert "not connected" in result.data["error"]
