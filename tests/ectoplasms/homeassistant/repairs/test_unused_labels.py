"""Tests for the unused labels repair."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.data_entry_flow import FlowResultType
from homeassistant.setup import async_setup_component
from homeassistant.helpers import (
    area_registry as ar,
    entity_registry as er,
    label_registry as lr,
)

from custom_components.spook.references import registry_usage
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.homeassistant.repairs.unused_labels import (
    SpookRepair,
)
from custom_components.spook.repairs import UnusedLabelFixFlow, async_create_fix_flow
import pytest
from tests.ectoplasms.homeassistant.repairs.tidiness_helpers import (
    add_template_helper,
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


def _issue_id(label_id: str) -> str:
    """Return the registry issue id for a label."""
    return f"unused_labels_{label_id}"


def _flow_for(
    hass: HomeAssistant, label_id: str, label_name: str
) -> UnusedLabelFixFlow:
    """Build an unused-label fix flow as the framework would wire it up."""
    flow = wire_fix_flow(hass, UnusedLabelFixFlow(), _issue_id(label_id))
    flow.data = {"unused_label_id": label_id, "label": label_name}
    return flow


async def test_unused_label_is_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an aged label applied to nothing is reported."""
    label = lr.async_get(hass).async_create("Holiday")
    freezer.tick(_AGED)

    await SpookRepair(hass).async_inspect()

    issue = issue_registry.async_get_issue(DOMAIN, _issue_id(label.label_id))
    assert issue
    assert issue.is_fixable
    assert issue.translation_placeholders == {"label": "Holiday"}
    assert issue.data == {"unused_label_id": label.label_id, "label": "Holiday"}


async def test_recently_created_label_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a just-created label is left alone during its grace period."""
    label = lr.async_get(hass).async_create("Brand New")

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(label.label_id)) is None


async def test_label_on_entity_is_not_reported(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a label applied to an entity is left alone."""
    label = lr.async_get(hass).async_create("Tagged")
    entry = entity_registry.async_get_or_create("light", "hue", "ceiling")
    entity_registry.async_update_entity(entry.entity_id, labels={label.label_id})
    freezer.tick(_AGED)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(label.label_id)) is None


async def test_label_on_area_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a label applied to an area is left alone."""
    label = lr.async_get(hass).async_create("Zone")
    area = ar.async_get(hass).async_create("Kitchen")
    ar.async_get(hass).async_update(area.id, labels={label.label_id})
    freezer.tick(_AGED)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(label.label_id)) is None


async def test_label_a_count_helper_selects_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an unused label a count helper counts is left alone.

    Nothing carries it yet: the count waits for the first window to get it.
    """
    label = lr.async_get(hass).async_create("Windows")
    MockConfigEntry(
        domain="spook_count", options={"target": {"label_id": [label.label_id]}}
    ).add_to_hass(hass)
    freezer.tick(_AGED)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(label.label_id)) is None


async def test_a_count_helper_edited_to_select_a_label_clears_it(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test editing a count helper to follow a reported label takes it back."""
    label = lr.async_get(hass).async_create("Windows")
    count = MockConfigEntry(domain="spook_count", options={"target": {}})
    count.add_to_hass(hass)
    freezer.tick(_AGED)

    repair = SpookRepair(hass)
    await repair.async_activate()
    freezer.tick(timedelta(seconds=5))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert issue_registry.async_get_issue(DOMAIN, _issue_id(label.label_id))

    hass.config_entries.async_update_entry(
        count, options={"target": {"label_id": [label.label_id]}}
    )
    freezer.tick(timedelta(seconds=5))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(label.label_id)) is None
    await repair.async_deactivate()


async def test_label_used_by_automation_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    monkeypatch: pytest.MonkeyPatch,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a label targeted by an automation is left alone."""
    label = lr.async_get(hass).async_create("Targeted")
    freezer.tick(_AGED)
    monkeypatch.setattr(
        registry_usage,
        "async_referencing",
        lambda _hass, domain, _kind, lid: (
            ["automation.lights"]
            if (domain, lid) == ("automation", label.label_id)
            else []
        ),
    )

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(label.label_id)) is None


