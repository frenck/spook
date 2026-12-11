"""Tests for X-ray's what uses what: every place read once, and turned around.

A real home: real automations, one of them made from a blueprint, a script,
a scene, a group, a template helper and dashboards Home Assistant stores.
What is said here is held against `spook__find_usages` for the very same
home: the two read with the same readers, and must never disagree.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

import asyncio
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import patch
from typing import TYPE_CHECKING, Any, Final

from homeassistant.config_entries import ConfigEntryDisabler
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)
from homeassistant.setup import async_setup_component
from homeassistant.helpers.target import (
    TargetSelection,
    async_extract_referenced_entity_ids,
)
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed
import pytest

from custom_components.spook.usage.finding import (
    UNSURE_DRAWN_WHEN_OPENED,
    async_find_device_usages,
    async_find_usages,
    async_names_it_goes_by,
    Place,
    async_read_every_place,
    async_sources,
    dashboard_edit_url,
    read_dashboard,
)
from custom_components.spook.usage.target_touching import StepTouches, touched_through
from custom_components.spook.templates.doubt import (
    UNSURE_GOES_THROUGH_MANY,
    UNSURE_WORKED_OUT,
    unsure_in_configuration,
)
from custom_components.spook.templates.reading import async_entity_ids_in_configuration
from custom_components.spook.xray.model import (
    DATA_XRAY,
    SIGNAL_XRAY_CHANGED,
    async_get_xray,
    entity_page,
)
from custom_components.spook.xray.usage import (
    DATA_XRAY_USAGE,
    OFF_DISABLED,
    OFF_SWITCHED_OFF,
    async_find_place,
    async_get_xray_usage,
    async_impact,
    async_reach,
    async_usage_counts,
    async_ways_in,
    async_single_points,
)
from tests.device_registry_helpers import OLD_DEVICE_ID, split_device
from tests.dispatcher_helpers import listen
from tests.xray.xray_usage_home import async_set_up_home

if TYPE_CHECKING:
    from pathlib import Path

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

# Switched off names the plug, home again its twin, the client: one thing.
PLACES_NAMING_THE_PLUG = ("automation.switched_off", "automation.home_again")


@pytest.fixture(autouse=True)
async def stop_xray(hass: HomeAssistant) -> Any:
    """Stop X-ray after each test, the way Spook unloading does."""
    yield
    for key in (DATA_XRAY_USAGE, DATA_XRAY):
        if (kept := hass.data.get(key)) is not None:
            kept.async_stop()


@pytest.fixture
async def home(
    hass: HomeAssistant, hass_storage: dict[str, Any], tmp_path: Path
) -> dict[str, str]:
    """Set up the home, with every kind of place that uses it."""
    return await async_set_up_home(hass, hass_storage, tmp_path)


def _ids(grouped: dict[str, list[dict[str, Any]]]) -> dict[str, set[str]]:
    """Return the places of an answer by kind, by ID, leaving out empty kinds."""
    return {kind: {row["id"] for row in rows} for kind, rows in grouped.items() if rows}


def _row(
    grouped: dict[str, list[dict[str, Any]]], kind: str, place_id: str
) -> dict[str, Any]:
    """Return one place of an answer."""
    return next(row for row in grouped[kind] if row["id"] == place_id)


async def _impact(hass: HomeAssistant, **thing: str) -> dict[str, Any]:
    """Return what uses a device or entity, the way the command answers."""
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    impact = async_impact(hass, model, usages, **thing)
    assert impact is not None
    return impact


async def test_it_agrees_with_find_usages(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test every entity, device, area, floor and label is used where find_usages says.

    The premise of the whole thing: one read of every place, turned around,
    finds exactly what asking about each one finds.
    """
    usages = await async_get_xray_usage(hass).async_usages()

    for entity_id in er.async_get(hass).entities:
        found = await async_find_usages(hass, entity_id, ("entity",))
        assert {(u.kind, u.id) for u in found} == {
            (usages.places[key].kind, usages.places[key].id)
            for key in usages.naming("entity", entity_id)
        }, entity_id

    for device_id in (home["lamp"], home["plug"], home["coordinator"]):
        found = await async_find_device_usages(hass, device_id)
        assert {(u.kind, u.id) for u in found} == {
            (usages.places[key].kind, usages.places[key].id)
            for key in usages.naming("device", device_id)
        }, device_id

    for kind, reference in (
        ("area", home["kitchen"]),
        ("area", home["attic"]),
        ("floor", home["upstairs"]),
        ("label", home["night"]),
    ):
        found = await async_find_usages(hass, reference, (kind,))
        also_called = async_names_it_goes_by(hass, kind, reference)
        assert {(u.kind, u.id) for u in found} == {
            (usages.places[key].kind, usages.places[key].id)
            for key in usages.naming(kind, reference, also_called)
        }, reference


async def test_who_uses_the_lamp(hass: HomeAssistant, home: dict[str, str]) -> None:
    """Test the lamp is used by name, by device, and through its room, floor and label."""
    impact = await _impact(hass, device_id=home["lamp"])
    uses = impact["uses"]

    assert impact["devices"] == [home["lamp"]]
    assert _ids(uses) == {
        "automation": {
            "automation.lamp_on_motion",
            "automation.kitchen_off",
            "automation.upstairs",
            "automation.at_night",
            "automation.by_its_alias",
            "automation.the_lamp_itself",
            "automation.from_a_blueprint",
        },
        "script": {"script.wake_up"},
        "scene": {"scene.dinner"},
        # Not set up, so it goes by its config entry, like find_usages says.
        "template": {home["words"]},
        "dashboard": {"dash-home"},
    }

    by_name = _row(uses, "automation", "automation.lamp_on_motion")
    assert by_name["entities"] == [home["kitchen_lamp"]]
    assert not by_name["device"]
    assert by_name["through"] == []

    assert _row(uses, "automation", "automation.the_lamp_itself")["device"]
    assert _row(uses, "automation", "automation.kitchen_off")["through"] == [
        {"kind": "area", "id": home["kitchen"], "name": "Kitchen"}
    ]
    assert _row(uses, "automation", "automation.upstairs")["through"] == [
        {"kind": "floor", "id": home["upstairs"], "name": "Upstairs"}
    ]
    assert _row(uses, "automation", "automation.at_night")["through"] == [
        {"kind": "label", "id": home["night"], "name": "Night"}
    ]
    # Named in a template by an alias of the kitchen.
    assert _row(uses, "automation", "automation.by_its_alias")["through"] == [
        {"kind": "area", "id": home["kitchen"], "name": "Kitchen"}
    ]
    assert (
        _row(uses, "dashboard", "dash-home")["edit_url"] == "/dash-home/kitchen?edit=1"
    )


