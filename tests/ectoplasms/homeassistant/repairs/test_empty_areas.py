"""Tests for the empty areas repair."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import timedelta
import gc
from typing import TYPE_CHECKING, Any
from unittest.mock import patch
from weakref import ref

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.components.lovelace.const import ConfigNotFound
from homeassistant.const import EVENT_LOVELACE_UPDATED
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.setup import async_setup_component

from custom_components.spook.references import extraction as reference_extraction
from custom_components.spook.references import registry_usage
from custom_components.spook.usage import finding as usage_finding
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
from custom_components.spook.ectoplasms.lovelace.dashboards import (
    async_setup_forgetting_changed_dashboards,
)
from custom_components.spook.repairs import EmptyAreaFixFlow, async_create_fix_flow
import pytest
from tests.ectoplasms.homeassistant.repairs.tidiness_helpers import (
    add_template_helper,
    areas_strategy,
    async_set_up_yaml_template,
    entities_section,
    on_a_view,
    rendered,
    set_dashboard,
    set_unreadable_dashboard,
    shown_where,
    tapped_to,
    template_helper_sensor,
    template_helper_switch,
    yaml_template_sensor,
    yaml_template_switch,
)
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


async def test_area_a_count_helper_selects_is_not_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an empty area a count helper counts, or leaves out, is left alone."""
    counted = area_registry.async_create("Attic")
    left_out = area_registry.async_create("Shed")
    MockConfigEntry(
        domain="spook_count",
        options={
            "target": {"area_id": [counted.id], "exclude": {"area_id": left_out.id}}
        },
    ).add_to_hass(hass)
    freezer.tick(_AGED)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(counted.id)) is None
    assert issue_registry.async_get_issue(DOMAIN, _issue_id(left_out.id)) is None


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


@pytest.mark.parametrize(
    "options",
    [
        pytest.param(
            template_helper_sensor("{{ area_entities('attic') | count }}"),
            id="template",
        ),
        pytest.param(template_helper_switch({"area_id": "attic"}), id="action"),
        pytest.param(
            template_helper_switch({"area_id": "{{ 'attic' }}"}),
            id="quoted in a template",
        ),
        pytest.param(
            template_helper_switch({"area_id": "{{ room }}"}, {"room": "attic"}),
            id="through a variable",
        ),
    ],
)
async def test_an_area_a_template_helper_uses_is_not_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
    options: dict[str, Any],
) -> None:
    """Test an area a template helper made in the UI uses is left alone.

    Its templates and its actions are in its options, not in an automation.
    """
    area = area_registry.async_create("Attic")
    freezer.tick(_AGED)
    add_template_helper(hass, options)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None


@pytest.mark.parametrize(
    "section",
    [
        pytest.param(
            yaml_template_sensor("{{ area_entities('attic') | count }}"),
            id="template",
        ),
        pytest.param(yaml_template_switch({"area_id": "attic"}), id="action"),
        pytest.param(
            yaml_template_switch({"area_id": "{{ 'attic' }}"}),
            id="quoted in a template",
        ),
        pytest.param(
            yaml_template_switch({"area_id": "{{ room }}"}, {"room": "attic"}),
            id="through a variable",
        ),
    ],
)
async def test_an_area_a_yaml_template_entity_uses_is_not_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
    section: dict[str, Any],
) -> None:
    """Test an area a template entity from the `template:` section uses is left alone."""
    area = area_registry.async_create("Attic")
    freezer.tick(_AGED)
    await async_set_up_yaml_template(hass, section)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None