async def test_label_used_by_script_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    monkeypatch: pytest.MonkeyPatch,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a label targeted by a script is left alone."""
    label = lr.async_get(hass).async_create("Targeted")
    freezer.tick(_AGED)
    monkeypatch.setattr(
        registry_usage,
        "async_referencing",
        lambda _hass, domain, _kind, lid: (
            ["script.lights"] if (domain, lid) == ("script", label.label_id) else []
        ),
    )

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(label.label_id)) is None


async def test_fix_flow_remove_option_removes_label(
    hass: HomeAssistant,
) -> None:
    """Test the remove menu option deletes the label."""
    label = lr.async_get(hass).async_create("Holiday")

    flow = await async_create_fix_flow(
        hass,
        _issue_id(label.label_id),
        {"unused_label_id": label.label_id, "label": "Holiday"},
    )
    assert isinstance(flow, UnusedLabelFixFlow)
    flow.hass = hass
    flow.data = {"unused_label_id": label.label_id, "label": "Holiday"}

    menu = await flow.async_step_init()
    assert menu["type"] == FlowResultType.MENU
    assert lr.async_get(hass).async_get_label(label.label_id) is not None

    result = await flow.async_step_remove()
    assert result["type"] == FlowResultType.CREATE_ENTRY
    assert lr.async_get(hass).async_get_label(label.label_id) is None


async def test_fix_flow_ignore_option_dismisses_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the keep menu option ignores the issue and keeps the label."""
    label = lr.async_get(hass).async_create("Targeted")
    freezer.tick(_AGED)
    await SpookRepair(hass).async_inspect()
    assert issue_registry.async_get_issue(DOMAIN, _issue_id(label.label_id))

    flow = _flow_for(hass, label.label_id, "Targeted")
    result = await flow.async_step_ignore()

    assert result["type"] == FlowResultType.ABORT
    assert lr.async_get(hass).async_get_label(label.label_id) is not None
    issue = issue_registry.async_get_issue(DOMAIN, _issue_id(label.label_id))
    assert issue is not None
    assert issue.dismissed_version is not None


async def test_a_label_only_named_in_a_repeat_is_not_reported(
    hass: HomeAssistant,
    label_registry: lr.LabelRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """A `repeat` `for_each` list is a target of nothing.

    Neither Home Assistant's own extraction nor Spook's sees it, and this
    repair offers to delete what it finds, so being named anywhere is enough
    to leave it alone.
    """
    label = label_registry.async_create("Seasonal")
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
                                "for_each": [label.label_id],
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

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(label.label_id)) is None


async def test_a_label_nobody_mentions_at_all_is_still_reported(
    hass: HomeAssistant,
    label_registry: lr.LabelRegistry,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """So the check above cannot pass by never reporting anything again."""
    forgotten = label_registry.async_create("Forgotten")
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

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(forgotten.label_id))


async def test_a_label_put_to_use_since_is_left_alone(
    hass: HomeAssistant,
) -> None:
    """Test the button does not delete a label applied to something since."""
    label = lr.async_get(hass).async_create("Spooky")
    flow = _flow_for(hass, label.label_id, "Spooky")

    registry = er.async_get(hass)
    entity = registry.async_get_or_create("light", "test", "lamp")
    registry.async_update_entity(entity.entity_id, labels={label.label_id})

    result = await flow.async_step_remove()

    assert result["type"] == FlowResultType.ABORT
    assert result["reason"] == "changed"
    assert lr.async_get(hass).async_get_label(label.label_id) is not None
    assert registry.async_get(entity.entity_id).labels == {label.label_id}


@pytest.mark.parametrize(
    "options",
    [
        pytest.param(
            template_helper_sensor("{{ label_entities('christmas') | count }}"),
            id="template",
        ),
        pytest.param(template_helper_switch({"label_id": "christmas"}), id="action"),
        pytest.param(
            template_helper_switch({"label_id": "{{ 'christmas' }}"}),
            id="quoted in a template",
        ),
        pytest.param(
            template_helper_switch({"label_id": "{{ room }}"}, {"room": "christmas"}),
            id="through a variable",
        ),
    ],
)
async def test_a_label_a_template_helper_uses_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
    options: dict[str, Any],
) -> None:
    """Test a label a template helper made in the UI uses is left alone."""
    label = lr.async_get(hass).async_create("Christmas")
    freezer.tick(_AGED)
    add_template_helper(hass, options)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(label.label_id)) is None


