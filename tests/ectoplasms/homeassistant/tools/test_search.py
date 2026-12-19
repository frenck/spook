"""Tests for Spook's tool that searches the home."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)
from homeassistant.helpers.llm import ToolInput
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.search.home_search import DATA_HOME_SEARCH, HomeIndex
import pytest

from .conftest import llm_context

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

# Past the wait after a change before the index is built again.
_PAST_COOLDOWN = timedelta(seconds=11)


async def _search(
    hass: HomeAssistant, user: MockUser | None, *queries: str, **args: Any
) -> ToolResult:
    """Call the search the way Home Assistant would."""
    tools = llm_tools.async_get_spook_tools(hass)
    tool = next(tool for tool in tools if tool.name == "spook__search")
    return await tool.async_call(
        hass,
        ToolInput(
            tool_name="spook__search", tool_args={"queries": list(queries), **args}
        ),
        llm_context(user),
    )


async def _pass(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, amount: timedelta
) -> None:
    """Let a stretch of time go by, and what was waiting for it run."""
    freezer.tick(amount)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


def _ids(result: ToolResult) -> list[str]:
    """Return the IDs of what a search found, in order."""
    assert not result.error, result.data
    return [row["id"] for row in result.data["results"]]


@pytest.fixture(autouse=True)
async def stop_searching(hass: HomeAssistant) -> Any:
    """Stop the search after each test, the way Spook unloading does.

    Else a rebuild waiting for its turn outlives the test.
    """
    yield
    if (home_search := hass.data.get(DATA_HOME_SEARCH)) is not None:
        home_search.async_stop()


@pytest.fixture
async def home(hass: HomeAssistant) -> None:
    """Set up a small home: two floors, a kitchen, a bedroom and a hallway.

    The kitchen has a ceiling light that is not called a kitchen light, a
    sensor that is, and a plug. Upstairs, a bedroom with a thermostat and a
    temperature sensor. A light in the hallway is hidden, another disabled.
    """
    floor_registry = fr.async_get(hass)
    area_registry = ar.async_get(hass)
    label_registry = lr.async_get(hass)
    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)

    ground = floor_registry.async_create("Ground Floor", aliases={"Downstairs"})
    upstairs = floor_registry.async_create("First Floor", aliases={"Upstairs", "Boven"})
    kitchen = area_registry.async_create(
        "Kitchen", aliases={"Keuken"}, floor_id=ground.floor_id
    )
    bedroom = area_registry.async_create("Bedroom", floor_id=upstairs.floor_id)
    hallway = area_registry.async_create("Hallway", floor_id=ground.floor_id)

    entry = MockConfigEntry(domain="hue")
    entry.add_to_hass(hass)
    bulb = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("hue", "bulb")},
        name="Hue Bulb",
        manufacturer="Signify",
        model="Hue Go",
    )
    device_registry.async_update_device(bulb.id, area_id=kitchen.id)
    device_registry.async_update_device(
        device_registry.async_get_or_create(
            config_entry_id=entry.entry_id,
            identifiers={("hue", "attic")},
            name="Attic Bulb",
        ).id,
        disabled_by=dr.DeviceEntryDisabler.USER,
    )

    def add(
        entity_id: str,
        name: str,
        state: str,
        *,
        area_id: str | None = None,
        device_id: str | None = None,
        **attributes: Any,
    ) -> er.RegistryEntry:
        domain, _, object_id = entity_id.partition(".")
        registered = entity_registry.async_get_or_create(
            domain,
            "hue",
            object_id,
            suggested_object_id=object_id,
            original_name=name,
            original_device_class=attributes.get("device_class"),
            device_id=device_id,
            config_entry=entry if device_id else None,
        )
        entity_registry.async_update_entity(entity_id, area_id=area_id)
        hass.states.async_set(entity_id, state, {"friendly_name": name, **attributes})
        return registered

    add("light.ceiling", "Ceiling", "on", device_id=bulb.id)
    entity_registry.async_update_entity("light.ceiling", aliases=["Big light"])
    add(
        "sensor.kitchen_light_level",
        "Kitchen Light Level",
        "230",
        area_id=kitchen.id,
        device_class="illuminance",
        unit_of_measurement="lx",
    )
    add("switch.kettle", "Kettle", "off", area_id=kitchen.id, device_class="outlet")
    add("climate.bedroom", "Bedroom Thermostat", "heat", area_id=bedroom.id)
    add(
        "sensor.bedroom_temperature",
        "Bedroom Temperature",
        "19.5",
        area_id=bedroom.id,
        device_class="temperature",
        unit_of_measurement="°C",
    )
    entity_registry.async_update_entity(
        "sensor.bedroom_temperature",
        labels={label_registry.async_create("Night").label_id},
    )
    add("light.hallway", "Hallway Light", "off", area_id=hallway.id)
    add("light.hallway_ceiling", "Hallway Ceiling", "off", area_id=hallway.id)
    add("light.hallway_spare", "Hallway Light Spare", "off", area_id=hallway.id)
    entity_registry.async_update_entity(
        "light.hallway", hidden_by=er.RegistryEntryHider.USER
    )
    entity_registry.async_update_entity(
        "light.hallway_spare", disabled_by=er.RegistryEntryDisabler.USER
    )
    hass.states.async_remove("light.hallway_spare")


@pytest.mark.usefixtures("home")
async def test_a_room_and_a_kind_find_what_is_there(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test 'kitchen light' finds the light in the kitchen, and says why.

    The light is in the kitchen through its device, and called Ceiling. The
    sensor called Kitchen Light Level is no light, and comes behind it.
    """
    result = await _search(hass, hass_admin_user, "kitchen light")
    ids = _ids(result)

    assert ids[0] == "light.ceiling"
    assert ids.index("light.ceiling") < ids.index("sensor.kitchen_light_level")

    row = result.data["results"][0]
    assert row == {
        "kind": "entity",
        "id": "light.ceiling",
        "name": "Ceiling",
        "domain": "light",
        "state": "on",
        "area": "Kitchen",
        "floor": "Ground Floor",
        "why": "area 'Kitchen', alias 'Big light'",
    }
    assert result.data["total"] == len(ids)
    assert "spook__find_usages" in result.data["hint"]


