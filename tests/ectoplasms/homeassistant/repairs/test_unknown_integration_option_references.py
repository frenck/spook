"""Tests for the repair on entities in integration options that are gone."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.const import EVENT_SERVICE_REGISTERED, EVENT_SERVICE_REMOVED
from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook.ectoplasms.homeassistant.repairs.unknown_integration_option_references import (
    SpookRepair,
)
from custom_components.spook.references.entity_renames import async_setup_entity_renames
from custom_components.spook.repairs import LookOutcome
from tests.repair_helpers import async_delete_entity, async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import entity_registry as er, issue_registry as ir


def _issue_id(entry: MockConfigEntry) -> str:
    """Return the Spook issue ID for a config entry."""
    return f"unknown_integration_option_references_{entry.entry_id}"


def _adaptive_lighting(hass: HomeAssistant, lights: list[str]) -> MockConfigEntry:
    """Add a config entry that keeps its lights deep in its options.

    Shaped after Adaptive Lighting, the integration that started this. #2075.
    """
    entry = MockConfigEntry(
        domain="adaptive_lighting",
        title="Living room",
        options={
            "name": "Living room",
            "settings": {"lights": lights, "transition": 45},
            "sleep": ("off", 1),
        },
    )
    entry.add_to_hass(hass)
    return entry


async def _async_look(hass: HomeAssistant) -> None:
    """Take one look, and clean up what an earlier one filed."""
    # pylint: disable-next=protected-access
    await SpookRepair(hass)._async_inspect_with_cleanup()  # noqa: SLF001


async def test_a_deleted_entity_in_nested_options_is_reported(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a deleted light in a list in the options is reported, the rest not."""
    hass.states.async_set("light.desk", "on")
    async_delete_entity(hass, "light.gone")
    assert {
        deleted.entity_id for deleted in entity_registry.deleted_entities.values()
    } == {"light.gone"}, "the premise"

    entry = _adaptive_lighting(hass, ["light.desk", "light.gone"])
    await _async_look(hass)

    issue = async_issue_about(issue_registry, _issue_id(entry))
    assert issue is not None
    assert issue.issue_domain == "adaptive_lighting"
    assert not issue.is_fixable
    assert issue.translation_placeholders is not None
    assert issue.translation_placeholders["title"] == "Living room"
    assert issue.translation_placeholders["domain"] == "adaptive_lighting"
    # No such integration in the test, so its domain stands in for its name.
    assert issue.translation_placeholders["integration"] == "adaptive_lighting"
    entities = issue.translation_placeholders["entities"]
    assert entities.startswith("- `light.gone` (deleted on ")
    assert "light.desk" not in entities


