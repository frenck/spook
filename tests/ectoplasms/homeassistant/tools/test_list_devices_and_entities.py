"""Tests for the spook__list_devices_and_entities tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)
import pytest
from pytest_homeassistant.common import MockConfigEntry

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__list_devices_and_entities"

# The entities of the house: the battery, the light and the old switch.
_ENTITIES_IN_HOUSE = 3


@pytest.fixture
async def house(hass: HomeAssistant) -> dict[str, str]:
    """Set up a small house, and return the IDs the tests look for.

    A smoke detector of ZHA in the attic, upstairs, labelled Safety, with
    its battery sensor. A Hue light in the kitchen, without a device. A
    switch of ZHA, disabled.
    """
    zha = MockConfigEntry(domain="zha")
    zha.add_to_hass(hass)
    hue = MockConfigEntry(domain="hue")
    hue.add_to_hass(hass)

    upstairs = fr.async_get(hass).async_create("Upstairs")
    attic = ar.async_get(hass).async_create(
        "Attic", floor_id=upstairs.floor_id, aliases={"Zolder"}
    )
    kitchen = ar.async_get(hass).async_create("Kitchen")
    safety = lr.async_get(hass).async_create("Safety")

    device_registry = dr.async_get(hass)
    smoke = device_registry.async_get_or_create(
        config_entry_id=zha.entry_id,
        identifiers={("zha", "smoke")},
        name="Smoke detector",
        manufacturer="Heiman",
    )
    device_registry.async_update_device(
        smoke.id, area_id=attic.id, labels={safety.label_id}
    )

    entity_registry = er.async_get(hass)
    entity_registry.async_get_or_create(
        "sensor",
        "zha",
        "smoke_battery",
        config_entry=zha,
        device_id=smoke.id,
        suggested_object_id="smoke_battery",
    )
    hass.states.async_set("sensor.smoke_battery", "87")
    entity_registry.async_get_or_create(
        "light", "hue", "kitchen", config_entry=hue, suggested_object_id="kitchen"
    )
    entity_registry.async_update_entity("light.kitchen", area_id=kitchen.id)
    hass.states.async_set("light.kitchen", "on")
    entity_registry.async_get_or_create(
        "switch",
        "zha",
        "old",
        config_entry=zha,
        suggested_object_id="old",
        disabled_by=er.RegistryEntryDisabler.USER,
    )

    return {"smoke": smoke.id, "safety": safety.label_id}


def _ids(section: dict[str, object], key: str) -> list[str]:
    """Return the IDs of the rows in a section, in their order."""
    return [row[key] for row in section["items"]]  # type: ignore[attr-defined]


async def test_everything_comes_compact(
    hass_admin_user: MockUser, house: dict[str, str], call: CallTool
) -> None:
    """Test without filters, both kinds come, with their empty fields left out."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["devices"] == {
        "total": 1,
        "items": [
            {
                "device_id": house["smoke"],
                "name": "Smoke detector",
                "manufacturer": "Heiman",
                "integration": "zha",
                "area_id": "attic",
                "area": "Attic",
                "floor_id": "upstairs",
                "floor": "Upstairs",
                "labels": ["Safety"],
                "entity_count": 1,
            }
        ],
    }
    assert _ids(result.data["entities"], "entity_id") == [
        "light.kitchen",
        "sensor.smoke_battery",
        "switch.old",
    ]
    battery = result.data["entities"]["items"][1]
    # Where its device is, as it has no area of its own.
    assert battery["area"] == "Attic"
    assert battery["floor"] == "Upstairs"
    assert battery["state"] == "87"
    assert "labels" not in battery
    assert "disabled_by" not in battery


@pytest.mark.usefixtures("house")
@pytest.mark.parametrize(
    ("filters", "devices", "entities"),
    [
        ({"area": "zolder"}, ["Smoke detector"], ["sensor.smoke_battery"]),
        ({"area": "Kitchen"}, [], ["light.kitchen"]),
        ({"floor": "upstairs"}, ["Smoke detector"], ["sensor.smoke_battery"]),
        (
            {"integration": " ZHA "},
            ["Smoke detector"],
            ["sensor.smoke_battery", "switch.old"],
        ),
        ({"label": "safety"}, ["Smoke detector"], []),
        ({"disabled": True}, [], ["switch.old"]),
        (
            {"disabled": False},
            ["Smoke detector"],
            ["light.kitchen", "sensor.smoke_battery"],
        ),
        ({"kind": "devices"}, ["Smoke detector"], None),
        ({"kind": "entities", "integration": "hue"}, None, ["light.kitchen"]),
        # A device has no domain: only entities answer.
        ({"domain": "Light"}, None, ["light.kitchen"]),
    ],
)
async def test_filters(
    hass_admin_user: MockUser,
    call: CallTool,
    filters: dict[str, object],
    devices: list[str] | None,
    entities: list[str] | None,
) -> None:
    """Test each filter, by ID, name or alias, case aside."""
    result = await call(_NAME, hass_admin_user, **filters)

    assert not result.error
    if devices is None:
        assert "devices" not in result.data
    else:
        assert _ids(result.data["devices"], "name") == devices
    if entities is None:
        assert "entities" not in result.data
    else:
        assert _ids(result.data["entities"], "entity_id") == entities


@pytest.mark.usefixtures("house")
async def test_the_label_by_its_id(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test a label is found by its ID too, while the rows hold its name."""
    result = await call(_NAME, hass_admin_user, label="safety", kind="devices")

    assert result.data["devices"]["total"] == 1


@pytest.mark.usefixtures("house")
@pytest.mark.parametrize(
    ("filters", "says"),
    [
        ({"area": "Cellar"}, "There is no area 'Cellar'"),
        ({"floor": "Roof"}, "There is no floor 'Roof'"),
        ({"label": "Nope"}, "There is no label 'Nope'"),
        ({"kind": "devices", "domain": "light"}, "Devices have no domain"),
    ],
)
async def test_a_filter_that_names_nothing_is_refused(
    hass_admin_user: MockUser,
    call: CallTool,
    filters: dict[str, object],
    says: str,
) -> None:
    """Test a filter that matches nothing there is says so, not an empty list."""
    result = await call(_NAME, hass_admin_user, **filters)

    assert result.error
    assert says in result.data["error"]


@pytest.mark.usefixtures("house")
async def test_the_limit_says_how_many_more(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the limit cuts each kind, and the total and a hint tell the rest."""
    result = await call(_NAME, hass_admin_user, kind="entities", limit=1)

    entities = result.data["entities"]
    assert entities["total"] == _ENTITIES_IN_HOUSE
    assert _ids(entities, "entity_id") == ["light.kitchen"]
    assert entities["next"].startswith("2 more entities.")

    result = await call(_NAME, hass_admin_user, kind="devices", limit=1)

    assert "next" not in result.data["devices"]


@pytest.mark.usefixtures("house")
async def test_no_user_is_told_nothing(call: CallTool) -> None:
    """Test a request without a signed-in user gets no states of people."""
    result = await call(_NAME, None)

    assert result.error
    assert "signed-in administrator" in result.data["error"]
