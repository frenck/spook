"""Tests for the automation event triggers on split devices repair."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import async_fire_time_changed
import pytest

from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.ectoplasms.automation.repairs import (
    unknown_device_references,
)
from custom_components.spook.ectoplasms.automation.repairs.split_device_event_triggers import (
    SpookRepair,
)
from tests.documentation_helpers import REFERRAL
from tests.device_registry_helpers import OLD_DEVICE_ID, split_device
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import device_registry as dr, issue_registry as ir

ISSUE = "automation_split_device_event_triggers_automation.haunted"

# No device was ever split from this one, and no device has it either.
UNKNOWN_ID = "fedcba9876543210fedcba9876543210"


def _event_trigger(device_id: Any, **config: Any) -> dict[str, Any]:
    """Return an event trigger filtering on a device."""
    return {
        "trigger": "event",
        "event_type": "hue_event",
        "event_data": {"device_id": device_id},
        **config,
    }


def _automation(**config: Any) -> dict[str, Any]:
    """Return the haunted automation."""
    # Written the old way, under `trigger`, it cannot have `triggers` too.
    triggers = (
        {}
        if "trigger" in config
        else {"triggers": [{"trigger": "event", "event_type": "haunt"}]}
    )
    return {
        "automation": [
            {"id": "haunted", "alias": "Haunted", **triggers, "actions": [], **config}
        ]
    }


async def _set_up(hass: HomeAssistant, **config: Any) -> None:
    """Set up the haunted automation."""
    assert await async_setup_component(hass, "automation", _automation(**config))
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "on"


async def _found(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> list[str] | None:
    """Inspect, and return the old IDs reported, or `None` without an issue."""
    await SpookRepair(hass).async_inspect()

    if (issue := async_issue_about(issue_registry, ISSUE)) is None:
        return None
    return [
        line.removeprefix("- `").removesuffix("`, split into:")
        for line in issue.translation_placeholders[
            "split_device_event_triggers"
        ].splitlines()
        if line.startswith("- ")
    ]


async def test_an_event_trigger_on_an_old_id_is_reported(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issue names the old ID, and the device that replaced it."""
    device = split_device(hass, device_registry)
    await _set_up(hass, triggers=[_event_trigger(OLD_DEVICE_ID)])

    assert await _found(hass, issue_registry) == [OLD_DEVICE_ID]

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_key == "automation_split_device_event_triggers"
    # It is broken today, not some time later.
    assert issue.breaks_in_ha_version is None
    assert issue.translation_placeholders == {
        "automation": "Haunted",
        "edit": "/config/automation/edit/haunted",
        "entity_id": "automation.haunted",
        "split_device_event_triggers": (
            f"- `{OLD_DEVICE_ID}`, split into:\n"
            f"  - Kitchen lamp, from Hue Bridge (`hue`): `{device.id}`"
        ),
    }
    assert (
        issue.learn_more_url
        == f"https://spook.boo/automation{REFERRAL}#event-triggers-on-split-devices"
    )


