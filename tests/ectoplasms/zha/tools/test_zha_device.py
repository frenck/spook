"""Tests for the spook__zha_device tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from pytest_homeassistant.common import MockConfigEntry
import zigpy.zdo.types as zdo_t

from homeassistant.helpers import device_registry as dr
import pytest
from tests.tool_helpers import SPOOK_CREDIT

from custom_components.spook.ectoplasms.zha.devices import resolved_from

from ..conftest import CEILING, COORDINATOR, LAMP, NWKS, SENSOR, ZHA, device_id
from .conftest import OLD_STICK

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from ..conftest import FakeApplication
    from .conftest import CallTool

_NAME = "spook__zha_device"


def _who(hass: HomeAssistant, ieee: object, name: str) -> dict[str, str]:
    """Return how a known device is named in a row."""
    return {"device_id": device_id(hass, ieee), "name": name, "ieee": str(ieee)}


async def test_a_router_with_its_neighbours_and_routes(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """Each neighbour and hop is named where the network knows it."""
    _ = network
    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, LAMP))

    assert not result.error
    data = result.data
    data.pop("last_seen")
    next_steps = data.pop("next")
    assert data == {
        **_who(hass, LAMP, "Lamps & Co Bulb"),
        "device_type": "router",
        "power_source": "mains",
        "available": True,
        "lqi": 120,
        "manufacturer": "Lamps & Co",
        "model": "Bulb",
        "quirk_applied": False,
        "is_active_coordinator": False,
        "endpoint_names": ["ON_OFF_LIGHT"],
        "neighbours": [
            {
                **_who(hass, COORDINATOR, "Radios & Co Stick"),
                "device_type": "coordinator",
                "relationship": "parent",
                "rx_on_when_idle": "on",
                "depth": 0,
                "lqi": 255,
            },
            {
                **_who(hass, SENSOR, "Sensors & Co Thermometer"),
                "device_type": "end_device",
                "relationship": "child",
                "rx_on_when_idle": "off",
                "depth": 2,
                "lqi": 160,
            },
            # Never joined this network: by its address only.
            {
                "ieee": "00:0d:6f:00:0a:90:69:99",
                "device_type": "router",
                "relationship": "sibling",
                "rx_on_when_idle": "on",
                "depth": 1,
                "lqi": 40,
            },
        ],
        "routes": [
            {
                "destination": {
                    **_who(hass, COORDINATOR, "Radios & Co Stick"),
                    "nwk": "0x0000",
                },
                "next_hop": {
                    **_who(hass, COORDINATOR, "Radios & Co Stick"),
                    "nwk": "0x0000",
                },
                "status": "active",
            },
            {
                "destination": {"nwk": "0x5E05"},
                "next_hop": {
                    **_who(hass, CEILING, "Lamps & Co Ceiling"),
                    "nwk": f"0x{NWKS[CEILING]:04X}",
                },
                "status": "active",
            },
        ],
        "credit": SPOOK_CREDIT,
    }
    # A router has no parent to work out.
    assert "parent" not in data
    assert "spook__zha_reconfigure" in next_steps
    assert "zha.set_zigbee_cluster_attribute" in next_steps
    # It is right there: nothing to remove.
    assert "zha.remove" not in next_steps


async def test_the_parent_of_an_end_device_is_derived(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """From the lamp's table naming the sensor its child, and said so."""
    _ = network
    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, SENSOR))

    data = result.data
    assert data["device_type"] == "end_device"
    assert data["sleeps"] is True
    assert data["neighbours"] == []
    assert data["parent"] == {
        **_who(hass, LAMP, "Lamps & Co Bulb"),
        "derived_from": "neighbour_table_of_the_router",
    }
    assert "pressing a button" in data["next"]


async def test_an_end_device_naming_its_own_parent(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    application: FakeApplication,
    network: MockConfigEntry,
) -> None:
    """Its own table settles it, before any router's."""
    _ = network
    lamp_row = application.topology.neighbors[LAMP][0]
    application.topology.neighbors[SENSOR] = [
        lamp_row.replace(
            ieee=CEILING,
            relationship=zdo_t.Neighbor.Relationship.Parent,
        )
    ]

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, SENSOR))

    assert result.data["parent"] == {
        **_who(hass, CEILING, "Lamps & Co Ceiling"),
        "derived_from": "its_own_neighbour_table",
    }


async def test_no_topology_no_parent(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    application: FakeApplication,
    network: MockConfigEntry,
) -> None:
    """Nothing scanned: no parent claimed, and no neighbours made up."""
    _ = network
    application.topology.neighbors.clear()
    application.topology.routes.clear()

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, SENSOR))

    assert "parent" not in result.data
    assert result.data["neighbours"] == []
    assert result.data["routes"] == []


