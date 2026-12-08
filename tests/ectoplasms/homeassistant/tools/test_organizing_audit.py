"""Tests for the spook__organizing_audit tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)

from custom_components.spook.ectoplasms.homeassistant.tools.organizing_audit import (
    GUIDE_LINES,
)
from custom_components.spook.llm_tools.base import WHAT_ELSE
from custom_components.spook.writing.guide import load_guide
import pytest
from tests.tool_helpers import SPOOK_CREDIT

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

_NAME = "spook__organizing_audit"


class _Builder:
    """Makes a house the way integrations and the person would."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Start with an integration that has devices."""
        self.hass = hass
        self.entry = MockConfigEntry(domain="hue", title="Hue bridge")
        self.entry.add_to_hass(hass)

    def floor(self, name: str) -> fr.FloorEntry:
        """Make a floor."""
        return fr.async_get(self.hass).async_create(name)

    def area(self, name: str, floor: fr.FloorEntry | None = None) -> ar.AreaEntry:
        """Make an area, on a floor or not."""
        return ar.async_get(self.hass).async_create(
            name, floor_id=floor.floor_id if floor else None
        )

    def device(
        self,
        name: str,
        area: ar.AreaEntry | None = None,
        config_entry: MockConfigEntry | None = None,
        name_by_user: str | None = None,
        **settings: Any,
    ) -> dr.DeviceEntry:
        """Make a device, in an area or not."""
        registry = dr.async_get(self.hass)
        device = registry.async_get_or_create(
            config_entry_id=(config_entry or self.entry).entry_id,
            identifiers={("hue", name)},
            name=name,
            **settings,
        )
        if area is not None:
            device = registry.async_update_device(device.id, area_id=area.id)
        if name_by_user is not None:
            device = registry.async_update_device(device.id, name_by_user=name_by_user)
        assert device is not None
        return device

    def entity(
        self,
        entity_id: str,
        device: dr.DeviceEntry | None = None,
        **settings: Any,
    ) -> er.RegistryEntry:
        """Make an entity, with the settings the registry keeps."""
        domain, object_id = entity_id.split(".")
        registry = er.async_get(self.hass)
        registry.async_get_or_create(
            domain,
            "hue",
            object_id,
            suggested_object_id=object_id,
            config_entry=self.entry,
            device_id=device.id if device else None,
            has_entity_name=settings.pop("has_entity_name", True),
            original_name=settings.pop("original_name", None),
        )
        if settings:
            registry.async_update_entity(entity_id, **settings)
        entry = registry.async_get(entity_id)
        assert entry is not None
        return entry


@pytest.fixture
def build(hass: HomeAssistant) -> _Builder:
    """Return what makes the house of a test."""
    return _Builder(hass)


def _rows(result: Any, kind: str) -> list[dict[str, Any]]:
    """Return the findings of one kind."""
    return [row for row in result.data["findings"] if row["kind"] == kind]


async def test_a_tidy_house_is_quiet(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool, build: _Builder
) -> None:
    """Test a house sorted the way the guide says has nothing to report."""
    upstairs = build.floor("Upstairs")
    bedroom = build.area("Bedroom", upstairs)
    lamp = build.device("Bedside lamp", bedroom)
    build.entity("light.bedside_lamp", lamp)
    build.entity("sensor.bedside_lamp_power", lamp, original_name="Power")
    night = lr.async_get(hass).async_create("Night lights")
    er.async_get(hass).async_update_entity(
        "light.bedside_lamp", labels={night.label_id}
    )

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    # A tidy house is not a house with nothing to do.
    assert result.data == {
        "counts": {},
        "total": 0,
        "findings": [],
        "guide": {},
        "what_else": WHAT_ELSE,
        "credit": SPOOK_CREDIT,
    }


