"""Tests for the automation unknown state references repair."""

# pylint: disable=wrong-import-order,protected-access
from __future__ import annotations

from datetime import timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import async_fire_time_changed
from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.light import LightEntity
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook import repairs
from custom_components.spook.ectoplasms.automation.repairs.unknown_state_references import (
    SpookRepair,
)
from custom_components.spook.references.state_checking import entity_object
from tests.entity_objects import NumericSensor, give_entity_objects
from tests.repair_helpers import async_issue_about, async_setup_template_automation

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

ISSUE = "automation_unknown_state_references_automation.haunted"
ALWAYS_A_NUMBER = "- `Henk` for `sensor.fans` (which is always a number)"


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


async def _automation(hass: HomeAssistant, **trigger: Any) -> None:
    """Set up an automation triggering on the state of the kitchen light."""
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "haunted",
                    "alias": "Haunted",
                    "triggers": [
                        {"trigger": "state", "entity_id": "light.kitchen", **trigger}
                    ],
                    "actions": [],
                }
            ]
        },
    )
    await hass.async_block_till_done()


async def test_case_only_is_reported_without_a_recorder(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a difference in case alone is reported, recorder or not."""
    give_entity_objects(hass, "light.kitchen", kind=LightEntity)
    hass.states.async_set("light.kitchen", "off")
    await _automation(hass, to="On")

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_key == "automation_unknown_state_references"
    assert issue.translation_placeholders == {
        "automation": "Haunted",
        "edit": "/config/automation/edit/haunted",
        "entity_id": "automation.haunted",
        "states": "- `On` for `light.kitchen` (did you mean `on`?)",
    }


async def test_an_input_helper_compared_with_is_no_state(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the input helper a state condition compares with is not a state.

    Home Assistant compares with that helper's state. A missing one is the
    entity repair's to report, so it is never a second finding here, even
    next to a state that is.
    """
    give_entity_objects(hass, "light.kitchen", kind=LightEntity)
    hass.states.async_set("light.kitchen", "off")
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "haunted",
                    "alias": "Haunted",
                    "triggers": [{"trigger": "homeassistant", "event": "start"}],
                    "conditions": [
                        {
                            "condition": "state",
                            "entity_id": "light.kitchen",
                            "state": ["On", "input_select.wanted_mode"],
                        }
                    ],
                    "actions": [],
                }
            ]
        },
    )
    await hass.async_block_till_done()

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_placeholders
    assert "`On`" in issue.translation_placeholders["states"]
    assert "input_select" not in issue.translation_placeholders["states"]


async def test_without_a_recorder_only_case_is_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a state nobody can rule out is not reported without history."""
    give_entity_objects(hass, "light.kitchen", kind=LightEntity)
    hass.states.async_set("light.kitchen", "off")
    await _automation(hass, to="dimmed")

    await SpookRepair(hass).async_inspect()

    assert async_issue_about(issue_registry, ISSUE) is None


async def test_state_set_from_outside_is_left_alone(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a light whose state its integration did not set is not judged."""
    hass.states.async_set("light.kitchen", "off")
    await _automation(hass, to="On")

    await SpookRepair(hass).async_inspect()

    assert async_issue_about(issue_registry, ISSUE) is None


@pytest.mark.usefixtures("recorder_mock")
async def test_state_never_had_is_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a state the entity is never in is reported, from history."""
    give_entity_objects(hass, "light.kitchen", kind=LightEntity)
    hass.states.async_set("light.kitchen", "on")
    hass.states.async_set("light.kitchen", "off")
    await async_wait_recording_done(hass)
    await _automation(hass, **{"from": "dimmed"})

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["states"] == "- `dimmed` for `light.kitchen`"


@pytest.mark.usefixtures("recorder_mock")
async def test_state_only_in_history_is_fine(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a state the entity was once in, outside of its set, is fine."""
    give_entity_objects(hass, "light.kitchen", kind=LightEntity)
    hass.states.async_set("light.kitchen", "dimmed")
    hass.states.async_set("light.kitchen", "off")
    await async_wait_recording_done(hass)
    await _automation(hass, to="dimmed")

    await SpookRepair(hass).async_inspect()

    assert async_issue_about(issue_registry, ISSUE) is None


async def test_fixed_is_cleared(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issue goes once the entity turns out to be in that state."""
    give_entity_objects(hass, "light.kitchen", kind=LightEntity)
    hass.states.async_set("light.kitchen", "off")
    await _automation(hass, to="On")

    repair = SpookRepair(hass)
    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    assert async_issue_about(issue_registry, ISSUE)

    hass.states.async_set("light.kitchen", "On")
    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    assert async_issue_about(issue_registry, ISSUE) is None


async def test_not_before_the_recorder_settles(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test nothing is looked at until a while after starting."""
    give_entity_objects(hass, "light.kitchen", kind=LightEntity)
    hass.states.async_set("light.kitchen", "off")
    await _automation(hass, to="On")

    repair = SpookRepair(hass)
    await repair.async_activate()

    hass.bus.async_fire("component_loaded", {"component": "light"})
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=9))
    await hass.async_block_till_done()
    assert async_issue_about(issue_registry, ISSUE) is None

    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=10, seconds=1))
    await hass.async_block_till_done()
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=10, seconds=5))
    await hass.async_block_till_done()
    assert async_issue_about(issue_registry, ISSUE)

    await repair.async_deactivate()