async def test_an_unavailable_device(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """Gone: nothing to send it, and removing only when it is gone for good."""
    _ = network
    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, CEILING))

    assert result.data["available"] is False
    next_steps = result.data["next"]
    assert "zha.remove" in next_steps
    assert "gone for good" in next_steps
    assert "removes the device" in next_steps
    assert "spook__zha_reconfigure" not in next_steps


async def test_the_coordinator(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """The coordinator is told about, with nothing to do on it."""
    _ = network
    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, COORDINATOR))

    assert result.data["is_active_coordinator"] is True
    assert result.data["device_type"] == "coordinator"
    assert "it is the coordinator" in result.data["next"]


@pytest.fixture
def application_with_group(application: FakeApplication) -> FakeApplication:
    """Return the network, with both lamps in a group."""
    group = application.groups.add_group(0x1001, "Living room", suppress_event=True)
    for ieee in (LAMP, CEILING):
        group.add_member(application.devices[ieee].endpoints[1], suppress_event=True)
    return application


async def test_a_group_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    application_with_group: FakeApplication,
    network: MockConfigEntry,
) -> None:
    """A ZHA group is a device in Home Assistant, but not one on the network."""
    _ = (application_with_group, network)
    (group,) = [
        device for device in dr.async_get(hass).devices if device.name == "Living room"
    ]

    result = await call(_NAME, hass_admin_user, device_id=group.id)

    assert result.error
    assert result.data["error"].startswith(f"Device {group.id} is a ZHA group")


async def test_an_unknown_device(
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """A device ID that is not there is refused, saying so."""
    _ = network
    result = await call(_NAME, hass_admin_user, device_id="nope")

    assert result.error
    assert result.data == {"error": "There is no device with ID nope."}


async def test_a_device_of_another_integration(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """A device that is not of ZHA is refused, saying so."""
    _ = network
    other = MockConfigEntry(domain="other")
    other.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=other.entry_id, identifiers={("other", "1")}
    )

    result = await call(_NAME, hass_admin_user, device_id=device.id)

    assert result.data == {
        "error": f"Device {device.id} is not a Zigbee device of ZHA."
    }


async def test_zha_not_loaded(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """A device on a network that does not run is refused, saying why."""
    lamp = device_id(hass, LAMP)
    assert await hass.config_entries.async_unload(network.entry_id)
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user, device_id=lamp)

    assert result.error
    assert "ZHA is not loaded" in result.data["error"]


async def test_a_device_the_network_forgot(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """Still in the device registry, but not on the network anymore."""
    _ = network
    lamp = device_id(hass, LAMP)
    gateway_proxy = hass.data[ZHA].gateway_proxy
    del gateway_proxy.device_proxies[LAMP]

    result = await call(_NAME, hass_admin_user, device_id=lamp)

    assert result.error
    assert result.data["error"].startswith(
        f"The Zigbee network does not know the device {lamp} anymore"
    )


async def test_an_old_coordinator_can_be_removed(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    application_with_old_stick: FakeApplication,
    network: MockConfigEntry,
) -> None:
    """The stick it ran on before: a device gone, pointed at zha.remove."""
    _ = (application_with_old_stick, network)
    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, OLD_STICK))

    assert result.data["device_type"] == "coordinator"
    assert result.data["is_active_coordinator"] is False
    assert result.data["available"] is False
    assert "zha.remove" in result.data["next"]


async def test_several_routers_naming_it_their_child(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    application: FakeApplication,
    network: MockConfigEntry,
) -> None:
    """Stale tables: each router told, and which is its parent now is not."""
    _ = network
    sensor_row = application.topology.neighbors[LAMP][1]
    application.topology.neighbors[CEILING] = [sensor_row]

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, SENSOR))

    found = result.data["parent"]
    assert found["derived_from"] == "neighbour_tables_of_the_routers"
    assert found["routers"] == [
        _who(hass, LAMP, "Lamps & Co Bulb"),
        _who(hass, CEILING, "Lamps & Co Ceiling"),
    ]
    assert found["note"].startswith("2 routers list it as their child")


def test_a_device_id_resolved_to_another_is_told() -> None:
    """A child device read as the Zigbee device it is part of, said so."""
    assert not resolved_from({"device_id": "zigbee"}, "zigbee")
    assert resolved_from({"device_id": "zigbee"}, "gang") == {
        "requested_device_id": "gang",
        "resolved_to_parent": (
            "Device gang is part of this Zigbee device: ZHA resolves it to the "
            "device it is part of, so this is about that device."
        ),
    }
