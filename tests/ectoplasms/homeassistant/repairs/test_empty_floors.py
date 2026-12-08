"""Tests for the empty floors repair."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.data_entry_flow import FlowResultType
from homeassistant.setup import async_setup_component
from homeassistant.helpers import area_registry as ar, floor_registry as fr

from custom_components.spook.references import registry_usage
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.homeassistant.repairs.empty_floors import (
    SpookRepair,
)
from custom_components.spook.repairs import EmptyFloorFixFlow, async_create_fix_flow
import pytest
from tests.ectoplasms.homeassistant.repairs.tidiness_helpers import (
    add_template_helper,
    areas_strategy,
    async_set_up_yaml_template,
    entities_section,
    on_a_view,
    rendered,
    set_dashboard,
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
    from homeassistant.helpers import issue_registry as ir

# Comfortably past the creation grace period.
_AGED = timedelta(days=2)


def _issue_id(floor_id: str) -> str:
    """Return the registry issue id for a floor."""
    return f"empty_floors_{floor_id}"


def _flow_for(hass: HomeAssistant, floor_id: str, floor_name: str) -> EmptyFloorFixFlow:
    """Build an empty-floor fix flow as the framework would wire it up."""
    flow = wire_fix_flow(hass, EmptyFloorFixFlow(), _issue_id(floor_id))
    flow.data = {"empty_floor_id": floor_id, "floor": floor_name}
    return flow


async def test_empty_floor_is_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an aged floor with no areas and no references is reported."""
    floor = fr.async_get(hass).async_create("Attic")
    freezer.tick(_AGED)

    await SpookRepair(hass).async_inspect()

    issue = issue_registry.async_get_issue(DOMAIN, _issue_id(floor.floor_id))
    assert issue
    assert issue.is_fixable
    assert issue.translation_placeholders == {"floor": "Attic"}
    assert issue.data == {"empty_floor_id": floor.floor_id, "floor": "Attic"}


async def test_recently_created_floor_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a just-created floor is left alone during its grace period."""
    floor = fr.async_get(hass).async_create("Brand New")

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(floor.floor_id)) is None


async def test_floor_with_area_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a floor that holds an area is left alone."""
    floor = fr.async_get(hass).async_create("Ground")
    area = ar.async_get(hass).async_create("Kitchen")
    ar.async_get(hass).async_update(area.id, floor_id=floor.floor_id)
    freezer.tick(_AGED)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(floor.floor_id)) is None


async def test_floor_a_count_helper_selects_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an empty floor a count helper counts is left alone."""
    floor = fr.async_get(hass).async_create("Attic")
    MockConfigEntry(
        domain="spook_count", options={"target": {"floor_id": floor.floor_id}}
    ).add_to_hass(hass)
    freezer.tick(_AGED)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(floor.floor_id)) is None


async def test_floor_referenced_by_automation_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    monkeypatch: pytest.MonkeyPatch,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an empty floor targeted by an automation is left alone."""
    floor = fr.async_get(hass).async_create("First")
    freezer.tick(_AGED)
    monkeypatch.setattr(
        registry_usage,
        "async_referencing",
        lambda _hass, domain, _kind, fid: (
            ["automation.lights"]
            if (domain, fid) == ("automation", floor.floor_id)
            else []
        ),
    )

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(floor.floor_id)) is None


async def test_fix_flow_remove_option_removes_floor(
    hass: HomeAssistant,
) -> None:
    """Test the remove menu option deletes the floor."""
    floor = fr.async_get(hass).async_create("Attic")

    flow = await async_create_fix_flow(
        hass,
        _issue_id(floor.floor_id),
        {"empty_floor_id": floor.floor_id, "floor": "Attic"},
    )
    assert isinstance(flow, EmptyFloorFixFlow)
    flow.hass = hass
    flow.data = {"empty_floor_id": floor.floor_id, "floor": "Attic"}

    menu = await flow.async_step_init()
    assert menu["type"] == FlowResultType.MENU
    assert fr.async_get(hass).async_get_floor(floor.floor_id) is not None

    result = await flow.async_step_remove()
    assert result["type"] == FlowResultType.CREATE_ENTRY
    assert fr.async_get(hass).async_get_floor(floor.floor_id) is None