@pytest.mark.parametrize(
    "template",
    [
        "{{ is_state('light.kitchen', ['on', 'On']) }}",
        # Parentheses around the list only group it.
        "{{ is_state('light.kitchen', (['on', 'On'])) }}",
    ],
)
async def test_is_state_with_a_list_is_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    template: str,
) -> None:
    """Test each state in the list `is_state` is given is judged."""
    give_entity_objects(hass, "light.kitchen", kind=LightEntity)
    hass.states.async_set("light.kitchen", "off")
    await async_setup_template_automation(hass, template)

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["states"] == (
        "- `On` for `light.kitchen` (did you mean `on`?)"
    )


@pytest.mark.parametrize(
    "template",
    [
        "{{ is_state('light.kitchen', ('on', 'On')) }}",
        "{{ is_state('light.kitchen', (['on', 'On'],)) }}",
    ],
)
async def test_is_state_with_a_tuple_is_left_alone(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    template: str,
) -> None:
    """Test a tuple is not read: core's `is_state` only looks inside a list."""
    give_entity_objects(hass, "light.kitchen", kind=LightEntity)
    hass.states.async_set("light.kitchen", "off")
    await async_setup_template_automation(hass, template)

    await SpookRepair(hass).async_inspect()

    assert async_issue_about(issue_registry, ISSUE) is None


@pytest.mark.parametrize(
    ("template", "variables"),
    [
        (
            (
                "{% macro is_state(a, b) %}{% endmacro %}"
                "{{ 'light.kitchen' is is_state('On') }}"
            ),
            None,
        ),
        ("{{ 'light.kitchen' is is_state('On') }}", {"is_state": 1}),
    ],
    ids=["macro in the template", "variable of the automation"],
)
async def test_own_name_does_not_hide_the_test(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    template: str,
    variables: dict[str, Any] | None,
) -> None:
    """Test a name of its own hides the function, not the test.

    Jinja looks tests up in a registry of their own, so this still calls
    Home Assistant's `is_state`.
    """
    give_entity_objects(hass, "light.kitchen", kind=LightEntity)
    hass.states.async_set("light.kitchen", "off")
    await async_setup_template_automation(hass, template, variables)

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["states"] == (
        "- `On` for `light.kitchen` (did you mean `on`?)"
    )


@pytest.mark.parametrize(
    ("template", "variables"),
    [
        (
            (
                "{% macro is_state(a, b) %}{% endmacro %}"
                "{{ is_state('light.kitchen', 'On') }}"
            ),
            None,
        ),
        ("{{ is_state('light.kitchen', 'On') }}", {"is_state": 1}),
    ],
    ids=["macro in the template", "variable of the automation"],
)
async def test_own_name_hides_the_function(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    template: str,
    variables: dict[str, Any] | None,
) -> None:
    """Test a call by a name of its own is not Home Assistant's `is_state`."""
    give_entity_objects(hass, "light.kitchen", kind=LightEntity)
    hass.states.async_set("light.kitchen", "off")
    await async_setup_template_automation(hass, template, variables)

    await SpookRepair(hass).async_inspect()

    assert async_issue_about(issue_registry, ISSUE) is None


