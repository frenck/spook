"""Tests for the template helper unknown state references repair."""

# The cleanup round is what an issue keyed to its findings needs looking at,
# and there is no public way to it.
# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import (
    MockConfigEntry,
    async_fire_time_changed,
)
from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.light import LightEntity
from homeassistant.util import dt as dt_util

from custom_components.spook.ectoplasms.template.repairs import (
    unknown_state_references,
)
from custom_components.spook.ectoplasms.template.repairs.unknown_state_references import (
    SpookRepair,
)
from tests.documentation_helpers import REFERRAL
from tests.ectoplasms.template.repairs.helpers import (
    add_sensor_helper,
    add_switch_helper,
)
from tests.entity_objects import NumericSensor, give_entity_objects
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import entity_registry as er, issue_registry as ir

    from custom_components.spook.repairs import UnknownName

PREFIX = "template_unknown_state_references"
WRONG = "{{ is_state('light.kitchen', 'On') }}"
FOUND = "- `On` for `light.kitchen` (did you mean `on`?)"


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts.

    The recorder fixtures insist on going first, and the shared fixture that
    enables custom integrations starts Home Assistant.
    """
    _ = recorder_db_url, enable_custom_integrations


@pytest.fixture(autouse=True)
def _kitchen(hass: HomeAssistant) -> None:
    """Have a light core holds, so its states are a fixed set."""
    give_entity_objects(hass, "light.kitchen", kind=LightEntity)
    hass.states.async_set("light.kitchen", "off")


def _condition(state: str, **extra: Any) -> dict[str, Any]:
    """Return a state condition on the kitchen light."""
    return {
        "condition": "state",
        "entity_id": "light.kitchen",
        "state": state,
        **extra,
    }


def _issue(
    issue_registry: ir.IssueRegistry, entry: MockConfigEntry
) -> ir.IssueEntry | None:
    """Return the issue about a helper, if there is one."""
    return async_issue_about(issue_registry, f"{PREFIX}_{entry.entry_id}")


def _states(issue_registry: ir.IssueRegistry, entry: MockConfigEntry) -> str:
    """Return the states the issue about a helper lists."""
    issue = _issue(issue_registry, entry)
    assert issue
    assert issue.translation_placeholders
    return issue.translation_placeholders["states"]


async def test_case_only_is_reported_without_a_recorder(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a difference in case alone is reported, recorder or not."""
    entry = add_sensor_helper(hass, WRONG)

    await SpookRepair(hass).async_inspect()

    issue = _issue(issue_registry, entry)
    assert issue
    assert issue.translation_key == PREFIX
    assert issue.issue_domain == "template"
    assert (
        issue.learn_more_url
        == f"https://spook.boo/template{REFERRAL}#unknown-referenced-states"
    )
    assert issue.translation_placeholders == {
        "states": FOUND,
        "helper": "Haunted",
        "edit": "/config/helpers",
        "entity_id": entry.entry_id,
    }


async def test_names_the_entities_the_helper_registered(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test the issue names the helper by what it registered, when it did."""
    entry = add_sensor_helper(hass, WRONG)
    entity_registry.async_get_or_create(
        "sensor",
        "template",
        entry.entry_id,
        config_entry=entry,
        suggested_object_id="haunted",
    )

    await SpookRepair(hass).async_inspect()

    issue = _issue(issue_registry, entry)
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["entity_id"] == "sensor.haunted"


async def test_without_a_recorder_only_case_is_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a state nobody can rule out is not reported without history."""
    entry = add_sensor_helper(hass, "{{ is_state('light.kitchen', 'dimmed') }}")

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, entry) is None


@pytest.mark.usefixtures("recorder_mock")
async def test_state_never_had_is_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a state the light is never in is reported, from history."""
    hass.states.async_set("light.kitchen", "on")
    hass.states.async_set("light.kitchen", "off")
    await async_wait_recording_done(hass)
    entry = add_sensor_helper(hass, "{{ is_state('light.kitchen', 'dimmed') }}")

    await SpookRepair(hass).async_inspect()

    assert _states(issue_registry, entry) == "- `dimmed` for `light.kitchen`"


async def test_state_the_entity_can_be_in_is_fine(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a state the light can be in is not reported."""
    entry = add_sensor_helper(hass, "{{ is_state('light.kitchen', 'on') }}")

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, entry) is None


