"""Tests for Spook's tool that shows the home in X-ray."""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.const import STATE_UNAVAILABLE
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
)
import pytest

from custom_components.spook.xray.model import DATA_XRAY

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

TOOL = "spook__xray_overview"


@pytest.fixture(autouse=True)
async def stop_xray(hass: HomeAssistant) -> Any:
    """Stop X-ray after each test, the way Spook unloading does."""
    yield
    if (xray := hass.data.get(DATA_XRAY)) is not None:
        xray.async_stop()


@pytest.fixture
def home(hass: HomeAssistant) -> dict[str, str]:
    """Set up a small home, and return the IDs that matter.

    A Zigbee stick in the attic with two sensors on it, one of them gone, a
    plug the router also sees, and a button in no room yet.
    """
    upstairs = fr.async_get(hass).async_create("Upstairs", level=1)
    attic = ar.async_get(hass).async_create("Attic", floor_id=upstairs.floor_id)
    shed = ar.async_get(hass).async_create("Shed")
    registry = dr.async_get(hass)
    entities = er.async_get(hass)
    zha = MockConfigEntry(domain="zha")
    zha.add_to_hass(hass)

    def device(entry: MockConfigEntry, key: str, **kwargs: Any) -> str:
        area_id = kwargs.pop("area_id", None)
        device_id = registry.async_get_or_create(
            config_entry_id=entry.entry_id,
            identifiers={(entry.domain, key)},
            name=key.title(),
            **kwargs,
        ).id
        registry.async_update_device(device_id, area_id=area_id)
        return device_id

    stick = device(zha, "stick", area_id=attic.id)
    device(zha, "smoke", area_id=attic.id, via_device_id=stick)
    gone = device(zha, "gone", area_id=attic.id, via_device_id=stick)
    gone_entity = entities.async_get_or_create(
        "sensor", "zha", "gone", config_entry=zha, device_id=gone
    )
    hass.states.async_set(gone_entity.entity_id, STATE_UNAVAILABLE)
    device(zha, "button")

    mac = {(dr.CONNECTION_NETWORK_MAC, "aa:bb:cc:dd:ee:ff")}
    for domain in ("shelly", "unifi"):
        entry = MockConfigEntry(domain=domain)
        entry.add_to_hass(hass)
        device(entry, "plug", area_id=shed.id, connections=mac)

    return {"attic": attic.id, "shed": shed.id, "stick": stick}


async def test_it_tells_how_the_home_hangs_together(
    call: CallTool, hass_admin_user: MockUser, home: dict[str, str]
) -> None:
    """Test floors with their areas, hubs, what has no room, and counts."""
    result = await call(TOOL, hass_admin_user)

    assert not result.error, result.data
    assert result.data["floors"] == [
        {
            "id": "upstairs",
            "name": "Upstairs",
            "level": 1,
            "outside": False,
            "areas": [
                {
                    "id": home["attic"],
                    "name": "Attic",
                    "outside": False,
                    "outside_from": None,
                    "devices": 3,
                    "things": 3,
                    "unavailable": ["Gone"],
                }
            ],
        }
    ]
    assert result.data["areas_without_floor"] == [
        # The plug the router sees too: two devices, one thing.
        {
            "id": home["shed"],
            "name": "Shed",
            "outside": False,
            "outside_from": None,
            "devices": 2,
            "things": 1,
        }
    ]
    assert result.data["hubs"] == {
        "total": 1,
        "items": [
            {
                "id": home["stick"],
                "name": "Stick",
                "integration": "zha",
                "integration_name": "Zigbee Home Automation",
                "area": home["attic"],
                "connected": 2,
            }
        ],
    }
    assert result.data["no_area"]["total"] == 1
    assert result.data["no_area"]["items"][0]["name"] == "Button"
    assert result.data["counts"]["things_seen_by_several_integrations"] == 1
    assert result.data["counts"]["devices"] == 6  # noqa: PLR2004
    assert result.data["counts"]["things"] == 5  # noqa: PLR2004
    assert result.data["no_area"]["items"][0]["integration_name"] == (
        "Zigbee Home Automation"
    )
    assert "spook__xray_problems" in result.data["hint"]


async def test_a_service_in_a_room_is_not_called_unavailable(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    home: dict[str, str],
) -> None:
    """Test a service a person gave a room is no alarm for that room.

    X-ray draws a service nowhere, so there is nothing to go and look at.
    """
    entry = MockConfigEntry(domain="spook")
    entry.add_to_hass(hass)
    registry = dr.async_get(hass)
    link = registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("spook", "cloud")},
        name="Home Assistant Link",
        entry_type=dr.DeviceEntryType.SERVICE,
    )
    registry.async_update_device(link.id, area_id=home["attic"])
    switch = er.async_get(hass).async_get_or_create(
        "switch", "spook", "cloud_alexa", config_entry=entry, device_id=link.id
    )
    hass.states.async_set(switch.entity_id, STATE_UNAVAILABLE)

    result = await call(TOOL, hass_admin_user)

    assert not result.error, result.data
    attic = result.data["floors"][0]["areas"][0]
    assert attic["unavailable"] == ["Gone"]


async def test_it_names_as_many_as_asked(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the limit holds for the devices in no room, and says how many."""
    entry = MockConfigEntry(domain="zha")
    entry.add_to_hass(hass)
    for number in range(3):
        dr.async_get(hass).async_get_or_create(
            config_entry_id=entry.entry_id, identifiers={("zha", str(number))}
        )

    result = await call(TOOL, hass_admin_user, limit=2)

    assert result.data["no_area"]["total"] == 3  # noqa: PLR2004
    assert len(result.data["no_area"]["items"]) == 2  # noqa: PLR2004


async def test_it_is_for_administrators_only(call: CallTool, paulus: MockUser) -> None:
    """Test a user who is not an administrator is refused."""
    result = await call(TOOL, paulus)

    assert result.error
