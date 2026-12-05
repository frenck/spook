"""Tests for what the count helper counts, and when."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.const import (
    ATTR_DEVICE_CLASS,
    ATTR_ENTITY_ID,
    ATTR_GROUP_ENTITIES,
    CONF_NAME,
    EVENT_HOMEASSISTANT_STARTED,
    EVENT_STATE_CHANGED,
    STATE_OFF,
    STATE_ON,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
    EntityCategory,
)
from homeassistant.core import CoreState
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)
from homeassistant.helpers.entity import entity_sources
from homeassistant.helpers.group import get_group_entities

from custom_components.spook.integrations.spook_count.const import (
    ATTR_ENTITIES,
    CONF_DEVICE_CLASSES,
    CONF_DOMAINS,
    CONF_NUMBER,
    CONF_RULE,
    CONF_STATES,
    CONF_TARGET,
    DOMAIN,
    RULE_ABOVE,
    RULE_BELOW,
    RULE_STATE,
    RULE_UNAVAILABLE,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_SENSOR = "sensor.counted"
_ANY = "binary_sensor.counted"


async def _set_up(hass: HomeAssistant, **options: Any) -> MockConfigEntry:
    """Set the helper up for real, counting lights that are on by default."""
    options = {CONF_NAME: "Counted", CONF_RULE: RULE_STATE, **options}
    if options[CONF_RULE] == RULE_STATE:
        options.setdefault(CONF_STATES, [STATE_ON])
    entry = MockConfigEntry(domain=DOMAIN, title="Counted", options=options)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


def _count(hass: HomeAssistant) -> str:
    """Return what the count sensor says."""
    state = hass.states.get(_SENSOR)
    assert state is not None
    return state.state


def _members(hass: HomeAssistant) -> list[str]:
    """Return the entities the count sensor says count."""
    state = hass.states.get(_SENSOR)
    assert state is not None
    return state.attributes[ATTR_ENTITIES]


def _registered(
    hass: HomeAssistant, entity_id: str, **changes: Any
) -> er.RegistryEntry:
    """Register an entity, with the changes given, and return its entry."""
    registry = er.async_get(hass)
    domain, object_id = entity_id.split(".")
    entry = registry.async_get_or_create(
        domain, "test", object_id, suggested_object_id=object_id
    )
    assert entry.entity_id == entity_id
    if changes:
        entry = registry.async_update_entity(entity_id, **changes)
    return entry


def _group(
    hass: HomeAssistant, entity_id: str, members: list[str], state: str = STATE_ON
) -> None:
    """Set the state of a group of the group helper, with its members."""
    entity_sources(hass)[entity_id] = {"domain": "group", "custom_component": False}
    hass.states.async_set(entity_id, state, {ATTR_ENTITY_ID: members})


async def test_hand_picked_entities_count_by_state(hass: HomeAssistant) -> None:
    """Test entities picked by hand count when in one of the states."""
    hass.states.async_set("light.desk", STATE_ON)
    hass.states.async_set("light.ceiling", STATE_OFF)
    await _set_up(
        hass, **{CONF_TARGET: {ATTR_ENTITY_ID: ["light.desk", "light.ceiling"]}}
    )

    assert _count(hass) == "1"
    assert _members(hass) == ["light.desk"]
    assert hass.states.get(_ANY).state == STATE_ON

    hass.states.async_set("light.ceiling", STATE_ON)
    await hass.async_block_till_done()
    assert _count(hass) == "2"
    assert _members(hass) == ["light.ceiling", "light.desk"]

    hass.states.async_set("light.desk", STATE_OFF)
    hass.states.async_set("light.ceiling", STATE_OFF)
    await hass.async_block_till_done()
    assert _count(hass) == "0"
    assert _members(hass) == []
    assert hass.states.get(_ANY).state == STATE_OFF


async def test_entities_outside_the_selection_do_not_count(
    hass: HomeAssistant,
) -> None:
    """Test a light that was not picked does not count, nor wake the helper."""
    hass.states.async_set("light.desk", STATE_ON)
    hass.states.async_set("light.elsewhere", STATE_ON)
    await _set_up(hass, **{CONF_TARGET: {ATTR_ENTITY_ID: ["light.desk"]}})
    last_reported = hass.states.get(_SENSOR).last_reported

    hass.states.async_set("light.elsewhere", STATE_OFF)
    await hass.async_block_till_done()

    assert _count(hass) == "1"
    assert hass.states.get(_SENSOR).last_reported == last_reported


async def test_an_unchanged_count_is_not_written_again(hass: HomeAssistant) -> None:
    """Test a change that does not change what counts writes nothing."""
    hass.states.async_set("light.desk", STATE_ON)
    await _set_up(hass, **{CONF_TARGET: {ATTR_ENTITY_ID: ["light.desk"]}})
    last_reported = hass.states.get(_SENSOR).last_reported

    hass.states.async_set("light.desk", STATE_ON, {"brightness": 12})
    await hass.async_block_till_done()

    assert hass.states.get(_SENSOR).last_reported == last_reported


async def test_a_registry_change_elsewhere_writes_nothing(
    hass: HomeAssistant,
) -> None:
    """Test a registry change that leaves the count as it was writes nothing."""
    area = ar.async_get(hass).async_create("Living room")
    _registered(hass, "light.desk", area_id=area.id)
    _registered(hass, "switch.fan")
    hass.states.async_set("light.desk", STATE_ON)
    await _set_up(hass, **{CONF_TARGET: {"area_id": [area.id]}})
    last_reported = hass.states.get(_SENSOR).last_reported

    er.async_get(hass).async_update_entity("switch.fan", name="Fan")
    await hass.async_block_till_done()

    assert hass.states.get(_SENSOR).last_reported == last_reported


@pytest.mark.parametrize(
    ("rule", "number", "counted"),
    [
        (RULE_ABOVE, 20, ["sensor.attic", "sensor.kitchen"]),
        (RULE_BELOW, 20, ["sensor.cellar"]),
        (RULE_ABOVE, 25.5, ["sensor.attic"]),
    ],
)
async def test_above_and_below_a_number(
    hass: HomeAssistant, rule: str, number: float, counted: list[str]
) -> None:
    """Test numbers count above or below, and what is no number never does."""
    hass.states.async_set("sensor.attic", "31.2")
    hass.states.async_set("sensor.kitchen", "21")
    hass.states.async_set("sensor.cellar", "12")
    hass.states.async_set("sensor.porch", STATE_UNAVAILABLE)
    hass.states.async_set("sensor.shed", "warm")
    hass.states.async_set("sensor.hall", "20")
    await _set_up(
        hass,
        **{
            CONF_TARGET: {
                ATTR_ENTITY_ID: [
                    "sensor.attic",
                    "sensor.kitchen",
                    "sensor.cellar",
                    "sensor.porch",
                    "sensor.shed",
                    "sensor.hall",
                ]
            },
            CONF_RULE: rule,
            CONF_NUMBER: number,
        },
    )

    assert _members(hass) == counted
    assert _count(hass) == str(len(counted))


async def test_unavailable_counts_unavailable_only(hass: HomeAssistant) -> None:
    """Test the unavailable rule counts unavailable, not unknown or off."""
    hass.states.async_set("light.desk", STATE_UNAVAILABLE)
    hass.states.async_set("light.ceiling", STATE_UNKNOWN)
    hass.states.async_set("light.porch", STATE_OFF)
    await _set_up(
        hass,
        **{
            CONF_TARGET: {
                ATTR_ENTITY_ID: ["light.desk", "light.ceiling", "light.porch"]
            },
            CONF_RULE: RULE_UNAVAILABLE,
        },
    )
    assert _members(hass) == ["light.desk"]

    hass.states.async_set("light.porch", STATE_UNAVAILABLE)
    await hass.async_block_till_done()
    assert _members(hass) == ["light.desk", "light.porch"]


async def test_an_unavailable_entity_drops_out_of_the_count(
    hass: HomeAssistant,
) -> None:
    """Test a light going unavailable stops counting as on, and comes back."""
    hass.states.async_set("light.desk", STATE_ON)
    await _set_up(hass, **{CONF_TARGET: {ATTR_ENTITY_ID: ["light.desk"]}})

    hass.states.async_set("light.desk", STATE_UNAVAILABLE)
    await hass.async_block_till_done()
    assert _count(hass) == "0"

    hass.states.async_set("light.desk", STATE_ON)
    await hass.async_block_till_done()
    assert _count(hass) == "1"


async def test_a_removed_entity_drops_out_of_the_count(hass: HomeAssistant) -> None:
    """Test an entity that is removed no longer counts."""
    hass.states.async_set("light.desk", STATE_ON)
    await _set_up(hass, **{CONF_TARGET: {ATTR_ENTITY_ID: ["light.desk"]}})

    hass.states.async_remove("light.desk")
    await hass.async_block_till_done()

    assert _count(hass) == "0"


async def test_an_area_counts_what_is_in_it_live(hass: HomeAssistant) -> None:
    """Test an area counts its entities, and follows them moving in and out."""
    area = ar.async_get(hass).async_create("Living room")
    _registered(hass, "light.desk", area_id=area.id)
    _registered(hass, "light.ceiling")
    hass.states.async_set("light.desk", STATE_ON)
    hass.states.async_set("light.ceiling", STATE_ON)
    await _set_up(hass, **{CONF_TARGET: {"area_id": [area.id]}})

    assert _members(hass) == ["light.desk"]

    er.async_get(hass).async_update_entity("light.ceiling", area_id=area.id)
    await hass.async_block_till_done()
    assert _members(hass) == ["light.ceiling", "light.desk"]

    er.async_get(hass).async_update_entity("light.desk", area_id=None)
    await hass.async_block_till_done()
    assert _members(hass) == ["light.ceiling"]

    # Once out, its changes are not followed anymore.
    hass.states.async_set("light.desk", STATE_OFF)
    hass.states.async_set("light.desk", STATE_ON)
    await hass.async_block_till_done()
    assert _members(hass) == ["light.ceiling"]


async def test_an_area_counts_entities_through_their_device(
    hass: HomeAssistant,
) -> None:
    """Test a device moving into the area brings its entities along."""
    area = ar.async_get(hass).async_create("Kitchen")
    config_entry = MockConfigEntry(domain="test")
    config_entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=config_entry.entry_id, identifiers={("test", "lamp")}
    )
    _registered(hass, "light.lamp", device_id=device.id)
    hass.states.async_set("light.lamp", STATE_ON)
    await _set_up(hass, **{CONF_TARGET: {"area_id": [area.id]}})
    assert _count(hass) == "0"

    dr.async_get(hass).async_update_device(device.id, area_id=area.id)
    await hass.async_block_till_done()
    assert _members(hass) == ["light.lamp"]


async def test_a_device_counts_its_entities(hass: HomeAssistant) -> None:
    """Test picking a device counts the entities on it."""
    config_entry = MockConfigEntry(domain="test")
    config_entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=config_entry.entry_id, identifiers={("test", "strip")}
    )
    _registered(hass, "switch.outlet_1", device_id=device.id)
    _registered(hass, "switch.outlet_2", device_id=device.id)
    hass.states.async_set("switch.outlet_1", STATE_ON)
    hass.states.async_set("switch.outlet_2", STATE_OFF)
    await _set_up(hass, **{CONF_TARGET: {"device_id": [device.id]}})

    assert _members(hass) == ["switch.outlet_1"]


async def test_a_floor_counts_its_areas_live(hass: HomeAssistant) -> None:
    """Test a floor counts its areas, and an area moving to it."""
    floor = fr.async_get(hass).async_create("Upstairs")
    bedroom = ar.async_get(hass).async_create("Bedroom", floor_id=floor.floor_id)
    attic = ar.async_get(hass).async_create("Attic")
    _registered(hass, "light.bed", area_id=bedroom.id)
    _registered(hass, "light.attic", area_id=attic.id)
    hass.states.async_set("light.bed", STATE_ON)
    hass.states.async_set("light.attic", STATE_ON)
    await _set_up(hass, **{CONF_TARGET: {"floor_id": [floor.floor_id]}})

    assert _members(hass) == ["light.bed"]

    ar.async_get(hass).async_update(attic.id, floor_id=floor.floor_id)
    await hass.async_block_till_done()
    assert _members(hass) == ["light.attic", "light.bed"]


async def test_a_label_counts_what_has_it_live(hass: HomeAssistant) -> None:
    """Test a label counts the entities that have it, as they get and lose it."""
    label = lr.async_get(hass).async_create("Flaky")
    _registered(hass, "sensor.porch", labels={label.label_id})
    _registered(hass, "sensor.shed")
    hass.states.async_set("sensor.porch", STATE_UNAVAILABLE)
    hass.states.async_set("sensor.shed", STATE_UNAVAILABLE)
    await _set_up(
        hass,
        **{CONF_TARGET: {"label_id": [label.label_id]}, CONF_RULE: RULE_UNAVAILABLE},
    )
    assert _members(hass) == ["sensor.porch"]

    er.async_get(hass).async_update_entity("sensor.shed", labels={label.label_id})
    await hass.async_block_till_done()
    assert _members(hass) == ["sensor.porch", "sensor.shed"]

    er.async_get(hass).async_update_entity("sensor.porch", labels=set())
    await hass.async_block_till_done()
    assert _members(hass) == ["sensor.shed"]


async def test_a_domain_alone_counts_the_whole_home(hass: HomeAssistant) -> None:
    """Test a domain without a target counts every entity of it, new ones too."""
    hass.states.async_set("light.desk", STATE_ON)
    hass.states.async_set("switch.fan", STATE_ON)
    await _set_up(hass, **{CONF_DOMAINS: ["light"]})
    assert _members(hass) == ["light.desk"]

    hass.states.async_set("light.new", STATE_ON)
    await hass.async_block_till_done()
    assert _members(hass) == ["light.desk", "light.new"]

    hass.states.async_remove("light.desk")
    await hass.async_block_till_done()
    assert _members(hass) == ["light.new"]


async def test_domains_narrow_a_target(hass: HomeAssistant) -> None:
    """Test domains narrow what an area holds."""
    area = ar.async_get(hass).async_create("Living room")
    _registered(hass, "light.desk", area_id=area.id)
    _registered(hass, "switch.fan", area_id=area.id)
    hass.states.async_set("light.desk", STATE_ON)
    hass.states.async_set("switch.fan", STATE_ON)
    await _set_up(
        hass, **{CONF_TARGET: {"area_id": [area.id]}, CONF_DOMAINS: ["light"]}
    )

    assert _members(hass) == ["light.desk"]


async def test_device_classes_narrow_the_selection(hass: HomeAssistant) -> None:
    """Test windows open, by device class, in the whole home."""
    hass.states.async_set(
        "binary_sensor.bedroom", STATE_ON, {ATTR_DEVICE_CLASS: "window"}
    )
    hass.states.async_set("binary_sensor.front", STATE_ON, {ATTR_DEVICE_CLASS: "door"})
    hass.states.async_set("binary_sensor.motion", STATE_ON)
    await _set_up(
        hass,
        **{CONF_DOMAINS: ["binary_sensor"], CONF_DEVICE_CLASSES: ["window"]},
    )
    assert _members(hass) == ["binary_sensor.bedroom"]

    hass.states.async_set(
        "binary_sensor.kitchen", STATE_ON, {ATTR_DEVICE_CLASS: "window"}
    )
    await hass.async_block_till_done()
    assert _members(hass) == ["binary_sensor.bedroom", "binary_sensor.kitchen"]


async def test_hidden_entities_count_only_when_picked_by_hand(
    hass: HomeAssistant,
) -> None:
    """Test hidden entities are left out of an area, but not out of a pick."""
    area = ar.async_get(hass).async_create("Living room")
    _registered(
        hass,
        "light.hidden",
        area_id=area.id,
        hidden_by=er.RegistryEntryHider.USER,
    )
    _registered(hass, "light.desk", area_id=area.id)
    hass.states.async_set("light.hidden", STATE_ON)
    hass.states.async_set("light.desk", STATE_ON)

    await _set_up(
        hass,
        **{CONF_TARGET: {"area_id": [area.id], ATTR_ENTITY_ID: ["light.hidden"]}},
    )
    assert _members(hass) == ["light.desk", "light.hidden"]


async def test_hidden_entities_are_left_out_of_an_area(hass: HomeAssistant) -> None:
    """Test a hidden entity in an area does not count, and hiding one live."""
    area = ar.async_get(hass).async_create("Living room")
    _registered(
        hass, "light.hidden", area_id=area.id, hidden_by=er.RegistryEntryHider.USER
    )
    _registered(hass, "light.desk", area_id=area.id)
    hass.states.async_set("light.hidden", STATE_ON)
    hass.states.async_set("light.desk", STATE_ON)
    await _set_up(hass, **{CONF_TARGET: {"area_id": [area.id]}})
    assert _members(hass) == ["light.desk"]

    er.async_get(hass).async_update_entity(
        "light.desk", hidden_by=er.RegistryEntryHider.USER
    )
    await hass.async_block_till_done()
    assert _members(hass) == []


async def test_hidden_and_diagnostic_entities_are_left_out_of_a_domain(
    hass: HomeAssistant,
) -> None:
    """Test a domain alone leaves out hidden, config and diagnostic entities."""
    _registered(hass, "switch.hidden", hidden_by=er.RegistryEntryHider.USER)
    _registered(hass, "switch.config", entity_category=EntityCategory.CONFIG)
    _registered(hass, "switch.diagnostic", entity_category=EntityCategory.DIAGNOSTIC)
    _registered(hass, "switch.fan")
    for entity_id in (
        "switch.hidden",
        "switch.config",
        "switch.diagnostic",
        "switch.fan",
        "switch.yaml_only",
    ):
        hass.states.async_set(entity_id, STATE_ON)
    await _set_up(hass, **{CONF_DOMAINS: ["switch"]})
    assert _members(hass) == ["switch.fan", "switch.yaml_only"]

    er.async_get(hass).async_update_entity("switch.hidden", hidden_by=None)
    await hass.async_block_till_done()
    assert _members(hass) == ["switch.fan", "switch.hidden", "switch.yaml_only"]


async def test_disabled_entities_never_count(hass: HomeAssistant) -> None:
    """Test a disabled entity, which has no state, does not count."""
    area = ar.async_get(hass).async_create("Living room")
    _registered(hass, "light.desk", area_id=area.id)
    hass.states.async_set("light.desk", STATE_ON)
    await _set_up(hass, **{CONF_TARGET: {"area_id": [area.id]}})
    assert _count(hass) == "1"

    # Disabling removes the state, the way Home Assistant does it.
    er.async_get(hass).async_update_entity(
        "light.desk", disabled_by=er.RegistryEntryDisabler.USER
    )
    hass.states.async_remove("light.desk")
    await hass.async_block_till_done()
    assert _count(hass) == "0"


async def test_a_group_next_to_its_members_is_not_counted_twice(
    hass: HomeAssistant,
) -> None:
    """Test a light group in an area does not count next to its members."""
    area = ar.async_get(hass).async_create("Living room")
    for entity_id in ("light.left", "light.right", "light.both"):
        _registered(hass, entity_id, area_id=area.id)
    hass.states.async_set("light.left", STATE_ON)
    hass.states.async_set("light.right", STATE_ON)
    _group(hass, "light.both", ["light.left", "light.right"])
    await _set_up(hass, **{CONF_TARGET: {"area_id": [area.id]}})

    assert _members(hass) == ["light.left", "light.right"]


async def test_a_group_counts_its_members_in_a_domain(hass: HomeAssistant) -> None:
    """Test a light group found through a domain is not counted itself."""
    hass.states.async_set("light.left", STATE_ON)
    _group(hass, "light.both", ["light.left"])
    await _set_up(hass, **{CONF_DOMAINS: ["light"]})

    assert _members(hass) == ["light.left"]


async def test_a_group_picked_by_hand_counts_its_members(
    hass: HomeAssistant,
) -> None:
    """Test a group picked by hand stands for its members, and follows them."""
    hass.states.async_set("light.left", STATE_ON)
    hass.states.async_set("light.right", STATE_OFF)
    hass.states.async_set("light.extra", STATE_ON)
    hass.states.async_set(
        "group.downstairs", STATE_ON, {ATTR_ENTITY_ID: ["light.left", "light.right"]}
    )
    await _set_up(hass, **{CONF_TARGET: {ATTR_ENTITY_ID: ["group.downstairs"]}})
    assert _members(hass) == ["light.left"]

    hass.states.async_set("light.right", STATE_ON)
    await hass.async_block_till_done()
    assert _members(hass) == ["light.left", "light.right"]

    # A member joins the group.
    hass.states.async_set(
        "group.downstairs",
        STATE_ON,
        {ATTR_ENTITY_ID: ["light.left", "light.right", "light.extra"]},
    )
    await hass.async_block_till_done()
    assert _members(hass) == ["light.extra", "light.left", "light.right"]


async def test_the_helper_never_counts_itself(hass: HomeAssistant) -> None:
    """Test the helper's own entities are left out of a domain count."""
    hass.states.async_set("sensor.outside", "30")
    await _set_up(
        hass, **{CONF_DOMAINS: ["sensor"], CONF_RULE: RULE_ABOVE, CONF_NUMBER: 0}
    )

    assert _members(hass) == ["sensor.outside"]
    assert _count(hass) == "1"