@pytest.mark.parametrize(
    "options",
    [
        {"state": WRONG},
        {"state": "{{ states('light.kitchen') == 'On' }}"},
        {"state": "{{ 1 }}", "availability": WRONG},
        {"state": "{{ 1 }}", "additional_options": {"availability": WRONG}},
    ],
    ids=[
        "is_state",
        "comparison",
        "availability",
        "availability under additional options",
    ],
)
async def test_every_template_of_the_options_is_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    options: dict[str, Any],
) -> None:
    """Test each template the helper renders is read, wherever it is kept."""
    entry = MockConfigEntry(
        domain="template",
        title="Haunted",
        options={"name": "Haunted", "template_type": "sensor", **options},
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    assert _states(issue_registry, entry) == FOUND


@pytest.mark.parametrize(
    "turn_on",
    [
        [_condition("On")],
        [
            {
                "if": [_condition("On")],
                "then": [{"action": "light.turn_on", "target": {"entity_id": "all"}}],
            }
        ],
        [
            {
                "wait_for_trigger": [
                    {"trigger": "state", "entity_id": "light.kitchen", "to": "On"}
                ]
            }
        ],
    ],
    ids=["condition step", "nested condition", "wait for a trigger"],
)
async def test_actions_are_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    turn_on: list[dict[str, Any]],
) -> None:
    """Test the actions of a helper are read like those of a script."""
    entry = add_switch_helper(hass, turn_on)

    await SpookRepair(hass).async_inspect()

    assert _states(issue_registry, entry) == FOUND


@pytest.mark.parametrize(
    "turn_on",
    [
        [_condition("On", enabled=False)],
        [{"variables": {"is_state": 1}}, {"wait_template": WRONG}],
        [_condition("{{ which }}")],
    ],
    ids=["disabled step", "own name for is_state", "templated state"],
)
async def test_what_cannot_break_anything_is_left_alone(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    turn_on: list[dict[str, Any]],
) -> None:
    """Test what does nothing, or is not Home Assistant's lookup, is not read."""
    entry = add_switch_helper(hass, turn_on)

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, entry) is None


async def test_fixed_is_cleared(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issue goes once the helper is changed to a real state.

    Also what the repair remembers of a helper: changed options are read
    again, not taken from the last round.
    """
    entry = add_sensor_helper(hass, WRONG)

    repair = SpookRepair(hass)
    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, entry)

    hass.config_entries.async_update_entry(
        entry,
        options={**entry.options, "state": "{{ is_state('light.kitchen', 'on') }}"},
    )
    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, entry) is None


async def test_removed_helper_is_cleared(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issue goes with the helper."""
    entry = add_sensor_helper(hass, WRONG)

    repair = SpookRepair(hass)
    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, entry)

    await hass.config_entries.async_remove(entry.entry_id)
    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, entry) is None


def _meanwhile(monkeypatch: pytest.MonkeyPatch, happens: Any) -> None:
    """Make something happen while the recorder is being asked."""
    ask = unknown_state_references.async_unknown_states_and_values

    async def _asking(
        hass: HomeAssistant, pairs: Iterable[tuple[str, Any]], **kwargs: Any
    ) -> set[UnknownName]:
        found = await ask(hass, pairs, **kwargs)
        await happens()
        return found

    monkeypatch.setattr(
        unknown_state_references, "async_unknown_states_and_values", _asking
    )


async def test_helper_changed_while_asking_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a helper fixed while the recorder was asked is not reported."""
    entry = add_sensor_helper(hass, WRONG)

    async def _fixed() -> None:
        hass.config_entries.async_update_entry(
            entry,
            options={
                **entry.options,
                "state": "{{ is_state('light.kitchen', 'on') }}",
            },
        )

    _meanwhile(monkeypatch, _fixed)

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, entry) is None


async def test_helper_removed_while_asking_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a helper removed while the recorder was asked is not reported."""
    entry = add_sensor_helper(hass, WRONG)

    async def _removed() -> None:
        await hass.config_entries.async_remove(entry.entry_id)

    _meanwhile(monkeypatch, _removed)

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, entry) is None


async def test_not_before_the_recorder_settles(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test nothing is looked at until a while after starting."""
    entry = add_sensor_helper(hass, WRONG)

    repair = SpookRepair(hass)
    await repair.async_activate()

    hass.bus.async_fire("component_loaded", {"component": "light"})
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=9))
    await hass.async_block_till_done()
    assert _issue(issue_registry, entry) is None

    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=10, seconds=1))
    await hass.async_block_till_done()
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=10, seconds=5))
    await hass.async_block_till_done()
    assert _issue(issue_registry, entry)

    await repair.async_deactivate()


@pytest.mark.usefixtures("recorder_mock")
async def test_text_for_a_numeric_sensor_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a helper holding a sensor that is always a number to text."""
    give_entity_objects(hass, "sensor.fans", kind=NumericSensor)
    hass.states.async_set("sensor.fans", "5")
    await async_wait_recording_done(hass)
    entry = add_sensor_helper(hass, "{{ states('sensor.fans') == 'Henk' }}")

    await SpookRepair(hass).async_inspect()

    assert (
        _states(issue_registry, entry)
        == "- `Henk` for `sensor.fans` (which is always a number)"
    )