async def test_names_repeating_their_area_or_device(
    hass_admin_user: MockUser, call: CallTool, build: _Builder
) -> None:
    """Test a name that says the room or the device again, and one that does not."""
    floor = build.floor("Ground floor")
    kitchen = build.area("Kitchen", floor)
    hall = build.area("Hall", floor)
    desk = build.area("Study", floor)

    # A scene in the kitchen, called after the kitchen: kitchen_kitchen_crocus.
    build.entity(
        "scene.kitchen_crocus", original_name="Kitchen crocus", area_id=kitchen.id
    )
    # "Hallway" is not the area "Hall", word for word.
    build.entity("light.hallway", original_name="Hallway light", area_id=hall.id)

    # A device the person named after its room.
    build.device("Speaker", kitchen, name_by_user="Kitchen speaker")

    # The person named the entity with the device in it again.
    lamp = build.device("Desk lamp", desk)
    build.entity("sensor.desk_lamp_power", lamp, name="Desk lamp power")
    # An integration that names its entities in full: Home Assistant cuts
    # the device off itself, so that is nobody's to fix.
    build.entity(
        "sensor.desk_lamp_energy",
        lamp,
        has_entity_name=False,
        original_name="Desk lamp energy",
    )

    result = await call(_NAME, hass_admin_user, kind="name_repeats")

    assert not result.error
    assert result.data["counts"] == {"name_repeats": 3}
    rows = {
        row.get("entity_id") or row["device_id"]: row for row in result.data["findings"]
    }

    scene = rows["scene.kitchen_crocus"]
    assert scene["repeats"] == ["area"]
    assert scene["area"] == "Kitchen"
    assert scene["guide"] == ["organizing/area_name"]
    assert scene["fix"] == ["config__update_entity_settings"]

    power = rows["sensor.desk_lamp_power"]
    assert power["repeats"] == ["device"]
    assert power["guide"] == ["naming/entity_name"]

    [speaker] = [row for row in rows.values() if "device_id" in row]
    assert speaker["name"] == "Kitchen speaker"
    assert speaker["fix"] == ["config__update_device_settings"]

    # Each line of the guide named, told once in full.
    assert result.data["guide"]["naming/entity_name"]["topic"] == "naming"
    assert result.data["guide"]["organizing/area_name"]["write"].startswith(
        "Name an area for the room"
    )


async def test_a_floor_without_areas(
    hass_admin_user: MockUser, call: CallTool, build: _Builder
) -> None:
    """Test a floor nothing is on."""
    attic = build.floor("Attic")
    build.device("Lamp", build.area("Bedroom", build.floor("Upstairs")))

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["counts"] == {"empty_floor": 1}
    [row] = result.data["findings"]
    assert row["floor_id"] == attic.floor_id
    assert row["guide"] == ["organizing/places"]
    assert row["fix"] == ["config__update_area_settings", "config__delete_floor"]


async def test_an_area_with_nothing_in_it(
    hass_admin_user: MockUser, call: CallTool, build: _Builder
) -> None:
    """Test an empty area, next to one with only an entity in it."""
    floor = build.floor("Ground floor")
    garage = build.area("Garage", floor)
    garden = build.area("Garden", floor)
    build.entity("switch.sprinkler", original_name="Sprinkler", area_id=garden.id)

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["counts"] == {"empty_area": 1}
    [row] = result.data["findings"]
    assert row["area_id"] == garage.id
    assert row["guide"] == ["organizing/areas"]


async def test_a_device_without_an_area(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool, build: _Builder
) -> None:
    """Test a device without an area, and the ones that need none."""
    plug = build.device("Plug")
    build.device("Weather service", entry_type=dr.DeviceEntryType.SERVICE)
    phone_entry = MockConfigEntry(domain="mobile_app", title="Pixel")
    phone_entry.add_to_hass(hass)
    build.device("Pixel", config_entry=phone_entry)
    build.device("Old bulb", disabled_by=dr.DeviceEntryDisabler.USER)

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["counts"] == {"device_without_area": 1}
    [row] = result.data["findings"]
    assert row["device_id"] == plug.id
    assert row["guide"] == ["organizing/places"]
    assert row["fix"] == ["config__update_device_settings"]
    assert [(left["reason"], left["devices"]) for left in result.data["left_out"]] == [
        ("disabled", 1),
        ("portable", 1),
        ("service", 1),
    ]


