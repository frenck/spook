"""Tests for the empty areas repair."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import timedelta
import gc
from typing import TYPE_CHECKING, Any
from unittest.mock import patch
from weakref import ref

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.setup import async_setup_component

from custom_components.spook import reference_extraction, registry_usage
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.homeassistant.repairs.empty_areas import (
    SpookRepair,
)
from custom_components.spook.ectoplasms.homeassistant.repairs.empty_floors import (
    SpookRepair as EmptyFloorsRepair,
)
from custom_components.spook.ectoplasms.homeassistant.repairs.unused_labels import (
    SpookRepair as UnusedLabelsRepair,
)
from custom_components.spook.repairs import EmptyAreaFixFlow, async_create_fix_flow
from tests.repair_helpers import wire_fix_flow

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import (
        area_registry as ar,
        device_registry as dr,
        entity_registry as er,
        floor_registry as fr,
        issue_registry as ir,
        label_registry as lr,
    )
    import pytest

# Comfortably past the creation grace period.
_AGED = timedelta(days=2)


def _issue_id(area_id: str) -> str:
    """Return the registry issue id for an area."""
    return f"empty_areas_{area_id}"


async def test_empty_area_is_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an aged area with nothing in it and no references is reported."""
    area = area_registry.async_create("Ghost Room")
    freezer.tick(_AGED)

    await SpookRepair(hass).async_inspect()

    issue = issue_registry.async_get_issue(DOMAIN, _issue_id(area.id))
    assert issue
    assert issue.is_fixable
    assert issue.translation_placeholders == {"area": "Ghost Room"}
    assert issue.data == {"empty_area_id": area.id, "area": "Ghost Room"}


async def test_recently_created_area_is_not_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a just-created area is left alone during its grace period."""
    area = area_registry.async_create("Brand New")

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None


async def test_area_with_entity_is_not_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an area that holds an entity is left alone."""
    area = area_registry.async_create("Living Room")
    entry = entity_registry.async_get_or_create("light", "hue", "ceiling")
    entity_registry.async_update_entity(entry.entity_id, area_id=area.id)
    freezer.tick(_AGED)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None


async def test_area_with_device_is_not_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an area that holds a device is left alone."""
    area = area_registry.async_create("Kitchen")
    entry = MockConfigEntry(domain="derivative")
    entry.add_to_hass(hass)
    device = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("hue", "bridge")},
    )
    device_registry.async_update_device(device.id, area_id=area.id)
    freezer.tick(_AGED)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None


async def test_area_referenced_by_automation_is_not_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    monkeypatch: pytest.MonkeyPatch,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an empty area targeted by an automation is left alone."""
    area = area_registry.async_create("Hallway")
    freezer.tick(_AGED)
    monkeypatch.setattr(
        registry_usage,
        "async_referencing",
        lambda _hass, domain, _kind, area_id: (
            ["automation.lights"]
            if (domain, area_id) == ("automation", area.id)
            else []
        ),
    )

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None


def _map_to_vacuum(
    area_registry: ar.AreaRegistry,
    entity_registry: er.EntityRegistry,
    area_name: str,
) -> str:
    """Map the rooms of a vacuum to a new area, as its settings do."""
    area = area_registry.async_create(area_name)
    vacuum = entity_registry.async_get_or_create("vacuum", "roborock", "robot")
    entity_registry.async_update_entity_options(
        vacuum.entity_id, "vacuum", {"area_mapping": {area.id: ["16"]}}
    )
    return area.id


async def test_area_a_vacuum_cleans_is_not_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an area mapped to rooms of a vacuum is left alone.

    Nothing lives in it, but cleaning it by name needs it to be there.
    """
    area_id = _map_to_vacuum(area_registry, entity_registry, "Bedroom")
    freezer.tick(_AGED)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area_id)) is None


async def test_a_vacuum_cleaning_elsewhere_does_not_count(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a vacuum only keeps the areas it is mapped to."""
    _map_to_vacuum(area_registry, entity_registry, "Attic")
    area = area_registry.async_create("Ghost Room")
    freezer.tick(_AGED)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id))


