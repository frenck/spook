"""Tests for the spook__rename_impact tool.

A "follows" is a promise somebody renames on. So the tests that say a place
follows also do the rename, the real one, and check Home Assistant kept it.
And the ones that say a place breaks check it did not.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import patch
from typing import TYPE_CHECKING, Any, ClassVar

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.config_entries import ConfigEntryState
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)
from homeassistant.helpers.template import Template
from homeassistant.setup import async_setup_component

from custom_components.spook.usage.rename_tools import (
    _async_helper_verdict,
    _mention_of,
)
from custom_components.spook.usage import finding as usage_finding
from custom_components.spook.usage.finding import (
    LookedUpAgain,
    ReadAgain,
    Usage,
    async_looked_up_again,
)
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__rename_impact"

_DERIVATIVE_OPTIONS = {
    "name": "Temperature change",
    "round": 1.0,
    "source": "sensor.temperature",
    "time_window": {"seconds": 0.0},
    "unit_prefix": "k",
    "unit_time": "min",
}


def _by_verdict(data: dict[str, Any]) -> dict[str, set[tuple[str, str]]]:
    """Return the places of each verdict, by kind and ID."""
    return {
        verdict: {(place["kind"], place["id"]) for place in data[verdict]}
        for verdict in ("follows", "breaks", "not_sure")
    }


@pytest.fixture
async def temperature(hass: HomeAssistant) -> er.RegistryEntry:
    """Return a temperature sensor, used every way the tool sorts.

    A derivative helper that is set up, and one that is not. One more that
    is set up, keeping it by its registry ID. An automation and a template
    helper naming it as written, a min/max helper by its registry ID, which
    Home Assistant does not reload on a rename, and the kitchen taking it as
    its temperature sensor.
    """
    entity_registry = er.async_get(hass)
    sensor = entity_registry.async_get_or_create(
        "sensor", "meter", "temperature", suggested_object_id="temperature"
    )
    hass.states.async_set(
        "sensor.temperature",
        "21",
        {"device_class": "temperature", "unit_of_measurement": "°C"},
    )

    loaded = MockConfigEntry(
        domain="derivative", title="Temperature change", options=_DERIVATIVE_OPTIONS
    )
    loaded.add_to_hass(hass)
    assert await hass.config_entries.async_setup(loaded.entry_id)

    by_registry_id = MockConfigEntry(
        domain="derivative",
        title="By registry ID",
        options={**_DERIVATIVE_OPTIONS, "name": "By registry ID", "source": sensor.id},
    )
    by_registry_id.add_to_hass(hass)
    assert await hass.config_entries.async_setup(by_registry_id.entry_id)

    MockConfigEntry(
        domain="derivative",
        title="Temperature change, switched off",
        options={**_DERIVATIVE_OPTIONS, "name": "Switched off"},
    ).add_to_hass(hass)
    MockConfigEntry(
        domain="template",
        title="Temperature in words",
        options={"state": "{{ states.sensor.temperature.state }} degrees"},
    ).add_to_hass(hass)
    MockConfigEntry(
        domain="min_max",
        title="Warmest",
        options={"entity_ids": [sensor.id], "type": "max"},
    ).add_to_hass(hass)

    ar.async_get(hass).async_create(
        "Kitchen", temperature_entity_id="sensor.temperature"
    )

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "too_warm",
                    "alias": "Too warm",
                    "triggers": [
                        {
                            "trigger": "numeric_state",
                            "entity_id": "sensor.temperature",
                            "above": 30,
                        }
                    ],
                    "actions": [],
                }
            ]
        },
    )
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    await hass.async_block_till_done()
    return sensor


async def test_rename_an_entity_id(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    temperature: er.RegistryEntry,
) -> None:
    """Test each place is sorted, and the rename then does what was said."""
    result = await call(_NAME, hass_admin_user, reference="sensor.temperature")

    assert not result.error
    assert result.data["renaming"] == {"kind": "entity", "id": "sensor.temperature"}
    places = _by_verdict(result.data)
    loaded, _, switched_off = hass.config_entries.async_entries("derivative")
    min_max = hass.config_entries.async_entries("min_max")[0]
    assert places["follows"] == {
        ("entity_registry", "sensor.temperature"),
        ("area", "kitchen"),
        ("helper", "sensor.temperature_change"),
        ("helper", "sensor.by_registry_id"),
    }
    assert places["breaks"] == {
        ("automation", "automation.too_warm"),
        ("helper", switched_off.entry_id),
        ("template", hass.config_entries.async_entries("template")[0].entry_id),
    }
    assert places["not_sure"] == {("helper", min_max.entry_id)}
    assert result.data["totals"] == {"follows": 4, "breaks": 3, "not_sure": 1}
    assert "spook_after_the_rename" in result.data
    assert result.data["not_looked_at"]

    # Now the real thing. What was said to follow, followed.
    er.async_get(hass).async_update_entity(
        "sensor.temperature", new_entity_id="sensor.outside_temperature"
    )
    await hass.async_block_till_done()

    assert loaded.options["source"] == "sensor.outside_temperature"
    assert ar.async_get(hass).async_get_area("kitchen").temperature_entity_id == (
        "sensor.outside_temperature"
    )
    by_registry_id = hass.data["entity_components"]["sensor"].get_entity(
        "sensor.by_registry_id"
    )
    # pylint: disable-next=protected-access
    assert by_registry_id._sensor_source_id == "sensor.outside_temperature"  # noqa: SLF001
    assert min_max.options["entity_ids"] == [temperature.id]

    # And what was said to break, still names the old one.
    assert switched_off.options["source"] == "sensor.temperature"
    automation = hass.data["entity_components"]["automation"].get_entity(
        "automation.too_warm"
    )
    assert automation.raw_config["triggers"][0]["entity_id"] == "sensor.temperature"


async def test_rename_an_entity_without_a_unique_id(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an entity Home Assistant cannot rename is refused, saying why."""
    hass.states.async_set("sensor.from_yaml", "1")

    result = await call(_NAME, hass_admin_user, reference="sensor.from_yaml")

    assert result.error
    assert "no unique ID" in result.data["error"]


