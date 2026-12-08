"""Tests for Spook's X-ray tools about links: neighbours, path and between."""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
import pytest
from tests.tool_helpers import SPOOK_CREDIT

from custom_components.spook.xray.model import DATA_XRAY

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

NEIGHBOURS = "spook__xray_neighbours"
PATH = "spook__xray_path"
BETWEEN = "spook__xray_between"

_MAC = {(dr.CONNECTION_NETWORK_MAC, "aa:bb:cc:dd:ee:ff")}


@pytest.fixture(autouse=True)
async def stop_xray(hass: HomeAssistant) -> Any:
    """Stop X-ray after each test, the way Spook unloading does."""
    yield
    if (xray := hass.data.get(DATA_XRAY)) is not None:
        xray.async_stop()


@pytest.fixture
def home(hass: HomeAssistant) -> dict[str, str]:
    """Set up a Zigbee stick in the attic with a sensor behind a router.

    And a plug in the shed that the router of the network sees too, as a
    client through an access point, and a lamp on its own.
    """
    attic = ar.async_get(hass).async_create("Attic")
    shed = ar.async_get(hass).async_create("Shed")
    registry = dr.async_get(hass)
    entries: dict[str, MockConfigEntry] = {}

    def device(domain: str, key: str, **kwargs: Any) -> str:
        if domain not in entries:
            entries[domain] = MockConfigEntry(domain=domain)
            entries[domain].add_to_hass(hass)
        area_id = kwargs.pop("area_id", None)
        device_id = registry.async_get_or_create(
            config_entry_id=entries[domain].entry_id,
            identifiers={(domain, key)},
            name=key.title(),
            **kwargs,
        ).id
        registry.async_update_device(device_id, area_id=area_id)
        return device_id

    stick = device("zha", "stick", area_id=attic.id)
    router = device("zha", "router", via_device_id=stick)
    sensor = device("zha", "sensor", via_device_id=router)
    temperature = er.async_get(hass).async_get_or_create(
        "sensor", "zha", "sensor", config_entry=entries["zha"], device_id=sensor
    )
    plug = device("shelly", "plug", area_id=shed.id, connections=_MAC)
    access_point = device("unifi", "access point")
    client = device("unifi", "client", connections=_MAC, via_device_id=access_point)
    lamp = device("hue", "lamp")

    return {
        "stick": stick,
        "router": router,
        "sensor": sensor,
        "temperature": temperature.entity_id,
        "plug": plug,
        "access_point": access_point,
        "client": client,
        "lamp": lamp,
    }


async def test_neighbours_name_what_is_right_next_to_it(
    call: CallTool, hass_admin_user: MockUser, home: dict[str, str]
) -> None:
    """Test a router: what it connects through, and what connects through it."""
    result = await call(NEIGHBOURS, hass_admin_user, thing="Router")

    assert not result.error, result.data
    assert result.data["thing"] == {
        "id": home["router"],
        "name": "Router",
        "integration_name": "Zigbee Home Automation",
        "area": None,
    }
    assert result.data["total"] == 2  # noqa: PLR2004
    assert result.data["links"] == [
        {"kind": "through", "from": home["router"], "to": home["stick"]},
        {"kind": "through", "from": home["sensor"], "to": home["router"]},
    ]
    assert result.data["devices"][home["stick"]]["area"] == "Attic"
    assert set(result.data["devices"]) == {home["stick"], home["sensor"]}

    limited = await call(NEIGHBOURS, hass_admin_user, thing=home["router"], limit=1)
    assert limited.data["total"] == 2  # noqa: PLR2004
    assert len(limited.data["links"]) == 1
    assert set(limited.data["devices"]) == {home["stick"]}


async def test_the_path_goes_up_to_the_hub(
    call: CallTool, hass_admin_user: MockUser, home: dict[str, str]
) -> None:
    """Test the way home of an entity's device, and of a plug through its twin."""
    result = await call(PATH, hass_admin_user, thing=home["temperature"])

    assert not result.error, result.data
    assert result.data["thing"]["entity_id"] == home["temperature"]
    assert result.data["thing"]["device"]["id"] == home["sensor"]
    assert [row["name"] for row in result.data["chain"]] == [
        "Sensor",
        "Router",
        "Stick",
    ]
    assert [link["kind"] for link in result.data["links"]] == ["through", "through"]

    plug = await call(PATH, hass_admin_user, thing=home["plug"])
    assert [row["id"] for row in plug.data["chain"]] == [
        home["plug"],
        home["client"],
        home["access_point"],
    ]
    assert plug.data["links"][0] == {
        "kind": "same_thing",
        "from": home["plug"],
        "to": home["client"],
    }

    alone = await call(PATH, hass_admin_user, thing="Lamp")
    assert [row["id"] for row in alone.data["chain"]] == [home["lamp"]]
    assert alone.data["links"] == []


async def test_between_is_the_shortest_chain_or_not_connected(
    call: CallTool, hass_admin_user: MockUser, home: dict[str, str]
) -> None:
    """Test two devices that hang together, and two that do not."""
    result = await call(BETWEEN, hass_admin_user, **{"from": "Sensor", "to": "Stick"})

    assert not result.error, result.data
    assert result.data["connected"] is True
    assert [row["id"] for row in result.data["chain"]] == [
        home["sensor"],
        home["router"],
        home["stick"],
    ]

    apart = await call(BETWEEN, hass_admin_user, **{"from": "Plug", "to": "Sensor"})
    assert apart.data == {
        "from": apart.data["from"],
        "to": apart.data["to"],
        "connected": False,
        "credit": SPOOK_CREDIT,
    }


async def test_what_is_not_there_says_why(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, home: dict[str, str]
) -> None:
    """Test a thing that is not there, and an entity without a device."""
    helper = er.async_get(hass).async_get_or_create(
        "input_boolean", "input_boolean", "guest"
    )

    missing = await call(PATH, hass_admin_user, thing="Nothing")
    assert missing.error
    assert "no device or entity" in missing.data["error"]

    loose = await call(NEIGHBOURS, hass_admin_user, thing=helper.entity_id)
    assert loose.error
    assert "has no device" in loose.data["error"]

    other_end = await call(
        BETWEEN, hass_admin_user, **{"from": home["sensor"], "to": "Nothing"}
    )
    assert other_end.error


@pytest.mark.parametrize("tool", [NEIGHBOURS, PATH])
async def test_it_is_for_administrators_only(
    call: CallTool, paulus: MockUser, tool: str
) -> None:
    """Test a user who is not an administrator is refused."""
    result = await call(tool, paulus, thing="Lamp")

    assert result.error


async def test_between_is_for_administrators_only(
    call: CallTool, paulus: MockUser
) -> None:
    """Test a user who is not an administrator is refused."""
    result = await call(BETWEEN, paulus, **{"from": "Lamp", "to": "Lamp"})

    assert result.error
