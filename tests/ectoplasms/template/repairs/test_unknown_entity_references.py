"""Tests for the template helper unknown entity references repair."""

# The cleanup round is what an issue keyed to its findings needs looking at,
# and there is no public way to it.
# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

import gc
from typing import TYPE_CHECKING

from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook.ectoplasms.template.configuration import (
    _OPTIONS_TO_READ,
    options_to_read,
)
from custom_components.spook.ectoplasms.template.repairs.unknown_entity_references import (
    SpookRepair,
)
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import entity_registry as er, issue_registry as ir


async def test_unknown_entity_in_template_creates_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a template helper referencing a nonexistent entity is reported."""
    entry = MockConfigEntry(
        domain="template",
        title="Ghostly sensor",
        options={
            "name": "Ghostly sensor",
            "template_type": "sensor",
            "state": "{{ states('sensor.ghost') | float + 1 }}",
            "availability": "{{ has_value('binary_sensor.also_ghost') }}",
        },
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(
        issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
    )
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["entities"] == (
        "- `binary_sensor.also_ghost`\n- `sensor.ghost`"
    )


async def test_the_helper_is_not_told_it_meant_itself(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the closest name being the helper's own is not suggested.

    `sensor.daily_power_peak` is close to `sensor.daily_power`, which is the
    helper the template is in. Issue #1967.
    """
    entry = MockConfigEntry(
        domain="template",
        title="Daily power",
        options={
            "name": "Daily power",
            "template_type": "sensor",
            "state": "{{ states('sensor.daily_power_peak') | float(0) }}",
        },
    )
    entry.add_to_hass(hass)
    entity_registry.async_get_or_create(
        "sensor",
        "template",
        entry.entry_id,
        suggested_object_id="daily_power",
        config_entry=entry,
    )
    hass.states.async_set("sensor.daily_power", "21")

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(
        issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
    )
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["entities"] == "- `sensor.daily_power_peak`"