def _automation(name: str, *actions: dict[str, Any]) -> dict[str, Any]:
    """Return an automation that only runs the actions, on an event."""
    return {
        "id": name,
        "alias": name,
        "triggers": [{"trigger": "event", "event_type": "go"}],
        "actions": list(actions),
    }


def _template_target(lookup: str) -> dict[str, Any]:
    """Return an action whose target a template looks up by an area."""
    return {
        "action": "light.turn_on",
        "target": {"entity_id": f"{{{{ area_entities('{lookup}') }}}}"},
    }


async def test_rename_an_area(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test by ID follows, by name anywhere breaks, by alias is not sure."""
    ar.async_get(hass).async_create("Living room", aliases={"Lounge"})
    by_id = {"action": "light.turn_on", "target": {"area_id": "living_room"}}

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                _automation("by_id", by_id),
                _automation("by_name", _template_target("Living room")),
                _automation("by_alias", _template_target("lounge")),
                _automation("by_both", by_id, _template_target("living ROOM")),
            ]
        },
    )
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user, reference="living_room")

    assert result.data["renaming"] == {"kind": "area", "id": "living_room"}
    places = _by_verdict(result.data)
    assert places["follows"] == {
        ("area_registry", "living_room"),
        ("automation", "automation.by_id"),
    }
    assert places["breaks"] == {
        ("automation", "automation.by_name"),
        ("automation", "automation.by_both"),
    }
    assert places["not_sure"] == {("automation", "automation.by_alias")}


async def test_rename_an_area_named_like_its_id(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the ID as written is the ID, even where it is the name too."""
    ar.async_get(hass).async_create("Kitchen")

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                _automation("by_id", _template_target("kitchen")),
                _automation("by_name", _template_target("Kitchen")),
            ]
        },
    )
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user, reference="kitchen")

    places = _by_verdict(result.data)
    assert ("automation", "automation.by_id") in places["follows"]
    assert places["breaks"] == {("automation", "automation.by_name")}


