"""Tests for unknown devices in template helpers."""

# The cleanup round is what an issue keyed to its findings needs looking at,
# and there is no public way to it.
# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook.ectoplasms.template.repairs.unknown_device_references import (
    SpookRepair,
)
from tests.device_registry_helpers import OLD_DEVICE_ID, split_device
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import (
        device_registry as dr,
        entity_registry as er,
        issue_registry as ir,
    )

GONE = "0123456789abcdef0123456789abcdef"
ALSO_GONE = "fedcba9876543210fedcba9876543210"


def _lookup(device_id: str = GONE) -> str:
    """Return a template that looks a device up."""
    return f"{{{{ device_entities('{device_id}') | count }}}}"


def _sensor(hass: HomeAssistant, state: str, **options: Any) -> MockConfigEntry:
    """Add a template sensor helper, the way the UI stores one."""
    entry = MockConfigEntry(
        domain="template",
        title="Haunted",
        options={
            "name": "Haunted",
            "template_type": "sensor",
            "state": state,
            **options,
        },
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


def _light_device(hass: HomeAssistant, device_registry: dr.DeviceRegistry) -> str:
    """Add a device, and return its ID."""
    entry = MockConfigEntry(domain="light", title="Lights")
    entry.add_to_hass(hass)
    return device_registry.async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("light", "kitchen")}
    ).id


def _issue(
    issue_registry: ir.IssueRegistry, entry: MockConfigEntry
) -> ir.IssueEntry | None:
    """Return the issue about a helper, if there is one."""
    return async_issue_about(issue_registry, f"{SpookRepair.repair}_{entry.entry_id}")


def _listed(issue_registry: ir.IssueRegistry, entry: MockConfigEntry) -> str:
    """Return what the issue about a helper lists."""
    issue = _issue(issue_registry, entry)
    assert issue
    assert issue.translation_placeholders
    return issue.translation_placeholders["devices"]


async def test_template_helper_is_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a template helper looking up a device that is not there."""
    entry = _sensor(hass, _lookup())

    await SpookRepair(hass).async_inspect()

    issue = _issue(issue_registry, entry)
    assert issue
    assert issue.translation_key == SpookRepair.repair
    assert issue.issue_domain == "template"
    assert (
        issue.learn_more_url == "https://spook.boo/template#unknown-referenced-devices"
    )
    assert issue.translation_placeholders == {
        "devices": f"- `{GONE}`",
        "helper": "Haunted",
        "edit": "/config/helpers",
        "entity_id": entry.entry_id,
    }


async def test_actions_of_a_helper_are_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the targets, device actions and templates of a helper are read."""
    entry = _switch(
        hass,
        [
            {"action": "light.turn_on", "target": {"device_id": GONE}},
            {"wait_template": _lookup(ALSO_GONE)},
            {
                "device_id": "00000000000000000000000000000000",
                "domain": "light",
                "entity_id": "light.kitchen",
                "type": "turn_on",
            },
        ],
    )

    await SpookRepair(hass).async_inspect()

    assert _listed(issue_registry, entry) == (
        f"- `00000000000000000000000000000000`\n- `{GONE}`\n- `{ALSO_GONE}`"
    )


async def test_helper_linked_to_a_removed_device(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    device_registry: dr.DeviceRegistry,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a helper linked to a device that is gone is reported.

    The premise: Home Assistant sets the helper up all the same, and it
    works. Only the link to its device is gone, without a word.
    """
    device_id = _light_device(hass, device_registry)
    entry = _sensor(hass, "{{ 1 }}", device_id=device_id)
    device_registry.async_remove_device(device_id)

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    state = hass.states.get("sensor.haunted")
    assert state
    assert state.state == "1"
    registered = entity_registry.async_get("sensor.haunted")
    assert registered
    assert registered.device_id is None

    await SpookRepair(hass).async_inspect()

    assert _listed(issue_registry, entry) == f"- `{device_id}`"


async def test_helper_linked_to_a_device_that_is_there(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    device_registry: dr.DeviceRegistry,
) -> None:
    """Test a helper linked to a device that exists is left alone."""
    device_id = _light_device(hass, device_registry)
    entry = _sensor(hass, _lookup(device_id), device_id=device_id)

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, entry) is None


async def test_helper_linked_to_a_split_device(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    device_registry: dr.DeviceRegistry,
) -> None:
    """Test a helper linked to a device Home Assistant split is left alone.

    The ID it had still works, and Home Assistant raises an issue of its
    own for a helper linked to one. Reported here as well, the two would
    double up.
    """
    split_device(hass, device_registry)
    entry = _sensor(hass, _lookup(OLD_DEVICE_ID), device_id=OLD_DEVICE_ID)

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, entry) is None


async def test_disabled_steps_of_a_helper_are_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test what only a disabled step of a helper names is left out."""
    entry = _switch(
        hass,
        [
            {
                "action": "light.turn_on",
                "target": {"device_id": GONE},
                "enabled": False,
            },
            {"wait_template": _lookup(), "enabled": False},
        ],
    )

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, entry) is None


async def test_issue_goes_once_fixed(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issue about a helper is cleared once it names no such device."""
    entry = _sensor(hass, _lookup())

    inspecting = SpookRepair(hass)
    await inspecting._async_inspect_with_cleanup()
    assert _issue(issue_registry, entry)

    hass.config_entries.async_update_entry(
        entry, options={**entry.options, "state": "1"}
    )

    await inspecting._async_inspect_with_cleanup()
    assert _issue(issue_registry, entry) is None