async def test_a_child_device_answers_for_its_parent(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    build: _Builder,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test a child device is judged by its parent, without a warning.

    A child device has no maker, model or integration of its own. Asking it
    for them logs a warning that names Spook.
    """
    parent = build.device("Pro 4", manufacturer="Shelly", model="Pro 4PM")
    child = dr.async_get(hass).async_get_or_create_child(
        config_entry_id=build.entry.entry_id,
        identifiers={("hue", "pro-1")},
        name="Channel 1",
        parent_device_id=parent.id,
    )

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    rows = {row["device_id"]: row for row in result.data["findings"]}
    assert rows[child.id]["manufacturer"] == "Shelly"
    assert rows[parent.id]["manufacturer"] == "Shelly"
    assert "accesses" not in caplog.text


async def test_labels_copying_a_room_or_a_domain(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool, build: _Builder
) -> None:
    """Test labels that say what the area, floor or domain already says."""
    upstairs = build.floor("Upstairs")
    build.device("Lamp", build.area("Kitchen", upstairs))
    build.entity("light.lamp", original_name="Lamp", area_id=None)
    labels = lr.async_get(hass)
    labels.async_create("Kitchen")
    labels.async_create("Lights")
    labels.async_create("Upstairs")
    labels.async_create("Night lights")

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["counts"] == {"label_copies": 3}
    copies = {
        row["name"]: (row["copies"], row["of"]) for row in result.data["findings"]
    }
    assert copies == {
        "Kitchen": ("area", "Kitchen"),
        "Lights": ("domain", "light"),
        "Upstairs": ("floor", "Upstairs"),
    }
    assert result.data["findings"][0]["guide"] == ["organizing/labels"]


async def test_an_entity_in_another_area_than_its_device(
    hass_admin_user: MockUser, call: CallTool, build: _Builder
) -> None:
    """Test an entity moved away from its device is told, as info."""
    floor = build.floor("Ground floor")
    hall = build.area("Hall", floor)
    porch = build.area("Porch", floor)
    hub = build.device("Hub", hall)
    build.entity(
        "binary_sensor.porch_motion", hub, original_name="Motion", area_id=porch.id
    )

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["counts"] == {"entity_in_other_area": 1}
    [row] = result.data["findings"]
    assert row["level"] == "info"
    assert row["area"] == "Porch"
    assert row["device_area"] == "Hall"
    assert row["guide"] == ["organizing/places"]


async def test_reads_on_with_an_offset(
    hass_admin_user: MockUser, call: CallTool, build: _Builder
) -> None:
    """Test a long list is cut at the limit, and says where to read on."""
    floors = ("Attic", "Basement", "Cellar")
    for name in floors:
        build.floor(name)

    first = await call(_NAME, hass_admin_user, limit=2)
    rest = await call(_NAME, hass_admin_user, limit=2, offset=2)

    assert [row["name"] for row in first.data["findings"]] == ["Attic", "Basement"]
    assert first.data["total"] == len(floors)
    assert "offset 2" in first.data["next"]
    assert [row["name"] for row in rest.data["findings"]] == ["Cellar"]
    assert "next" not in rest.data


def test_every_guide_line_is_there_once() -> None:
    """Test each line the findings name is in the guide, exactly once."""
    guide = load_guide()
    for topic, starts_with in GUIDE_LINES.values():
        matches = [
            line
            for line in guide.topics[topic].lines
            if line.get("write", "").startswith(starts_with)
        ]
        assert len(matches) == 1, (topic, starts_with)


async def test_names_nobody_chose_are_left_alone(
    hass_admin_user: MockUser, call: CallTool, build: _Builder
) -> None:
    """Test names an integration gives by itself are never a finding."""
    kitchen = build.area("Kitchen")

    # The integration named the device after the room it was set up in.
    sensor = build.device("Kitchen sensor", kitchen)
    # Its entities, named by the integration, translated or not.
    build.entity(
        "sensor.kitchen_sensor_temperature",
        sensor,
        original_name="Kitchen sensor temperature",
    )
    build.entity("sensor.kitchen_humidity", sensor, original_name="Kitchen humidity")
    # An older integration naming its entity in full.
    build.entity(
        "sensor.kitchen_sensor_energy",
        sensor,
        has_entity_name=False,
        original_name="Kitchen sensor energy",
    )
    # The name set is the integration's own, copied.
    build.entity(
        "sensor.kitchen_sensor_power",
        sensor,
        original_name="Kitchen power",
        name="Kitchen power",
    )
    # The person named the device the way the integration does.
    build.device("Kitchen lamp", kitchen, name_by_user="Kitchen lamp")

    result = await call(_NAME, hass_admin_user, kind="name_repeats")

    assert not result.error
    assert result.data["findings"] == []

    # A name the person sets is judged again.
    er.async_get(build.hass).async_update_entity(
        "sensor.kitchen_humidity", name="Kitchen wetness"
    )

    result = await call(_NAME, hass_admin_user, kind="name_repeats")

    assert [row["entity_id"] for row in result.data["findings"]] == [
        "sensor.kitchen_humidity"
    ]