async def test_known_entities_create_no_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a template helper referencing existing entities is not reported."""
    hass.states.async_set("sensor.real", "1")

    entry = MockConfigEntry(
        domain="template",
        title="Fine sensor",
        options={
            "name": "Fine sensor",
            "template_type": "sensor",
            "state": "{{ states('sensor.real') | float + 1 }}",
        },
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    assert (
        async_issue_about(
            issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
        )
        is None
    )


async def test_unknown_entity_in_action_target_creates_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an action target referencing a nonexistent entity is reported.

    The service itself exists, and the entity is in structured config rather
    than in a template, so neither the service check nor the template
    extraction would notice it.
    """
    entry = MockConfigEntry(
        domain="template",
        title="Ghostly button",
        options={
            "name": "Ghostly button",
            "template_type": "button",
            "press": [
                {
                    "action": "light.turn_on",
                    "target": {"entity_id": "light.ghost"},
                },
            ],
        },
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(
        issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
    )
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["entities"] == "- `light.ghost`"


async def test_known_entity_in_action_target_creates_no_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an action target referencing an existing entity is not reported."""
    hass.states.async_set("light.real", "off")

    entry = MockConfigEntry(
        domain="template",
        title="Fine switch",
        options={
            "name": "Fine switch",
            "template_type": "switch",
            "state": "{{ is_state('light.real', 'on') }}",
            "turn_on": [
                {"action": "light.turn_on", "target": {"entity_id": "light.real"}},
            ],
            "turn_off": [
                {"action": "light.turn_off", "target": {"entity_id": "light.real"}},
            ],
        },
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    assert not async_issue_about(
        issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
    )


async def test_scene_the_helper_creates_creates_no_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a scene a template helper builds with `scene.create` is known."""
    hass.states.async_set("light.a", "on")

    entry = MockConfigEntry(
        domain="template",
        title="Snapshot switch",
        options={
            "name": "Snapshot switch",
            "template_type": "switch",
            "turn_on": [
                {
                    "action": "scene.create",
                    "data": {"scene_id": "before", "snapshot_entities": ["light.a"]},
                },
            ],
            "turn_off": [
                {"action": "scene.turn_on", "target": {"entity_id": "scene.before"}},
            ],
        },
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    assert not async_issue_about(
        issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
    )


async def test_non_action_options_create_no_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test option values that are not action sequences are not misread.

    Options are scanned generically rather than by a fixed field list, so a
    plain list of strings that happen to look like entity IDs must not be
    mistaken for references.
    """
    entry = MockConfigEntry(
        domain="template",
        title="Fine select",
        options={
            "name": "Fine select",
            "template_type": "select",
            "state": "{{ 'a' }}",
            "options": "{{ ['a', 'b'] }}",
            "unit_of_measurement": "sensor.not_a_reference",
        },
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    assert not async_issue_about(
        issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
    )


async def test_disabled_step_reference_is_qualified(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a reference only a disabled step makes is marked as such."""
    entry = MockConfigEntry(
        domain="template",
        title="Half-retired button",
        options={
            "name": "Half-retired button",
            "template_type": "button",
            "press": [
                {
                    "action": "light.turn_on",
                    "target": {"entity_id": "light.gone_live"},
                },
                {
                    "action": "light.turn_on",
                    "enabled": False,
                    "target": {"entity_id": "light.gone_retired"},
                },
            ],
        },
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(
        issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
    )
    assert issue
    entities = issue.translation_placeholders["entities"]
    assert "light.gone_live" in entities
    assert "light.gone_retired" in entities
    # Only the disabled one carries the qualifier. Select each line by its
    # entity ID, so a failure names the entity rather than the block order.
    lines = entities.splitlines()
    live = next(line for line in lines if "gone_live" in line)
    retired = next(line for line in lines if "gone_retired" in line)
    assert "only referenced from disabled steps" not in live
    assert "only referenced from disabled steps" in retired


async def test_disabled_step_only_still_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a helper whose only bad reference is disabled is still reported.

    Disabled steps come back: a seasonal device parked for half a year is
    still a broken reference waiting to happen, so it is qualified, not
    dropped.
    """
    entry = MockConfigEntry(
        domain="template",
        title="Parked button",
        options={
            "name": "Parked button",
            "template_type": "button",
            "press": [
                {
                    "action": "light.turn_on",
                    "enabled": False,
                    "target": {"entity_id": "light.seasonal"},
                },
            ],
        },
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(
        issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
    )
    assert issue
    entities = issue.translation_placeholders["entities"]
    assert "light.seasonal" in entities
    assert "only referenced from disabled steps" in entities


async def test_enabled_key_in_service_data_is_not_a_disabled_step(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an `enabled` key inside a payload does not disable its surroundings.

    Only list members are steps. A service data payload carrying its own
    `enabled` field must not hide the entities nested around it.
    """
    entry = MockConfigEntry(
        domain="template",
        title="Payload button",
        options={
            "name": "Payload button",
            "template_type": "button",
            "press": [
                {
                    "action": "test.service",
                    "data": {"payload": {"enabled": False, "entity_id": "light.gone"}},
                },
            ],
        },
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(
        issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
    )
    assert issue
    entities = issue.translation_placeholders["entities"]
    assert "light.gone" in entities
    assert "only referenced from disabled steps" not in entities


async def test_enabled_key_in_payload_list_is_not_a_disabled_step(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an `enabled` key in a payload list does not disable its surroundings.

    Service data is arbitrary payload, and a list in there is not a sequence
    of steps. Only the dict case was pinned down before, which left a list
    one level deeper reported as disabled while nothing was disabled.
    """
    entry = MockConfigEntry(
        domain="template",
        title="Payload list button",
        options={
            "name": "Payload list button",
            "template_type": "button",
            "press": [
                {
                    "action": "mqtt.publish",
                    "data": {
                        "payload": {
                            "items": [{"enabled": False, "entity_id": "light.gone"}],
                        },
                    },
                },
            ],
        },
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(
        issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
    )
    assert issue
    entities = issue.translation_placeholders["entities"]
    assert "light.gone" in entities
    assert "only referenced from disabled steps" not in entities


async def test_templated_enabled_counts_as_active(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a step whose `enabled` is a template is treated as running."""
    entry = MockConfigEntry(
        domain="template",
        title="Maybe button",
        options={
            "name": "Maybe button",
            "template_type": "button",
            "press": [
                {
                    "action": "light.turn_on",
                    "enabled": "{{ 1 == 2 }}",
                    "target": {"entity_id": "light.gone"},
                },
            ],
        },
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(
        issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
    )
    assert issue
    entities = issue.translation_placeholders["entities"]
    assert "light.gone" in entities
    assert "only referenced from disabled steps" not in entities


async def test_notify_group_in_a_helper_action_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a legacy notify group called by a helper is not a missing entity.

    Template helpers run actions too, so the same action name that trips the
    automation check reaches this one as well.
    """
    hass.services.async_register("notify", "my_phone", lambda _call: None)

    entry = MockConfigEntry(
        domain="template",
        title="Doorbell button",
        options={
            "name": "Doorbell button",
            "template_type": "button",
            "press": [
                {
                    "action": "notify.send_message",
                    "target": {"entity_id": "notify.my_phone"},
                    "data": {"message": "Doorbell"},
                },
            ],
        },
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    assert (
        async_issue_about(
            issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
        )
        is None
    )


async def test_enabling_a_parked_step_is_a_new_finding(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a reference waking up does not inherit an old dismissal.

    The same entity is reported either way, so a digest taken over the
    entity IDs alone does not move. But the report does move, from a
    reference nothing runs to one that breaks the next press, and somebody
    who waved the first away never saw the second.
    """
    options = {
        "name": "Parked button",
        "template_type": "button",
        "press": [
            {
                "action": "light.turn_on",
                "enabled": False,
                "target": {"entity_id": "light.seasonal"},
            },
        ],
    }
    entry = MockConfigEntry(domain="template", title="Parked button", options=options)
    entry.add_to_hass(hass)

    await SpookRepair(hass)._async_inspect_with_cleanup()
    parked = async_issue_about(
        issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
    )
    assert parked
    assert (
        "only referenced from disabled steps"
        in (parked.translation_placeholders["entities"])
    )

    # The season comes round again.
    del options["press"][0]["enabled"]
    hass.config_entries.async_update_entry(entry, options=options)
    await SpookRepair(hass)._async_inspect_with_cleanup()

    live = async_issue_about(
        issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
    )
    assert live
    assert (
        "only referenced from disabled steps"
        not in (live.translation_placeholders["entities"])
    )
    assert live.issue_id != parked.issue_id


async def test_the_helper_is_named_by_its_entity_id(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test the report says which entity the helper is, not only its title.

    A helper is reported by its title, and a title is not something Home
    Assistant can be searched by. Somebody following the link lands on a
    Helpers page that does not offer to find one, which is where #1633 got
    stuck.
    """
    entry = MockConfigEntry(
        domain="template",
        title="Kitchen-Freezer-Sensor-TH Temperature-Alert",
        options={
            "name": "Kitchen-Freezer-Sensor-TH Temperature-Alert",
            "template_type": "binary_sensor",
            "state": "{{ states('sensor.freezer_gone') | float(0) > -10 }}",
        },
    )
    entry.add_to_hass(hass)
    entity_registry.async_get_or_create(
        "binary_sensor",
        "template",
        "freezer-alert",
        config_entry=entry,
        suggested_object_id="kitchen_freezer_temperature_alert",
    )

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(
        issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
    )
    assert issue
    assert issue.translation_placeholders["entity_id"] == (
        "binary_sensor.kitchen_freezer_temperature_alert"
    )


async def test_a_helper_with_no_entity_falls_back_to_its_entry(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the helper nobody can find is named by the ID it is stored under.

    A helper with nothing in the entity registry is exactly the one that
    cannot be found by looking, so the config entry ID is the only handle
    left and is worth more than an empty pair of backticks.
    """
    entry = MockConfigEntry(
        domain="template",
        title="Ghost helper",
        options={
            "name": "Ghost helper",
            "template_type": "binary_sensor",
            "state": "{{ is_state('sensor.long_gone', 'on') }}",
        },
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(
        issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
    )
    assert issue
    assert issue.translation_placeholders["entity_id"] == entry.entry_id


async def test_the_options_are_read_as_one_copy_until_they_change(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test every round reads the same copy of a helper's options.

    A copy made every round is a configuration no one asks about again, and
    every reader that remembers what it read would keep it. New options are
    a new copy, so the findings follow them. #2005.
    """
    entry = MockConfigEntry(
        domain="template",
        title="Ghostly sensor",
        options={
            "name": "Ghostly sensor",
            "template_type": "sensor",
            "state": "{{ states('sensor.ghost') }}",
        },
    )
    entry.add_to_hass(hass)
    repair = SpookRepair(hass)

    await repair._async_inspect_with_cleanup()
    first = options_to_read(entry)
    await repair._async_inspect_with_cleanup()
    assert options_to_read(entry) is first

    hass.config_entries.async_update_entry(
        entry,
        options={
            "name": "Ghostly sensor",
            "template_type": "sensor",
            "state": "{{ states('sensor.phantom') }}",
        },
    )
    await repair._async_inspect_with_cleanup()

    assert options_to_read(entry) is not first
    issue = async_issue_about(
        issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
    )
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["entities"] == "- `sensor.phantom`"


async def test_the_options_of_a_removed_helper_are_forgotten(
    hass: HomeAssistant,
) -> None:
    """Test the copy of a helper that is gone is not kept."""
    entry = MockConfigEntry(
        domain="template",
        title="Ghostly sensor",
        options={
            "name": "Ghostly sensor",
            "template_type": "sensor",
            "state": "{{ states('sensor.ghost') }}",
        },
    )
    entry.add_to_hass(hass)
    repair = SpookRepair(hass)
    await repair.async_inspect()
    assert entry in _OPTIONS_TO_READ

    await hass.config_entries.async_remove(entry.entry_id)
    await repair.async_inspect()

    assert entry not in _OPTIONS_TO_READ


async def test_the_options_of_a_removed_helper_go_without_a_look(
    hass: HomeAssistant,
) -> None:
    """Test the copy goes with its helper, also when nothing looks any more.

    Spook disabled or removed looks at nothing, so nothing would ever get to
    forgetting a helper removed after that.
    """
    entry = MockConfigEntry(
        domain="template",
        title="Ghostly sensor",
        options={
            "name": "Ghostly sensor",
            "template_type": "sensor",
            "state": "{{ states('sensor.ghost') }}",
        },
    )
    entry.add_to_hass(hass)
    await SpookRepair(hass).async_inspect()
    kept = len(_OPTIONS_TO_READ)
    assert entry in _OPTIONS_TO_READ

    await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()
    del entry
    gc.collect()

    assert len(_OPTIONS_TO_READ) == kept - 1