@pytest.mark.usefixtures("home")
async def test_a_floor_and_a_device_class(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test 'upstairs temperature' finds the sensor on the upper floor."""
    result = await _search(hass, hass_admin_user, "upstairs temperature")

    assert _ids(result) == ["sensor.bedroom_temperature"]
    row = result.data["results"][0]
    assert row["state"] == "19.5 °C"
    assert row["device_class"] == "temperature"
    assert row["why"] == "floor 'First Floor', name"


@pytest.mark.usefixtures("home")
async def test_aliases_and_synonyms(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an alias, an area alias and a synonym in Dutch all find things."""
    assert _ids(await _search(hass, hass_admin_user, "big light"))[0] == "light.ceiling"
    assert _ids(await _search(hass, hass_admin_user, "keuken"))[0] == "kitchen"

    result = await _search(hass, hass_admin_user, "stopcontact")
    assert _ids(result) == ["switch.kettle"]
    assert result.data["results"][0]["why"] == "synonym 'stopcontact' for switch"


@pytest.mark.usefixtures("home")
async def test_several_phrasings_the_best_counts(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a phrasing that finds nothing takes nothing away from one that does."""
    result = await _search(hass, hass_admin_user, "swimming pool", "thermostat")

    assert _ids(result)[0] == "climate.bedroom"


@pytest.mark.usefixtures("home")
async def test_the_filters(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test each filter leaves out what does not fit it."""
    assert _ids(await _search(hass, hass_admin_user, "kitchen", kind="area")) == [
        "kitchen"
    ]
    assert _ids(await _search(hass, hass_admin_user, "kitchen", domain="switch")) == [
        "switch.kettle"
    ]
    assert _ids(
        await _search(hass, hass_admin_user, "bedroom", device_class="temperature")
    ) == ["sensor.bedroom_temperature"]

    # An area or a floor by its name, its alias or its ID, any case.
    for area in ("Kitchen", "keuken", "kitchen"):
        found = _ids(
            await _search(hass, hass_admin_user, "light", area=area, kind="entity")
        )
        assert found == ["light.ceiling", "sensor.kitchen_light_level"]
    for floor in ("Boven", "first_floor"):
        found = _ids(await _search(hass, hass_admin_user, "bedroom", floor=floor))
        assert "climate.bedroom" in found
        assert "light.ceiling" not in found


@pytest.mark.usefixtures("home")
async def test_an_unknown_area_or_floor_is_said(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a filter on a place that is not there says so, rather than nothing."""
    result = await _search(hass, hass_admin_user, "light", area="Attic")
    assert result.error
    assert "'Attic'" in result.data["error"]

    result = await _search(hass, hass_admin_user, "light", floor="Basement")
    assert result.error
    assert "'Basement'" in result.data["error"]


@pytest.mark.usefixtures("home")
async def test_disabled_left_out_and_hidden_behind(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test what is disabled is only found when asked, what is hidden comes last."""
    result = await _search(hass, hass_admin_user, "hallway")
    assert _ids(result) == ["hallway", "light.hallway_ceiling", "light.hallway"]
    assert result.data["results"][2]["hidden"] is True

    result = await _search(hass, hass_admin_user, "hallway", include_disabled=True)
    rows = {row["id"]: row for row in result.data["results"]}
    assert rows["light.hallway_spare"]["disabled"] is True
    assert "state" not in rows["light.hallway_spare"]

    rows = (await _search(hass, hass_admin_user, "attic bulb")).data["results"]
    assert "Attic Bulb" not in [row["name"] for row in rows]
    found = _ids(
        await _search(hass, hass_admin_user, "attic bulb", include_disabled=True)
    )
    assert len(found) == 1


@pytest.mark.usefixtures("home")
async def test_a_word_the_home_does_not_know(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test one unknown word does not sink a question, and says it matched nothing.

    Only when nothing matches every word. And what did match has to say
    something: a word as broad as sensor is not enough.
    """
    result = await _search(hass, hass_admin_user, "noisy kettle")
    assert _ids(result) == ["switch.kettle"]
    row = result.data["results"][0]
    assert row["partial"] is True
    assert row["why"] == "name, no match for 'noisy'"
    assert "every word" in result.data["hint"]

    assert not _ids(await _search(hass, hass_admin_user, "xyzzy sensor"))
    assert not _ids(await _search(hass, hass_admin_user, "xyzzy quux kettle"))

    # Something that matches every word keeps the rest out.
    assert (
        "partial"
        not in (await _search(hass, hass_admin_user, "kettle")).data["results"][0]
    )


@pytest.mark.usefixtures("home")
async def test_people_only_for_someone_signed_in(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a request without a user finds no people, nor where they are.

    Like spook__list_people refuses it. A satellite still searches the
    rest of the home, and is told something was left out. The phone is a
    device with only a tracker, so it is left out too.
    """
    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)
    entry = MockConfigEntry(domain="mobile_app")
    entry.add_to_hass(hass)
    phone = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("mobile_app", "phone")},
        name="Paulus Phone",
    )
    entity_registry.async_get_or_create(
        "device_tracker",
        "mobile_app",
        "phone",
        suggested_object_id="paulus_phone",
        original_name="Paulus Phone",
        device_id=phone.id,
        config_entry=entry,
    )
    hass.states.async_set(
        "device_tracker.paulus_phone", "Work", {"friendly_name": "Paulus Phone"}
    )
    hass.states.async_set("person.paulus", "Work", {"friendly_name": "Paulus"})
    hass.states.async_set("light.paulus_desk", "on", {"friendly_name": "Paulus Desk"})

    admin = await _search(hass, hass_admin_user, "paulus")
    assert set(_ids(admin)) == {
        "person.paulus",
        "device_tracker.paulus_phone",
        phone.id,
        "light.paulus_desk",
    }
    assert "note" not in admin.data

    anonymous = await _search(hass, None, "paulus")
    assert _ids(anonymous) == ["light.paulus_desk"]
    assert anonymous.data["total"] == 1
    assert "signed-in" in anonymous.data["note"]
    assert "Work" not in str(anonymous.data)

    # Nothing about people in what was asked: nothing left out, nothing said.
    assert "note" not in (await _search(hass, None, "kettle")).data


@pytest.mark.usefixtures("home")
async def test_words_joined_get_past_the_quick_look(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test words that only match joined are not turned away before scoring.

    'washing machine' is a washer only as one word, and neither 'washing'
    nor 'machine' is anywhere in the switch called Washer.
    """
    kitchen = ar.async_get(hass).async_get_area_by_name("Kitchen")
    entity_registry = er.async_get(hass)
    entity_registry.async_get_or_create(
        "switch", "hue", "washer", suggested_object_id="washer"
    )
    entity_registry.async_update_entity("switch.washer", area_id=kitchen.id)
    hass.states.async_set("switch.washer", "off", {"friendly_name": "Washer"})

    assert _ids(await _search(hass, hass_admin_user, "kitchen washing machine")) == [
        "switch.washer"
    ]


@pytest.mark.usefixtures("home")
async def test_a_device_without_a_name_still_places_its_entities(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an entity is where its unnamed device is.

    A device without a name is no result of its own, but its entities are
    still in its area, and on that area's floor.
    """
    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)
    entry = MockConfigEntry(domain="hue")
    entry.add_to_hass(hass)
    nameless = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("hue", "nameless")}
    )
    bedroom = ar.async_get(hass).async_get_area_by_name("Bedroom")
    # The registry names a device after its config entry, unless told not to.
    device_registry.async_update_device(nameless.id, area_id=bedroom.id, name=None)
    entity_registry.async_get_or_create(
        "fan",
        "hue",
        "dehumidifier",
        suggested_object_id="dehumidifier",
        original_name="Dehumidifier",
        device_id=nameless.id,
        config_entry=entry,
    )
    hass.states.async_set("fan.dehumidifier", "off", {"friendly_name": "Dehumidifier"})

    assert _ids(
        await _search(hass, hass_admin_user, "dehumidifier", area="Bedroom")
    ) == ["fan.dehumidifier"]
    result = await _search(hass, hass_admin_user, "upstairs bedroom dehumidifier")
    assert _ids(result) == ["fan.dehumidifier"]
    assert nameless.id not in _ids(await _search(hass, hass_admin_user, "bedroom"))