async def test_the_members_are_kept_out_of_the_recorder(hass: HomeAssistant) -> None:
    """Test the list of members is not recorded, on both entities."""
    hass.states.async_set("light.desk", STATE_ON)
    await _set_up(hass, **{CONF_TARGET: {ATTR_ENTITY_ID: ["light.desk"]}})

    for entity_id in (_SENSOR, _ANY):
        state = hass.states.get(entity_id)
        assert state.attributes[ATTR_ENTITIES] == ["light.desk"]
        assert ATTR_ENTITIES in state.state_info["unrecorded_attributes"]


async def test_it_waits_for_home_assistant_to_start(hass: HomeAssistant) -> None:
    """Test it counts nothing while starting, and everything once started."""
    hass.set_state(CoreState.not_running)
    hass.states.async_set("light.desk", STATE_ON)
    await _set_up(hass, **{CONF_DOMAINS: ["light"]})

    assert _count(hass) == STATE_UNKNOWN
    assert hass.states.get(_ANY).state == STATE_UNKNOWN
    assert ATTR_ENTITIES not in hass.states.get(_SENSOR).attributes

    # Entities trickling in while starting do not move the count, or write.
    last_reported = hass.states.get(_SENSOR).last_reported
    hass.states.async_set("light.ceiling", STATE_ON)
    await hass.async_block_till_done()
    assert _count(hass) == STATE_UNKNOWN
    assert hass.states.get(_SENSOR).last_reported == last_reported

    hass.set_state(CoreState.running)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)
    await hass.async_block_till_done()
    assert _count(hass) == "2"
    assert hass.states.get(_ANY).state == STATE_ON