def _flow_for(hass: HomeAssistant, area_id: str, area_name: str) -> EmptyAreaFixFlow:
    """Build an empty-area fix flow as the framework would wire it up."""
    flow = wire_fix_flow(hass, EmptyAreaFixFlow(), _issue_id(area_id))
    flow.data = {"empty_area_id": area_id, "area": area_name}
    return flow


async def test_fix_flow_remove_option_removes_area(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
) -> None:
    """Test the remove menu option deletes the area."""
    area = area_registry.async_create("Ghost Room")

    flow = await async_create_fix_flow(
        hass,
        _issue_id(area.id),
        {"empty_area_id": area.id, "area": "Ghost Room"},
    )
    assert isinstance(flow, EmptyAreaFixFlow)
    flow.hass = hass
    flow.data = {"empty_area_id": area.id, "area": "Ghost Room"}

    # The menu is shown first, area still present.
    menu = await flow.async_step_init()
    assert menu["type"] == FlowResultType.MENU
    assert menu["menu_options"] == ["remove", "manage", "ignore"]
    assert area_registry.async_get_area(area.id) is not None

    # Choosing remove deletes the area.
    result = await flow.async_step_remove()
    assert result["type"] == FlowResultType.CREATE_ENTRY
    assert area_registry.async_get_area(area.id) is None


async def test_fix_flow_manage_option_keeps_area(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
) -> None:
    """Test the fix-it-myself option aborts and leaves the area in place."""
    area = area_registry.async_create("Ghost Room")

    flow = _flow_for(hass, area.id, "Ghost Room")
    result = await flow.async_step_manage()

    assert result["type"] == FlowResultType.ABORT
    assert result["reason"] == "manage"
    assert area_registry.async_get_area(area.id) is not None