async def test_rename_a_device(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test what names the device by its ID follows, and its entity names change."""
    entry = MockConfigEntry(domain="hue")
    entry.add_to_hass(hass)
    lamp = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("hue", "lamp")}, name="Lamp"
    )
    er.async_get(hass).async_get_or_create(
        "light",
        "hue",
        "lamp",
        suggested_object_id="lamp",
        config_entry=entry,
        device_id=lamp.id,
        has_entity_name=True,
    )
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "lamp_off",
                    "alias": "Lamp off",
                    "triggers": [{"trigger": "event", "event_type": "go"}],
                    "actions": [
                        {
                            "action": "light.turn_off",
                            "target": {"device_id": lamp.id},
                        }
                    ],
                },
                # Its events filtered on the device ID: a rename keeps that.
                {
                    "id": "lamp_pressed",
                    "alias": "Lamp pressed",
                    "triggers": [
                        {
                            "trigger": "event",
                            "event_type": "hue_event",
                            "event_data": {"device_id": lamp.id},
                        }
                    ],
                    "actions": [],
                },
            ]
        },
    )
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user, reference=lamp.id)

    assert _by_verdict(result.data)["follows"] == {
        ("automation", "automation.lamp_off"),
        ("automation", "automation.lamp_pressed"),
        ("entity_name", "light.lamp"),
    }
    assert "spook__rename_impact" in result.data["next"]
    # Only automations and scripts are read for a device, and it says so.
    assert "Dashboards." in result.data["not_looked_at"]


async def test_rename_a_label_looked_up_by_name_spelled_like_its_id(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test `label_id('garden')` is a lookup by name, even for the ID garden.

    Home Assistant's `label_id()` only finds a label by its name, so that one
    breaks. `label_entities()` takes the ID first, so that one follows.
    """
    lr.async_get(hass).async_create("garden")

    def _template(template: str) -> dict[str, Any]:
        return {"action": "notify.notify", "data": {"message": template}}

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                _automation("by_id", _template("{{ label_entities('garden') }}")),
                _automation("by_name", _template("{{ label_id('garden') }}")),
            ]
        },
    )
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user, reference="garden", kind="label")

    places = _by_verdict(result.data)
    assert ("automation", "automation.by_id") in places["follows"]
    assert places["breaks"] == {("automation", "automation.by_name")}


async def test_rename_a_script_its_action_follows(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test running a script as its own action follows a rename of its entity ID.

    That action is named after the script's own ID. Renamed for real after.
    """
    assert await async_setup_component(
        hass, "script", {"script": {"wake_up": {"sequence": []}}}
    )
    er.async_get(hass).async_get_or_create(
        "script", "script", "wake_up", suggested_object_id="wake_up"
    )
    assert await async_setup_component(
        hass,
        "automation",
        {"automation": [_automation("morning", {"action": "script.wake_up"})]},
    )
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user, reference="script.wake_up")

    places = _by_verdict(result.data)
    assert ("automation", "automation.morning") in places["follows"]
    assert ("automation", "automation.morning") not in places["breaks"]

    er.async_get(hass).async_update_entity(
        "script.wake_up", new_entity_id="script.rise_and_shine"
    )
    await hass.async_block_till_done()
    assert hass.services.has_service("script", "wake_up")


class _BrokenDashboard:  # pylint: disable=too-few-public-methods
    """A dashboard whose YAML will not load."""

    url_path = "broken"
    config: ClassVar[dict[str, Any]] = {}

    async def async_load(self, **_: bool) -> dict[str, Any]:
        """Fail the way a dashboard with broken YAML does."""
        raise HomeAssistantError


async def test_rename_says_which_dashboards_it_could_not_read(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    temperature: er.RegistryEntry,  # noqa: ARG001 # pylint: disable=unused-argument
) -> None:
    """Test a dashboard that would not load is said, not skipped in silence."""
    hass.data["lovelace"] = SimpleNamespace(dashboards={"broken": _BrokenDashboard()})

    result = await call(_NAME, hass_admin_user, reference="sensor.temperature")

    assert "Dashboards that would not load: broken." in result.data["not_looked_at"]


async def test_rename_reads_a_helper_by_its_source_not_its_name(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a helper named after the entity ID is judged by its source.

    Its name says "sensor.temperature", but nothing reads an entity from a
    name. Its source is the registry ID, which Home Assistant reloads on a
    rename, so it follows.
    """
    sensor = er.async_get(hass).async_get_or_create(
        "sensor", "meter", "temperature", suggested_object_id="temperature"
    )
    hass.states.async_set("sensor.temperature", "21")
    rate = MockConfigEntry(
        domain="derivative",
        title="Rate",
        options={
            **_DERIVATIVE_OPTIONS,
            "name": "Rate of sensor.temperature",
            "source": sensor.id,
        },
    )
    rate.add_to_hass(hass)
    assert await hass.config_entries.async_setup(rate.entry_id)
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user, reference="sensor.temperature")

    places = _by_verdict(result.data)
    assert not places["breaks"]
    assert ("helper", "sensor.rate") in places["follows"]

    # Now the real thing: the helper reads the new entity ID.
    er.async_get(hass).async_update_entity(
        "sensor.temperature", new_entity_id="sensor.outside_temperature"
    )
    await hass.async_block_till_done()

    helper = hass.data["entity_components"]["sensor"].get_entity("sensor.rate")
    # pylint: disable-next=protected-access
    assert helper._sensor_source_id == "sensor.outside_temperature"  # noqa: SLF001