async def test_a_renamed_entity_stays_picked(hass: HomeAssistant) -> None:
    """Test an entity picked by hand is followed to its new entity ID."""
    _registered(hass, "light.desk")
    hass.states.async_set("light.desk", STATE_ON)
    entry = await _set_up(hass, **{CONF_TARGET: {ATTR_ENTITY_ID: ["light.desk"]}})

    er.async_get(hass).async_update_entity("light.desk", new_entity_id="light.study")
    hass.states.async_remove("light.desk")
    hass.states.async_set("light.study", STATE_ON)
    await hass.async_block_till_done()

    assert entry.options[CONF_TARGET][ATTR_ENTITY_ID] == ["light.study"]
    assert _members(hass) == ["light.study"]


async def test_unloading_stops_counting(hass: HomeAssistant) -> None:
    """Test an unloaded helper leaves no listener behind."""
    hass.states.async_set("light.desk", STATE_ON)
    before = hass.bus.async_listeners()
    entry = await _set_up(hass, **{CONF_DOMAINS: ["light"]})

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()

    after = hass.bus.async_listeners()
    for event_type in (
        EVENT_STATE_CHANGED,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
        dr.EVENT_DEVICE_REGISTRY_UPDATED,
        ar.EVENT_AREA_REGISTRY_UPDATED,
    ):
        assert after.get(event_type, 0) == before.get(event_type, 0)