@pytest.mark.parametrize(
    "section",
    [
        pytest.param(
            yaml_template_sensor("{{ label_entities('christmas') | count }}"),
            id="template",
        ),
        pytest.param(yaml_template_switch({"label_id": "christmas"}), id="action"),
        pytest.param(
            yaml_template_switch({"label_id": "{{ 'christmas' }}"}),
            id="quoted in a template",
        ),
        pytest.param(
            yaml_template_switch({"label_id": "{{ room }}"}, {"room": "christmas"}),
            id="through a variable",
        ),
    ],
)
async def test_a_label_a_yaml_template_entity_uses_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
    section: dict[str, Any],
) -> None:
    """Test a label a template entity from the `template:` section uses is left alone."""
    label = lr.async_get(hass).async_create("Christmas")
    freezer.tick(_AGED)
    await async_set_up_yaml_template(hass, section)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(label.label_id)) is None


@pytest.mark.parametrize(
    "dashboard",
    [
        pytest.param(on_a_view(tapped_to({"label_id": "christmas"})), id="tap action"),
        pytest.param(
            entities_section({"label_id": "christmas"}), id="entities section"
        ),
        pytest.param(on_a_view(shown_where({"label_id": "christmas"})), id="location"),
        pytest.param(
            on_a_view(
                {"type": "markdown", "content": "{{ label_entities('Christmas') }}"}
            ),
            id="markdown",
        ),
    ],
)
async def test_a_label_a_dashboard_uses_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
    dashboard: dict[str, Any],
) -> None:
    """Test a label a dashboard targets is left alone."""
    label = lr.async_get(hass).async_create("Christmas")
    freezer.tick(_AGED)
    set_dashboard(hass, dashboard)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(label.label_id)) is None


# A target of the label created as "Party", kept in a card template.
_PARTY = tapped_to({"label_id": "party"})


@pytest.mark.parametrize(
    ("card", "root"),
    [
        (
            {"type": "custom:button-card", "template": "party_button"},
            {"button_card_templates": {"party_button": _PARTY}},
        ),
        (
            {"type": "custom:button-card", "template": "filter"},
            {"button_card_templates": {"filter": _PARTY}},
        ),
        (
            {"type": "custom:decluttering-card", "template": "filter"},
            {"decluttering_templates": {"filter": {"card": _PARTY}}},
        ),
    ],
)
async def test_a_label_a_root_card_template_uses_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
    card: dict[str, Any],
    root: dict[str, Any],
) -> None:
    """Test a label only a card template at the dashboard root names is left alone.

    The view uses the template by its name only. The target is in the
    template, kept at the root, and the frontend draws it on the view. Named
    `filter`, the template is still read: there it is no auto-entities matcher.
    """
    label = lr.async_get(hass).async_create("Party")
    freezer.tick(_AGED)
    dashboard = on_a_view(card)
    dashboard.update(root)
    set_dashboard(hass, dashboard)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(label.label_id)) is None


async def test_a_label_a_decluttering_card_fills_in_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a label a decluttering card fills its template's tap target in with.

    The template targets `[[label]]`, the card on the view says which.
    """
    label = lr.async_get(hass).async_create("Party")
    freezer.tick(_AGED)
    dashboard = on_a_view(
        {
            "type": "custom:decluttering-card",
            "template": "lights",
            "variables": [{"label": "party"}],
        }
    )
    dashboard["decluttering_templates"] = {
        "lights": {"card": tapped_to({"label_id": "[[label]]"})}
    }
    set_dashboard(hass, dashboard)

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(label.label_id)) is None


async def test_a_label_a_template_names_by_name_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a label a template looks up by its name is left alone."""
    label = lr.async_get(hass).async_create("Christmas Lights")
    freezer.tick(_AGED)
    template = "{{ label_id('christmas lights') }}"
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "triggers": [],
                "actions": [{"action": "notify.notify", "data": {"message": template}}],
            }
        },
    )
    await hass.async_block_till_done()

    # The premise: Home Assistant finds the label by what the template says.
    assert rendered(hass, template) == label.label_id

    await SpookRepair(hass).async_inspect()

    assert issue_registry.async_get_issue(DOMAIN, _issue_id(label.label_id)) is None


async def test_a_label_a_dashboard_started_using_is_kept_by_the_button(
    hass: HomeAssistant,
) -> None:
    """Test the button reads the dashboards again before it deletes."""
    label = lr.async_get(hass).async_create("Christmas")
    set_dashboard(hass, on_a_view(tapped_to({"label_id": label.label_id})))

    result = await _flow_for(hass, label.label_id, "Christmas").async_step_remove()

    assert result["type"] == FlowResultType.ABORT
    assert result["reason"] == "changed"
    assert lr.async_get(hass).async_get_label(label.label_id) is not None