async def test_each_use_says_its_role(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test each place says what it does with the lamp, by name, device or room.

    A template helper's state only looks at it, which has no role: it is
    used all the same.
    """
    uses = (await _impact(hass, device_id=home["lamp"]))["uses"]

    for automation_id in (
        "automation.lamp_on_motion",
        "automation.the_lamp_itself",
        "automation.kitchen_off",
        "automation.by_its_alias",
        "automation.from_a_blueprint",
    ):
        assert _row(uses, "automation", automation_id)["roles"] == ["does"]
    assert _row(uses, "script", "script.wake_up")["roles"] == ["does"]
    assert _row(uses, "scene", "scene.dinner")["roles"] == ["does"]
    assert _row(uses, "dashboard", "dash-home")["roles"] == ["shows"]
    assert _row(uses, "template", home["words"])["roles"] == []

    motion = (await _impact(hass, entity_id=home["motion"]))["uses"]
    assert _row(motion, "automation", "automation.sensor_nearby")["roles"] == ["checks"]


async def test_a_blueprint_input_is_a_use(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test an automation made from a blueprint uses the lamp its input names."""
    impact = await _impact(hass, device_id=home["lamp"])

    made = _row(impact["uses"], "automation", "automation.from_a_blueprint")
    assert made["entities"] == [home["kitchen_lamp"]]
    assert made["blueprint"] == "spook/lamp.yaml"
    assert made["unsure"] == []


async def test_what_it_cannot_read_it_says(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test a template that works out its target when it runs is said, never guessed.

    Neither "Every light" nor "Some room" names the lamp, so neither is said
    to use it. Both say why they may use more than what they name.
    """
    impact = await _impact(hass, device_id=home["lamp"])
    usages = await async_get_xray_usage(hass).async_usages()

    assert "automation.every_light" not in _ids(impact["uses"])["automation"]
    assert "automation.some_room" not in _ids(impact["uses"])["automation"]
    assert usages.places[("automation", "automation.every_light")].unsure == {
        UNSURE_GOES_THROUGH_MANY
    }
    assert usages.places[("automation", "automation.some_room")].unsure == {
        UNSURE_WORKED_OUT
    }
    assert usages.places[("dashboard", "dash-areas")].unsure == {
        UNSURE_DRAWN_WHEN_OPENED
    }
    assert not usages.places[("automation", "automation.lamp_on_motion")].unsure
    # Left out of the answer, so said with what was not read: they may use it.
    assert {(row["kind"], row["id"]) for row in impact["not_read"]["unsure"]} == {
        ("automation", "automation.every_light"),
        ("automation", "automation.some_room"),
        ("dashboard", "dash-areas"),
    }


async def test_off_says_why(hass: HomeAssistant, home: dict[str, str]) -> None:
    """Test an automation switched off, and a disabled helper, say they are off."""
    impact = await _impact(hass, device_id=home["plug"])
    assert _row(impact["uses"], "automation", "automation.switched_off")["off"] == (
        OFF_SWITCHED_OFF
    )

    # Never set up, so there is nothing to unload, and it says so.
    await hass.config_entries.async_set_disabled_by(
        home["words"], ConfigEntryDisabler.USER
    )
    await hass.async_block_till_done()
    impact = await _impact(hass, device_id=home["lamp"])
    assert _row(impact["uses"], "template", home["words"])["off"] == (OFF_DISABLED)


async def test_an_entity_is_only_what_names_it(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test asking about an entity claims no more than is true.

    A place that names the device only says so, with the entity not in it.
    The diagnostic sensor is not reached through the kitchen: Home Assistant
    leaves settings and diagnostics out of an area target.
    """
    impact = await _impact(hass, entity_id=home["lamp_signal"])
    uses = impact["uses"]

    itself = _row(uses, "automation", "automation.the_lamp_itself")
    assert itself["device"]
    assert itself["entities"] == []
    assert "automation.kitchen_off" not in _ids(uses)["automation"]
    assert "automation.lamp_on_motion" not in _ids(uses)["automation"]
    assert impact["behind"]["devices"] == []

    impact = await _impact(hass, entity_id=home["kitchen_lamp"])
    assert _row(impact["uses"], "automation", "automation.lamp_on_motion")[
        "entities"
    ] == [home["kitchen_lamp"]]
    assert _row(impact["uses"], "automation", "automation.kitchen_off")["through"]


def _add_the_corners_of_targets(hass: HomeAssistant, home: dict[str, str]) -> None:
    """Add what Home Assistant's targets treat apart to the home, see below."""
    entity_registry = er.async_get(hass)
    device_registry = dr.async_get(hass)
    spare = lr.async_get(hass).async_create("Spare").label_id
    shelly = hass.config_entries.async_entries("shelly")[0]

    def part(key: str) -> str:
        child = device_registry.async_get_or_create_child(
            config_entry_id=shelly.entry_id,
            identifiers={("shelly", key)},
            name=key.title(),
            parent_device_id=home["plug"],
        )
        entity_registry.async_get_or_create(
            "switch", "shelly", key, config_entry=shelly, device_id=child.id
        )
        return child.id

    part("left")
    device_registry.async_update_child_device(part("right"), area_id=home["kitchen"])
    device_registry.async_update_device(home["plug"], labels={spare})

    for key, extra in (
        ("hidden", {"hidden_by": er.RegistryEntryHider.USER}),
        ("setting", {"entity_category": er.EntityCategory.CONFIG}),
        ("elsewhere", {}),
    ):
        entry = entity_registry.async_get_or_create(
            "sensor",
            "zha",
            key,
            device_id=home["lamp"],
            original_name=key.title(),
            **extra,
        )
        entity_registry.async_update_entity(entry.entity_id, labels={spare})
    # The last one goes to another room than its device, without the label.
    entity_registry.async_update_entity(
        entry.entity_id, area_id=home["attic"], labels=set()
    )
    ar.async_get(hass).async_update(home["shed"], labels={home["night"]})


async def test_ways_in_agree_with_home_assistant(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test every area, floor and label reaches what Home Assistant's targets reach.

    Held against `async_extract_referenced_entity_ids` itself, for every
    device and entity, so the rules are Home Assistant's, never copied. The
    home gets the corners those rules have: a hidden entity and a setting
    with a label right on them, an entity in another room than its device,
    a labelled area, and the parts of a labelled device, one in a room of
    its own.
    """
    _add_the_corners_of_targets(hass, home)
    entity_registry = er.async_get(hass)

    model = await async_get_xray(hass).async_index()
    ways = [
        *(("area", area_id) for area_id in ar.async_get(hass).areas),
        *(("floor", floor_id) for floor_id in fr.async_get(hass).floors),
        *(("label", label_id) for label_id in lr.async_get(hass).labels),
    ]
    for kind, way_id in ways:
        selected = async_extract_referenced_entity_ids(
            hass, TargetSelection({f"{kind}_id": way_id})
        )
        for device_id in model.devices:
            reached = (kind, way_id) in async_ways_in(
                hass, model, (device_id,), ()
            ).all()
            assert reached == (device_id in selected.referenced_devices), (
                kind,
                way_id,
                device_id,
            )
        for entity_id in entity_registry.entities:
            reached = (kind, way_id) in async_ways_in(
                hass, model, (), (entity_id,)
            ).all()
            assert reached == (
                entity_id in selected.referenced | selected.indirectly_referenced
            ), (kind, way_id, entity_id)


async def test_twins_are_one_thing(hass: HomeAssistant, home: dict[str, str]) -> None:
    """Test a place that names the router's client of the plug uses the plug."""
    impact = await _impact(hass, device_id=home["plug"])

    assert set(impact["devices"]) == {home["plug"], home["client"]}
    assert _row(impact["uses"], "automation", "automation.home_again")["entities"] == [
        home["tracker"]
    ]

    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    counts = async_usage_counts(hass, model, usages)
    leader = model.devices[home["plug"]].twin_of or home["plug"]
    other = home["client"] if leader == home["plug"] else home["plug"]
    # The switched off automation names the plug, "Home again" the client.
    assert counts["things"][leader] == {
        "direct": 2,
        "through": 0,
        "kinds": {"automation": 2},
    }
    assert other not in counts["things"]


async def test_what_breaks_behind_a_hub(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test the coordinator answers for what connects through it, kept apart."""
    impact = await _impact(hass, device_id=home["coordinator"])

    # Nothing names it, but it is in the attic, upstairs.
    assert _ids(impact["uses"]) == {
        "automation": {"automation.upstairs"},
        "dashboard": {"dash-home"},
    }
    assert set(impact["behind"]["devices"]) == {
        home["router"],
        home["sensor"],
        home["lamp"],
    }
    behind = impact["behind"]["uses"]
    sensor_nearby = _row(behind, "automation", "automation.sensor_nearby")
    assert sensor_nearby["devices"] == [home["sensor"]]
    assert sensor_nearby["roles"] == ["checks"]
    assert _row(behind, "group", "group.downstairs")["entities"] == [home["motion"]]
    assert impact["behind"]["another_network"] == []

    # Through a room, kept apart from what names it, with how much of it goes.
    reached = impact["behind"]["reached"]
    assert "automation.kitchen_off" not in _ids(behind)["automation"]
    kitchen_off = _row(reached, "automation", "automation.kitchen_off")
    assert kitchen_off["devices"] == [home["lamp"]]
    assert (kitchen_off["behind"], kitchen_off["of"]) == (1, 1)
    assert kitchen_off["roles"] == ["does"]
    # Upstairs is the coordinator itself, and three things behind it.
    upstairs = _row(reached, "automation", "automation.upstairs")
    assert upstairs["through"] == [
        {"kind": "floor", "id": home["upstairs"], "name": "Upstairs"}
    ]
    assert (upstairs["behind"], upstairs["of"]) == (3, 4)
    assert upstairs["another_network"] is False
    # It names the kitchen lamp: that one is in `uses`, and only there.
    assert "dash-home" in _ids(behind)["dashboard"]
    assert "dashboard" not in _ids(reached)


async def test_of_is_all_a_place_reaches(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test a place through two rooms, one behind the hub, counts both rooms.

    The lamp in the kitchen is behind the coordinator. The plug in the shed
    is not, nor an entity without a device in there: one of three goes.
    """
    entity_registry = er.async_get(hass)
    loose = entity_registry.async_get_or_create(
        "switch", "spook", "loose", original_name="Loose"
    ).entity_id
    entity_registry.async_update_entity(loose, area_id=home["shed"])
    both = MockConfigEntry(
        domain="template",
        title="Kitchen and shed",
        options={
            "template_type": "sensor",
            "name": "Kitchen and shed",
            "state": "{{ area_entities('Kitchen') + area_entities('Shed') }}",
        },
    )
    both.add_to_hass(hass)

    impact = await _impact(hass, device_id=home["coordinator"])

    row = _row(impact["behind"]["reached"], "template", both.entry_id)
    assert row["through"] == [
        {"kind": "area", "id": home["kitchen"], "name": "Kitchen"}
    ]
    assert (row["behind"], row["of"]) == (1, 3)


async def test_area_counts_go_by_where_each_entity_is(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test an entity counts in its own room, one without a device too, and once.

    A sensor of the kitchen lamp that sits in the attic counts in the attic.
    An entity without a device counts in its shed. A place that names the
    kitchen lamp and the kitchen is direct there, never through as well.
    """
    entity_registry = er.async_get(hass)
    elsewhere = entity_registry.async_get_or_create(
        "sensor", "zha", "elsewhere", device_id=home["lamp"], original_name="Elsewhere"
    ).entity_id
    entity_registry.async_update_entity(elsewhere, area_id=home["attic"])
    loose = entity_registry.async_get_or_create(
        "sensor", "spook", "loose", original_name="Loose"
    ).entity_id
    entity_registry.async_update_entity(loose, area_id=home["shed"])

    async def counts() -> dict[str, dict[str, int]]:
        model = await async_get_xray(hass).async_index()
        usages = await async_get_xray_usage(hass).async_usages()
        counted = async_usage_counts(hass, model, usages)
        # What may use more than it names is said with the counts too.
        assert "automation.every_light" in {
            place["id"] for place in counted["not_read"]["unsure"]
        }
        areas = counted["areas"]
        return {
            area_id: areas.get(area_id, {"direct": 0, "through": 0})
            for area_id in (home["attic"], home["kitchen"], home["shed"])
        }

    before = await counts()
    for title, state in (
        ("In the attic", "{{ states('" + elsewhere + "') }}"),
        ("On its own", "{{ states('" + loose + "') }}"),
        (
            "Lamp and kitchen",
            "{{ states('" + home["kitchen_lamp"] + "') }}"
            "{{ area_entities('Kitchen') }}",
        ),
    ):
        MockConfigEntry(
            domain="template",
            title=title,
            options={"template_type": "sensor", "name": title, "state": state},
        ).add_to_hass(hass)
    after = await counts()

    one_more = {"direct": 1, "through": 0}
    assert {
        area_id: {
            way: after[area_id][way] - before[area_id][way]
            for way in ("direct", "through")
        }
        for area_id in after
    } == {home["attic"]: one_more, home["kitchen"]: one_more, home["shed"]: one_more}


async def test_floor_counts_are_its_rooms_together_never_added_up(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test a floor counts each place once, what names it, and leaves out an unused one.

    One template names the motion sensor in the attic and the kitchen lamp:
    one more for each room, and one more for upstairs, not two. Another
    names the ground floor, which has a hall nothing in it uses: through
    on the floor, and on the hall. The roof has no rooms, and a third names
    it: through all the same. The cellar is used by nothing at all.
    """
    floor_registry = fr.async_get(hass)
    ground = floor_registry.async_create("Ground", level=0).floor_id
    cellar = floor_registry.async_create("Cellar", level=-1).floor_id
    roof = floor_registry.async_create("Roof", level=2).floor_id
    hall = ar.async_get(hass).async_create("Hall", floor_id=ground).id
    ar.async_get(hass).async_create("Vault", floor_id=cellar)

    async def counts() -> dict[str, Any]:
        model = await async_get_xray(hass).async_index()
        usages = await async_get_xray_usage(hass).async_usages()
        return async_usage_counts(hass, model, usages)

    before = await counts()
    assert ground not in before["floors"]
    for title, state in (
        (
            "Both rooms",
            "{{ states('" + home["motion"] + "') }}"
            "{{ states('" + home["kitchen_lamp"] + "') }}",
        ),
        ("The ground floor", "{{ floor_areas('Ground') }}"),
        ("The roof", "{{ floor_areas('Roof') }}"),
    ):
        MockConfigEntry(
            domain="template",
            title=title,
            options={"template_type": "sensor", "name": title, "state": state},
        ).add_to_hass(hass)
    after = await counts()

    def more(kind: str, place_id: str) -> dict[str, int]:
        nothing = {"direct": 0, "through": 0}
        return {
            way: after[kind].get(place_id, nothing)[way]
            - before[kind].get(place_id, nothing)[way]
            for way in ("direct", "through")
        }

    assert more("areas", home["attic"]) == {"direct": 1, "through": 0}
    assert more("areas", home["kitchen"]) == {"direct": 1, "through": 0}
    assert more("floors", home["upstairs"]) == {"direct": 1, "through": 0}
    assert after["floors"][ground] == {
        "direct": 0,
        "through": 1,
        "kinds": {"template": 1},
    }
    assert after["areas"][hall]["through"] == 1
    assert after["floors"][roof] == after["floors"][ground]
    assert cellar not in after["floors"]

    # Every place of a floor is of a kind too.
    for counted in after["floors"].values():
        assert sum(counted["kinds"].values()) == counted["direct"] + counted["through"]


async def test_another_network_may_find_another_way(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test what connects through a twin of a client is kept apart.

    The plug is a Wi-Fi client of the access point. A meter connects
    through the plug, in the network of the plug's own integration: when
    the access point goes, the plug may join another one, the meter with it.
    """
    meter = (
        dr.async_get(hass)
        .async_get_or_create(
            config_entry_id=hass.config_entries.async_entries("shelly")[0].entry_id,
            identifiers={("shelly", "meter")},
            name="Meter",
            via_device_id=home["plug"],
        )
        .id
    )
    dr.async_get(hass).async_update_device(meter, labels={home["night"]})

    impact = await _impact(hass, device_id=home["access_point"])
    model = await async_get_xray(hass).async_index()
    plug_thing = model.devices[home["plug"]].twin_of or home["plug"]
    client_thing = model.devices[home["client"]].twin_of or home["client"]
    assert impact["behind"]["devices"] == [plug_thing] == [client_thing]
    assert impact["behind"]["another_network"] == [meter]

    home_again = _row(impact["behind"]["uses"], "automation", "automation.home_again")
    assert home_again["another_network"] is False
    at_night = _row(impact["behind"]["reached"], "automation", "automation.at_night")
    assert at_night["devices"] == [meter]
    assert (at_night["behind"], at_night["of"]) == (1, 2)
    assert at_night["another_network"] is True

    usages = await async_get_xray_usage(hass).async_usages()
    access_point = next(
        hub
        for hub in async_single_points(hass, model, usages)
        if hub["device_id"] == home["access_point"]
    )
    assert access_point["behind"] == 1
    assert access_point["another_network"] == 1
    assert access_point["places"] == len(PLACES_NAMING_THE_PLUG)
    assert access_point["places_another_network"] == 0


async def test_counts_and_single_points(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test the counts for the whole home, and the hub the most depends on."""
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    counts = async_usage_counts(hass, model, usages)

    # Named by two automations, the script, the scene, the template helper
    # and the dashboard, and the blueprint's input. Reached by the kitchen,
    # its alias, upstairs and the label on it.
    assert counts["things"][home["lamp"]] == {
        "direct": 7,
        "through": 4,
        "kinds": {
            "automation": 7,
            "script": 1,
            "scene": 1,
            "template": 1,
            "dashboard": 1,
        },
    }
    # Only through the floor its room is on.
    assert counts["things"][home["router"]] == {
        "direct": 0,
        "through": 2,
        "kinds": {"automation": 1, "dashboard": 1},
    }
    # The label is on the lamp, not on the kitchen.
    assert counts["areas"][home["kitchen"]] == {
        "direct": 7,
        "through": 3,
        "kinds": {
            "automation": 6,
            "script": 1,
            "scene": 1,
            "template": 1,
            "dashboard": 1,
        },
    }
    assert counts["places"] == len(usages.places)
    assert counts["kinds"] == {
        "automation": 12,
        "script": 1,
        "scene": 1,
        "group": 1,
        "template": 1,
        "dashboard": 2,
    }
    # Every place is of a kind: none is lost on the way.
    for counted in (*counts["things"].values(), *counts["areas"].values()):
        assert sum(counted["kinds"].values()) == counted["direct"] + counted["through"]
    assert sum(counts["kinds"].values()) == counts["places"]

    hubs = async_single_points(hass, model, usages)
    # The router, the sensor behind it, and the lamp.
    assert {key: hubs[0][key] for key in ("device_id", "behind")} == {
        "device_id": home["coordinator"],
        "behind": 3,
    }


async def test_a_hub_is_used_through_what_is_behind_it(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test a hub says the places that lean on what is behind it, apart from its count.

    Nothing names the access point, but the plug connects through it as its
    client: it stays found nowhere, and `behind` says the places naming the
    plug, the number its own page leads with. The coordinator is reached
    through its floor too: both, never added up.
    """
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    counts = async_usage_counts(hass, model, usages)

    assert home["access_point"] not in counts["things"]
    assert counts["behind"][home["access_point"]] == {
        "places": len(PLACES_NAMING_THE_PLUG),
        "kinds": {"automation": 2},
    }

    # The headline of the hub's own page, for a hub nothing names.
    impact = await _impact(hass, device_id=home["access_point"])
    sure = {
        (kind, row["id"])
        for kind, rows in impact["behind"]["uses"].items()
        for row in rows
        if not row["another_network"]
    }
    assert counts["behind"][home["access_point"]]["places"] == len(sure)

    # Both ways: its own count does not change by one.
    assert counts["things"][home["coordinator"]] == {
        "direct": 0,
        "through": 2,
        "kinds": {"automation": 1, "dashboard": 1},
    }

    # One place in both: the home dashboard reaches the coordinator
    # through its floor and names the lamp behind it. Each count has it
    # once, and the whole home still counts every place once.
    coordinator = await _impact(hass, device_id=home["coordinator"])
    using_it = {
        (kind, row["id"]) for kind, rows in coordinator["uses"].items() for row in rows
    }
    leaning = {
        (kind, row["id"])
        for kind, rows in coordinator["behind"]["uses"].items()
        for row in rows
        if not row["another_network"]
    }
    assert using_it & leaning == {("dashboard", "dash-home")}
    assert counts["things"][home["coordinator"]]["through"] == len(using_it)
    assert counts["behind"][home["coordinator"]]["places"] == len(leaning)
    assert counts["places"] == len(usages.places)

    # The same number as single points, from the same places.
    hubs = {hub["device_id"]: hub for hub in async_single_points(hass, model, usages)}
    for hub_id in (home["coordinator"], home["access_point"]):
        assert counts["behind"][hub_id]["places"] == hubs[hub_id]["places"]

    # Nothing behind the lamp: not a hub. Every hub by the device that
    # stands for it, the plug and its client once.
    assert home["lamp"] not in counts["behind"]
    assert all(model.devices[hub_id].twin_of is None for hub_id in counts["behind"])


async def test_a_hub_by_its_parts_counts_what_names_them(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test a device with only a part behind it is a hub, as its own page has it.

    The plug's switch moves to a socket, a part of a power strip nothing
    names. The strip leans on what names the switch. What only reaches what
    is behind a hub through a label is not counted: the meter behind the
    plug carries the night label.
    """
    shelly = hass.config_entries.async_entries("shelly")[0].entry_id
    device_registry = dr.async_get(hass)
    strip = device_registry.async_get_or_create(
        config_entry_id=shelly, identifiers={("shelly", "strip")}, name="Strip"
    ).id
    socket = device_registry.async_get_or_create_child(
        config_entry_id=shelly,
        identifiers={("shelly", "socket")},
        name="Socket",
        parent_device_id=strip,
    ).id
    er.async_get(hass).async_update_entity(home["plug_switch"], device_id=socket)
    meter = device_registry.async_get_or_create(
        config_entry_id=shelly,
        identifiers={("shelly", "meter")},
        name="Meter",
        via_device_id=home["plug"],
    ).id
    device_registry.async_update_device(meter, labels={home["night"]})

    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    counts = async_usage_counts(hass, model, usages)

    naming_the_switch = usages.naming("entity", home["plug_switch"])
    assert naming_the_switch
    assert strip not in counts["things"]
    assert counts["behind"][strip]["places"] == len(naming_the_switch)

    # The plug has the meter behind it, reached only through its label.
    plug_thing = model.devices[home["plug"]].twin_of or home["plug"]
    assert plug_thing not in counts["behind"]
    assert counts["things"][meter]["direct"] == 0


async def test_a_hub_by_its_parts_is_a_single_point(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test a device with only a part behind it is a single point too.

    The plug's switch moves to a socket, a part of a power strip nothing
    connects through. The strip goes with what names the switch: it is a
    hub by the test of its own page, and the mark says the same number.
    """
    shelly = hass.config_entries.async_entries("shelly")[0].entry_id
    device_registry = dr.async_get(hass)
    strip = device_registry.async_get_or_create(
        config_entry_id=shelly, identifiers={("shelly", "strip")}, name="Strip"
    ).id
    socket = device_registry.async_get_or_create_child(
        config_entry_id=shelly,
        identifiers={("shelly", "socket")},
        name="Socket",
        parent_device_id=strip,
    ).id
    er.async_get(hass).async_update_entity(home["plug_switch"], device_id=socket)

    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    hubs = {hub["device_id"]: hub for hub in async_single_points(hass, model, usages)}
    counts = async_usage_counts(hass, model, usages)

    assert not model.devices[strip].behind
    naming_the_switch = usages.naming("entity", home["plug_switch"])
    assert naming_the_switch
    assert hubs[strip]["behind"] == 1
    assert hubs[strip]["places"] == len(naming_the_switch)
    assert hubs[strip]["places"] == counts["behind"][strip]["places"]


async def test_a_hub_does_not_count_what_may_find_another_way(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test what is only past a twin in another network is not counted for a hub.

    The plug's switch moves to a meter behind the plug, in the plug's own
    network. For the plug, what names the switch leans on it. For the
    access point the meter is past the plug's twin: it may find another
    way, so only what names the plug and its client counts there.
    """
    shelly = hass.config_entries.async_entries("shelly")[0].entry_id
    meter = (
        dr.async_get(hass)
        .async_get_or_create(
            config_entry_id=shelly,
            identifiers={("shelly", "meter")},
            name="Meter",
            via_device_id=home["plug"],
        )
        .id
    )
    er.async_get(hass).async_update_entity(home["plug_switch"], device_id=meter)

    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    counts = async_usage_counts(hass, model, usages)

    naming_the_switch = usages.naming("entity", home["plug_switch"])
    # The plug and its client, and what is left on them: the tracker.
    naming_the_plug = (
        usages.naming("device", home["plug"])
        | usages.naming("device", home["client"])
        | usages.naming("entity", home["tracker"])
    )
    assert naming_the_switch - naming_the_plug

    plug_thing = model.devices[home["plug"]].twin_of or home["plug"]
    assert counts["behind"][plug_thing]["places"] == len(naming_the_switch)
    assert counts["behind"][home["access_point"]]["places"] == len(naming_the_plug)


async def test_reach_of_an_automation(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test an automation that targets the floor touches all upstairs, and the hub."""
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()

    (key,) = async_find_place(usages, "Upstairs")
    reach = async_reach(hass, model, usages, key)

    assert set(reach["devices"]) == {
        home["coordinator"],
        home["router"],
        home["sensor"],
        home["lamp"],
    }
    assert reach["devices"][home["lamp"]] == {
        "how": [f"floor:{home['upstairs']}"],
        "roles": ["does"],
        "hubs": [home["coordinator"]],
    }
    assert reach["ways"] == [
        {"kind": "floor", "id": home["upstairs"], "roles": ["does"]}
    ]
    assert not reach["calls"]
    assert reach["hubs"] == {home["coordinator"]: 3, home["router"]: 1}

    # Per device, nearest first: the sensor talks to the router, and the
    # router to the coordinator, which hangs on nothing.
    assert reach["devices"][home["sensor"]]["hubs"] == [
        home["router"],
        home["coordinator"],
    ]
    assert reach["devices"][home["coordinator"]]["hubs"] == []
    # The map is the sum of the rows, never a count of its own.
    assert reach["hubs"] == {
        hub: sum(hub in row["hubs"] for row in reach["devices"].values())
        for hub in reach["hubs"]
    }
    assert {hub for row in reach["devices"].values() for hub in row["hubs"]} == set(
        reach["hubs"]
    )


async def _calls(
    hass: HomeAssistant, actions: list[dict[str, Any]]
) -> tuple[list[str], list[str]]:
    """Return the scripts an automation with these actions calls, and why it is unsure."""
    assert await async_setup_component(
        hass,
        "script",
        {"script": {"start": {"sequence": []}, "stop": {"sequence": []}}},
    )
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "calling",
                "alias": "Calling",
                "triggers": [{"trigger": "homeassistant", "event": "start"}],
                "actions": actions,
            }
        },
    )
    await hass.async_block_till_done()
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    reach = async_reach(hass, model, usages, ("automation", "automation.calling"))
    return [call["id"] for call in reach["calls"]], reach["place"]["unsure"]


@pytest.mark.parametrize(
    "start",
    [
        pytest.param(
            {"action": "script.turn_on", "target": {"entity_id": "script.start"}},
            id="target",
        ),
        pytest.param(
            {"action": "script.turn_on", "data": {"entity_id": "script.start"}},
            id="data",
        ),
        pytest.param(
            {"action": "script.toggle", "entity_id": "script.start"}, id="step"
        ),
    ],
)
async def test_only_a_script_a_step_runs_is_called(
    hass: HomeAssistant, start: dict[str, Any]
) -> None:
    """Test a script that is only stopped is not called.

    The script a `script.turn_on` or `script.toggle` step targets is
    called, the one `script.turn_off` stops in the same automation not.
    """
    calls, unsure = await _calls(
        hass,
        [
            start,
            {"action": "script.turn_off", "target": {"entity_id": "script.stop"}},
        ],
    )

    assert calls == ["script.start"]
    assert unsure == []


@pytest.mark.parametrize(
    ("start", "calls_made", "worked_out"),
    [
        pytest.param(
            {
                "target": {"entity_id": "script.start"},
                "data": {"entity_id": "script.stop"},
            },
            ["script.start"],
            False,
            id="target over data",
        ),
        pytest.param(
            {
                "entity_id": "script.start",
                "target": {"entity_id": "script.stop"},
            },
            ["script.start"],
            False,
            id="step over target",
        ),
        pytest.param(
            {
                "data": {"entity_id": "script.stop"},
                "data_template": {"entity_id": "script.start"},
            },
            ["script.start"],
            False,
            id="data_template over data",
        ),
        pytest.param(
            {"data_template": {"entity_id": "{{ 'script.start' }}"}},
            [],
            True,
            id="templated data_template",
        ),
        pytest.param(
            {"data": {"entity_id": "SCRIPT.START"}},
            ["script.start"],
            False,
            id="any case",
        ),
        pytest.param(
            {"data": {"{{ 'entity_id' }}": "script.start"}},
            [],
            True,
            id="templated key",
        ),
        pytest.param(
            {"target": {"entity_id": "all"}},
            ["script.start", "script.stop"],
            False,
            id="all in target",
        ),
        pytest.param(
            {"data": {"entity_id": "ALL"}},
            ["script.start", "script.stop"],
            False,
            id="all in any case",
        ),
        pytest.param(
            {"data": {"entity_id": "none"}},
            [],
            False,
            id="none",
        ),
        pytest.param(
            {
                "target": {
                    "entity_id": ["script.start", "script.stop"],
                    "exclude": {"entity_id": "script.stop"},
                }
            },
            ["script.start"],
            False,
            id="exclude",
        ),
        pytest.param(
            {
                "target": {"entity_id": "all"},
                "data": {"exclude": {"entity_id": "SCRIPT.STOP"}},
            },
            ["script.start"],
            False,
            id="all but an exclude in the data",
        ),
        pytest.param(
            {
                "target": {
                    "entity_id": "script.start",
                    "exclude": {"area_id": "kitchen"},
                }
            },
            ["script.start"],
            False,
            id="exclude by area still reads as called",
        ),
        pytest.param(
            {
                "target": {"entity_id": "script.start"},
                "data": {
                    "exclude": {"entity_id": "script.start"},
                    "{{ 'exclude' }}": {"entity_id": "script.stop"},
                },
            },
            ["script.start"],
            False,
            id="exclude a templated key may replace",
        ),
        pytest.param(
            {
                "target": {"entity_id": "script.start"},
                "data": {
                    "exclude": {
                        "entity_id": "script.start",
                        "{{ 'entity_id' }}": "script.stop",
                    },
                },
            },
            ["script.start"],
            False,
            id="exclude with a templated key of its own",
        ),
    ],
)
async def test_the_script_a_step_runs_is_the_one_home_assistant_takes(
    hass: HomeAssistant,
    start: dict[str, Any],
    calls_made: list[str],
    *,
    worked_out: bool,
) -> None:
    """Test the entity ID that counts is the one Home Assistant takes.

    On the step over the target, the target over the data, and
    `data_template` over `data`. `all` runs every script. What the exclude
    block takes out by entity ID is not called.
    """
    calls, unsure = await _calls(hass, [{"action": "script.turn_on", **start}])

    assert calls == calls_made
    assert (unsure == ["calls_worked_out"]) is worked_out


@pytest.mark.parametrize(
    ("place", "named", "calls_made"),
    [
        pytest.param("target", "script", ["script.morning"], id="script in target"),
        pytest.param("data", "script", [], id="script in data"),
        pytest.param("target", "light", [], id="light in target"),
        pytest.param("target", "unknown", [], id="unknown in target"),
    ],
)
async def test_a_script_a_target_names_by_registry_id_is_called(
    hass: HomeAssistant, place: str, named: str, calls_made: list[str]
) -> None:
    """Test a registry ID in the target counts, as the script it is when answering.

    Home Assistant resolves one only in the target, and refuses one
    anywhere else, or one it does not know. Resolved when answering, so a
    rename after the read shows.
    """
    entity_registry = er.async_get(hass)
    registry_ids = {
        "script": entity_registry.async_get_or_create(
            "script", "script", "start", suggested_object_id="start"
        ).id,
        "light": entity_registry.async_get_or_create(
            "light", "demo", "lamp", suggested_object_id="lamp"
        ).id,
        "unknown": "0123456789abcdef0123456789abcdef",
    }
    await _calls(
        hass,
        [{"action": "script.turn_on", place: {"entity_id": registry_ids[named]}}],
    )

    entity_registry.async_update_entity("script.start", new_entity_id="script.morning")
    await hass.async_block_till_done()
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    reach = async_reach(hass, model, usages, ("automation", "automation.calling"))

    assert [call["id"] for call in reach["calls"]] == calls_made
    assert reach["place"]["unsure"] == []


_START: Final = {"action": "script.start"}


@pytest.mark.parametrize(
    "step",
    [
        pytest.param(
            {"choose": [{"conditions": [], "sequence": [_START]}]}, id="choose"
        ),
        pytest.param({"choose": [], "default": [_START]}, id="choose default"),
        pytest.param({"if": [], "then": [_START]}, id="if then"),
        pytest.param(
            {"if": [], "then": [{"delay": 1}], "else": [_START]}, id="if else"
        ),
        pytest.param({"parallel": [{"delay": 1}, _START]}, id="parallel"),
        pytest.param({"repeat": {"count": 2, "sequence": [_START]}}, id="repeat"),
        pytest.param({"sequence": [_START]}, id="sequence"),
        pytest.param(
            {"if": [], "then": [{"parallel": [{"sequence": [_START]}]}]},
            id="nested",
        ),
    ],
)
async def test_a_script_called_inside_another_step_is_called(
    hass: HomeAssistant, step: dict[str, Any]
) -> None:
    """Test a call held by a choose, if, parallel, repeat or sequence is read too."""
    calls, _unsure = await _calls(hass, [step])

    assert calls == ["script.start"]


async def test_a_script_switched_off_in_the_registry_is_still_known(
    hass: HomeAssistant,
) -> None:
    """Test calling a script disabled in the entity registry is no call to one that is gone."""
    er.async_get(hass).async_get_or_create(
        "script",
        "script",
        "stop",
        suggested_object_id="stop",
        disabled_by=er.RegistryEntryDisabler.USER,
    )
    await _calls(hass, [{"action": "script.stop"}])
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    reach = async_reach(hass, model, usages, ("automation", "automation.calling"))

    assert [(call["id"], call["known"]) for call in reach["calls"]] == [
        ("script.stop", True)
    ]


async def test_a_script_removed_with_its_registry_entry_left_is_gone(
    hass: HomeAssistant,
) -> None:
    """Test a script that is gone stays gone, also when its registry entry is left."""
    er.async_get(hass).async_get_or_create(
        "script", "script", "removed", suggested_object_id="removed"
    )
    await _calls(hass, [{"action": "script.removed"}])
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    reach = async_reach(hass, model, usages, ("automation", "automation.calling"))

    assert [(call["id"], call["known"]) for call in reach["calls"]] == [
        ("script.removed", False)
    ]


async def test_a_script_called_by_its_own_action_is_known_after_a_rename(
    hass: HomeAssistant,
) -> None:
    """Test `script.start` calls the script of that key, whatever its entity ID is now."""
    er.async_get(hass).async_get_or_create(
        "script", "script", "start", suggested_object_id="morning"
    )
    calls, _unsure = await _calls(hass, [{"action": "script.start"}])

    assert calls == ["script.morning"]


async def test_a_script_renamed_after_the_read_is_called_by_its_new_entity_id(
    hass: HomeAssistant,
) -> None:
    """Test a rename of the called script shows, though the caller is not read again."""
    calls, _unsure = await _calls(hass, [{"action": "script.start"}])
    assert calls == ["script.start"]

    er.async_get(hass).async_update_entity(
        "script.start", new_entity_id="script.morning"
    )
    await hass.async_block_till_done()
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    reach = async_reach(hass, model, usages, ("automation", "automation.calling"))

    assert [call["id"] for call in reach["calls"]] == ["script.morning"]


async def test_an_action_no_script_has_is_gone_though_its_entity_id_is_taken(
    hass: HomeAssistant,
) -> None:
    """Test `script.ghost` calls nothing, also when another script is renamed to that ID.

    Home Assistant names a script's own action after its key: the script
    renamed to `script.ghost` has the action `script.start`.
    """
    er.async_get(hass).async_get_or_create(
        "script", "script", "start", suggested_object_id="ghost"
    )
    await _calls(hass, [{"action": "script.ghost"}])
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    reach = async_reach(hass, model, usages, ("automation", "automation.calling"))

    assert reach["calls"] == [{"id": "script.ghost", "name": None, "known": False}]


async def test_all_calls_no_script_that_failed_to_load(hass: HomeAssistant) -> None:
    """Test `entity_id: all` passes over a script that failed to load, like Home Assistant."""
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "start": {"sequence": []},
                "broken": {"sequence": [{"action": "not an action"}]},
            }
        },
    )
    await _calls(hass, [{"action": "script.turn_on", "target": {"entity_id": "all"}}])
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    reach = async_reach(hass, model, usages, ("automation", "automation.calling"))

    assert usages.places[("script", "script.broken")].failed
    assert [call["id"] for call in reach["calls"]] == ["script.start"]


async def test_an_action_of_another_kind_in_the_script_domain_is_no_call(
    hass: HomeAssistant,
) -> None:
    """Test an action registered in the script domain by something else calls no script.

    Spook's own, like `script.get_traces`, are known by name. Any other is
    asked of Home Assistant when answering.
    """
    hass.services.async_register("script", "other", lambda _call: None)
    calls, _unsure = await _calls(
        hass, [{"action": "script.get_traces"}, {"action": "script.other"}]
    )

    assert calls == []


@pytest.mark.parametrize("action", ["script.run_at", "script.run_in"])
async def test_a_script_spook_runs_later_is_called(
    hass: HomeAssistant, action: str
) -> None:
    """Test the script `script.run_at` or `script.run_in` targets is called."""
    calls, _unsure = await _calls(
        hass, [{"action": action, "target": {"entity_id": "script.start"}}]
    )

    assert calls == ["script.start"]


async def test_a_switched_off_script_removed_from_the_configuration_reads_as_known(
    hass: HomeAssistant,
) -> None:
    """Test today's answer for a script switched off, then removed from YAML.

    A known limit: its registry entry stays switched off, and nothing that
    is loaded remembers the configuration, so it reads as there.
    """
    er.async_get(hass).async_get_or_create(
        "script",
        "script",
        "forgotten",
        suggested_object_id="forgotten",
        disabled_by=er.RegistryEntryDisabler.USER,
    )
    await _calls(hass, [{"action": "script.forgotten"}])
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    reach = async_reach(hass, model, usages, ("automation", "automation.calling"))

    assert [(call["id"], call["known"]) for call in reach["calls"]] == [
        ("script.forgotten", True)
    ]


async def test_a_script_a_template_targets_is_unsure(hass: HomeAssistant) -> None:
    """Test `script.turn_on` on a templated target leaves which script open."""
    calls, unsure = await _calls(
        hass,
        [
            {
                "action": "script.turn_on",
                "target": {"entity_id": "{{ 'script.start' }}"},
            }
        ],
    )

    assert calls == []
    assert unsure == ["calls_worked_out"]


@pytest.mark.parametrize(
    ("action", "worked_out"),
    [
        pytest.param("light.turn_{{ 'on' }}", False, id="written out domain"),
        pytest.param("{{ 'script' }}.start", True, id="templated domain"),
        pytest.param("script.{{ 'start' }}", True, id="templated script"),
        pytest.param("SCRIPT.{{ 'start' }}", True, id="templated script in any case"),
    ],
)
async def test_only_a_template_that_may_pick_a_script_is_unsure(
    hass: HomeAssistant, action: str, *, worked_out: bool
) -> None:
    """Test a templated action casts doubt on the calls only when it may be a script.

    A written out domain that is not `script` can never call one.
    """
    _calls_made, unsure = await _calls(hass, [{"action": action}])

    assert (unsure == ["calls_worked_out"]) is worked_out


async def test_kept_until_a_place_changes(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test the places are read once, and again only where one changed."""
    usage = async_get_xray_usage(hass)
    first = await usage.async_usages()
    again = await usage.async_usages()
    assert again is first

    words = hass.config_entries.async_get_entry(home["words"])
    assert words is not None
    hass.config_entries.async_update_entry(
        words, options={**words.options, "state": "{{ states('switch.plug') }}"}
    )
    after = await usage.async_usages()

    assert after.version == first.version + 1
    assert ("config_entry", home["words"]) not in after.naming(
        "entity", home["kitchen_lamp"]
    )
    assert ("config_entry", home["words"]) in after.naming(
        "entity", home["plug_switch"]
    )
    # Only the helper was read again: the rest is the very same reading.
    assert all(
        after.places[key] is place
        for key, place in first.places.items()
        if key != ("config_entry", home["words"])
    )


async def test_a_helper_is_read_again_when_what_it_names_changes(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test a helper is read again when its source is renamed, or an observation changes.

    A helper can keep its source by registry ID, and a Bayesian helper
    keeps its observations apart: neither changes the helper's options.
    """
    entity_registry = er.async_get(hass)
    lamp = entity_registry.async_get(home["kitchen_lamp"])
    assert lamp is not None
    trend = MockConfigEntry(domain="trend", options={"entity_id": lamp.id})
    trend.add_to_hass(hass)
    bayesian = MockConfigEntry(
        domain="bayesian",
        subentries_data=[
            {
                "subentry_id": "observation",
                "subentry_type": "observation",
                "title": "Motion",
                "data": {"entity_id": home["motion"]},
            }
        ],
    )
    bayesian.add_to_hass(hass)
    usage = async_get_xray_usage(hass)
    await usage.async_usages()

    entity_registry.async_update_entity(
        home["kitchen_lamp"], new_entity_id="light.kitchen_ceiling"
    )
    hass.config_entries.async_update_subentry(
        bayesian,
        bayesian.subentries["observation"],
        data={"entity_id": home["plug_switch"]},
    )
    usages = await usage.async_usages()

    assert ("config_entry", trend.entry_id) in usages.naming(
        "entity", "light.kitchen_ceiling"
    )
    assert ("config_entry", bayesian.entry_id) in usages.naming(
        "entity", home["plug_switch"]
    )
    assert ("config_entry", bayesian.entry_id) not in usages.naming(
        "entity", home["motion"]
    )


async def test_a_change_an_ask_read_first_still_ticks(
    hass: HomeAssistant, home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test a dashboard saved, and read by an ask before the tick, still ticks.

    Whoever asked has it, the other subscribers do not.
    """
    told: list[list[str]] = []
    listen(hass, SIGNAL_XRAY_CHANGED, lambda changed, _areas: told.append(changed))
    usage = async_get_xray_usage(hass)
    first = await usage.async_usages()

    dashboard = hass.data["lovelace"].dashboards["dash-home"]
    await dashboard.async_save({"views": [{"cards": []}]})
    after = await usage.async_usages()
    assert after.version == first.version + 1
    saved = ("dashboard", "dash-home")
    assert saved in first.naming("entity", home["kitchen_lamp"])
    assert saved not in after.naming("entity", home["kitchen_lamp"])
    # Only the one saved is read again.
    areas = ("dashboard", "dash-areas")
    assert after.places[areas] is first.places[areas]
    for _ in range(2):
        freezer.tick(timedelta(seconds=2))
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    assert told == [["usages"]]


async def test_a_change_while_first_read_is_looked_at_after(
    hass: HomeAssistant, home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test a helper changed after the first read took it, but before done, ticks.

    The tick reads the places again itself, before anybody asks.
    """
    told: list[list[str]] = []
    listen(hass, SIGNAL_XRAY_CHANGED, lambda changed, _areas: told.append(changed))
    usage = async_get_xray_usage(hass)
    taken = asyncio.Event()
    go_on = asyncio.Event()
    collected = 0

    async def _sources_then_wait(*args: Any, **kwargs: Any) -> Any:
        nonlocal collected
        sources = await async_sources(*args, **kwargs)
        collected += 1
        taken.set()
        await go_on.wait()
        return sources

    with patch("custom_components.spook.xray.usage.async_sources", _sources_then_wait):
        first = hass.async_create_task(usage.async_usages())
        await taken.wait()
        words = next(
            entry
            for entry in hass.config_entries.async_entries("template")
            if entry.title == "Lamp in words"
        )
        hass.config_entries.async_update_entry(
            words, options={**words.options, "state": "{{ 1 }}"}
        )
        go_on.set()
        await first
        assert collected == 1
        collected = 0

        for _ in range(2):
            freezer.tick(timedelta(seconds=2))
            async_fire_time_changed(hass)
            await hass.async_block_till_done()

        # The tick read the places again itself.
        assert collected == 1
    assert told == [["usages"]]
    assert ("config_entry", words.entry_id) not in (await usage.async_usages()).naming(
        "entity", home["kitchen_lamp"]
    )


async def test_a_change_while_a_check_runs_is_checked_after(
    hass: HomeAssistant, home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test a change heard while a check runs gets a check of its own.

    The debouncer drops a call that comes due while one runs.
    """
    told: list[list[str]] = []
    listen(hass, SIGNAL_XRAY_CHANGED, lambda changed, _areas: told.append(changed))
    usage = async_get_xray_usage(hass)
    await usage.async_usages()
    held = asyncio.Event()
    go_on = asyncio.Event()

    async def _sources_then_wait(*args: Any, **kwargs: Any) -> Any:
        sources = await async_sources(*args, **kwargs)
        if not go_on.is_set():
            held.set()
            await go_on.wait()
        return sources

    async def set_members(entity_id: str) -> None:
        await hass.services.async_call(
            "group",
            "set",
            {"object_id": "downstairs", "entities": [entity_id]},
            blocking=True,
        )

    def time_passes() -> None:
        freezer.tick(timedelta(seconds=2))
        async_fire_time_changed(hass)

    with patch("custom_components.spook.xray.usage.async_sources", _sources_then_wait):
        await set_members(home["plug_switch"])
        time_passes()
        await held.wait()
        # The check took its sources; this one comes due while it runs.
        await set_members(home["kitchen_lamp"])
        time_passes()
        for _ in range(5):
            await asyncio.sleep(0)
        go_on.set()
        await hass.async_block_till_done()
        for _ in range(2):
            time_passes()
            await hass.async_block_till_done()

    assert told == [["usages"], ["usages"]]


async def test_a_template_entity_from_yaml_says_what_it_works_out(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test a template entity from YAML that works out its room says so."""
    assert await async_setup_component(
        hass,
        "template",
        {
            "template": [
                {
                    "sensor": [
                        {
                            "name": "Lights in a room",
                            "state": (
                                "{{ area_entities(states('input_text.room')) | count }}"
                            ),
                        },
                        {
                            "name": "Lights in the kitchen",
                            "state": "{{ area_entities('Kitchen') | count }}",
                        },
                    ]
                }
            ]
        },
    )
    await hass.async_block_till_done()

    usages = await async_get_xray_usage(hass).async_usages()

    assert usages.places[("yaml_template", "sensor.lights_in_a_room")].unsure == {
        UNSURE_WORKED_OUT
    }
    kitchen = usages.places[("yaml_template", "sensor.lights_in_the_kitchen")]
    assert not kitchen.unsure
    # It names the kitchen by its name.
    assert ("yaml_template", "sensor.lights_in_the_kitchen") in usages.naming(
        "area",
        home["kitchen"],
        async_names_it_goes_by(hass, "area", home["kitchen"]),
    )


def _yaml_template_sensor(area: str) -> dict[str, Any]:
    """Return the YAML of a template sensor that counts the lights of an area."""
    return {
        "template": [
            {
                "sensor": [
                    {
                        "name": "Lights here",
                        "state": "{{ area_entities('" + area + "') | count }}",
                    }
                ]
            }
        ]
    }


async def test_a_reload_or_other_members_tick(
    hass: HomeAssistant, home: dict[str, str], freezer: FrozenDateTimeFactory
) -> None:
    """Test template entities reloaded from YAML, and a group given other members, tick.

    Neither comes or goes: a template sensor is no `template.` entity, and
    a group set anew keeps its state.
    """
    assert await async_setup_component(
        hass, "template", _yaml_template_sensor("Kitchen")
    )
    await hass.async_block_till_done()
    told: list[list[str]] = []
    listen(hass, SIGNAL_XRAY_CHANGED, lambda changed, _areas: told.append(changed))
    usage = async_get_xray_usage(hass)
    await usage.async_usages()

    async def tick() -> None:
        for _ in range(2):
            freezer.tick(timedelta(seconds=2))
            async_fire_time_changed(hass)
            await hass.async_block_till_done()

    with patch(
        "homeassistant.config.load_yaml_config_file",
        return_value=_yaml_template_sensor("Shed"),
    ):
        await hass.services.async_call("template", "reload", blocking=True)
    await tick()
    assert told == [["usages"]]
    sensor = ("yaml_template", "sensor.lights_here")
    assert sensor not in (await usage.async_usages()).naming(
        "area", home["kitchen"], async_names_it_goes_by(hass, "area", home["kitchen"])
    )

    await hass.services.async_call(
        "group",
        "set",
        {"object_id": "downstairs", "entities": [home["plug_switch"]]},
        blocking=True,
    )
    await tick()
    assert told == [["usages"], ["usages"]]
    assert ("group", "group.downstairs") in (await usage.async_usages()).naming(
        "entity", home["plug_switch"]
    )


async def test_a_helper_renamed_is_read_again(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test a helper given another title, and nothing else, is called that."""
    usage = async_get_xray_usage(hass)
    await usage.async_usages()
    words = hass.config_entries.async_get_entry(home["words"])
    assert words is not None

    hass.config_entries.async_update_entry(words, title="The lamp, said")
    usages = await usage.async_usages()

    assert usages.places[("config_entry", words.entry_id)].name == "The lamp, said"


def test_a_dashboard_view_named_by_an_alias_is_the_one_to_edit() -> None:
    """Test the view that names the kitchen by its alias is the one opened."""
    place = Place(
        kind="dashboard",
        id="dash",
        name="Dash",
        named={},
        views=((0, {"area": {"attic"}}), ("kitchen", {"area": {"Cooking"}})),
    )

    assert (
        dashboard_edit_url(place, "area", {"kitchen"}, frozenset({"cooking"}))
        == "/dash/kitchen?edit=1"
    )
    assert dashboard_edit_url(place, "area", {"kitchen"}) == "/dash/0?edit=1"


async def test_a_helper_of_two_entities_opens_one(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test a helper with two entities opens the settings of one, not of both."""
    trend = MockConfigEntry(domain="trend", options={"entity_id": home["plug_switch"]})
    trend.add_to_hass(hass)
    entity_registry = er.async_get(hass)
    first, second = (
        entity_registry.async_get_or_create(
            "binary_sensor", "trend", key, config_entry=trend
        ).entity_id
        for key in ("rising", "falling")
    )

    impact = await _impact(hass, entity_id=home["plug_switch"])

    row = next(row for row in impact["uses"]["helper"] if first in row["id"])
    assert row["id"] == ", ".join(sorted((first, second)))
    assert row["edit_url"] == entity_page(min(first, second), None)


@pytest.mark.usefixtures("home")
async def test_the_one_pass_reads_every_place(hass: HomeAssistant) -> None:
    """Test the pass on its own reads what the kept places hold."""
    unreadable: set[str] = set()
    places = await async_read_every_place(hass, unreadable_dashboards=unreadable)
    usages = await async_get_xray_usage(hass).async_usages()

    assert {(place.kind, place.id) for place in places} == {
        (place.kind, place.id) for place in usages.places.values()
    }
    assert not unreadable


@pytest.mark.parametrize(
    ("target", "unsure"),
    [
        # What a state trigger hands on is an entity the automation names.
        ("{{ trigger.entity_id }}", set()),
        ("{{ trigger.to_state.entity_id }}", set()),
        ("{{ wait.trigger.entity_id }}", set()),
        # What an event, a webhook or MQTT hands on can be any entity.
        ("{{ trigger.event.data.entity_id }}", {UNSURE_WORKED_OUT}),
        ("{{ trigger.json.lamp }}", {UNSURE_WORKED_OUT}),
        ("{{ trigger.payload }}", {UNSURE_WORKED_OUT}),
        ("{{ wait.trigger.event.data.entity_id }}", {UNSURE_WORKED_OUT}),
        ("{{ states(trigger.event.data.entity_id) }}", {UNSURE_WORKED_OUT}),
        # What a state holds can name any entity, its attributes too.
        ("{{ trigger.to_state.attributes.selected }}", {UNSURE_WORKED_OUT}),
        ("{{ trigger.to_state.state }}", {UNSURE_WORKED_OUT}),
    ],
)
def test_what_a_trigger_hands_on(target: str, unsure: set[str]) -> None:
    """Test only what the trigger itself names is known, never its payload."""
    config = {
        "triggers": [{"trigger": "event", "event_type": "lamp"}],
        "actions": [{"action": "light.turn_on", "target": {"entity_id": target}}],
    }

    assert unsure_in_configuration(config) == unsure


@pytest.mark.parametrize(
    ("target", "variables", "unsure"),
    [
        # Built from what only running tells.
        ("{{ 'light.' ~ trigger.payload }}", {}, {UNSURE_WORKED_OUT}),
        ("{{ states('input_text.lamp') }}", {}, {UNSURE_WORKED_OUT}),
        (
            "{{ area_entities('room_' ~ trigger.payload) }}",
            {},
            {UNSURE_WORKED_OUT},
        ),
        # What a lookup hands back is known as far as what it is handed.
        ("{{ area_entities('Kitchen') }}", {}, set()),
        ("{{ expand('group.x') | map(attribute='entity_id') | list }}", {}, set()),
        # What each holds can name any entity.
        (
            "{{ expand('sensor.selector') | map(attribute='state') | list }}",
            {},
            {UNSURE_WORKED_OUT},
        ),
        # A variable is as known as what it is given.
        ("{{ lamp }}", {"lamp": "light.kitchen"}, set()),
        ("{{ lamp }}", {"lamp": "{{ area_entities('Kitchen') }}"}, set()),
        ("{{ b }}", {"a": "light.kitchen", "b": "{{ a }}"}, set()),
        (
            "{{ lamp }}",
            {"lamp": "{{ trigger.event.data.entity_id }}"},
            {UNSURE_WORKED_OUT},
        ),
        (
            "{{ b }}",
            {"a": "{{ trigger.payload }}", "b": "{{ a }}"},
            {UNSURE_WORKED_OUT},
        ),
        # Every entity of an integration, named by a variable or not.
        (
            "{{ integration_entities(source) }}",
            {"source": "hue"},
            {UNSURE_GOES_THROUGH_MANY},
        ),
        # One entity on `states`, written out whole.
        ("{{ states.light.kitchen.entity_id }}", {}, set()),
        ("{{ states['light.kitchen'].entity_id }}", {}, set()),
        (
            "{{ states.light | map(attribute='entity_id') | list }}",
            {},
            {UNSURE_GOES_THROUGH_MANY},
        ),
        # The state or an attribute of one is a value, which can name any.
        ("{{ states.input_text.selected.state }}", {}, {UNSURE_WORKED_OUT}),
        ("{{ states['sensor.selector'].attributes.target }}", {}, {UNSURE_WORKED_OUT}),
        # A variable picking the domain, or the one entity.
        (
            "{{ states[domain] | map(attribute='entity_id') | list }}",
            {"domain": "light"},
            {UNSURE_GOES_THROUGH_MANY},
        ),
        ("{{ states[which].entity_id }}", {"which": "light.kitchen"}, set()),
        # A list given with a template in it.
        (
            "{{ lamps }}",
            {"lamps": ["light.kitchen", "{{ states('input_text.lamp') }}"]},
            {UNSURE_WORKED_OUT},
        ),
        # One branch known, the other only running tells.
        (
            "{{ lamp }}",
            {
                "lamp": (
                    "{{ 'light.kitchen' if trigger.payload == 'known' "
                    "else trigger.payload }}"
                )
            },
            {UNSURE_WORKED_OUT},
        ),
    ],
)
def test_what_only_running_tells(
    target: str, variables: dict[str, Any], unsure: set[str]
) -> None:
    """Test a target worked out when it runs is said, and a known one is not."""
    config = {
        "triggers": [{"trigger": "event", "event_type": "lamp"}],
        "variables": variables,
        "actions": [{"action": "light.turn_on", "target": {"entity_id": target}}],
    }

    assert unsure_in_configuration(config) == unsure


async def test_a_rendered_loop_item_keeps_the_literals_next_to_it() -> None:
    """Test a template among the items of a repeat leaves the literal ones known.

    The repairs and finding usages read the same items: the kitchen stays
    named, only running tells the rest.
    """
    config = {
        "actions": [
            {
                "repeat": {
                    "for_each": ["light.kitchen", "{{ states('input_text.lamp') }}"],
                    "sequence": [
                        {
                            "action": "light.turn_on",
                            "target": {"entity_id": "{{ repeat.item }}"},
                        }
                    ],
                }
            }
        ]
    }

    assert "light.kitchen" in await async_entity_ids_in_configuration(config)
    assert unsure_in_configuration(config) == {UNSURE_WORKED_OUT}


@pytest.mark.parametrize(
    ("first", "pick", "unsure"),
    [
        (
            "{{ trigger.payload }}",
            "{} if trigger.id == 'a' else {}",
            {UNSURE_WORKED_OUT},
        ),
        # Nothing unsure anywhere, so every path is gone down to its end.
        ("light.hall", "{} or {}", set()),
    ],
)
def test_variables_that_pick_between_each_other_are_each_asked_once(
    first: str, pick: str, unsure: set[str]
) -> None:
    """Test a long chain of variables, each picking one of the two before it.

    Asked again on every path, that is twice the work for every one more.
    """
    variables = {"pick_0": first, "pick_1": "light.kitchen"}
    for number in range(2, 40):
        variables[f"pick_{number}"] = (
            "{{ " + pick.format(f"pick_{number - 1}", f"pick_{number - 2}") + " }}"
        )
    config = {
        "triggers": [{"trigger": "event", "event_type": "lamp"}],
        "variables": variables,
        "actions": [_turn_on({"entity_id": "{{ pick_39 }}"})],
    }

    assert unsure_in_configuration(config) == unsure


def _turn_on(target: dict[str, Any]) -> dict[str, Any]:
    """Return a step that turns on a target."""
    return {"action": "light.turn_on", "target": target}


@pytest.mark.parametrize(
    ("actions", "unsure"),
    [
        # A variable given a literal in one block, and what an event says in
        # another: the last one set wins.
        (
            [
                {"variables": {"lamp": "{{ trigger.event.data.entity_id }}"}},
                _turn_on({"entity_id": "{{ lamp }}"}),
            ],
            {UNSURE_WORKED_OUT},
        ),
        # The items a repeat goes over, listed or rendered.
        (
            [
                {
                    "repeat": {
                        "for_each": ["light.kitchen", "light.hall"],
                        "sequence": [_turn_on({"entity_id": "{{ repeat.item }}"})],
                    }
                }
            ],
            set(),
        ),
        (
            [
                {
                    "repeat": {
                        "for_each": "{{ states('input_text.lamps') | from_json }}",
                        "sequence": [_turn_on({"entity_id": "{{ repeat.item }}"})],
                    }
                }
            ],
            {UNSURE_WORKED_OUT},
        ),
        (
            [
                {
                    "repeat": {
                        "for_each": [
                            "light.kitchen",
                            "{{ states('input_text.lamp') }}",
                        ],
                        "sequence": [_turn_on({"entity_id": "{{ repeat.item }}"})],
                    }
                }
            ],
            {UNSURE_WORKED_OUT},
        ),
        (
            [
                {
                    "repeat": {
                        "for_each": ["{{ states('input_text.lamp') }}"],
                        "sequence": [
                            _turn_on({"entity_id": "{{ repeat['it' ~ 'em'] }}"})
                        ],
                    }
                }
            ],
            {UNSURE_WORKED_OUT},
        ),
        # An area, device, floor or label to act on, written out.
        ([_turn_on({"area_id": "{{ trigger.event.data.area }}"})], {UNSURE_WORKED_OUT}),
        ([_turn_on({"floor_id": "{{ trigger.payload }}"})], {UNSURE_WORKED_OUT}),
        ([_turn_on({"area_id": "{{ area_id('light.kitchen') }}"})], set()),
        ([_turn_on({"label_id": "{{ 'evening' }}"})], set()),
        (
            [
                {
                    "action": "light.turn_on",
                    "data": {"area_id": "{{ trigger.event.data.area }}"},
                }
            ],
            {UNSURE_WORKED_OUT},
        ),
        # Not a target: the data of an event, and a variable of that name.
        (
            [
                {
                    "event": "lamp_said",
                    "event_data": {"area_id": "{{ states('input_text.message') }}"},
                }
            ],
            set(),
        ),
        ([{"variables": {"area_id": "{{ trigger.payload }}"}}], set()),
    ],
)
def test_what_a_configuration_leaves_to_running(
    actions: list[dict[str, Any]], unsure: set[str]
) -> None:
    """Test a target set apart from where it is used is still said."""
    config = {
        "triggers": [{"trigger": "event", "event_type": "lamp"}],
        "variables": {"lamp": "light.kitchen"},
        "actions": actions,
    }

    assert unsure_in_configuration(config) == unsure


@pytest.mark.parametrize(
    ("template", "unsure"),
    [
        ("{{ states.light.kitchen.state }}", set()),
        ("{{ states['light.kitchen'].state }}", set()),
        ("{{ states.light | count }}", {UNSURE_GOES_THROUGH_MANY}),
        ("{{ states['light'] | list }}", {UNSURE_GOES_THROUGH_MANY}),
        ("{{ states['li' ~ 'ght'] | list }}", {UNSURE_GOES_THROUGH_MANY}),
        ("{{ states['light.' ~ 'kitchen'].state }}", set()),
        (
            "{{ states.light.kitchen.state }}{{ states.light | count }}",
            {UNSURE_GOES_THROUGH_MANY},
        ),
    ],
)
def test_one_entity_on_states_is_not_all_of_them(
    template: str, unsure: set[str]
) -> None:
    """Test `states` spelling out one entity is known, going through it is not."""
    config = {"conditions": [{"condition": "template", "value_template": template}]}

    assert unsure_in_configuration(config) == unsure


def _markdown(content: str) -> dict[str, Any]:
    """Return a dashboard with one markdown card."""
    return {"views": [{"cards": [{"type": "markdown", "content": content}]}]}


@pytest.mark.parametrize(
    ("config", "unsure"),
    [
        ({"views": [{"cards": [{"type": "light", "entity": "light.lamp"}]}]}, set()),
        ({"strategy": {"type": "areas"}}, {UNSURE_DRAWN_WHEN_OPENED}),
        ({"views": [{"strategy": {"type": "areas"}}]}, {UNSURE_DRAWN_WHEN_OPENED}),
        (
            {"views": [{"sections": [{"strategy": {"type": "area"}}]}]},
            {UNSURE_DRAWN_WHEN_OPENED},
        ),
        # A card of its own making is no strategy, whatever it holds.
        ({"views": [{"cards": [{"type": "custom:x", "strategy": {}}]}]}, set()),
        # A markdown card's template, read whole.
        (_markdown("{{ states('light.kitchen') }}"), set()),
        (_markdown("{{ states.light | count }}"), {UNSURE_GOES_THROUGH_MANY}),
        (_markdown("{{ states(states('input_text.lamp')) }}"), {UNSURE_WORKED_OUT}),
        # A decluttering template no card uses draws nothing.
        (
            {
                "decluttering_templates": {
                    "note": {
                        "card": {
                            "type": "markdown",
                            "content": "{{ states(states('input_text.lamp')) }}",
                        }
                    }
                },
                "views": [{"cards": []}],
            },
            set(),
        ),
        # Its content filled in by a decluttering card.
        (
            {
                "decluttering_templates": {
                    "note": {"card": {"type": "markdown", "content": "[[content]]"}}
                },
                "views": [
                    {
                        "cards": [
                            {
                                "type": "custom:decluttering-card",
                                "template": "note",
                                "variables": [
                                    {
                                        "content": "{{ states(states('input_text.lamp')) }}"
                                    }
                                ],
                            }
                        ]
                    }
                ],
            },
            {UNSURE_WORKED_OUT},
        ),
    ],
)
def test_a_strategy_anywhere_is_drawn_when_opened(
    config: dict[str, Any], unsure: set[str]
) -> None:
    """Test a strategy of the dashboard, a view or a section is said, not read."""
    # A dashboard Home Assistant stores, the part read here.
    place = read_dashboard(SimpleNamespace(config=config), "dash", config)

    assert place.unsure == unsure


async def test_reach_through_an_area_has_the_roles_of_the_steps_that_touch_each(
    hass: HomeAssistant,
) -> None:
    """Test the kitchen's leak sensor starts and checks, its lamp is what it does.

    One automation with a moisture trigger, a moisture condition and
    `light.turn_off`, all on the kitchen. The kitchen itself has all three.
    """
    for domain in ("light", "moisture"):
        assert await async_setup_component(hass, domain, {})
    kitchen = ar.async_get(hass).async_create("Kitchen")
    entry = MockConfigEntry(domain="hue")
    entry.add_to_hass(hass)
    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)

    def device(key: str, domain: str, **attributes: Any) -> str:
        device_id = device_registry.async_get_or_create(
            config_entry_id=entry.entry_id, identifiers={("hue", key)}, name=key
        ).id
        device_registry.async_update_device(device_id, area_id=kitchen.id)
        entity_id = entity_registry.async_get_or_create(
            domain, "hue", key, config_entry=entry, device_id=device_id
        ).entity_id
        hass.states.async_set(entity_id, "off", attributes)
        return device_id

    lamp = device("lamp", "light")
    leak = device("leak", "binary_sensor", device_class="moisture")

    area = {"area_id": kitchen.id}
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "leak_lights_off",
                "alias": "Leak lights off",
                "triggers": [{"trigger": "moisture.detected", "target": area}],
                "conditions": [{"condition": "moisture.is_detected", "target": area}],
                "actions": [{"action": "light.turn_off", "target": area}],
            }
        },
    )
    await hass.async_block_till_done()
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()

    (key,) = async_find_place(usages, "Leak lights off")
    reach = async_reach(hass, model, usages, key)
    assert reach["devices"] == {
        lamp: {"how": [f"area:{kitchen.id}"], "roles": ["does"], "hubs": []},
        leak: {
            "how": [f"area:{kitchen.id}"],
            "roles": ["starts", "checks"],
            "hubs": [],
        },
    }
    assert reach["ways"] == [
        {"kind": "area", "id": kitchen.id, "roles": ["starts", "checks", "does"]}
    ]


async def test_an_area_reaches_only_what_its_steps_touch(  # pylint: disable=too-many-locals
    hass: HomeAssistant,
) -> None:
    """Test a moisture trigger on the kitchen touches its leak sensor, not its lamps.

    Home Assistant hands a trigger, condition or action on an area only
    the entities it takes: a moisture trigger its moisture sensors,
    `light.turn_off` its lights. The lamps behind the bridge are reached
    by the one that switches them off, so the bridge has a place.
    """
    for domain in ("light", "moisture"):
        assert await async_setup_component(hass, domain, {})
    kitchen = ar.async_get(hass).async_create("Kitchen")
    entry = MockConfigEntry(domain="hue")
    entry.add_to_hass(hass)
    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)

    def device(key: str, **kwargs: Any) -> str:
        device_id = device_registry.async_get_or_create(
            config_entry_id=entry.entry_id, identifiers={("hue", key)}, name=key
        ).id
        device_registry.async_update_device(device_id, area_id=kitchen.id, **kwargs)
        return device_id

    def entity(domain: str, key: str, device_id: str, **attributes: Any) -> str:
        entity_id = entity_registry.async_get_or_create(
            domain, "hue", key, config_entry=entry, device_id=device_id
        ).entity_id
        hass.states.async_set(entity_id, "off", attributes)
        return entity_id

    bridge = device("bridge")
    lamps = [device(f"lamp {number}", via_device_id=bridge) for number in (1, 2)]
    for number, lamp in enumerate(lamps):
        entity("light", f"lamp_{number}", lamp)
    leak = device("leak")
    leak_sensor = entity("binary_sensor", "leak", leak, device_class="moisture")

    area = {"area_id": kitchen.id}
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "leak",
                    "alias": "Leak",
                    "triggers": [{"trigger": "moisture.detected", "target": area}],
                    "conditions": [
                        {"condition": "moisture.is_detected", "target": area}
                    ],
                    "actions": [
                        {
                            "action": "persistent_notification.create",
                            "data": {"message": "Leak!"},
                        }
                    ],
                },
                {
                    "id": "lights_off",
                    "alias": "Lights off",
                    "triggers": [{"trigger": "homeassistant", "event": "start"}],
                    "actions": [{"action": "light.turn_off", "target": area}],
                },
            ]
        },
    )
    await hass.async_block_till_done()
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()

    (key,) = async_find_place(usages, "Leak")
    reach = async_reach(hass, model, usages, key)
    assert set(reach["devices"]) == {leak}
    assert not reach["hubs"]

    (key,) = async_find_place(usages, "Lights off")
    reach = async_reach(hass, model, usages, key)
    assert set(reach["devices"]) == set(lamps)
    assert reach["hubs"] == {bridge: 2}

    impact = await _impact(hass, device_id=lamps[0])
    assert _ids(impact["uses"]) == {"automation": {"automation.lights_off"}}
    impact = await _impact(hass, entity_id=leak_sensor)
    assert _ids(impact["uses"]) == {"automation": {"automation.leak"}}
    impact = await _impact(hass, device_id=bridge)
    assert _ids(impact["behind"]["reached"]) == {
        "automation": {"automation.lights_off"}
    }

    counts = async_usage_counts(hass, model, usages)
    assert counts["things"][lamps[0]] == {
        "direct": 0,
        "through": 1,
        "kinds": {"automation": 1},
    }
    assert counts["things"][leak] == {
        "direct": 0,
        "through": 1,
        "kinds": {"automation": 1},
    }

    hubs = async_single_points(hass, model, usages)
    assert [hub["device_id"] for hub in hubs] == [bridge]
    assert hubs[0]["places"] == 0
    assert hubs[0]["places_reached"] == 1


async def test_a_role_through_an_area_is_of_the_steps_that_touch_it(
    hass: HomeAssistant,
) -> None:
    """Test one automation that starts on the kitchen's leak and switches off its lamps.

    The lamp is what it does something with, and the leak sensor what
    starts it and what it checks: never the other way around. Behind the
    bridge, the same.
    """
    for domain in ("light", "moisture"):
        assert await async_setup_component(hass, domain, {})
    kitchen = ar.async_get(hass).async_create("Kitchen")
    entry = MockConfigEntry(domain="hue")
    entry.add_to_hass(hass)
    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)

    def device(key: str, **kwargs: Any) -> str:
        device_id = device_registry.async_get_or_create(
            config_entry_id=entry.entry_id, identifiers={("hue", key)}, name=key
        ).id
        device_registry.async_update_device(device_id, area_id=kitchen.id, **kwargs)
        return device_id

    bridge = device("bridge")
    lamp = device("lamp", via_device_id=bridge)
    lamp_light = entity_registry.async_get_or_create(
        "light", "hue", "lamp", config_entry=entry, device_id=lamp
    ).entity_id
    hass.states.async_set(lamp_light, "off")
    leak = device("leak")
    leak_sensor = entity_registry.async_get_or_create(
        "binary_sensor", "hue", "leak", config_entry=entry, device_id=leak
    ).entity_id
    hass.states.async_set(leak_sensor, "off", {"device_class": "moisture"})

    area = {"area_id": kitchen.id}
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "leak_lights_off",
                "alias": "Leak lights off",
                "triggers": [{"trigger": "moisture.detected", "target": area}],
                "conditions": [{"condition": "moisture.is_detected", "target": area}],
                "actions": [{"action": "light.turn_off", "target": area}],
            }
        },
    )
    await hass.async_block_till_done()

    def roles(impact: dict[str, Any], section: str = "uses") -> list[str]:
        return _row(impact[section], "automation", "automation.leak_lights_off")[
            "roles"
        ]

    assert roles(await _impact(hass, entity_id=lamp_light)) == ["does"]
    assert roles(await _impact(hass, entity_id=leak_sensor)) == ["starts", "checks"]
    assert roles((await _impact(hass, device_id=bridge))["behind"], "reached") == [
        "does"
    ]


async def test_a_place_named_behind_a_hub_keeps_what_it_does_through_a_room(
    hass: HomeAssistant,
) -> None:
    """Test a place that checks a sensor behind a hub and switches lamps behind it by room.

    Named behind the bridge, it is in `uses`, not `reached`: what it does
    through the kitchen counts there too. One that only checks the sensor,
    and switches a room with nothing behind the bridge, only checks.
    """
    assert await async_setup_component(hass, "light", {})
    area_registry = ar.async_get(hass)
    kitchen = area_registry.async_create("Kitchen")
    hall = area_registry.async_create("Hall")
    entry = MockConfigEntry(domain="hue")
    entry.add_to_hass(hass)
    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)

    def device(key: str, **kwargs: Any) -> str:
        device_id = device_registry.async_get_or_create(
            config_entry_id=entry.entry_id, identifiers={("hue", key)}, name=key
        ).id
        device_registry.async_update_device(device_id, area_id=kitchen.id, **kwargs)
        return device_id

    bridge = device("bridge")
    lamp = device("lamp", via_device_id=bridge)
    lamp_light = entity_registry.async_get_or_create(
        "light", "hue", "lamp", config_entry=entry, device_id=lamp
    ).entity_id
    hass.states.async_set(lamp_light, "off")
    leak = device("leak", via_device_id=bridge)
    leak_sensor = entity_registry.async_get_or_create(
        "binary_sensor", "hue", "leak", config_entry=entry, device_id=leak
    ).entity_id
    hass.states.async_set(leak_sensor, "off")

    def automation(automation_id: str, area_id: str) -> dict[str, Any]:
        return {
            "id": automation_id,
            "alias": automation_id,
            "triggers": [{"trigger": "homeassistant", "event": "start"}],
            "conditions": [
                {"condition": "state", "entity_id": leak_sensor, "state": "off"}
            ],
            "actions": [{"action": "light.turn_off", "target": {"area_id": area_id}}],
        }

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                automation("kitchen_off", kitchen.id),
                automation("hall_off", hall.id),
            ]
        },
    )
    await hass.async_block_till_done()

    behind = (await _impact(hass, device_id=bridge))["behind"]
    assert _row(behind["uses"], "automation", "automation.kitchen_off")["roles"] == [
        "checks",
        "does",
    ]
    assert _row(behind["uses"], "automation", "automation.hall_off")["roles"] == [
        "checks"
    ]
    assert not any(
        row["id"] == "automation.kitchen_off"
        for row in behind["reached"].get("automation", [])
    )


async def test_a_role_through_an_area_is_its_own_when_another_takes_everything(
    hass: HomeAssistant,
) -> None:
    """Test a moisture trigger on the kitchen does not start on its lamp.

    Also when the action takes everything in the kitchen, like
    `homeassistant.turn_off`: the place reaches the lamp, the trigger not.
    """
    for domain in ("light", "moisture"):
        assert await async_setup_component(hass, domain, {})
    kitchen = ar.async_get(hass).async_create("Kitchen")
    entity_registry = er.async_get(hass)
    lamp = entity_registry.async_get_or_create("light", "hue", "lamp").entity_id
    entity_registry.async_update_entity(lamp, area_id=kitchen.id)
    hass.states.async_set(lamp, "off")

    area = {"area_id": kitchen.id}
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "leak_all_off",
                "alias": "Leak all off",
                "triggers": [{"trigger": "moisture.detected", "target": area}],
                "actions": [{"action": "homeassistant.turn_off", "target": area}],
            }
        },
    )
    await hass.async_block_till_done()

    uses = (await _impact(hass, entity_id=lamp))["uses"]
    assert _row(uses, "automation", "automation.leak_all_off")["roles"] == ["does"]


async def test_a_lookup_only_a_variable_makes_takes_no_role_through_an_area(
    hass: HomeAssistant,
) -> None:
    """Test a variable that looks up the kitchen does not make its trigger start on it.

    The moisture trigger on the kitchen still starts only on what is wet.
    """
    for domain in ("light", "moisture"):
        assert await async_setup_component(hass, domain, {})
    kitchen = ar.async_get(hass).async_create("Kitchen")
    entity_registry = er.async_get(hass)
    lamp = entity_registry.async_get_or_create("light", "hue", "lamp").entity_id
    entity_registry.async_update_entity(lamp, area_id=kitchen.id)
    hass.states.async_set(lamp, "off")

    area = {"area_id": kitchen.id}
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "leak_with_members",
                "alias": "Leak with members",
                "variables": {"members": f"{{{{ area_entities('{kitchen.id}') }}}}"},
                "triggers": [{"trigger": "moisture.detected", "target": area}],
                "actions": [{"action": "light.turn_off", "target": area}],
            }
        },
    )
    await hass.async_block_till_done()

    uses = (await _impact(hass, entity_id=lamp))["uses"]
    assert _row(uses, "automation", "automation.leak_with_members")["roles"] == ["does"]


async def test_one_role_through_an_area_is_its_own_next_to_a_lookup_in_a_variable(
    hass: HomeAssistant,
) -> None:
    """Test switching off the kitchen's lights does nothing to its sensor.

    Also when a variable looks up everything in the kitchen: the place
    reaches the sensor, the action not.
    """
    assert await async_setup_component(hass, "light", {})
    kitchen = ar.async_get(hass).async_create("Kitchen")
    entity_registry = er.async_get(hass)
    sensor = entity_registry.async_get_or_create("sensor", "hue", "heat").entity_id
    entity_registry.async_update_entity(sensor, area_id=kitchen.id)
    hass.states.async_set(sensor, "21")

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "lights_out",
                "alias": "Lights out",
                "variables": {"members": f"{{{{ area_entities('{kitchen.id}') }}}}"},
                "triggers": [{"trigger": "homeassistant", "event": "start"}],
                "actions": [
                    {"action": "light.turn_off", "target": {"area_id": kitchen.id}}
                ],
            }
        },
    )
    await hass.async_block_till_done()

    uses = (await _impact(hass, entity_id=sensor))["uses"]
    assert _row(uses, "automation", "automation.lights_out").get("roles", []) == []


async def test_one_role_through_an_area_is_its_own_next_to_a_lookup_in_the_description(
    hass: HomeAssistant,
) -> None:
    """Test a lookup in the description does not let switching off the lights reach the sensor."""
    assert await async_setup_component(hass, "light", {})
    kitchen = ar.async_get(hass).async_create("Kitchen")
    entity_registry = er.async_get(hass)
    sensor = entity_registry.async_get_or_create("sensor", "hue", "heat").entity_id
    entity_registry.async_update_entity(sensor, area_id=kitchen.id)
    hass.states.async_set(sensor, "21")

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "described_lights_out",
                "alias": "Described lights out",
                "description": f"{{{{ area_entities('{kitchen.id}') }}}}",
                "triggers": [{"trigger": "homeassistant", "event": "start"}],
                "actions": [
                    {"action": "light.turn_off", "target": {"area_id": kitchen.id}}
                ],
            }
        },
    )
    await hass.async_block_till_done()

    uses = (await _impact(hass, entity_id=sensor))["uses"]
    row = _row(uses, "automation", "automation.described_lights_out")
    assert row.get("roles", []) == []


async def test_a_name_a_response_gives_is_no_lookup_in_another_role(
    hass: HomeAssistant,
) -> None:
    """Test a response called `area_entities` is no lookup in a condition either.

    The response is given in an action, the condition uses it: it is the
    response, not everything in the kitchen.
    """
    for domain in ("light", "moisture"):
        assert await async_setup_component(hass, domain, {})
    kitchen = ar.async_get(hass).async_create("Kitchen")
    entity_registry = er.async_get(hass)
    lamp = entity_registry.async_get_or_create("light", "hue", "lamp").entity_id
    entity_registry.async_update_entity(lamp, area_id=kitchen.id)
    hass.states.async_set(lamp, "off")

    area = {"area_id": kitchen.id}
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "shadowed_lookup",
                "alias": "Shadowed lookup",
                "triggers": [{"trigger": "homeassistant", "event": "start"}],
                "conditions": [{"condition": "moisture.is_detected", "target": area}],
                "actions": [
                    {
                        "action": "light.turn_off",
                        "target": area,
                        "response_variable": "area_entities",
                    },
                    {
                        "condition": "template",
                        "value_template": (
                            f"{{{{ area_entities('{kitchen.id}') is not none }}}}"
                        ),
                    },
                ],
            }
        },
    )
    await hass.async_block_till_done()

    uses = (await _impact(hass, entity_id=lamp))["uses"]
    assert _row(uses, "automation", "automation.shadowed_lookup")["roles"] == ["does"]


async def test_a_role_through_an_area_by_another_spelling_is_its_own(
    hass: HomeAssistant,
) -> None:
    """Test a moisture trigger on the kitchen by ID does not start on its lamp.

    Also when the action names the kitchen by an alias: both are the same
    room, each with a role of its own.
    """
    for domain in ("light", "moisture"):
        assert await async_setup_component(hass, domain, {})
    kitchen = ar.async_get(hass).async_create("Kitchen", aliases={"Cuisine"})
    entity_registry = er.async_get(hass)
    lamp = entity_registry.async_get_or_create("light", "hue", "lamp").entity_id
    entity_registry.async_update_entity(lamp, area_id=kitchen.id)
    hass.states.async_set(lamp, "off")

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "leak_by_alias",
                "alias": "Leak by alias",
                "triggers": [
                    {
                        "trigger": "moisture.detected",
                        "target": {"area_id": kitchen.id},
                    }
                ],
                "actions": [
                    {
                        "action": "light.turn_off",
                        "target": {"entity_id": "{{ area_entities('Cuisine') }}"},
                    }
                ],
            }
        },
    )
    await hass.async_block_till_done()

    uses = (await _impact(hass, entity_id=lamp))["uses"]
    assert _row(uses, "automation", "automation.leak_by_alias")["roles"] == ["does"]


def test_an_area_also_named_for_anything_reaches_everything() -> None:
    """Test an area one step holds to a filter and another does not, is not held to one."""
    step_touches = StepTouches(
        actions={"light.turn_off": frozenset({("light", None)})},
        triggers={"moisture.detected": frozenset({("binary_sensor", "moisture")})},
        conditions={},
    )
    config = {
        "triggers": [
            {"trigger": "moisture.detected", "target": {"area_id": ["kitchen", "hall"]}}
        ],
        "actions": [
            {"action": "light.turn_off", "target": {"area_id": "hall"}},
            {"action": "homeassistant.turn_off", "target": {"area_id": "kitchen"}},
        ],
    }

    assert touched_through(config, step_touches) == {
        ("area", "hall"): frozenset({("binary_sensor", "moisture"), ("light", None)})
    }


async def _reach_of(
    hass: HomeAssistant, actions: list[dict[str, Any]]
) -> dict[str, Any]:
    """Return the reach of an automation with these actions."""
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "naming",
                "alias": "Naming",
                "triggers": [{"trigger": "state", "entity_id": "sensor.gone_trigger"}],
                "actions": actions,
            }
        },
    )
    await hass.async_block_till_done()
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    return async_reach(hass, model, usages, ("automation", "automation.naming"))


async def test_reach_says_what_it_names_that_is_gone(hass: HomeAssistant) -> None:
    """Test every kind of thing that is gone is in `gone_named`, in one order.

    By the value as written, with its kind and roles. A gone entity keeps
    its row in `entities` with `known` false, and the two always agree. A
    gone script it calls by its action is a gone entity too.
    """
    area_registry = ar.async_get(hass)
    area_registry.async_create("Kitchen")
    floor_registry = fr.async_get(hass)
    floor_registry.async_create("Upstairs")
    hass.states.async_set("light.there", "on")

    reach = await _reach_of(
        hass,
        [
            {
                "action": "light.turn_on",
                "target": {
                    "entity_id": ["light.gone", "light.there"],
                    "device_id": "0123456789abcdef0123456789abcdef",
                    "area_id": ["gone_area", "kitchen"],
                    "floor_id": ["gone_floor", "Upstairs"],
                    "label_id": "gone_label",
                },
            },
            {"action": "script.gone_script"},
        ],
    )

    assert reach["gone_named"] == [
        {"kind": "device", "id": "0123456789abcdef0123456789abcdef", "roles": ["does"]},
        {"kind": "area", "id": "gone_area", "roles": ["does"]},
        {"kind": "floor", "id": "gone_floor", "roles": ["does"]},
        {"kind": "label", "id": "gone_label", "roles": ["does"]},
        {"kind": "entity", "id": "light.gone", "roles": ["does"]},
        {"kind": "entity", "id": "script.gone_script", "roles": ["does"]},
        {"kind": "entity", "id": "sensor.gone_trigger", "roles": ["starts"]},
    ]
    # Twins: what `entities` says is not there, and the gone entities.
    unknown = {row["entity_id"] for row in reach["entities"] if not row["known"]}
    gone_calls = {call["id"] for call in reach["calls"] if not call["known"]}
    assert {
        row["id"] for row in reach["gone_named"] if row["kind"] == "entity"
    } == unknown | gone_calls
    assert gone_calls == {"script.gone_script"}


async def test_reach_says_the_icon_somebody_gave_an_entity(
    hass: HomeAssistant,
) -> None:
    """Test each entity it names carries the icon of its registry entry.

    Only the one a person set: never the one of its integration. Blank is
    none, and an entity without a registry entry, or one that is gone, has
    none.
    """
    registry = er.async_get(hass)
    fan = registry.async_get_or_create(
        "fan", "demo", "fan", suggested_object_id="ceiling", original_icon="mdi:fan"
    )
    registry.async_update_entity(fan.entity_id, icon="mdi:ceiling-fan")
    plain = registry.async_get_or_create(
        "switch",
        "demo",
        "plain",
        suggested_object_id="plain",
        original_icon="mdi:power",
    )
    blank = registry.async_get_or_create(
        "light", "demo", "blank", suggested_object_id="blank"
    )
    registry.async_update_entity(blank.entity_id, icon="  ")
    hass.states.async_set("input_boolean.yaml_only", "on")
    hass.states.async_set("sensor.gone_trigger", "1")

    reach = await _reach_of(
        hass,
        [
            {
                "action": "homeassistant.turn_on",
                "target": {
                    "entity_id": [
                        fan.entity_id,
                        plain.entity_id,
                        blank.entity_id,
                        "input_boolean.yaml_only",
                        "light.gone",
                    ]
                },
            }
        ],
    )

    assert {row["entity_id"]: row["icon"] for row in reach["entities"]} == {
        fan.entity_id: "mdi:ceiling-fan",
        plain.entity_id: None,
        blank.entity_id: None,
        "input_boolean.yaml_only": None,
        "light.gone": None,
        "sensor.gone_trigger": None,
    }


async def test_reach_with_nothing_gone_has_an_empty_list(hass: HomeAssistant) -> None:
    """Test `gone_named` is always there, empty when nothing is gone."""
    hass.states.async_set("sensor.gone_trigger", "1")

    reach = await _reach_of(hass, [{"action": "light.turn_on", "target": {}}])

    assert reach["gone_named"] == []


async def test_reach_matches_an_area_id_exactly_and_a_name_normalized(
    hass: HomeAssistant,
) -> None:
    """Test a value that only normalizes to an ID is gone.

    The kitchen renamed to Cuisine keeps its ID `kitchen`: `KITCHEN` is no
    ID and no name of it, so no way finds it and it is gone. `CUISINE` is
    its name, normalized, so it is there.
    """
    area_registry = ar.async_get(hass)
    kitchen = area_registry.async_create("Kitchen")
    area_registry.async_update(kitchen.id, name="Cuisine")
    hass.states.async_set("sensor.gone_trigger", "1")

    reach = await _reach_of(
        hass,
        [
            {"action": "light.turn_on", "target": {"area_id": "KITCHEN"}},
            {"action": "light.turn_on", "target": {"area_id": "CUISINE"}},
        ],
    )

    assert reach["gone_named"] == [{"kind": "area", "id": "KITCHEN", "roles": ["does"]}]


async def test_reach_judges_a_gone_device_the_way_the_repair_does(
    hass: HomeAssistant,
) -> None:
    """Test a split device ID and a value that is no device ID are not gone.

    The ID a device was split from still works, so it is there. An RFLink
    address in `device_id` is no device of Home Assistant at all. Only an ID
    shaped like a device's that nothing knows is gone.
    """
    split_device(hass, dr.async_get(hass))
    hass.states.async_set("sensor.gone_trigger", "1")
    gone = "fedcba9876543210fedcba9876543210"

    reach = await _reach_of(
        hass,
        [
            {"action": "light.turn_on", "target": {"device_id": OLD_DEVICE_ID}},
            {
                "action": "rflink.send_command",
                "data": {"device_id": "newkaku_0000c6c2_1", "command": "on"},
            },
            {"action": "light.turn_on", "target": {"device_id": gone}},
        ],
    )

    assert reach["gone_named"] == [{"kind": "device", "id": gone, "roles": ["does"]}]
