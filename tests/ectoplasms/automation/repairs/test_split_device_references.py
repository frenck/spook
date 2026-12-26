"""Tests for the automation split devices repair."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import async_fire_time_changed
import pytest

from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.writing import draft_checking
from custom_components.spook.ectoplasms.automation.repairs import (
    split_device_event_triggers,
    unknown_device_references,
)
from custom_components.spook.ectoplasms.automation.repairs.split_device_references import (
    SpookRepair,
)
from tests.documentation_helpers import REFERRAL
from tests.device_registry_helpers import OLD_DEVICE_ID, split_device
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import device_registry as dr, issue_registry as ir

ISSUE = "automation_split_device_references_automation.haunted"
EVENT_TRIGGER_ISSUE = "automation_split_device_event_triggers_automation.haunted"

# No device was ever split from this one, and no device has it either.
UNKNOWN_ID = "fedcba9876543210fedcba9876543210"

# Another device that was split, for an automation naming two of them.
OTHER_OLD_ID = "00112233445566778899aabbccddeeff"


def _turn_on(device_id: Any) -> dict[str, Any]:
    """Return a step turning on the lights of a device."""
    return {"action": "light.turn_on", "target": {"device_id": device_id}}


def _automation(**config: Any) -> dict[str, Any]:
    """Return the haunted automation."""
    return {
        "automation": [
            {
                "id": "haunted",
                "alias": "Haunted",
                "triggers": [{"trigger": "event", "event_type": "haunt"}],
                "actions": [],
                **config,
            }
        ]
    }


async def _set_up(hass: HomeAssistant, **config: Any) -> None:
    """Set up the haunted automation."""
    assert await async_setup_component(hass, "automation", _automation(**config))
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "on"


async def _found(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, issue_id: str = ISSUE
) -> list[str] | None:
    """Inspect with both split device repairs, and return what one reported."""
    await SpookRepair(hass).async_inspect()
    await split_device_event_triggers.SpookRepair(hass).async_inspect()

    if (issue := async_issue_about(issue_registry, issue_id)) is None:
        return None
    return [
        line.removeprefix("- `").removesuffix("`, split into:")
        for line in next(iter(issue.translation_placeholders.values())).splitlines()
        if line.startswith("- ")
    ]


async def test_an_old_id_is_reported_as_stopping_in_2027_8(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issue names the old ID, the new device, and when it stops working."""
    device = split_device(hass, device_registry)
    await _set_up(hass, actions=[_turn_on(OLD_DEVICE_ID)])
    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_key == "automation_split_device_references"
    assert issue.breaks_in_ha_version == "2027.8.0"
    assert issue.translation_placeholders == {
        "automation": "Haunted",
        "edit": "/config/automation/edit/haunted",
        "entity_id": "automation.haunted",
        "split_devices": (
            f"- `{OLD_DEVICE_ID}`, split into:\n"
            f"  - Kitchen lamp, from Hue Bridge (`hue`): `{device.id}`"
        ),
    }
    assert (
        issue.learn_more_url == f"https://spook.boo/automation{REFERRAL}#split-devices"
    )


@pytest.mark.parametrize(
    "actions",
    [
        pytest.param([_turn_on([OLD_DEVICE_ID])], id="in a list"),
        pytest.param(
            [{"repeat": {"count": 2, "sequence": [_turn_on(OLD_DEVICE_ID)]}}],
            id="in a repeat",
        ),
        pytest.param(
            [
                {
                    "event": "spooked",
                    "event_data": {
                        "name": f"{{{{ device_attr('{OLD_DEVICE_ID}', 'name') }}}}"
                    },
                }
            ],
            id="in a template",
        ),
    ],
)
async def test_an_old_id_is_found_wherever_a_device_is_named(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
    actions: list[dict[str, Any]],
) -> None:
    """Test the same references the unknown device repair reads are read."""
    split_device(hass, device_registry)
    await _set_up(hass, actions=actions)

    assert await _found(hass, issue_registry) == [OLD_DEVICE_ID]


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
    await _set_up(hass, actions=[_turn_on(device_id)])

    assert await _found(hass, issue_registry) is None


