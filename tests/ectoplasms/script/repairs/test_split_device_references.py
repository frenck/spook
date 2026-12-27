"""Tests for the script split devices repair."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import async_fire_time_changed
import pytest

from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.writing import draft_checking
from custom_components.spook.ectoplasms.script.repairs import (
    unknown_device_references,
)
from custom_components.spook.ectoplasms.script.repairs.split_device_references import (
    SpookRepair,
)
from tests.documentation_helpers import REFERRAL
from tests.device_registry_helpers import OLD_DEVICE_ID, split_device
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import device_registry as dr, issue_registry as ir

ISSUE = "script_split_device_references_script.haunted"

# No device was ever split from this one, and no device has it either.
UNKNOWN_ID = "fedcba9876543210fedcba9876543210"


def _turn_on(device_id: Any) -> dict[str, Any]:
    """Return a step turning on the lights of a device."""
    return {"action": "light.turn_on", "target": {"device_id": device_id}}


def _wait_for_event_from(device_id: str) -> dict[str, Any]:
    """Return a step waiting for an event from a device."""
    return {
        "wait_for_trigger": [
            {
                "trigger": "event",
                "event_type": "hue_event",
                "event_data": {"device_id": device_id},
            }
        ]
    }


def _script(sequence: list[Any]) -> dict[str, Any]:
    """Return the haunted script."""
    return {"script": {"haunted": {"alias": "Haunted", "sequence": sequence}}}


async def _found(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, sequence: list[Any]
) -> list[str] | None:
    """Set up the haunted script, inspect it, and return the old IDs reported."""
    assert await async_setup_component(hass, "script", _script(sequence))
    await hass.async_block_till_done()
    assert hass.states.get("script.haunted")

    await SpookRepair(hass).async_inspect()

    if (issue := async_issue_about(issue_registry, ISSUE)) is None:
        return None
    return [
        line.removeprefix("- `").removesuffix("`, split into:")
        for line in issue.translation_placeholders["split_devices"].splitlines()
        if line.startswith("- ")
    ]


async def test_an_old_id_is_reported_as_stopping_in_2027_8(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issue names the old ID, the new device, and when it stops working."""
    device = split_device(hass, device_registry)

    assert await _found(hass, issue_registry, [_turn_on(OLD_DEVICE_ID)]) == [
        OLD_DEVICE_ID
    ]

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_key == "script_split_device_references"
    assert issue.breaks_in_ha_version == "2027.8.0"
    assert issue.translation_placeholders == {
        "script": "Haunted",
        "edit": "/config/script/edit/haunted",
        "entity_id": "script.haunted",
        "split_devices": (
            f"- `{OLD_DEVICE_ID}`, split into:\n"
            f"  - Kitchen lamp, from Hue Bridge (`hue`): `{device.id}`"
        ),
    }
    assert issue.learn_more_url == f"https://spook.boo/script{REFERRAL}#split-devices"


@pytest.mark.parametrize(
    "device_id",
    [
        pytest.param(UNKNOWN_ID, id="unknown"),
        pytest.param("{{ 'not' ~ 'known' }}", id="template"),
        pytest.param("ev1527_0ddf80_0e", id="RFLink address"),
    ],
)
async def test_what_is_no_old_id_is_left_alone(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
    device_id: str,
) -> None:
    """Test only an ID Home Assistant says a device was split from is reported."""
    split_device(hass, device_registry)

    assert await _found(hass, issue_registry, [_turn_on(device_id)]) is None


async def test_the_device_it_was_split_into_is_left_alone(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a target on the device that is there now is fine."""
    device = split_device(hass, device_registry)

    assert await _found(hass, issue_registry, [_turn_on(device.id)]) is None


async def test_an_event_trigger_waited_for_is_left_alone(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a wait on an event from the old ID is not said to stop working later.

    It already never ends with that event, so "will stop working in 2027.8"
    would be wrong.
    """
    split_device(hass, device_registry)

    assert (
        await _found(hass, issue_registry, [_wait_for_event_from(OLD_DEVICE_ID)])
        is None
    )


async def test_the_unknown_device_repair_stays_silent(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the old ID still works today, so it is no unknown device."""
    split_device(hass, device_registry)
    # The wait does not hide the target on the same old ID.
    assert await _found(
        hass,
        issue_registry,
        [_turn_on(OLD_DEVICE_ID), _wait_for_event_from(OLD_DEVICE_ID)],
    ) == [OLD_DEVICE_ID]

    await unknown_device_references.SpookRepair(hass).async_inspect()

    assert (
        async_issue_about(
            issue_registry, "script_unknown_device_references_script.haunted"
        )
        is None
    )


async def test_picking_the_new_device_clears_the_issue(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issue goes once the step names the device that replaced it."""
    device = split_device(hass, device_registry)
    assert await _found(hass, issue_registry, [_turn_on(OLD_DEVICE_ID)]) == [
        OLD_DEVICE_ID
    ]

    repair = SpookRepair(hass)
    await repair.async_activate()

    with patch(
        "homeassistant.config.load_yaml_config_file",
        autospec=True,
        return_value=_script([_turn_on(device.id)]),
    ):
        await hass.services.async_call("script", "reload", blocking=True)
    await hass.async_block_till_done()

    # The look after a reload is debounced.
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
    await hass.async_block_till_done()

    assert async_issue_about(issue_registry, ISSUE) is None
    await repair.async_deactivate()


async def test_a_draft_is_checked_for_split_devices(
    hass: HomeAssistant, device_registry: dr.DeviceRegistry
) -> None:
    """Test a draft script is asked about its devices like a saved one."""
    split_device(hass, device_registry)

    found = await draft_checking.async_check_draft(
        hass, "script", {"sequence": [_turn_on(OLD_DEVICE_ID)]}
    )

    assert found["split_devices"] == [OLD_DEVICE_ID]
    assert "devices" not in found