@pytest.mark.parametrize(
    "dashboard",
    [
        pytest.param(on_a_view({"type": "area", "area": "attic"}), id="area card"),
        pytest.param(on_a_view(tapped_to({"area_id": "attic"})), id="tap action"),
        pytest.param(entities_section({"area_id": "attic"}), id="entities section"),
        pytest.param(on_a_view(shown_where({"area_id": "attic"})), id="location"),
        pytest.param(
            areas_strategy(areas_display={"hidden": ["attic"]}), id="areas strategy"
        ),
        pytest.param(
            on_a_view({"type": "markdown", "content": "{{ area_entities('attic') }}"}),
            id="markdown by ID",
        ),
        pytest.param(
            on_a_view({"type": "markdown", "content": "{{ area_name('Attic') }}"}),
            id="markdown by name",
        ),
        pytest.param(
            on_a_view({"type": "markdown", "content": "{{ floor_name('Attic') }}"}),
            id="markdown through a floor lookup",
        ),
    ],
)
async def test_an_area_a_dashboard_uses_is_not_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
    dashboard: dict[str, Any],
) -> None:
    """Test an area a dashboard shows, targets or lists is left alone.

    Removing it leaves a card with nothing to show, or a button acting on
    nothing.
    """
    area = area_registry.async_create("Attic")
    freezer.tick(_AGED)
    set_dashboard(hass, dashboard)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None


async def test_an_area_a_root_card_template_uses_is_not_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an area only a card template at the dashboard root names is left alone.

    The view uses decluttering-card's template by its name only. The area is
    in the template, kept at the root, and the frontend draws it on the view.
    """
    area = area_registry.async_create("Attic")
    freezer.tick(_AGED)
    dashboard = on_a_view({"type": "custom:decluttering-card", "template": "attic"})
    dashboard["decluttering_templates"] = {
        "attic": {"card": tapped_to({"area_id": area.id})}
    }
    set_dashboard(hass, dashboard)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None


async def test_a_root_card_template_placeholder_uses_no_area(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a placeholder in a card template at the root is no area in use.

    Decluttering-card fills `[[area]]` in where a view uses the template, so
    it names no area ahead of time. Not even one called `[[area]]`.
    """
    area = area_registry.async_create("[[area]]")
    freezer.tick(_AGED)
    dashboard = on_a_view({"type": "custom:decluttering-card", "template": "room"})
    dashboard["decluttering_templates"] = {
        "room": {
            "card": {
                "type": "vertical-stack",
                "cards": [
                    {"type": "area", "area": "[[area]]"},
                    tapped_to({"area_id": "[[area]]"}),
                    {
                        "type": "markdown",
                        "content": "{{ area_entities('[[area]]') }}",
                    },
                ],
            }
        }
    }
    set_dashboard(hass, dashboard)

    named = await usage_finding.async_registry_names_everywhere(hass, "area")
    await SpookRepair(hass).async_inspect()

    assert named.as_written == frozenset()
    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id))


def _decluttering_room(card: dict[str, Any]) -> dict[str, Any]:
    """Return a dashboard with this card on its view, and the room template.

    The template is an area card for whichever area `[[room]]` is filled in
    with, the hallway when no one says.
    """
    dashboard = on_a_view(card)
    dashboard["decluttering_templates"] = {
        "room": {
            "default": [{"room": "hallway"}],
            "card": {"type": "area", "area": "[[room]]"},
        }
    }
    return dashboard


@pytest.mark.parametrize(
    "card",
    [
        pytest.param(
            {
                "type": "custom:decluttering-card",
                "template": "room",
                "variables": [{"room": "attic"}],
            },
            id="variable",
        ),
        pytest.param(
            {
                "type": "custom:decluttering-card",
                "template": "room",
                "variables": {"room": "attic"},
            },
            id="variables as one mapping",
        ),
        pytest.param(
            {
                "type": "vertical-stack",
                "cards": [
                    {
                        "type": "custom:decluttering-card",
                        "template": "room",
                        "variables": [{"room": "attic"}],
                    }
                ],
            },
            id="in a vertical stack",
        ),
    ],
)
async def test_an_area_a_decluttering_card_fills_in_is_not_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
    card: dict[str, Any],
) -> None:
    """Test an area a decluttering card fills its template in with is left alone.

    The template holds `[[room]]`, the card on the view holds `room: attic`.
    Drawn together, that is an area card for the attic.
    """
    area = area_registry.async_create("Attic")
    freezer.tick(_AGED)
    set_dashboard(hass, _decluttering_room(card))

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None