@pytest.mark.usefixtures("home")
async def test_a_new_device_class_is_found(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a state that starts saying its device class is found by it.

    Only the state says it: the entity has no entry in the registry.
    """
    hass.states.async_set("sensor.cellar", "12", {"friendly_name": "Cellar"})
    assert not _ids(
        await _search(hass, hass_admin_user, "cellar", device_class="temperature")
    )

    hass.states.async_set(
        "sensor.cellar",
        "12",
        {"friendly_name": "Cellar", "device_class": "temperature"},
    )
    await hass.async_block_till_done()
    assert _ids(
        await _search(hass, hass_admin_user, "cellar", device_class="temperature")
    ) == ["sensor.cellar"]


@pytest.mark.usefixtures("home")
async def test_people_left_out_before_partial_matching(
    hass: HomeAssistant,
) -> None:
    """Test a tracker left out does not take the place of what else matches.

    "Noisy Kettle" matches the tracker in full, and the kettle all but a
    word. Without a user the tracker is left out before that is decided, so
    the kettle is found, partly.
    """
    hass.states.async_set(
        "device_tracker.noisy_kettle", "home", {"friendly_name": "Noisy Kettle"}
    )

    result = await _search(hass, None, "noisy kettle")
    assert _ids(result) == ["switch.kettle"]
    assert result.data["results"][0]["partial"] is True
    assert "signed-in" in result.data["note"]


@pytest.mark.usefixtures("home")
async def test_device_class_as_core_has_it(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the device class is the user's choice, then what the state says.

    The registry remembers what the integration said last, the state says
    what it says now. A device class the user set wins over both. The
    device goes by the same.
    """
    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)
    entry = MockConfigEntry(domain="hue")
    entry.add_to_hass(hass)
    station = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("hue", "station")},
        name="Weather Station",
    )
    entity_registry.async_get_or_create(
        "sensor",
        "hue",
        "station",
        suggested_object_id="station",
        original_name="Station",
        original_device_class="temperature",
        device_id=station.id,
        config_entry=entry,
    )
    hass.states.async_set(
        "sensor.station", "60", {"friendly_name": "Station", "device_class": "humidity"}
    )

    assert _ids(
        await _search(hass, hass_admin_user, "station", device_class="humidity")
    ) == ["sensor.station"]
    assert not _ids(
        await _search(hass, hass_admin_user, "station", device_class="temperature")
    )
    assert station.id in _ids(
        await _search(hass, hass_admin_user, "station humidity", kind="device")
    )

    entity_registry.async_update_entity("sensor.station", device_class="moisture")
    await hass.async_block_till_done()
    assert _ids(
        await _search(hass, hass_admin_user, "station", device_class="moisture")
    ) == ["sensor.station"]