async def test_the_name_given_to_the_device_is_used(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the device is named the way its owner named it."""
    device = split_device(hass, device_registry)
    device_registry.async_update_device(device.id, name_by_user="Lamp by the sink")
    await _set_up(hass, triggers=[_event_trigger(OLD_DEVICE_ID)])
    await _found(hass, issue_registry)

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert (
        f"  - Lamp by the sink, from Hue Bridge (`hue`): `{device.id}`"
        in (issue.translation_placeholders["split_device_event_triggers"])
    )


@pytest.mark.parametrize(
    "config",
    [
        pytest.param({"triggers": [_event_trigger([OLD_DEVICE_ID])]}, id="in a list"),
        pytest.param({"trigger": [_event_trigger(OLD_DEVICE_ID)]}, id="under trigger"),
        pytest.param(
            {
                "actions": [
                    {"wait_for_trigger": [_event_trigger(OLD_DEVICE_ID)]},
                ]
            },
            id="waited for",
        ),
        pytest.param(
            {
                "actions": [
                    {
                        "choose": [
                            {
                                "conditions": [],
                                "sequence": [
                                    {"wait_for_trigger": _event_trigger(OLD_DEVICE_ID)}
                                ],
                            }
                        ]
                    },
                ]
            },
            id="waited for in a choice",
        ),
    ],
)
async def test_an_old_id_is_found_wherever_an_event_trigger_is(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
    config: dict[str, Any],
) -> None:
    """Test every event trigger is read: the automation's own and the waited for."""
    split_device(hass, device_registry)
    await _set_up(hass, **config)

    assert await _found(hass, issue_registry) == [OLD_DEVICE_ID]


@pytest.mark.parametrize(
    "config",
    [
        pytest.param(
            {"variables": {"saved": _event_trigger(OLD_DEVICE_ID)}},
            id="in variables",
        ),
        pytest.param(
            {
                "actions": [
                    {"action": "test.haunt", "data": _event_trigger(OLD_DEVICE_ID)}
                ]
            },
            id="in action data",
        ),
        pytest.param(
            {
                "actions": [
                    {"event": "haunt", "event_data": _event_trigger(OLD_DEVICE_ID)}
                ]
            },
            id="in a fired event",
        ),
        pytest.param(
            {
                "actions": [
                    {
                        "repeat": {
                            "for_each": [_event_trigger(OLD_DEVICE_ID)],
                            "sequence": [],
                        }
                    }
                ]
            },
            id="in repeat values",
        ),
    ],
)
async def test_what_only_looks_like_an_event_trigger_is_left_alone(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
    config: dict[str, Any],
) -> None:
    """Test a mapping shaped like an event trigger is no trigger in data.

    Nothing waits on it, so nothing is broken.
    """
    split_device(hass, device_registry)
    await _set_up(hass, **config)

    assert await _found(hass, issue_registry) is None


@pytest.mark.parametrize(
    "device_id",
    [
        pytest.param(UNKNOWN_ID, id="unknown"),
        pytest.param("{{ 'not' ~ 'known' }}", id="template"),
        pytest.param("00:17:88:01:0b:2c:3d:4e", id="Zigbee address"),
        pytest.param("ev1527_0ddf80_0e", id="RFLink address"),
    ],
)
async def test_what_is_no_old_id_is_left_alone(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
    device_id: str,
) -> None:
    """Test only an ID Home Assistant says a device was split from is reported.

    An unknown device is for the unknown device repair, and a `device_id`
    an integration makes up itself never was a device of Home Assistant.
    """
    split_device(hass, device_registry)
    await _set_up(hass, triggers=[_event_trigger(device_id)])

    assert await _found(hass, issue_registry) is None


async def test_the_device_it_was_split_into_is_left_alone(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an event trigger on the device that is there now is fine."""
    device = split_device(hass, device_registry)
    await _set_up(hass, triggers=[_event_trigger(device.id)])

    assert await _found(hass, issue_registry) is None


async def test_a_disabled_trigger_is_left_alone(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a trigger that is switched off is not reported: it never fires anyway."""
    split_device(hass, device_registry)
    await _set_up(
        hass,
        triggers=[
            {"trigger": "event", "event_type": "haunt"},
            _event_trigger(OLD_DEVICE_ID, enabled=False),
        ],
    )

    assert await _found(hass, issue_registry) is None


async def test_the_unknown_device_repair_stays_silent(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the old ID is reported once, by this repair, not as unknown too."""
    split_device(hass, device_registry)
    await _set_up(
        hass,
        triggers=[_event_trigger(OLD_DEVICE_ID)],
        actions=[{"wait_for_trigger": [_event_trigger(OLD_DEVICE_ID)]}],
    )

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
    """Test the issue goes once the trigger names the device that replaced it."""
    device = split_device(hass, device_registry)
    await _set_up(hass, triggers=[_event_trigger(OLD_DEVICE_ID)])
    assert await _found(hass, issue_registry) == [OLD_DEVICE_ID]

    repair = SpookRepair(hass)
    await repair.async_activate()

    with patch(
        "homeassistant.config.load_yaml_config_file",
        autospec=True,
        return_value=_automation(triggers=[_event_trigger(device.id)]),
    ):
        await hass.services.async_call("automation", "reload", blocking=True)
    await hass.async_block_till_done()

    # The look after a reload is debounced.
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
    await hass.async_block_till_done()

    assert async_issue_about(issue_registry, ISSUE) is None
    await repair.async_deactivate()


async def test_a_split_device_going_away_clears_the_issue(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the repair hears about the device registry, and looks again.

    With the device it was split into gone, the old ID stands for nothing
    anymore. That makes it an unknown device, which is another repair.
    """
    device = split_device(hass, device_registry)
    await _set_up(hass, triggers=[_event_trigger(OLD_DEVICE_ID)])

    repair = SpookRepair(hass)
    await repair.async_activate()
    await repair.async_inspect()
    assert async_issue_about(issue_registry, ISSUE)

    device_registry.async_remove_device(device.id)
    await hass.async_block_till_done()
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
    await hass.async_block_till_done()

    assert async_issue_about(issue_registry, ISSUE) is None
    await repair.async_deactivate()


async def test_renaming_the_new_device_renames_it_in_the_issue(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issue follows a new name for the device it names."""
    device = split_device(hass, device_registry)
    await _set_up(hass, triggers=[_event_trigger(OLD_DEVICE_ID)])

    repair = SpookRepair(hass)
    await repair.async_activate()
    await repair.async_inspect()

    device_registry.async_update_device(device.id, name_by_user="Lamp by the sink")
    await hass.async_block_till_done()
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
    await hass.async_block_till_done()

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert (
        "Lamp by the sink"
        in (issue.translation_placeholders["split_device_event_triggers"])
    )
    await repair.async_deactivate()