async def test_fix_flow_ignore_option_dismisses_issue(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the keep menu option ignores the issue and keeps the area."""
    area = area_registry.async_create("Hallway")
    freezer.tick(_AGED)
    await SpookRepair(hass).async_inspect()
    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id))

    flow = _flow_for(hass, area.id, "Hallway")
    result = await flow.async_step_ignore()

    assert result["type"] == FlowResultType.ABORT
    # Area stays, issue stays but is now ignored.
    assert area_registry.async_get_area(area.id) is not None
    issue = issue_registry.async_get_issue(DOMAIN, _issue_id(area.id))
    assert issue is not None
    assert issue.dismissed_version is not None


async def test_fix_flow_remove_survives_already_removed_area(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
) -> None:
    """Test removing an area that is already gone does not blow up."""
    flow = _flow_for(hass, "gone", "Gone")

    result = await flow.async_step_remove()
    assert result["type"] == FlowResultType.CREATE_ENTRY
    assert area_registry.async_get_area("gone") is None


async def test_an_area_only_named_in_a_repeat_is_not_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """The shape from the report: areas that exist so a script can list them.

    A `repeat` `for_each` list is not a target of anything. Home Assistant's
    `referenced_areas` reports the template rather than the list it walks, and
    Spook's own target extraction skips templates, so neither sees the area at
    all. It is plainly in use, and this repair offers to delete it.
    """
    area = area_registry.async_create("Vacuum Only")
    freezer.tick(_AGED)

    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "clean_upstairs": {
                    "sequence": [
                        {
                            "repeat": {
                                "for_each": [area.id],
                                "sequence": [
                                    {
                                        "action": "vacuum.clean_area",
                                        "target": {"area_id": "{{ repeat.item }}"},
                                    }
                                ],
                            }
                        }
                    ]
                }
            }
        },
    )
    await hass.async_block_till_done()

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None


async def test_an_area_nobody_mentions_at_all_is_still_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """So the check above cannot pass by never reporting anything again."""
    area_registry.async_create("Mentioned")
    forgotten = area_registry.async_create("Forgotten")
    freezer.tick(_AGED)

    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "clean": {
                    "sequence": [
                        {
                            "repeat": {
                                "for_each": ["mentioned"],
                                "sequence": [{"action": "vacuum.start", "target": {}}],
                            }
                        }
                    ]
                }
            }
        },
    )
    await hass.async_block_till_done()

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(forgotten.id))


async def test_an_automation_naming_it_counts_the_same_as_a_script(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """The collector reads both, and only one of them was being tested.

    Automations and scripts hold their configuration in different components,
    so a wrong domain name or a missing `raw_config` on one of them would go
    unnoticed while every other test here stayed green.
    """
    area = area_registry.async_create("Vacuum Only")
    freezer.tick(_AGED)

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "alias": "Clean upstairs",
                    "trigger": [],
                    "action": [
                        {
                            "repeat": {
                                "for_each": [area.id],
                                "sequence": [{"action": "vacuum.start", "target": {}}],
                            }
                        }
                    ],
                }
            ]
        },
    )
    await hass.async_block_till_done()

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None


async def test_an_area_named_only_inside_a_template_is_not_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """A template is one string, and the ID is buried inside it.

    `for_each: "{{ ['study'] }}"` names the area as plainly as a list would,
    but an exact match against the whole template never finds it.
    """
    area = area_registry.async_create("Study")
    freezer.tick(_AGED)

    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "clean": {
                    "sequence": [
                        {
                            "repeat": {
                                "for_each": "{{ ['" + area.id + "'] }}",
                                "sequence": [{"action": "vacuum.start", "target": {}}],
                            }
                        }
                    ]
                }
            }
        },
    )
    await hass.async_block_till_done()

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None


async def test_quotes_in_ordinary_text_are_not_a_mention(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Only templates get taken apart, and this is what that costs otherwise.

    Prising literals out of every string would let a quoted word in an alias
    keep an area alive. Being over-careful is the right way to be wrong here,
    but not so careless that prose counts as a reference.
    """
    area = area_registry.async_create("Study")
    freezer.tick(_AGED)

    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "notes": {
                    "alias": f"Somebody once mentioned '{area.id}' in passing",
                    "sequence": [{"action": "vacuum.start", "target": {}}],
                }
            }
        },
    )
    await hass.async_block_till_done()

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id))