@pytest.mark.usefixtures("recorder_mock")
async def test_an_option_added_later_gets_a_look(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an input select getting the option reported missing gets a look.

    `set_options`, an edit in the UI or a reload give it new options and do
    nothing else: no registry hears it, no entity comes or goes. The issue
    stayed until the daily look.
    """
    assert await async_setup_component(
        hass,
        "input_select",
        {"input_select": {"mode": {"options": ["home", "away"]}}},
    )
    await hass.async_block_till_done()
    await async_wait_recording_done(hass)
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "haunted",
                    "alias": "Haunted",
                    "triggers": [
                        {
                            "trigger": "state",
                            "entity_id": "input_select.mode",
                            "to": "Away",
                        }
                    ],
                    "actions": [],
                }
            ]
        },
    )
    await hass.async_block_till_done()
    repair = SpookRepair(hass)
    await repair.async_activate()
    await repair.async_inspect()
    assert async_issue_about(issue_registry, ISSUE)

    # Checking a draft that names nothing is no reason to stop waiting.
    assert (
        await repair.async_check_draft(
            SimpleNamespace(entity_id="automation.draft", raw_config={"triggers": []})
        )
        == []
    )

    repair.inspect_debouncer.async_shutdown()
    looks: list[None] = []
    repair.inspect_debouncer = SimpleNamespace(  # type: ignore[assignment]
        async_schedule_call=lambda: looks.append(None),
        async_shutdown=lambda: None,
    )

    await hass.services.async_call(
        "input_select",
        "set_options",
        {"entity_id": "input_select.mode", "options": ["home", "away", "Away"]},
        blocking=True,
    )
    await hass.async_block_till_done()
    # Selecting another option is no news: nothing awaited is new in it.
    await hass.services.async_call(
        "input_select",
        "select_option",
        {"entity_id": "input_select.mode", "option": "away"},
        blocking=True,
    )
    await hass.async_block_till_done()
    await repair.async_deactivate()

    assert looks == [None]


@pytest.mark.usefixtures("recorder_mock")
async def test_an_option_added_while_the_round_runs_gets_a_look(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test an option added while attribute values are asked about is heard.

    The states are waited on before the attribute values are asked about, so
    one that becomes possible meanwhile is not missed.
    """
    assert await async_setup_component(
        hass,
        "input_select",
        {"input_select": {"mode": {"options": ["home", "away"]}}},
    )
    await hass.async_block_till_done()
    await async_wait_recording_done(hass)
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "haunted",
                    "alias": "Haunted",
                    "triggers": [
                        {
                            "trigger": "state",
                            "entity_id": "input_select.mode",
                            "to": "Away",
                        }
                    ],
                    "actions": [],
                }
            ]
        },
    )
    await hass.async_block_till_done()
    repair = SpookRepair(hass)
    await repair.async_activate()
    repair.inspect_debouncer.async_shutdown()
    looks: list[None] = []
    repair.inspect_debouncer = SimpleNamespace(  # type: ignore[assignment]
        async_schedule_call=lambda: looks.append(None),
        async_shutdown=lambda: None,
    )

    async def _option_added_meanwhile(*_args: Any) -> set[Any]:
        await hass.services.async_call(
            "input_select",
            "set_options",
            {"entity_id": "input_select.mode", "options": ["home", "away", "Away"]},
            blocking=True,
        )
        await hass.async_block_till_done()
        return set()

    monkeypatch.setattr(
        repairs, "async_unknown_attribute_values", _option_added_meanwhile
    )

    await repair.async_inspect()
    await repair.async_deactivate()

    assert looks == [None]


async def _recorded_fans(hass: HomeAssistant) -> None:
    """Make a sensor that counts fans, with a history of numbers."""
    give_entity_objects(hass, "sensor.fans", kind=NumericSensor)
    hass.states.async_set("sensor.fans", "4")
    hass.states.async_set("sensor.fans", "5")
    await async_wait_recording_done(hass)


@pytest.mark.usefixtures("recorder_mock")
@pytest.mark.parametrize(
    "template",
    [
        "{{ is_state('sensor.fans', 'Henk') }}",
        '{{ to_pause | count > 0 }}\n{% if states("sensor.fans") == "Henk" %}{% endif %}',
    ],
)
async def test_text_for_a_numeric_sensor_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, template: str
) -> None:
    """Test a template holding a sensor that is always a number to text is reported."""
    await _recorded_fans(hass)
    await async_setup_template_automation(hass, template, {"to_pause": []})

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["states"] == ALWAYS_A_NUMBER


@pytest.mark.usefixtures("recorder_mock")
async def test_waiting_for_text_from_a_numeric_sensor_is_cleared_in_time(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a state trigger on such a sensor is reported until it is no number.

    Losing its state class brings the look that clears it. A new number does
    not: that is all such a sensor does.
    """
    await _recorded_fans(hass)
    trigger = {"trigger": "state", "entity_id": "sensor.fans", "to": "Henk"}
    config = {"id": "haunted", "alias": "Haunted", "triggers": [trigger], "actions": []}
    assert await async_setup_component(hass, "automation", {"automation": [config]})
    await hass.async_block_till_done()

    repair = SpookRepair(hass)
    # No wait for the recorder to settle: it is.
    repair.first_inspection_delay = None
    await repair.async_activate()
    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["states"] == ALWAYS_A_NUMBER
    draft = SimpleNamespace(entity_id="automation.draft", raw_config=config)
    assert await repair.async_check_draft(draft) == [
        "sensor.fans:Henk (which is always a number)"
    ]

    repair.inspect_debouncer.async_shutdown()
    looks: list[None] = []
    repair.inspect_debouncer = SimpleNamespace(  # type: ignore[assignment]
        async_schedule_call=lambda: looks.append(None),
        async_shutdown=lambda: None,
    )

    hass.states.async_set("sensor.fans", "6")
    await hass.async_block_till_done()
    assert not looks

    sensor = entity_object(hass, "sensor.fans")
    assert isinstance(sensor, NumericSensor)
    sensor._attr_state_class = None  # noqa: SLF001
    hass.states.async_set("sensor.fans", "7")
    await hass.async_block_till_done()
    assert looks == [None]

    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    await repair.async_deactivate()

    assert async_issue_about(issue_registry, ISSUE) is None