def _history_stats_verdict(hass: HomeAssistant, start: str) -> tuple[str, str]:
    """Return what renaming its source does to a history stats helper that is set up.

    Its end is `{{ now() }}`: a template that looks no entity up, so never
    the reason it is not sure.
    """
    entry = MockConfigEntry(
        domain="history_stats",
        title="Heating",
        state=ConfigEntryState.LOADED,
        options={
            "name": "Heating",
            "entity_id": "binary_sensor.heater",
            "state": ["on"],
            "start": start,
            "end": "{{ now() }}",
        },
    )
    entry.add_to_hass(hass)
    usage = Usage(
        kind="helper",
        id="sensor.heating",
        name="Heating",
        matched_as="entity_id",
        config_entry_id=entry.entry_id,
    )

    return _async_helper_verdict(
        hass,
        usage,
        _mention_of("binary_sensor.heater"),
        _mention_of("0123456789abcdef"),
    )


@pytest.mark.parametrize(
    "start",
    [
        "{{ states.binary_sensor.heater.last_changed }}",
        "{{ states.binary_sensor['heater'].last_changed }}",
        "{{ states['binary_sensor.' ~ 'heater'].last_changed }}",
    ],
)
async def test_rename_reads_the_templates_of_a_helper_too(
    hass: HomeAssistant, start: str
) -> None:
    """Test a template in a helper's settings breaks, though its source follows.

    Home Assistant rewrites the source of a history stats helper on a
    rename, but not the templates for its start and end. However the
    template spells the entity out, it is the same one.
    """
    verdict, why = _history_stats_verdict(hass, start)

    assert verdict == "breaks"
    assert "(start)" in why


@pytest.mark.parametrize(
    "start",
    [
        "{{ states['binary_sensor.' ~ room].last_changed }}",
        "{{ states.binary_sensor[room].last_changed }}",
    ],
)
async def test_rename_is_not_sure_of_a_template_it_cannot_tell(
    hass: HomeAssistant, start: str
) -> None:
    """Test a template looking up an entity only rendering tells is not sure.

    It may well be the heater, and Home Assistant does not rewrite it.
    """
    verdict, why = _history_stats_verdict(hass, start)

    assert verdict == "not_sure"
    assert "(start)" in why


async def test_rename_follows_a_helper_whose_templates_look_up_nothing(
    hass: HomeAssistant,
) -> None:
    """Test a template that looks no entity up leaves the source to follow."""
    verdict, _why = _history_stats_verdict(hass, "{{ today_at('06:00') }}")

    assert verdict == "follows"


class _CountedDashboard:  # pylint: disable=too-few-public-methods
    """A dashboard that counts how often it is loaded."""

    def __init__(self, url_path: str, config: dict[str, Any]) -> None:
        """Keep the URL path and the config to hand out."""
        self.url_path = url_path
        self.config = config
        self.loads = 0

    async def async_load(self, **_: bool) -> dict[str, Any]:
        """Hand out the config, counting."""
        self.loads += 1
        return self.config


# A decluttering card template, its room filled in by the card that draws it.
_ROOM_TEMPLATES = {
    "room": {"card": {"type": "markdown", "content": "{{ area_id('[[room]]') }}"}}
}