async def test_excluded_entities_never_count(hass: HomeAssistant) -> None:
    """Test an excluded entity is left out of an area, a group and a domain."""
    area = ar.async_get(hass).async_create("Living room")
    _registered(hass, "light.desk", area_id=area.id)
    _registered(hass, "light.ceiling", area_id=area.id)
    hass.states.async_set("light.desk", STATE_ON)
    hass.states.async_set("light.ceiling", STATE_ON)
    hass.states.async_set(
        "group.living", STATE_ON, {ATTR_ENTITY_ID: ["light.desk", "light.ceiling"]}
    )
    await _set_up(
        hass,
        **{
            CONF_TARGET: {
                "area_id": [area.id],
                ATTR_ENTITY_ID: ["group.living"],
                "exclude": {ATTR_ENTITY_ID: ["light.ceiling"]},
            }
        },
    )

    assert _members(hass) == ["light.desk"]


async def test_excluded_entities_never_count_in_a_domain(hass: HomeAssistant) -> None:
    """Test an exclude next to a domain alone leaves the entity out."""
    hass.states.async_set("light.desk", STATE_ON)
    hass.states.async_set("light.ceiling", STATE_ON)
    await _set_up(
        hass,
        **{
            CONF_TARGET: {"exclude": {ATTR_ENTITY_ID: ["light.ceiling"]}},
            CONF_DOMAINS: ["light"],
        },
    )

    assert _members(hass) == ["light.desk"]