async def test_a_renamed_entity_is_reported_with_its_new_id(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a light renamed away from is reported, naming what it became."""
    await async_setup_entity_renames(hass)
    entity_registry.async_get_or_create(
        "light", "demo", "ceiling", suggested_object_id="old_ceiling"
    )
    entity_registry.async_update_entity(
        "light.old_ceiling", new_entity_id="light.new_ceiling"
    )
    await hass.async_block_till_done()
    assert entity_registry.async_get("light.old_ceiling") is None, "the premise"

    entry = _adaptive_lighting(hass, ["light.old_ceiling"])
    await _async_look(hass)

    issue = async_issue_about(issue_registry, _issue_id(entry))
    assert issue is not None
    assert issue.translation_placeholders is not None
    assert issue.translation_placeholders["entities"].startswith(
        "- `light.old_ceiling` (renamed to `light.new_ceiling` on "
    )


async def test_a_missing_entity_without_evidence_is_not_reported(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an entity ID that is just not there is left alone.

    It may be on its way still, or be no entity at all. Shaped like one is
    not enough without a record of it being deleted or renamed.
    """
    entry = _adaptive_lighting(hass, ["light.never_seen"])
    assert hass.states.get("light.never_seen") is None, "the premise"
    assert entity_registry.async_get("light.never_seen") is None, "the premise"
    assert not entity_registry.deleted_entities, "the premise"

    await _async_look(hass)

    assert async_issue_about(issue_registry, _issue_id(entry)) is None


async def test_an_existing_action_with_a_gone_entity_id_is_not_reported(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an action named in the options is left alone.

    `notify.phone` can be the action, and that still works after an entity
    with the same ID was deleted.
    """
    hass.services.async_register("notify", "phone", lambda _call: None)
    async_delete_entity(hass, "notify.phone")
    assert {
        deleted.entity_id for deleted in entity_registry.deleted_entities.values()
    } == {"notify.phone"}, "the premise"

    entry = _adaptive_lighting(hass, ["notify.phone"])
    await _async_look(hass)

    assert async_issue_about(issue_registry, _issue_id(entry)) is None


async def test_an_action_coming_and_going_changes_the_answer(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test registering or removing the action is watched for."""
    assert EVENT_SERVICE_REGISTERED in SpookRepair.inspect_events
    assert EVENT_SERVICE_REMOVED in SpookRepair.inspect_events

    async_delete_entity(hass, "notify.phone")
    entry = _adaptive_lighting(hass, ["notify.phone"])
    await _async_look(hass)
    assert async_issue_about(issue_registry, _issue_id(entry)) is not None

    hass.services.async_register("notify", "phone", lambda _call: None)
    await _async_look(hass)
    assert async_issue_about(issue_registry, _issue_id(entry)) is None

    hass.services.async_remove("notify", "phone")
    await _async_look(hass)
    assert async_issue_about(issue_registry, _issue_id(entry)) is not None


async def test_a_notification_is_never_reported(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a deleted notification is left alone, evidence or not.

    Home Assistant gives a notification no state, so naming one points at
    nothing either way.
    """
    async_delete_entity(hass, "persistent_notification.gone")
    assert {
        deleted.entity_id for deleted in entity_registry.deleted_entities.values()
    } == {"persistent_notification.gone"}, "the premise"

    entry = _adaptive_lighting(hass, ["persistent_notification.gone"])
    await _async_look(hass)

    assert async_issue_about(issue_registry, _issue_id(entry)) is None


async def test_an_existing_entity_is_not_reported(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an entity carrying an ID that was deleted before is not reported.

    Home Assistant hands the ID of a deleted entity to the next one that
    asks, so the record can name an entity that exists again.
    """
    async_delete_entity(hass, "light.desk")
    entity_registry.async_get_or_create(
        "light", "other", "desk", suggested_object_id="desk"
    )
    assert entity_registry.async_get("light.desk") is not None, "the premise"
    assert {
        deleted.entity_id for deleted in entity_registry.deleted_entities.values()
    } == {"light.desk"}, "the premise"

    entry = _adaptive_lighting(hass, ["light.desk"])
    await _async_look(hass)

    assert async_issue_about(issue_registry, _issue_id(entry)) is None


async def test_an_entry_another_repair_reads_is_skipped(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a helper's options are left to the helper source repair.

    Reading them here too would report the same deleted sensor twice. So
    would Spook's own options, which are not another integration's.
    """
    async_delete_entity(hass, "sensor.gone")
    helper = MockConfigEntry(
        domain="derivative",
        title="Ghostly",
        options={"name": "Ghostly", "source": "sensor.gone"},
    )
    helper.add_to_hass(hass)
    spook = MockConfigEntry(domain="spook", options={"watched": ["sensor.gone"]})
    spook.add_to_hass(hass)
    repair = SpookRepair(hass)

    # pylint: disable-next=protected-access
    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    assert async_issue_about(issue_registry, _issue_id(helper)) is None
    assert async_issue_about(issue_registry, _issue_id(spook)) is None
    assert repair.last_look
    assert repair.last_look.outcome is LookOutcome.NOTHING_TO_LOOK_AT


async def test_the_issue_clears_once_the_options_are_fixed(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test picking an entity that exists takes the issue down."""
    hass.states.async_set("light.desk", "on")
    async_delete_entity(hass, "light.gone")
    entry = _adaptive_lighting(hass, ["light.gone"])
    await _async_look(hass)
    assert async_issue_about(issue_registry, _issue_id(entry)) is not None

    hass.config_entries.async_update_entry(
        entry,
        options={**entry.options, "settings": {"lights": ["light.desk"]}},
    )
    await _async_look(hass)

    assert async_issue_about(issue_registry, _issue_id(entry)) is None


async def test_an_entity_id_used_as_a_key_is_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test settings kept per entity, keyed by its entity ID, are read too."""
    async_delete_entity(hass, "light.gone")
    entry = MockConfigEntry(
        domain="some_integration",
        title="Per light",
        options={"per_light": {"light.gone": {"brightness": 40}}},
    )
    entry.add_to_hass(hass)

    await _async_look(hass)

    issue = async_issue_about(issue_registry, _issue_id(entry))
    assert issue is not None
    assert issue.translation_placeholders is not None
    assert "`light.gone`" in issue.translation_placeholders["entities"]