async def test_an_area_that_filled_up_since_is_left_alone(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test the button does not delete an area something moved into.

    An issue can sit there for days. Deleting the area unassigns everything
    in it, so whatever was put there since would quietly lose its area.
    """
    area = area_registry.async_create("Hallway")
    flow = _flow_for(hass, area.id, "Hallway")

    entity = entity_registry.async_get_or_create("light", "test", "hall")
    entity_registry.async_update_entity(entity.entity_id, area_id=area.id)

    result = await flow.async_step_remove()

    assert result["type"] == FlowResultType.ABORT
    assert result["reason"] == "changed"
    assert area_registry.async_get_area(area.id) is not None
    assert entity_registry.async_get(entity.entity_id).area_id == area.id


_SCRIPT_NAMING_THE_STUDY = {
    "script": {
        "clean": {
            "sequence": [
                {
                    "repeat": {
                        "for_each": ["study"],
                        "sequence": [{"action": "vacuum.start", "target": {}}],
                    }
                }
            ]
        }
    }
}


def _watching_the_walk() -> Any:
    """Return a patch counting the walks through every configuration."""
    # pylint: disable-next=protected-access
    walk = reference_extraction._every_string_in_automations_and_scripts  # noqa: SLF001
    return patch.object(
        reference_extraction, "_every_string_in_automations_and_scripts", wraps=walk
    )


async def test_no_walk_through_the_configuration_when_every_area_is_in_use(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    entity_registry: er.EntityRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test every automation and script is only read for an area in question.

    An area holding an entity is in use, whatever any configuration says.
    Reading every automation and script anyway takes time on a large one.
    """
    area = area_registry.async_create("Living Room")
    entry = entity_registry.async_get_or_create("light", "hue", "ceiling")
    entity_registry.async_update_entity(entry.entity_id, area_id=area.id)
    freezer.tick(_AGED)
    assert await async_setup_component(hass, "script", _SCRIPT_NAMING_THE_STUDY)
    await hass.async_block_till_done()

    with _watching_the_walk() as walk:
        await SpookRepair(hass).async_inspect()

    walk.assert_not_called()


async def test_one_walk_through_the_configuration_for_every_area_in_question(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the configuration is read once a round, however many areas ask."""
    study = area_registry.async_create("Study")
    forgotten = area_registry.async_create("Forgotten")
    freezer.tick(_AGED)
    assert await async_setup_component(hass, "script", _SCRIPT_NAMING_THE_STUDY)
    await hass.async_block_till_done()

    with _watching_the_walk() as walk:
        await SpookRepair(hass).async_inspect()

    walk.assert_called_once()
    assert issue_registry.async_get_issue(DOMAIN, _issue_id(study.id)) is None
    assert issue_registry.async_get_issue(DOMAIN, _issue_id(forgotten.id))


async def test_one_walk_through_the_configuration_for_all_three_repairs(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    floor_registry: fr.FloorRegistry,
    label_registry: lr.LabelRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the empty areas, floors and unused labels share one walk.

    All three look after the same reload, and each walked every automation
    and script by itself, for the same strings.
    """
    area_registry.async_create("Forgotten")
    floor_registry.async_create("Attic")
    label_registry.async_create("Old")
    freezer.tick(_AGED)
    assert await async_setup_component(hass, "script", _SCRIPT_NAMING_THE_STUDY)
    await hass.async_block_till_done()

    # pylint: disable-next=protected-access
    shared = reference_extraction._async_shared_strings_in_automations_and_scripts  # noqa: SLF001
    with (
        _watching_the_walk() as walk,
        patch.object(
            reference_extraction,
            "_async_shared_strings_in_automations_and_scripts",
            wraps=shared,
        ) as asked,
    ):
        await SpookRepair(hass).async_inspect()
        await EmptyFloorsRepair(hass).async_inspect()
        await UnusedLabelsRepair(hass).async_inspect()

    # The premise: each of them asked, as nothing else holds any of these.
    assert asked.call_count == 3  # noqa: PLR2004
    walk.assert_called_once()


def _automation_cleaning(rooms: list[str]) -> dict[str, Any]:
    """Return an automation as read from YAML, cleaning these rooms."""
    return {
        "automation": {
            "id": "clean",
            "alias": "Clean",
            "triggers": [{"trigger": "event", "event_type": "gone"}],
            "actions": [
                {
                    "repeat": {
                        "for_each": rooms,
                        "sequence": [{"action": "vacuum.start", "target": {}}],
                    }
                }
            ],
        }
    }


async def _async_reload_automations(
    hass: HomeAssistant, config: dict[str, Any]
) -> None:
    """Reload the automations, as read from YAML."""
    with patch(
        "homeassistant.config.load_yaml_config_file",
        autospec=True,
        return_value=config,
    ):
        await hass.services.async_call("automation", "reload", blocking=True)
    await hass.async_block_till_done()


async def test_an_area_an_automation_was_edited_to_name_is_kept_straight_away(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the button reads the automation as it is now, not as it was.

    The strings are shared between the repairs and the fix flows. Shared from
    before the edit, they would say the area is named nowhere, and the button
    would delete an area the automation now cleans.
    """
    area = area_registry.async_create("Study")
    freezer.tick(_AGED)
    assert await async_setup_component(hass, "automation", _automation_cleaning([]))
    await hass.async_block_till_done()

    await SpookRepair(hass).async_inspect()

    # The premise: before the edit, the area is named nowhere.
    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id))

    await _async_reload_automations(hass, _automation_cleaning([area.id]))
    result = await _flow_for(hass, area.id, "Study").async_step_remove()

    assert result["type"] == FlowResultType.ABORT
    assert result["reason"] == "changed"
    assert area_registry.async_get_area(area.id) is not None


async def test_an_area_named_in_a_new_configuration_of_the_same_automation_is_kept(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the configuration an automation has now is what counts.

    Home Assistant makes a new automation when it reloads a changed one. Were
    it ever to hand the same one a new configuration instead, the strings of
    the old one must not pass for those of the new.
    """
    area = area_registry.async_create("Study")
    freezer.tick(_AGED)
    assert await async_setup_component(hass, "automation", _automation_cleaning([]))
    await hass.async_block_till_done()

    await SpookRepair(hass).async_inspect()

    entity = hass.data[DATA_INSTANCES]["automation"].get_entity("automation.clean")
    entity.raw_config = _automation_cleaning([area.id])["automation"]
    result = await _flow_for(hass, area.id, "Study").async_step_remove()

    assert result["type"] == FlowResultType.ABORT
    assert result["reason"] == "changed"


async def test_an_area_only_a_removed_automation_named_is_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the strings of an automation that went are not shared on."""
    area = area_registry.async_create("Study")
    freezer.tick(_AGED)
    assert await async_setup_component(
        hass, "automation", _automation_cleaning([area.id])
    )
    await hass.async_block_till_done()

    await SpookRepair(hass).async_inspect()

    # The premise: while the automation cleans it, the area is left alone.
    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None

    await _async_reload_automations(hass, {"automation": []})
    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id))


def _strings_of_the_house(hass: HomeAssistant) -> Any:
    """Return the strings of the house the repairs share, if any."""
    # pylint: disable-next=protected-access
    return hass.data.get(reference_extraction._STRINGS_OF_THE_HOUSE)  # noqa: SLF001


async def test_the_shared_strings_keep_no_more_with_every_reload(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the strings shared between the repairs hold on to no old automation.

    A reload that changes an automation makes a new one. The old one, and
    its configuration, must go with it, however many reloads there are.
    """
    area_registry.async_create("Forgotten")
    freezer.tick(_AGED)
    assert await async_setup_component(hass, "automation", _automation_cleaning([]))
    await hass.async_block_till_done()
    first = ref(hass.data[DATA_INSTANCES]["automation"].get_entity("automation.clean"))

    await SpookRepair(hass).async_inspect()

    # The premise: the strings are shared, read from that automation.
    assert _strings_of_the_house(hass) is not None

    for rooms in (["study"], ["study", "loft"], ["loft"]):
        await _async_reload_automations(hass, _automation_cleaning(rooms))
        await SpookRepair(hass).async_inspect()
    gc.collect()

    assert first() is None
    shared = _strings_of_the_house(hass)
    assert "loft" in shared.found
    assert "study" not in shared.found
    # pylint: disable-next=protected-access
    assert len(shared._read) == 1  # noqa: SLF001


async def test_the_shared_strings_are_let_go_after_a_while(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the strings are not kept once the repairs that ask are done.

    They ask a few seconds apart, and then not for a long time. Kept all that
    time, the strings of every automation and script only take up memory.
    """
    area_registry.async_create("Forgotten")
    freezer.tick(_AGED)
    assert await async_setup_component(hass, "script", _SCRIPT_NAMING_THE_STUDY)
    await hass.async_block_till_done()

    await SpookRepair(hass).async_inspect()

    # The premise: the strings are shared, for whoever asks next.
    assert _strings_of_the_house(hass) is not None

    freezer.tick(timedelta(minutes=2))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert _strings_of_the_house(hass) is None