async def test_a_renamed_excluded_entity_stays_excluded(hass: HomeAssistant) -> None:
    """Test an excluded entity is followed to its new entity ID."""
    _registered(hass, "light.ceiling")
    entry = await _set_up(
        hass,
        **{
            CONF_TARGET: {"exclude": {ATTR_ENTITY_ID: ["light.ceiling"]}},
            CONF_DOMAINS: ["light"],
        },
    )

    er.async_get(hass).async_update_entity(
        "light.ceiling", new_entity_id="light.overhead"
    )
    hass.states.async_set("light.overhead", STATE_ON)
    await hass.async_block_till_done()

    assert entry.options[CONF_TARGET] == {
        "exclude": {ATTR_ENTITY_ID: ["light.overhead"]}
    }
    assert _members(hass) == []


async def test_a_list_in_entity_id_alone_is_no_group(hass: HomeAssistant) -> None:
    """Test a sensor listing its inputs in entity_id, like min/max, counts itself."""
    hass.states.async_set("sensor.left", "10")
    hass.states.async_set(
        "sensor.highest", "30", {ATTR_ENTITY_ID: ["sensor.left", "sensor.right"]}
    )
    await _set_up(
        hass,
        **{
            CONF_TARGET: {ATTR_ENTITY_ID: ["sensor.highest"]},
            CONF_RULE: RULE_ABOVE,
            CONF_NUMBER: 20,
        },
    )

    assert _members(hass) == ["sensor.highest"]