async def test_rename_an_area_through_a_decluttering_card(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a lookup by name is seen where the card is drawn, not as stored.

    Stored, the template holds `area_id('[[room]]')`. Drawn with `room:
    kitchen`, it looks the kitchen up by its name: that breaks. A card that
    leaves the room unfilled could be either, next to an area card naming
    the kitchen by its ID: that is not sure. Each dashboard is loaded once
    to find it, and once more for all of them to read again.
    """
    ar.async_get(hass).async_create("Kitchen")
    filled = _CountedDashboard(
        "filled",
        {
            "decluttering_templates": _ROOM_TEMPLATES,
            "views": [
                {
                    "cards": [
                        {
                            "type": "custom:decluttering-card",
                            "template": "room",
                            "variables": [{"room": "kitchen"}],
                        }
                    ]
                }
            ],
        },
    )
    unfilled = _CountedDashboard(
        "unfilled",
        {
            "decluttering_templates": _ROOM_TEMPLATES,
            "views": [
                {
                    "cards": [
                        {"type": "area", "area": "kitchen"},
                        {"type": "custom:decluttering-card", "template": "room"},
                    ]
                }
            ],
        },
    )
    hass.data["lovelace"] = SimpleNamespace(
        dashboards={"filled": filled, "unfilled": unfilled}
    )

    result = await call(_NAME, hass_admin_user, reference="kitchen", kind="area")

    places = _by_verdict(result.data)
    assert places["breaks"] == {("dashboard", "filled")}
    assert places["not_sure"] == {("dashboard", "unfilled")}
    assert (filled.loads, unfilled.loads) == (2, 2)


async def test_rename_an_area_looked_up_by_floor_name(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test `floor_name('kitchen')` looks the area up by its name.

    Handed no floor ID, Home Assistant's `floor_name()` takes the name of an
    area, never its ID. So for the kitchen that is a lookup by name.
    """
    ar.async_get(hass).async_create("Kitchen")

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                _automation(
                    "by_name",
                    {
                        "action": "notify.notify",
                        "data": {"message": "{{ floor_name('kitchen') }}"},
                    },
                )
            ]
        },
    )
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user, reference="kitchen", kind="area")

    assert _by_verdict(result.data)["breaks"] == {("automation", "automation.by_name")}


def _says(name: str, template: str) -> dict[str, Any]:
    """Return an automation that only sends a message a template makes."""
    return _automation(name, {"action": "notify.notify", "data": {"message": template}})


async def test_rename_an_area_a_floor_lookup_finds_a_floor_first(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test what a floor has, `floor_name()` and `floor_id()` find the floor by.

    The kitchen floor and the kitchen area share the ID `kitchen` and the
    name Kitchen. `floor_name('kitchen')` tries a floor ID first, and
    `floor_id('Kitchen')` a floor's name: both find the floor, never the
    area. Renaming the area does nothing to them. Next to a lookup of the
    area by its name, it breaks all the same.
    """
    fr.async_get(hass).async_create("Kitchen")
    ar.async_get(hass).async_create("Kitchen")

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                _says("floor_by_id", "{{ floor_name('kitchen') }}"),
                _says("floor_by_name", "{{ floor_id('Kitchen') }}"),
                _says(
                    "and_the_area",
                    "{{ floor_name('kitchen') }} {{ area_entities('Kitchen') }}",
                ),
            ]
        },
    )
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user, reference="kitchen", kind="area")

    places = _by_verdict(result.data)
    assert places["follows"] == {
        ("area_registry", "kitchen"),
        ("automation", "automation.floor_by_id"),
        ("automation", "automation.floor_by_name"),
    }
    assert places["breaks"] == {("automation", "automation.and_the_area")}

    # Now the real thing: both still find the kitchen floor.
    ar.async_get(hass).async_update("kitchen", name="Pantry")
    assert Template("{{ floor_name('kitchen') }}", hass).async_render() == "Kitchen"
    assert Template("{{ floor_id('Kitchen') }}", hass).async_render() == "kitchen"


async def test_rename_puts_the_yaml_template_entities_together_once(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
) -> None:
    """Test the template entities from YAML are read again once per rename.

    Once to find where the area is used, once more for all of them to be
    read again: not once for every one of them.
    """
    ar.async_get(hass).async_create("Kitchen")
    assert await async_setup_component(
        hass,
        "template",
        {
            "template": [
                {
                    "sensor": [
                        {
                            "name": f"Kitchen {number}",
                            "state": "{{ area_entities('Kitchen') | count }}",
                        }
                        for number in range(3)
                    ]
                }
            ]
        },
    )
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    await hass.async_block_till_done()
    with patch.object(
        usage_finding,
        "async_get_yaml_template_entities",
        wraps=usage_finding.async_get_yaml_template_entities,
    ) as put_together:
        result = await call(_NAME, hass_admin_user, reference="kitchen", kind="area")

    assert _by_verdict(result.data)["breaks"] == {
        ("template", "sensor.kitchen_0"),
        ("template", "sensor.kitchen_1"),
        ("template", "sensor.kitchen_2"),
    }
    assert put_together.call_count == 2  # noqa: PLR2004


async def test_only_areas_floors_and_labels_are_looked_up_by_name(
    hass: HomeAssistant,
) -> None:
    """Test asking about another kind finds no lookups by name, no error."""
    usage = Usage(kind="automation", id="automation.x", name="x", matched_as="entity")

    assert await async_looked_up_again(
        hass, usage, "entity", ReadAgain()
    ) == LookedUpAgain(frozenset())