async def test_an_area_a_decluttering_template_defaults_to_is_not_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the area a template falls back on is left alone.

    The card on the view fills in nothing, so `[[room]]` is the default.
    """
    area = area_registry.async_create("Hallway")
    freezer.tick(_AGED)
    set_dashboard(
        hass,
        _decluttering_room({"type": "custom:decluttering-card", "template": "room"}),
    )

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None


async def test_an_area_no_decluttering_card_fills_in_is_still_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an area only another card fills its template in with is reported.

    The card on the view fills in the attic, the template defaults to the
    hallway. The cellar is neither.
    """
    area = area_registry.async_create("Cellar")
    freezer.tick(_AGED)
    set_dashboard(
        hass,
        _decluttering_room(
            {
                "type": "custom:decluttering-card",
                "template": "room",
                "variables": [{"room": "attic"}],
            }
        ),
    )

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id))


async def test_a_decluttering_template_that_draws_itself_ends(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a template whose card is a decluttering card of itself is read once.

    The frontend never gets to the end of drawing it. Neither would Spook,
    reading it over and over again. What it names on the way is still in use.
    """
    area = area_registry.async_create("Attic")
    freezer.tick(_AGED)
    dashboard = on_a_view(
        {
            "type": "custom:decluttering-card",
            "template": "loop",
            "variables": [{"room": "attic"}],
        }
    )
    dashboard["decluttering_templates"] = {
        "loop": {
            "card": {
                "type": "custom:decluttering-card",
                "template": "loop",
                "variables": [{"room": "[[room]]"}],
                "area_id": "[[room]]",
            }
        }
    }
    set_dashboard(hass, dashboard)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None


@pytest.mark.parametrize(
    "written",
    [
        ("automation", "Attic"),
        ("automation", "the loft"),
        ("script", "Attic"),
        ("script", "the loft"),
    ],
    ids="-".join,
)
async def test_an_area_a_template_names_by_name_or_alias_is_not_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
    written: tuple[str, str],
) -> None:
    """Test an area a template looks up by its name or an alias is left alone.

    Home Assistant takes a name or an alias in any case where it takes the ID.
    """
    domain, named_as = written
    area = area_registry.async_create("Attic", aliases={"The Loft"})
    freezer.tick(_AGED)
    template = f"{{{{ area_id('{named_as}') }}}}"
    steps = [{"action": "notify.notify", "data": {"message": template}}]
    config = (
        {"automation": {"triggers": [], "actions": steps}}
        if domain == "automation"
        else {"script": {"report": {"sequence": steps}}}
    )
    assert await async_setup_component(hass, domain, config)
    await hass.async_block_till_done()

    # The premise: Home Assistant finds the area by what the template says.
    assert rendered(hass, template) == area.id

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None


async def test_an_area_a_template_helper_names_by_name_is_not_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a template helper naming the area by its name counts as well."""
    area = area_registry.async_create("Attic")
    freezer.tick(_AGED)
    add_template_helper(hass, template_helper_sensor("{{ area_entities('ATTIC') }}"))

    # The premise: case makes no difference to Home Assistant.
    assert rendered(hass, "{{ area_id('ATTIC') }}") == area.id

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None


async def test_an_area_a_dashboard_started_using_is_kept_by_the_button(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the button reads the dashboards again before it deletes."""
    area = area_registry.async_create("Attic")
    freezer.tick(_AGED)
    set_dashboard(hass, on_a_view({"type": "area", "area": area.id}))

    result = await _flow_for(hass, area.id, "Attic").async_step_remove()

    assert result["type"] == FlowResultType.ABORT
    assert result["reason"] == "changed"
    assert area_registry.async_get_area(area.id) is not None


def _watching_the_wide_read() -> Any:
    """Return a patch counting the reads of everything that names an area."""
    # pylint: disable-next=protected-access
    read = usage_finding._async_read_registry_names  # noqa: SLF001
    return patch.object(usage_finding, "_async_read_registry_names", wraps=read)


async def test_one_wide_read_for_all_three_repairs(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    floor_registry: fr.FloorRegistry,
    label_registry: lr.LabelRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the empty areas, floors and unused labels share what is named.

    All three look after the same reload. Reading every automation, helper,
    template entity and dashboard three times over gives the same answer.
    """
    area_registry.async_create("Forgotten")
    floor_registry.async_create("Attic")
    label_registry.async_create("Old")
    freezer.tick(_AGED)
    set_dashboard(hass, on_a_view(tapped_to({"area_id": "elsewhere"})))

    with _watching_the_wide_read() as read:
        await SpookRepair(hass).async_inspect()
        await EmptyFloorsRepair(hass).async_inspect()
        await UnusedLabelsRepair(hass).async_inspect()

    read.assert_called_once()


async def test_a_changed_dashboard_is_read_again(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test what is shared is only handed out while it still holds."""
    area = area_registry.async_create("Attic")
    freezer.tick(_AGED)
    set_dashboard(hass, on_a_view(tapped_to({"area_id": "elsewhere"})))
    repair = SpookRepair(hass)
    # pylint: disable-next=protected-access
    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    # The premise: nothing names the attic yet.
    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id))

    set_dashboard(hass, on_a_view({"type": "area", "area": area.id}))
    # pylint: disable-next=protected-access
    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None


async def test_the_button_never_uses_what_the_repairs_share(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the fix reads everything anew, right before it deletes."""
    area = area_registry.async_create("Attic")
    freezer.tick(_AGED)
    set_dashboard(hass, on_a_view(tapped_to({"area_id": "elsewhere"})))
    await SpookRepair(hass).async_inspect()

    with _watching_the_wide_read() as read:
        result = await _flow_for(hass, area.id, "Attic").async_step_remove()

    read.assert_called_once()
    assert result["type"] == FlowResultType.CREATE_ENTRY


async def test_an_unchanged_yaml_template_entity_is_not_read_again(
    hass: HomeAssistant,
) -> None:
    """Test only a template entity a reload changed is read again.

    Its configuration is put together anew every round, so the readers cannot
    remember it. What it names is remembered instead, while Home Assistant
    keeps the entity set up from the same configuration.
    """
    await async_set_up_yaml_template(
        hass, yaml_template_sensor("{{ area_entities('attic') | count }}")
    )
    names = usage_finding.registry_names_in_configuration

    with patch.object(
        usage_finding, "registry_names_in_configuration", wraps=names
    ) as read:
        first = await usage_finding.async_registry_names_everywhere(hass, "area")
        second = await usage_finding.async_registry_names_everywhere(hass, "area")

    # The premise: the template entity names the attic.
    assert "attic" in first.as_written
    assert second == first
    read.assert_called_once()

    with patch(
        "homeassistant.config.load_yaml_config_file",
        autospec=True,
        return_value={
            "template": [yaml_template_sensor("{{ area_entities('loft') | count }}")]
        },
    ):
        await hass.services.async_call("template", "reload", blocking=True)
    await hass.async_block_till_done()

    reloaded = await usage_finding.async_registry_names_everywhere(hass, "area")

    assert reloaded.as_written == {"loft"}


async def test_an_area_filled_while_the_button_reads_is_kept(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    entity_registry: er.EntityRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test what moves in while the button reads everything else keeps the area.

    The plain checks come before the long read, and the event loop moves on
    during it. Deleting the area takes it off whatever moved in meanwhile.
    """
    area = area_registry.async_create("Attic")
    freezer.tick(_AGED)
    # pylint: disable-next=protected-access
    read = usage_finding._async_read_registry_names  # noqa: SLF001

    async def _moving_in_while_reading(hass: HomeAssistant) -> Any:
        entry = entity_registry.async_get_or_create("light", "hue", "ceiling")
        entity_registry.async_update_entity(entry.entity_id, area_id=area.id)
        return await read(hass)

    with patch.object(
        usage_finding, "_async_read_registry_names", _moving_in_while_reading
    ):
        result = await _flow_for(hass, area.id, "Attic").async_step_remove()

    assert result["type"] == FlowResultType.ABORT
    assert result["reason"] == "changed"
    assert area_registry.async_get_area(area.id) is not None


async def test_an_area_renamed_while_the_button_reads_is_kept(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an area renamed to what a template uses while the button reads is kept.

    The registry hands out a new entry for a rename. The one taken before the
    read still has the old name, which nothing uses.
    """
    area = area_registry.async_create("Attic")
    freezer.tick(_AGED)
    set_dashboard(
        hass, on_a_view({"type": "markdown", "content": "{{ area_entities('Loft') }}"})
    )
    # pylint: disable-next=protected-access
    read = usage_finding._async_read_registry_names  # noqa: SLF001

    async def _renamed_while_reading(hass: HomeAssistant) -> Any:
        area_registry.async_update(area.id, name="Loft")
        return await read(hass)

    with patch.object(
        usage_finding, "_async_read_registry_names", _renamed_while_reading
    ):
        result = await _flow_for(hass, area.id, "Attic").async_step_remove()

    assert result["type"] == FlowResultType.ABORT
    assert result["reason"] == "changed"
    assert area_registry.async_get_area(area.id) is not None


async def test_an_area_is_not_reported_while_a_dashboard_cannot_be_read(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a dashboard that will not load leaves nothing new to report.

    It may well show the area. Not knowing is no reason to offer removing it.
    """
    area = area_registry.async_create("Attic")
    freezer.tick(_AGED)
    set_unreadable_dashboard(hass)

    # pylint: disable-next=protected-access
    await SpookRepair(hass)._async_inspect_with_cleanup()  # noqa: SLF001

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None


async def test_an_area_reported_before_stays_while_a_dashboard_cannot_be_read(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a round that cannot read every dashboard keeps what it reported.

    The way every repair does that cannot look. The button reads again
    before it deletes, and keeps the area while the dashboard is unreadable.
    """
    area = area_registry.async_create("Attic")
    freezer.tick(_AGED)
    set_dashboard(hass, on_a_view(tapped_to({"area_id": "elsewhere"})))
    repair = SpookRepair(hass)
    # pylint: disable-next=protected-access
    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id))

    set_unreadable_dashboard(hass)
    # pylint: disable-next=protected-access
    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id))


async def test_the_button_keeps_an_area_while_a_dashboard_cannot_be_read(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the button deletes nothing it cannot tell is unused."""
    area = area_registry.async_create("Attic")
    freezer.tick(_AGED)
    set_unreadable_dashboard(hass)

    result = await _flow_for(hass, area.id, "Attic").async_step_remove()

    assert result["type"] == FlowResultType.ABORT
    assert result["reason"] == "changed"
    assert area_registry.async_get_area(area.id) is not None


async def test_a_dashboard_with_nothing_stored_still_leaves_an_area_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a dashboard with nothing stored is no dashboard that went unread.

    Like the Overview Home Assistant makes up: it names nothing.
    """
    area = area_registry.async_create("Attic")
    freezer.tick(_AGED)
    set_unreadable_dashboard(hass, ConfigNotFound())

    # pylint: disable-next=protected-access
    await SpookRepair(hass)._async_inspect_with_cleanup()  # noqa: SLF001

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id))