async def test_a_group_core_knows_counts_its_members(hass: HomeAssistant) -> None:
    """Test a group on core's own list, like ZHA's, counts its members once."""
    get_group_entities(hass)["light.zigbee_group"] = SimpleNamespace(
        group=SimpleNamespace(member_entity_ids=["light.left", "light.right"])
    )
    hass.states.async_set("light.left", STATE_ON)
    hass.states.async_set("light.right", STATE_ON)
    hass.states.async_set(
        "light.zigbee_group",
        STATE_ON,
        {ATTR_GROUP_ENTITIES: ["light.left", "light.right"]},
    )
    await _set_up(hass, **{CONF_DOMAINS: ["light"]})
    assert _members(hass) == ["light.left", "light.right"]

    get_group_entities(hass).pop("light.zigbee_group")


async def test_a_hue_group_counts_its_members(hass: HomeAssistant) -> None:
    """Test a Hue group, members in a set, stands for its members."""
    hass.states.async_set("light.left", STATE_ON)
    hass.states.async_set("light.right", STATE_OFF)
    hass.states.async_set(
        "light.hue_room",
        STATE_ON,
        {"is_hue_group": True, ATTR_ENTITY_ID: {"light.left", "light.right"}},
    )
    await _set_up(hass, **{CONF_TARGET: {ATTR_ENTITY_ID: ["light.hue_room"]}})

    assert _members(hass) == ["light.left"]