async def test_the_device_it_was_split_into_is_left_alone(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a target on the device that is there now is fine."""
    device = split_device(hass, device_registry)
    await _set_up(hass, actions=[_turn_on(device.id)])

    assert await _found(hass, issue_registry) is None


async def test_a_disabled_step_is_left_alone(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a step that never runs is not reported."""
    split_device(hass, device_registry)
    await _set_up(hass, actions=[{**_turn_on(OLD_DEVICE_ID), "enabled": False}])

    assert await _found(hass, issue_registry) is None


async def test_each_old_id_is_reported_by_one_repair_only(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an event trigger is broken today, and the rest stops working later.

    Not both for the same use: an event trigger on the old ID already never
    fires, so it is not something that will stop working in 2027.8.
    """
    split_device(hass, device_registry)
    split_device(hass, device_registry, OTHER_OLD_ID)
    await _set_up(
        hass,
        triggers=[
            {
                "trigger": "event",
                "event_type": "hue_event",
                "event_data": {"device_id": OLD_DEVICE_ID},
            }
        ],
        actions=[_turn_on(OTHER_OLD_ID)],
    )

    assert await _found(hass, issue_registry) == [OTHER_OLD_ID]
    assert await _found(hass, issue_registry, EVENT_TRIGGER_ISSUE) == [OLD_DEVICE_ID]


async def test_an_old_id_used_in_both_places_is_in_both_issues(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the event trigger does not hide a target on the same old ID."""
    split_device(hass, device_registry)
    await _set_up(
        hass,
        triggers=[
            {
                "trigger": "event",
                "event_type": "hue_event",
                "event_data": {"device_id": OLD_DEVICE_ID},
            }
        ],
        actions=[_turn_on(OLD_DEVICE_ID)],
    )

    assert await _found(hass, issue_registry) == [OLD_DEVICE_ID]
    assert await _found(hass, issue_registry, EVENT_TRIGGER_ISSUE) == [OLD_DEVICE_ID]


async def test_the_unknown_device_repair_stays_silent(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the old ID still works today, so it is no unknown device."""
    split_device(hass, device_registry)
    await _set_up(hass, actions=[_turn_on(OLD_DEVICE_ID)])

    await unknown_device_references.SpookRepair(hass).async_inspect()

    assert (
        async_issue_about(
            issue_registry, "automation_unknown_device_references_automation.haunted"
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
    await _set_up(hass, actions=[_turn_on(OLD_DEVICE_ID)])
    assert await _found(hass, issue_registry) == [OLD_DEVICE_ID]

    repair = SpookRepair(hass)
    await repair.async_activate()

    with patch(
        "homeassistant.config.load_yaml_config_file",
        autospec=True,
        return_value=_automation(actions=[_turn_on(device.id)]),
    ):
        await hass.services.async_call("automation", "reload", blocking=True)
    await hass.async_block_till_done()

    # The look after a reload is debounced.
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
    await hass.async_block_till_done()

    assert async_issue_about(issue_registry, ISSUE) is None
    await repair.async_deactivate()


async def test_a_draft_is_checked_for_split_devices(
    hass: HomeAssistant, device_registry: dr.DeviceRegistry
) -> None:
    """Test a draft automation is asked about its devices like a saved one."""
    split_device(hass, device_registry)

    found = await draft_checking.async_check_draft(
        hass,
        "automation",
        {
            "triggers": [
                {
                    "trigger": "event",
                    "event_type": "hue_event",
                    "event_data": {"device_id": OLD_DEVICE_ID},
                }
            ],
            "actions": [_turn_on(OLD_DEVICE_ID)],
        },
    )

    assert found["split_device_event_triggers"] == [OLD_DEVICE_ID]
    assert found["split_devices"] == [OLD_DEVICE_ID]
    assert "devices" not in found
