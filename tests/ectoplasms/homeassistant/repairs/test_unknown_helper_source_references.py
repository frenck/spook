"""Tests for the table-driven unknown helper source references repair."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry
import pytest

from custom_components.spook import repairs
from custom_components.spook.references.entity_filtering import (
    async_setup_all_entity_ids_cache_invalidation,
)
from custom_components.spook.ectoplasms.homeassistant.repairs.unknown_helper_source_references import (
    SpookRepair,
)
from custom_components.spook.repairs import (
    HelperUnknownSourcesFixFlow,
    LookOutcome,
    async_create_fix_flow,
)
from tests.repair_helpers import (
    async_delete_entity,
    async_forget_deleted_entities,
    async_issue_about,
    wire_fix_flow,
)

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import entity_registry as er, issue_registry as ir


def _issue_id(entry: MockConfigEntry) -> str:
    """Return the Spook issue ID for a helper config entry."""
    return f"unknown_helper_source_references_{entry.entry_id}"


@pytest.mark.parametrize(
    ("helper_domain", "options"),
    [
        pytest.param(
            "derivative",
            {"name": "Ghostly", "source": "sensor.ghost"},
            id="single-key-source",
        ),
        pytest.param(
            "generic_thermostat",
            {"name": "Ghostly", "target_sensor": "sensor.ghost", "heater": "switch.x"},
            id="multi-key",
        ),
    ],
)
async def test_unknown_source_creates_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    helper_domain: str,
    options: dict[str, Any],
) -> None:
    """Test a helper referencing a nonexistent source is reported."""
    entry = MockConfigEntry(domain=helper_domain, title="Ghostly", options=options)
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(issue_registry, _issue_id(entry))
    assert issue
    assert issue.translation_placeholders
    assert "sensor.ghost" in issue.translation_placeholders["sources"]
    assert issue.translation_placeholders["domain"] == helper_domain


async def test_known_source_creates_no_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a helper referencing an existing entity is not reported."""
    hass.states.async_set("sensor.real", "1")

    entry = MockConfigEntry(
        domain="derivative",
        title="Fine",
        options={"name": "Fine", "source": "sensor.real"},
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    assert async_issue_about(issue_registry, _issue_id(entry)) is None


async def test_source_stored_as_registry_id_is_resolved(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test sources stored as registry IDs resolve to their entity ID.

    Some helpers (like switch_as_x) store the registry ID rather than the
    entity ID; a live one must not be reported, a dead one must be.
    """
    live = entity_registry.async_get_or_create("sensor", "demo", "live")
    hass.states.async_set(live.entity_id, "1")

    live_entry = MockConfigEntry(
        domain="derivative",
        title="Live",
        options={"name": "Live", "source": live.id},
    )
    live_entry.add_to_hass(hass)

    dead_entry = MockConfigEntry(
        domain="derivative",
        title="Dead",
        options={"name": "Dead", "source": "deleted-registry-id"},
    )
    dead_entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    assert async_issue_about(issue_registry, _issue_id(live_entry)) is None
    assert async_issue_about(issue_registry, _issue_id(dead_entry))


async def test_unrelated_config_entries_are_ignored(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test config entries outside the helper table are not inspected."""
    entry = MockConfigEntry(
        domain="hue",
        title="Bridge",
        options={"source": "sensor.ghost"},
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    assert async_issue_about(issue_registry, _issue_id(entry)) is None


async def test_bayesian_observation_subentry_is_inspected(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test bayesian observations, stored as config subentries, are checked."""
    entry = MockConfigEntry(
        domain="bayesian",
        title="Ghostly",
        options={"name": "Ghostly"},
        subentries_data=[
            {
                "subentry_type": "observation",
                "title": "Ghost seen",
                "unique_id": None,
                "data": {"entity_id": "sensor.ghost", "platform": "state"},
            },
        ],
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(issue_registry, _issue_id(entry))
    assert issue
    assert issue.translation_placeholders
    assert "sensor.ghost" in issue.translation_placeholders["sources"]


async def test_bayesian_without_subentries_does_not_crash(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a bayesian entry with no observation subentries is fine."""
    entry = MockConfigEntry(
        domain="bayesian",
        title="Odd",
        options={"name": "Odd"},
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    assert async_issue_about(issue_registry, _issue_id(entry)) is None


async def test_issue_is_fixable_with_config_entry_data(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issue is fixable and carries the config entry id."""
    entry = MockConfigEntry(
        domain="derivative",
        title="Ghostly",
        options={"name": "Ghostly", "source": "sensor.ghost"},
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(issue_registry, _issue_id(entry))
    assert issue
    assert issue.is_fixable
    assert issue.data
    assert issue.data["helper_config_entry_id"] == entry.entry_id


async def test_fix_flow_remove_deletes_helper(
    hass: HomeAssistant,
) -> None:
    """Test the remove option removes the whole helper config entry."""
    async_delete_entity(hass, "sensor.ghost")
    entry = MockConfigEntry(
        domain="derivative",
        title="Ghostly",
        options={"name": "Ghostly", "source": "sensor.ghost"},
    )
    entry.add_to_hass(hass)

    flow = await async_create_fix_flow(
        hass,
        _issue_id(entry),
        {"helper_config_entry_id": entry.entry_id, "helper": "Ghostly"},
    )
    assert isinstance(flow, HelperUnknownSourcesFixFlow)
    flow.hass = hass
    flow.data = {
        "helper_config_entry_id": entry.entry_id,
        "helper_unknown_sources": "sensor.ghost",
        "helper_configured_sources": "sensor.ghost",
    }

    result = await flow.async_step_remove()

    assert result["type"] == "create_entry"
    assert hass.config_entries.async_get_entry(entry.entry_id) is None


async def test_menu_warns_when_used_by_automation(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the menu warns, honestly, when the helper is still in use."""
    entry = MockConfigEntry(domain="derivative", title="Ghostly")
    entry.add_to_hass(hass)
    reg = entity_registry.async_get_or_create(
        "sensor", "derivative", "x", config_entry=entry
    )
    monkeypatch.setattr(
        repairs,
        "async_referencing",
        lambda _hass, domain, _kind, eid: (
            ["automation.a"] if (domain, eid) == ("automation", reg.entity_id) else []
        ),
    )

    flow = HelperUnknownSourcesFixFlow()
    flow.hass = hass
    flow.data = {"helper_config_entry_id": entry.entry_id, "helper": "Ghostly"}

    menu = await flow.async_step_init()
    usage = menu["description_placeholders"]["usage"]
    assert "1 automation" in usage
    assert "Spook will then point out" in usage


async def test_menu_reports_when_unused(
    hass: HomeAssistant,
) -> None:
    """Test the menu states the helper is unused when it is."""
    entry = MockConfigEntry(domain="derivative", title="Ghostly")
    entry.add_to_hass(hass)

    flow = HelperUnknownSourcesFixFlow()
    flow.hass = hass
    flow.data = {"helper_config_entry_id": entry.entry_id, "helper": "Ghostly"}

    menu = await flow.async_step_init()
    usage = menu["description_placeholders"]["usage"]
    assert usage == "It is not used by any automation or script."


async def test_a_helper_whose_source_came_back_is_kept(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the button does not delete a helper that works again.

    It deletes the whole helper, so it looks again first. The source being
    back, or the helper being pointed at one that works, means it stays.
    """
    # Spook sets this up on start; without it the source coming back is
    # never seen.
    async_setup_all_entity_ids_cache_invalidation(hass)
    entry = MockConfigEntry(
        domain="derivative",
        title="Ghostly",
        options={"name": "Ghostly", "source": "sensor.ghost"},
    )
    entry.add_to_hass(hass)
    await SpookRepair(hass).async_inspect()
    issue = async_issue_about(issue_registry, _issue_id(entry))
    assert issue

    flow = HelperUnknownSourcesFixFlow()
    flow.hass = hass
    flow.data = issue.data
    hass.states.async_set("sensor.ghost", "1")
    result = await flow.async_step_remove()

    assert result["type"] == "abort"
    assert result["reason"] == "changed"
    assert hass.config_entries.async_get_entry(entry.entry_id) is not None


async def test_a_helper_still_broken_as_shown_is_removed(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issue carries what the fix checks, and the fix then acts."""
    async_delete_entity(hass, "sensor.ghost")
    entry = MockConfigEntry(
        domain="derivative",
        title="Ghostly",
        options={"name": "Ghostly", "source": "sensor.ghost"},
    )
    entry.add_to_hass(hass)
    await SpookRepair(hass).async_inspect()
    issue = async_issue_about(issue_registry, _issue_id(entry))
    assert issue

    flow = HelperUnknownSourcesFixFlow()
    flow.hass = hass
    flow.data = issue.data
    result = await flow.async_step_remove()

    assert result["type"] == "create_entry"
    assert hass.config_entries.async_get_entry(entry.entry_id) is None


async def test_a_helper_given_another_source_since_is_kept(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a helper changed since it was shown is not the one to delete.

    Still missing the source the issue named, but given a working one as
    well. Somebody is busy with it, and deleting it would undo that.
    """
    hass.states.async_set("sensor.heater", "on")
    entry = MockConfigEntry(
        domain="generic_thermostat",
        title="Thermostat",
        options={"name": "Thermostat", "target_sensor": "sensor.ghost"},
    )
    entry.add_to_hass(hass)
    await SpookRepair(hass).async_inspect()
    issue = async_issue_about(issue_registry, _issue_id(entry))
    assert issue

    flow = HelperUnknownSourcesFixFlow()
    flow.hass = hass
    flow.data = issue.data
    hass.config_entries.async_update_entry(
        entry, options={**entry.options, "heater": "sensor.heater"}
    )
    result = await flow.async_step_remove()

    assert result["type"] == "abort"
    assert result["reason"] == "changed"
    assert hass.config_entries.async_get_entry(entry.entry_id) is not None


def _thermostat(hass: HomeAssistant, **sources: str) -> MockConfigEntry:
    """Add a thermostat helper with these sources."""
    entry = MockConfigEntry(
        domain="generic_thermostat",
        title="Thermostat",
        options={"name": "Thermostat", **sources},
    )
    entry.add_to_hass(hass)
    return entry


async def _flow_for_the_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    entry: MockConfigEntry,
) -> HelperUnknownSourcesFixFlow:
    """Look, and return the fix flow of the issue raised about the helper."""
    await SpookRepair(hass).async_inspect()
    issue = async_issue_about(issue_registry, _issue_id(entry))
    assert issue

    flow = wire_fix_flow(hass, HelperUnknownSourcesFixFlow(), issue.issue_id)
    flow.data = issue.data
    return flow


async def test_a_source_that_may_not_be_up_yet_gets_no_remove_button(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a helper whose source Home Assistant never deleted is kept.

    A YAML sensor without a unique ID whose platform is still retrying has
    no state and no registry entry. So has one that is gone. Deleting a
    working helper on that is a guess.
    """
    entry = MockConfigEntry(
        domain="derivative",
        title="Ghostly",
        options={"name": "Ghostly", "source": "sensor.not_up_yet"},
    )
    entry.add_to_hass(hass)

    flow = await _flow_for_the_issue(hass, issue_registry, entry)
    menu = await flow.async_step_init()
    result = await flow.async_step_remove()

    assert menu["menu_options"] == ["manage", "ignore"]
    assert result["type"] == "abort"
    assert result["reason"] == "changed"
    assert hass.config_entries.async_get_entry(entry.entry_id) is not None


@pytest.mark.parametrize("as_registry_id", [False, True])
async def test_a_source_deleted_from_home_assistant_can_be_removed(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    as_registry_id: bool,  # noqa: FBT001
) -> None:
    """Test a helper whose source was deleted keeps its remove button.

    A registry ID that no longer resolves is proof on its own: only a
    registered entity is ever handed one.
    """
    deleted = async_delete_entity(hass, "sensor.gone")
    entry = MockConfigEntry(
        domain="derivative",
        title="Ghostly",
        options={
            "name": "Ghostly",
            "source": deleted.id if as_registry_id else "sensor.gone",
        },
    )
    entry.add_to_hass(hass)

    flow = await _flow_for_the_issue(hass, issue_registry, entry)
    menu = await flow.async_step_init()
    result = await flow.async_step_remove()

    assert menu["menu_options"] == ["remove", "manage", "ignore"]
    assert result["type"] == "create_entry"
    assert hass.config_entries.async_get_entry(entry.entry_id) is None


async def test_a_helper_with_one_source_not_proven_gone_is_kept(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the helper goes only when every one of its missing sources went.

    The button deletes the whole helper, not the one source. One source
    deleted and one that may just not be up yet is a helper that may work
    again in a minute.
    """
    async_delete_entity(hass, "switch.gone")
    entry = _thermostat(hass, heater="switch.gone", target_sensor="sensor.not_up_yet")

    flow = await _flow_for_the_issue(hass, issue_registry, entry)
    menu = await flow.async_step_init()
    result = await flow.async_step_remove()

    assert menu["menu_options"] == ["manage", "ignore"]
    assert result["type"] == "abort"
    assert result["reason"] == "changed"
    assert hass.config_entries.async_get_entry(entry.entry_id) is not None


async def test_a_helper_whose_source_home_assistant_forgot_deleting_stays(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the proof is asked for again when the button is pressed."""
    async_delete_entity(hass, "switch.gone")
    entry = _thermostat(hass, heater="switch.gone")
    flow = await _flow_for_the_issue(hass, issue_registry, entry)

    async_forget_deleted_entities(hass, freezer)
    result = await flow.async_step_remove()

    assert result["type"] == "abort"
    assert result["reason"] == "changed"
    assert hass.config_entries.async_get_entry(entry.entry_id) is not None


async def test_no_helper_it_reads_is_nothing_to_look_at(hass: HomeAssistant) -> None:
    """Test a home without a helper of the kinds it reads has nothing to judge.

    A config entry of another integration does not count.
    """
    MockConfigEntry(domain="hue", title="Bridge").add_to_hass(hass)
    repair = SpookRepair(hass)

    # pylint: disable-next=protected-access
    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    assert repair.last_look
    assert repair.last_look.outcome is LookOutcome.NOTHING_TO_LOOK_AT


async def test_a_helper_with_nothing_wrong_is_fine(hass: HomeAssistant) -> None:
    """Test a helper whose source exists is a look that went fine."""
    hass.states.async_set("sensor.real", "1")
    MockConfigEntry(
        domain="derivative",
        title="Real",
        options={"name": "Real", "source": "sensor.real"},
    ).add_to_hass(hass)
    repair = SpookRepair(hass)

    # pylint: disable-next=protected-access
    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    assert repair.last_look
    assert repair.last_look.outcome is LookOutcome.FINE