async def test_an_excluded_group_leaves_its_members_out(hass: HomeAssistant) -> None:
    """Test excluding a group leaves its members out, and follows them."""
    hass.states.async_set("light.left", STATE_ON)
    hass.states.async_set("light.right", STATE_ON)
    hass.states.async_set("light.desk", STATE_ON)
    _group(hass, "group.omit", ["light.left"])
    await _set_up(
        hass,
        **{
            CONF_TARGET: {"exclude": {ATTR_ENTITY_ID: ["group.omit"]}},
            CONF_DOMAINS: ["light"],
        },
    )
    assert _members(hass) == ["light.desk", "light.right"]

    # A member joins the excluded group.
    _group(hass, "group.omit", ["light.left", "light.right"])
    await hass.async_block_till_done()
    assert _members(hass) == ["light.desk"]


async def test_everything_counts_with_all(hass: HomeAssistant) -> None:
    """Test `entity_id: all` is the whole home, with the domain filter kept."""
    hass.states.async_set("light.desk", STATE_ON)
    hass.states.async_set("switch.fan", STATE_ON)
    await _set_up(
        hass, **{CONF_TARGET: {ATTR_ENTITY_ID: ["all"]}, CONF_DOMAINS: ["light"]}
    )
    assert _members(hass) == ["light.desk"]

    hass.states.async_set("light.porch", STATE_ON)
    await hass.async_block_till_done()
    assert _members(hass) == ["light.desk", "light.porch"]


async def test_everything_counts_with_all_and_no_domain(hass: HomeAssistant) -> None:
    """Test `entity_id: all` with no domain counts every entity."""
    hass.states.async_set("light.desk", STATE_ON)
    hass.states.async_set("switch.fan", STATE_ON)
    await _set_up(hass, **{CONF_TARGET: {ATTR_ENTITY_ID: ["all"]}})
    assert _members(hass) == ["light.desk", "switch.fan"]


async def test_a_count_never_counts_another_count(hass: HomeAssistant) -> None:
    """Test two counts of sensors leave each other out, so they cannot loop."""
    hass.states.async_set("sensor.outside", "0")
    options = {CONF_DOMAINS: ["sensor"], CONF_RULE: RULE_BELOW, CONF_NUMBER: 1}
    await _set_up(hass, **options)
    second = MockConfigEntry(
        domain=DOMAIN,
        title="Other",
        options={CONF_NAME: "Other", CONF_STATES: [], **options},
    )
    second.add_to_hass(hass)
    assert await hass.config_entries.async_setup(second.entry_id)
    await hass.async_block_till_done()

    hass.states.async_set("sensor.outside", "2")
    await hass.async_block_till_done()

    assert _count(hass) == "0"
    assert hass.states.get("sensor.other").state == "0"