async def test_a_state_without_a_device_class_has_none(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an entity whose state drops its device class is not found by it.

    What the registry remembers the integration said last is only for an
    entity without a state.
    """
    entry = MockConfigEntry(domain="hue")
    entry.add_to_hass(hass)
    er.async_get(hass).async_get_or_create(
        "sensor",
        "hue",
        "probe",
        suggested_object_id="probe",
        original_name="Probe",
        original_device_class="temperature",
        config_entry=entry,
    )
    hass.states.async_set("sensor.probe", "1", {"friendly_name": "Probe"})

    assert not _ids(
        await _search(hass, hass_admin_user, "probe", device_class="temperature")
    )

    hass.states.async_remove("sensor.probe")
    await hass.async_block_till_done()
    assert _ids(
        await _search(hass, hass_admin_user, "probe", device_class="temperature")
    ) == ["sensor.probe"]


async def test_a_garage_door_cover_is_a_door(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a garage door cover is found as a door, by its own device class."""
    hass.states.async_set(
        "cover.big_one",
        "closed",
        {"friendly_name": "Big one", "device_class": "garage"},
    )

    assert "cover.big_one" in _ids(await _search(hass, hass_admin_user, "deur"))


@pytest.mark.parametrize("query", ["curtain", "curtains", "gordijn", "vorhang"])
async def test_a_synonym_for_a_device_class_puts_that_class_first(
    hass: HomeAssistant, hass_admin_user: MockUser, query: str
) -> None:
    """Test a curtain is found before an awning: both are covers, one is a curtain."""
    hass.states.async_set(
        "cover.awning",
        "closed",
        {"friendly_name": "Awning", "device_class": "awning"},
    )
    hass.states.async_set(
        "cover.drapes",
        "closed",
        {"friendly_name": "Drapes", "device_class": "curtain"},
    )

    assert _ids(await _search(hass, hass_admin_user, query))[0] == "cover.drapes"


@pytest.mark.usefixtures("home")
async def test_a_child_device_is_where_its_parent_is(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a child device without an area of its own is in its parent's.

    The child, and its entities without an area of their own, the same way
    Home Assistant itself has it.
    """
    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)
    kitchen = ar.async_get(hass).async_get_area_by_name("Kitchen")
    entry = MockConfigEntry(domain="hue")
    entry.add_to_hass(hass)
    hub = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("hue", "hub")}, name="Hub"
    )
    device_registry.async_update_device(hub.id, area_id=kitchen.id)
    child = device_registry.async_get_or_create_child(
        config_entry_id=entry.entry_id,
        identifiers={("hue", "socket")},
        name="Hub Socket",
        parent_device_id=hub.id,
    )
    entity_registry.async_get_or_create(
        "switch",
        "hue",
        "hub_socket",
        suggested_object_id="hub_socket",
        original_name="Hub Socket",
        device_id=child.id,
        config_entry=entry,
    )
    hass.states.async_set("switch.hub_socket", "on", {"friendly_name": "Hub Socket"})

    found = _ids(await _search(hass, hass_admin_user, "hub socket", area="Kitchen"))
    assert {"switch.hub_socket", child.id} <= set(found)
    assert "switch.hub_socket" in _ids(
        await _search(hass, hass_admin_user, "kitchen socket")
    )


@pytest.mark.usefixtures("home")
async def test_a_child_device_has_no_details_to_read(
    hass: HomeAssistant, hass_admin_user: MockUser, caplog: pytest.LogCaptureFixture
) -> None:
    """Test a child device is searched without reading what it lacks."""
    device_registry = dr.async_get(hass)
    entry = MockConfigEntry(domain="hue")
    entry.add_to_hass(hass)
    hub = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("hue", "hub")}, name="Hub"
    )
    child = device_registry.async_get_or_create_child(
        config_entry_id=entry.entry_id,
        identifiers={("hue", "socket")},
        name="Hub Socket",
        parent_device_id=hub.id,
    )

    assert child.id in _ids(await _search(hass, hass_admin_user, "hub socket"))
    assert "ChildDeviceEntry" not in caplog.text


@pytest.mark.usefixtures("home")
async def test_a_typo_of_a_plural_name(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a typo read as a word finds that word's plural.

    'battary' is a typo of 'battery', and a label called Batteries is
    that. Nowhere does it say 'battery', which the quick look before the
    scoring took for not there.
    """
    batteries = lr.async_get(hass).async_create("Batteries")

    result = await _search(hass, hass_admin_user, "battary", kind="label")
    assert _ids(result) == [batteries.label_id]


@pytest.mark.usefixtures("home")
async def test_words_joined_in_a_partial_match(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test words that only match joined count as matched in a partial match.

    'washing machine' is a washer as one word, also with a word left over:
    only 'noisy' matches nothing.
    """
    kitchen = ar.async_get(hass).async_get_area_by_name("Kitchen")
    entity_registry = er.async_get(hass)
    entity_registry.async_get_or_create(
        "switch", "hue", "washer", suggested_object_id="washer"
    )
    entity_registry.async_update_entity("switch.washer", area_id=kitchen.id)
    hass.states.async_set("switch.washer", "off", {"friendly_name": "Washer"})

    result = await _search(hass, hass_admin_user, "noisy kitchen washing machine")
    assert _ids(result)[0] == "switch.washer"
    row = result.data["results"][0]
    assert row["partial"] is True
    assert row["why"].endswith("no match for 'noisy'")
    assert row["why"].count("no match") == 1


@pytest.mark.usefixtures("home")
async def test_limit_and_total(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test the limit cuts the list, and the total still counts everything."""
    result = await _search(hass, hass_admin_user, "bedroom", limit=1)

    assert len(result.data["results"]) == 1
    assert result.data["total"] > 1


@pytest.mark.usefixtures("home")
async def test_nothing_found_says_what_to_try(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a search that finds nothing says so, with what to try instead."""
    result = await _search(hass, hass_admin_user, "swimming pool")

    assert result.data["total"] == 0
    assert result.data["results"] == []
    assert "Nothing matched" in result.data["hint"]


async def test_no_words_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test queries of only spaces and dashes are turned back."""
    result = await _search(hass, hass_admin_user, " - ", "")

    assert result.error
    assert "no words" in result.data["error"]


async def test_only_for_administrators(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test a user who is not an administrator is refused, and nothing is built."""
    result = await _search(hass, hass_read_only_user, "kitchen")

    assert result.error
    assert "administrators" in result.data["error"]
    assert DATA_HOME_SEARCH not in hass.data


async def test_nothing_is_built_at_setup(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the index waits for the first search, and goes with the tools.

    Setting the tools up reads nothing of the home. The first search builds
    the index, and putting the tools away stops it following the home.
    """
    put_away = await llm_tools.async_setup_spook_tools(hass)
    assert DATA_HOME_SEARCH not in hass.data

    await _search(hass, hass_admin_user, "kitchen")
    home_search = hass.data[DATA_HOME_SEARCH]
    assert home_search.built

    put_away()
    assert DATA_HOME_SEARCH not in hass.data
    assert not home_search.built


@pytest.mark.usefixtures("home")
async def test_a_registry_change_is_found(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a renamed entity is found by its new name, at once and in the background.

    The next search builds the index again when the home changed. Without a
    search, it is built again in the background, once the changes stop.
    """
    assert not _ids(await _search(hass, hass_admin_user, "pantry"))
    home_search = hass.data[DATA_HOME_SEARCH]

    er.async_get(hass).async_update_entity("switch.kettle", name="Pantry Kettle")
    hass.states.async_set(
        "switch.kettle", "off", {"friendly_name": "Pantry Kettle"}, force_update=True
    )
    await hass.async_block_till_done()
    assert _ids(await _search(hass, hass_admin_user, "pantry")) == ["switch.kettle"]

    # A new area, and no search: built again once the changes have stopped.
    built = await home_search.async_index()
    ar.async_get(hass).async_create("Pantry")
    await hass.async_block_till_done()
    async_fire_time_changed(hass, dt_util.utcnow() + _PAST_COOLDOWN)
    await hass.async_block_till_done()

    rebuilt = await home_search.async_index()
    assert rebuilt is not built
    assert "pantry" in [hit.thing.id for hit in rebuilt.search(["pantry"]).hits]


@pytest.mark.usefixtures("home")
async def test_built_again_once_the_changes_stop(
    hass: HomeAssistant, hass_admin_user: MockUser, freezer: FrozenDateTimeFactory
) -> None:
    """Test each change starts the wait over.

    Changes at 0 and 9 seconds build again 10 seconds after the last one,
    not 10 seconds after the first.
    """
    await _search(hass, hass_admin_user, "kitchen")
    area_registry = ar.async_get(hass)

    with patch(
        "custom_components.spook.search.home_search.HomeIndex", wraps=HomeIndex
    ) as builds:
        area_registry.async_create("Pantry")
        await hass.async_block_till_done()
        await _pass(hass, freezer, timedelta(seconds=9))

        area_registry.async_create("Cellar")
        await hass.async_block_till_done()
        await _pass(hass, freezer, timedelta(seconds=9))
        assert not builds.called

        await _pass(hass, freezer, timedelta(seconds=2))
        assert builds.call_count == 1


async def test_an_automation_reload_is_found(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an automation added by a reload is found, without an ID even."""
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "alias": "Wake up",
                    "triggers": {"trigger": "event", "event_type": "alarm"},
                    "actions": [],
                }
            ]
        },
    )
    await hass.async_block_till_done()
    assert _ids(await _search(hass, hass_admin_user, "wake up")) == [
        "automation.wake_up"
    ]

    with patch(
        "homeassistant.config.async_hass_config_yaml",
        return_value={
            "automation": [
                {
                    "alias": "Sleep tight",
                    "triggers": {"trigger": "event", "event_type": "night"},
                    "actions": [],
                }
            ]
        },
    ):
        await hass.services.async_call("automation", "reload", blocking=True)
        await hass.async_block_till_done()

    assert not _ids(await _search(hass, hass_admin_user, "wake up"))
    result = await _search(hass, hass_admin_user, "sleep tight")
    assert _ids(result) == ["automation.sleep_tight"]
    assert result.data["results"][0]["kind"] == "automation"
