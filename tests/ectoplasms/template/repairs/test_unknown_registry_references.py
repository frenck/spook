"""Tests for unknown areas, floors and labels in template helpers."""

# The cleanup round is what an issue keyed to its findings needs looking at,
# and there is no public way to it.
# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from tests.ectoplasms.template.repairs.registry_kinds import KINDS, Kind
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import entity_registry as er, issue_registry as ir


def _sensor(hass: HomeAssistant, state: str) -> MockConfigEntry:
    """Add a template sensor helper, the way the UI stores one."""
    entry = MockConfigEntry(
        domain="template",
        title="Haunted",
        options={"name": "Haunted", "template_type": "sensor", "state": state},
    )
    entry.add_to_hass(hass)
    return entry


def _switch(hass: HomeAssistant, turn_on: list[dict[str, Any]]) -> MockConfigEntry:
    """Add a template switch helper with actions, the way the UI stores one."""
    entry = MockConfigEntry(
        domain="template",
        title="Haunted switch",
        options={
            "name": "Haunted switch",
            "template_type": "switch",
            "value_template": "{{ true }}",
            "turn_on": turn_on,
            "turn_off": [],
        },
    )
    entry.add_to_hass(hass)
    return entry


def _issue(
    issue_registry: ir.IssueRegistry, kind: Kind, entry: MockConfigEntry
) -> ir.IssueEntry | None:
    """Return the issue about a helper, if there is one."""
    return async_issue_about(issue_registry, f"{kind.prefix}_{entry.entry_id}")


@KINDS
async def test_template_helper_is_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    kind: Kind,
) -> None:
    """Test a template helper looking up one that is not there."""
    entry = _sensor(hass, kind.lookup())

    await kind.repair(hass).async_inspect()

    issue = _issue(issue_registry, kind, entry)
    assert issue
    assert issue.translation_key == kind.prefix
    assert issue.issue_domain == "template"
    assert (
        issue.learn_more_url
        == f"https://spook.boo/template#unknown-referenced-{kind.kind}"
    )
    assert issue.translation_placeholders == {
        kind.kind: "- `gone`",
        "helper": "Haunted",
        "edit": "/config/helpers",
        "entity_id": entry.entry_id,
    }


@KINDS
async def test_names_the_entities_the_helper_registered(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    entity_registry: er.EntityRegistry,
    kind: Kind,
) -> None:
    """Test the issue names the helper by what it registered, when it did."""
    entry = _sensor(hass, kind.lookup())
    entity_registry.async_get_or_create(
        "sensor",
        "template",
        entry.entry_id,
        config_entry=entry,
        suggested_object_id="haunted",
    )

    await kind.repair(hass).async_inspect()

    issue = _issue(issue_registry, kind, entry)
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["entity_id"] == "sensor.haunted"


@KINDS
async def test_actions_of_a_helper_are_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    kind: Kind,
) -> None:
    """Test the targets and templates in the actions of a helper are read."""
    entry = _switch(
        hass,
        [
            {"action": "light.turn_on", "target": {kind.target: "gone"}},
            {"wait_template": kind.lookup("also_gone")},
        ],
    )

    await kind.repair(hass).async_inspect()

    issue = _issue(issue_registry, kind, entry)
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders[kind.kind] == "- `also_gone`\n- `gone`"


@KINDS
async def test_disabled_steps_of_a_helper_are_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    kind: Kind,
) -> None:
    """Test what only a disabled step of a helper names is left out."""
    entry = _switch(
        hass,
        [
            {
                "action": "light.turn_on",
                "target": {kind.target: "gone"},
                "enabled": False,
            },
            {
                "wait_template": kind.lookup(),
                "enabled": False,
            },
        ],
    )

    await kind.repair(hass).async_inspect()

    assert _issue(issue_registry, kind, entry) is None


@KINDS
async def test_issue_goes_once_it_exists(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    kind: Kind,
) -> None:
    """Test the issue about a helper is cleared once what it names is there."""
    entry = _sensor(hass, kind.lookup())

    inspecting = kind.repair(hass)
    await inspecting._async_inspect_with_cleanup()
    assert _issue(issue_registry, kind, entry)

    kind.create(hass, "gone")

    await inspecting._async_inspect_with_cleanup()
    assert _issue(issue_registry, kind, entry) is None


@KINDS
async def test_changed_helper_is_read_again(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    kind: Kind,
) -> None:
    """Test a helper given new options is read for what it says now."""
    entry = _sensor(hass, kind.lookup())

    inspecting = kind.repair(hass)
    await inspecting._async_inspect_with_cleanup()
    assert _issue(issue_registry, kind, entry)

    hass.config_entries.async_update_entry(
        entry, options={**entry.options, "state": "1"}
    )

    await inspecting._async_inspect_with_cleanup()
    assert _issue(issue_registry, kind, entry) is None