async def _light_group(hass: HomeAssistant, members: list[str]) -> MockConfigEntry:
    """Set up a real light group with the group helper, as light.both."""
    entry = MockConfigEntry(
        domain="group",
        title="Both",
        options={
            "group_type": "light",
            "name": "Both",
            "entities": members,
            "hide_members": False,
            "all": False,
        },
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert hass.states.get("light.both") is not None
    return entry


async def test_an_unavailable_group_is_still_a_group(hass: HomeAssistant) -> None:
    """Test a group that is unavailable from the start is not counted itself."""
    hass.states.async_set("light.left", STATE_UNAVAILABLE)
    hass.states.async_set("light.right", STATE_UNAVAILABLE)
    await _light_group(hass, ["light.left", "light.right"])
    assert hass.states.get("light.both").state == STATE_UNAVAILABLE

    await _set_up(hass, **{CONF_DOMAINS: ["light"], CONF_RULE: RULE_UNAVAILABLE})

    assert _members(hass) == ["light.left", "light.right"]


async def test_an_unavailable_group_picked_by_hand_keeps_its_members(
    hass: HomeAssistant,
) -> None:
    """Test a group picked by hand stands for its members when unavailable."""
    hass.states.async_set("light.left", STATE_ON)
    hass.states.async_set("light.right", STATE_ON)
    await _light_group(hass, ["light.left", "light.right"])
    await _set_up(
        hass,
        **{
            CONF_TARGET: {ATTR_ENTITY_ID: ["light.both"]},
            CONF_RULE: RULE_UNAVAILABLE,
        },
    )
    assert _members(hass) == []

    hass.states.async_set("light.left", STATE_UNAVAILABLE)
    hass.states.async_set("light.right", STATE_UNAVAILABLE)
    await hass.async_block_till_done()
    assert hass.states.get("light.both").state == STATE_UNAVAILABLE

    assert _members(hass) == ["light.left", "light.right"]


async def test_a_group_found_through_a_label_counts_its_members(
    hass: HomeAssistant,
) -> None:
    """Test a group with a label stands for its members, and follows them."""
    label = lr.async_get(hass).async_create("Downstairs")
    _registered(hass, "light.both", labels={label.label_id})
    hass.states.async_set("light.left", STATE_ON)
    hass.states.async_set("light.right", STATE_OFF)
    _group(hass, "light.both", ["light.left", "light.right"])
    await _set_up(hass, **{CONF_TARGET: {"label_id": [label.label_id]}})
    assert _members(hass) == ["light.left"]

    hass.states.async_set("light.right", STATE_ON)
    await hass.async_block_till_done()
    assert _members(hass) == ["light.left", "light.right"]


async def test_hidden_members_of_a_group_count_in_a_domain(
    hass: HomeAssistant,
) -> None:
    """Test a group helper that hides its members still counts them."""
    for entity_id in ("light.left", "light.right"):
        _registered(hass, entity_id, hidden_by=er.RegistryEntryHider.INTEGRATION)
    hass.states.async_set("light.left", STATE_ON)
    hass.states.async_set("light.right", STATE_ON)
    _group(hass, "light.both", ["light.left", "light.right"])
    await _set_up(hass, **{CONF_DOMAINS: ["light"]})

    assert _members(hass) == ["light.left", "light.right"]


async def test_a_reloaded_group_still_counts_its_members(hass: HomeAssistant) -> None:
    """Test a group picked by hand is followed again after it reloads."""
    hass.states.async_set("light.left", STATE_ON)
    hass.states.async_set("light.right", STATE_OFF)
    group = await _light_group(hass, ["light.left", "light.right"])
    await _set_up(hass, **{CONF_TARGET: {ATTR_ENTITY_ID: ["light.both"]}})
    assert _members(hass) == ["light.left"]

    assert await hass.config_entries.async_reload(group.entry_id)
    await hass.async_block_till_done()
    assert _members(hass) == ["light.left"]

    hass.states.async_set("light.right", STATE_ON)
    await hass.async_block_till_done()
    assert _members(hass) == ["light.left", "light.right"]


async def test_a_hue_group_that_recovers_counts_its_members(
    hass: HomeAssistant,
) -> None:
    """Test a Hue group unavailable at the start is a group once it is back."""
    hass.states.async_set("light.left", STATE_ON)
    hass.states.async_set("light.right", STATE_OFF)
    hass.states.async_set("light.hue_room", STATE_UNAVAILABLE)
    await _set_up(hass, **{CONF_TARGET: {ATTR_ENTITY_ID: ["light.hue_room"]}})
    assert _members(hass) == []

    hass.states.async_set(
        "light.hue_room",
        STATE_ON,
        {"is_hue_group": True, ATTR_ENTITY_ID: ["light.left", "light.right"]},
    )
    await hass.async_block_till_done()
    assert _members(hass) == ["light.left"]

    hass.states.async_set("light.right", STATE_ON)
    await hass.async_block_till_done()
    assert _members(hass) == ["light.left", "light.right"]


async def test_an_excluded_group_that_comes_back_stays_excluded(
    hass: HomeAssistant,
) -> None:
    """Test an excluded group helper removed and added again leaves its members out."""
    hass.states.async_set("light.left", STATE_ON)
    hass.states.async_set("light.desk", STATE_ON)
    _group(hass, "light.omit", ["light.left"])
    await _set_up(
        hass,
        **{
            CONF_TARGET: {"exclude": {ATTR_ENTITY_ID: ["light.omit"]}},
            CONF_DOMAINS: ["light"],
        },
    )
    assert _members(hass) == ["light.desk"]

    # Removed, the way an unloading entity goes: its source goes with it.
    entity_sources(hass).pop("light.omit")
    hass.states.async_remove("light.omit")
    await hass.async_block_till_done()
    _group(hass, "light.omit", ["light.left", "light.desk"])
    await hass.async_block_till_done()

    assert _members(hass) == []


async def test_a_group_edited_while_unavailable_follows_the_edit(
    hass: HomeAssistant,
) -> None:
    """Test a group helper edited while unavailable counts its new members."""
    hass.states.async_set("light.left", STATE_ON)
    hass.states.async_set("light.right", STATE_ON)
    hass.states.async_set("light.extra", STATE_UNAVAILABLE)
    group = await _light_group(hass, ["light.left", "light.right"])
    await _set_up(
        hass,
        **{
            CONF_TARGET: {ATTR_ENTITY_ID: ["light.both"]},
            CONF_RULE: RULE_UNAVAILABLE,
        },
    )
    hass.states.async_set("light.left", STATE_UNAVAILABLE)
    hass.states.async_set("light.right", STATE_UNAVAILABLE)
    await hass.async_block_till_done()
    assert hass.states.get("light.both").state == STATE_UNAVAILABLE
    assert _members(hass) == ["light.left", "light.right"]

    # One member out, one in, while the group stays unavailable. The group
    # helper's options flow saves, then reloads.
    hass.config_entries.async_update_entry(
        group, options={**group.options, "entities": ["light.left", "light.extra"]}
    )
    assert await hass.config_entries.async_reload(group.entry_id)
    await hass.async_block_till_done()
    assert hass.states.get("light.both").state == STATE_UNAVAILABLE

    assert _members(hass) == ["light.extra", "light.left"]