async def test_fix_flow_ignore_option_dismisses_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the keep menu option ignores the issue and keeps the floor."""
    floor = fr.async_get(hass).async_create("First")
    freezer.tick(_AGED)
    await SpookRepair(hass).async_inspect()
    assert issue_registry.async_get_issue(DOMAIN, _issue_id(floor.floor_id))

    flow = _flow_for(hass, floor.floor_id, "First")
    result = await flow.async_step_ignore()

    assert result["type"] == FlowResultType.ABORT
    assert fr.async_get(hass).async_get_floor(floor.floor_id) is not None
    issue = issue_registry.async_get_issue(DOMAIN, _issue_id(floor.floor_id))
    assert issue is not None
    assert issue.dismissed_version is not None


async def test_a_floor_only_named_in_a_repeat_is_not_reported(
    hass: HomeAssistant,
    floor_registry: fr.FloorRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """A `repeat` `for_each` list is a target of nothing.

    Neither Home Assistant's own extraction nor Spook's sees it, and this
    repair offers to delete what it finds, so being named anywhere is enough
    to leave it alone.
    """
    floor = floor_registry.async_create("Attic")
    freezer.tick(_AGED)

    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "walk": {
                    "sequence": [
                        {
                            "repeat": {
                                "for_each": [floor.floor_id],
                                "sequence": [{"action": "light.turn_on", "target": {}}],
                            }
                        }
                    ]
                }
            }
        },
    )
    await hass.async_block_till_done()

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(floor.floor_id)) is None


async def test_a_floor_nobody_mentions_at_all_is_still_reported(
    hass: HomeAssistant,
    floor_registry: fr.FloorRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """So the check above cannot pass by never reporting anything again."""
    forgotten = floor_registry.async_create("Forgotten")
    freezer.tick(_AGED)

    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "walk": {
                    "sequence": [
                        {
                            "repeat": {
                                "for_each": ["something_else"],
                                "sequence": [{"action": "light.turn_on", "target": {}}],
                            }
                        }
                    ]
                }
            }
        },
    )
    await hass.async_block_till_done()

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(forgotten.floor_id))


async def test_a_floor_that_got_an_area_since_is_left_alone(
    hass: HomeAssistant,
) -> None:
    """Test the button does not delete a floor an area was put on since."""
    floor = fr.async_get(hass).async_create("Attic")
    flow = _flow_for(hass, floor.floor_id, "Attic")

    area = ar.async_get(hass).async_create("Loft", floor_id=floor.floor_id)

    result = await flow.async_step_remove()

    assert result["type"] == FlowResultType.ABORT
    assert result["reason"] == "changed"
    assert fr.async_get(hass).async_get_floor(floor.floor_id) is not None
    assert ar.async_get(hass).async_get_area(area.id).floor_id == floor.floor_id


@pytest.mark.parametrize(
    "options",
    [
        pytest.param(
            template_helper_sensor("{{ floor_areas('upstairs') | count }}"),
            id="template",
        ),
        pytest.param(template_helper_switch({"floor_id": "upstairs"}), id="action"),
        pytest.param(
            template_helper_switch({"floor_id": "{{ 'upstairs' }}"}),
            id="quoted in a template",
        ),
        pytest.param(
            template_helper_switch({"floor_id": "{{ room }}"}, {"room": "upstairs"}),
            id="through a variable",
        ),
    ],
)
async def test_a_floor_a_template_helper_uses_is_not_reported(
    hass: HomeAssistant,
    floor_registry: fr.FloorRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
    options: dict[str, Any],
) -> None:
    """Test a floor a template helper made in the UI uses is left alone."""
    floor = floor_registry.async_create("Upstairs")
    freezer.tick(_AGED)
    add_template_helper(hass, options)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(floor.floor_id)) is None


@pytest.mark.parametrize(
    "section",
    [
        pytest.param(
            yaml_template_sensor("{{ floor_areas('upstairs') | count }}"),
            id="template",
        ),
        pytest.param(yaml_template_switch({"floor_id": "upstairs"}), id="action"),
        pytest.param(
            yaml_template_switch({"floor_id": "{{ 'upstairs' }}"}),
            id="quoted in a template",
        ),
        pytest.param(
            yaml_template_switch({"floor_id": "{{ room }}"}, {"room": "upstairs"}),
            id="through a variable",
        ),
    ],
)
async def test_a_floor_a_yaml_template_entity_uses_is_not_reported(
    hass: HomeAssistant,
    floor_registry: fr.FloorRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
    section: dict[str, Any],
) -> None:
    """Test a floor a template entity from the `template:` section uses is left alone."""
    floor = floor_registry.async_create("Upstairs")
    freezer.tick(_AGED)
    await async_set_up_yaml_template(hass, section)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(floor.floor_id)) is None


@pytest.mark.parametrize(
    "dashboard",
    [
        pytest.param(on_a_view(tapped_to({"floor_id": "upstairs"})), id="tap action"),
        pytest.param(entities_section({"floor_id": "upstairs"}), id="entities section"),
        pytest.param(on_a_view(shown_where({"floor_id": "upstairs"})), id="location"),
        pytest.param(
            areas_strategy(floors_display={"order": ["upstairs"]}),
            id="areas strategy",
        ),
        pytest.param(
            on_a_view({"type": "markdown", "content": "{{ floor_areas('upstairs') }}"}),
            id="markdown",
        ),
    ],
)
async def test_a_floor_a_dashboard_uses_is_not_reported(
    hass: HomeAssistant,
    floor_registry: fr.FloorRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
    dashboard: dict[str, Any],
) -> None:
    """Test a floor a dashboard targets or lists is left alone."""
    floor = floor_registry.async_create("Upstairs")
    freezer.tick(_AGED)
    set_dashboard(hass, dashboard)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(floor.floor_id)) is None


@pytest.mark.parametrize(
    "template",
    [
        pytest.param("{{ floor_id('Upstairs') }}", id="name"),
        pytest.param("{{ floor_id('top floor') }}", id="alias"),
    ],
)
async def test_a_floor_a_template_names_by_name_or_alias_is_not_reported(
    hass: HomeAssistant,
    floor_registry: fr.FloorRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
    template: str,
) -> None:
    """Test a floor a template looks up by its name or an alias is left alone."""
    floor = floor_registry.async_create("Upstairs", aliases={"Top Floor"})
    freezer.tick(_AGED)
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "report": {
                    "sequence": [
                        {"action": "notify.notify", "data": {"message": template}}
                    ]
                }
            }
        },
    )
    await hass.async_block_till_done()

    # The premise: Home Assistant finds the floor by what the template says.
    assert rendered(hass, template) == floor.floor_id

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(floor.floor_id)) is None


async def test_a_floor_a_dashboard_started_using_is_kept_by_the_button(
    hass: HomeAssistant,
    floor_registry: fr.FloorRegistry,
) -> None:
    """Test the button reads the dashboards again before it deletes."""
    floor = floor_registry.async_create("Upstairs")
    set_dashboard(hass, on_a_view(tapped_to({"floor_id": floor.floor_id})))

    result = await _flow_for(hass, floor.floor_id, "Upstairs").async_step_remove()

    assert result["type"] == FlowResultType.ABORT
    assert result["reason"] == "changed"
    assert floor_registry.async_get_floor(floor.floor_id) is not None