async def test_a_dashboard_changed_in_place_is_read_again(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a dashboard that says it changed is read again, same object or not.

    Saved, its configuration can be the very same object as before, changed.
    """
    area = area_registry.async_create("Attic")
    freezer.tick(_AGED)
    config = on_a_view(tapped_to({"area_id": "elsewhere"}))
    set_dashboard(hass, config)
    stop = async_setup_forgetting_changed_dashboards(hass)
    repair = SpookRepair(hass)
    # pylint: disable-next=protected-access
    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    # The premise: nothing names the attic yet.
    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id))

    config["views"][0]["cards"].append({"type": "area", "area": area.id})
    hass.bus.async_fire(EVENT_LOVELACE_UPDATED, {"url_path": "lovelace"})
    await hass.async_block_till_done()
    # pylint: disable-next=protected-access
    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(area.id)) is None
    stop()


async def test_a_dashboard_that_became_unreadable_is_not_shared_as_read(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a dashboard that went from nothing stored to unreadable is read again.

    Both come back without a configuration, from the very same dashboard,
    and no save says it changed. Only one of them is a dashboard that went
    unread.
    """
    area_registry.async_create("Attic")
    freezer.tick(_AGED)
    set_unreadable_dashboard(hass, ConfigNotFound())

    first = await usage_finding.async_registry_names_everywhere(
        hass, "area", shared=True
    )

    # The premise: nothing stored is nothing that went unread.
    assert first.complete

    dashboard = hass.data["lovelace"].dashboards["lovelace"]
    with patch.object(
        dashboard, "async_load", side_effect=HomeAssistantError("Broken YAML")
    ):
        second = await usage_finding.async_registry_names_everywhere(
            hass, "area", shared=True
        )

    assert not second.complete


async def test_an_area_a_helper_started_using_while_the_button_reads_is_kept(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a change made while the button reads keeps the area.

    The helper was read before it was edited to act on the attic. What was
    read misses that, so the button does not trust it.
    """
    area = area_registry.async_create("Attic")
    freezer.tick(_AGED)
    add_template_helper(hass, template_helper_switch({"area_id": "elsewhere"}))
    helper = hass.config_entries.async_entries("template")[0]
    # pylint: disable-next=protected-access
    read = usage_finding._async_read_dashboards  # noqa: SLF001

    async def _edited_while_the_dashboards_load(*args: Any, **kwargs: Any) -> Any:
        hass.config_entries.async_update_entry(
            helper, options=template_helper_switch({"area_id": area.id})
        )
        async for dashboard in read(*args, **kwargs):
            yield dashboard

    with patch.object(
        usage_finding, "_async_read_dashboards", _edited_while_the_dashboards_load
    ):
        result = await _flow_for(hass, area.id, "Attic").async_step_remove()

    assert result["type"] == FlowResultType.ABORT
    assert result["reason"] == "changed"
    assert area_registry.async_get_area(area.id) is not None


@pytest.mark.parametrize(
    ("node", "expected"),
    [
        ("[[rooms]]", ["attic", "cellar"]),
        ("Rooms: [[rooms]]", "Rooms: [[rooms]]"),
        ("Shown: [[shown]]", "Shown: true"),
        ("[[room]]_lamp", "attic_lamp"),
        ({"[[kind]]": "[[room]]"}, {"area_id": "attic"}),
        ({"[[rooms]]": "[[room]]"}, {"[[rooms]]": "attic"}),
    ],
)
def test_a_placeholder_is_filled_in_like_decluttering_card(
    node: Any, expected: Any
) -> None:
    """Test a placeholder is filled in the way decluttering-card fills it in.

    A list goes in only as the whole value. Inside a longer string it stays
    a placeholder, and a boolean reads as JavaScript writes it. A key is
    filled in too, as long as it stays text.
    """
    values = {
        "rooms": ["attic", "cellar"],
        "shown": True,
        "room": "attic",
        "kind": "area_id",
    }

    # pylint: disable-next=protected-access
    filled_in = usage_finding._filled_in  # noqa: SLF001

    assert filled_in(node, values) == expected
