"""Tests that a dry run predicts the calls a real run makes.

The same automation, dry run first and then run for real by Home
Assistant, in a house where the actions only record they were called. The
calls the real run made must be the calls the dry run said it would make:
same order, same action, same data, same entities. This keeps the walk
honest as it learns more kinds of steps.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import EVENT_CALL_SERVICE
from homeassistant.core import Event, callback
from homeassistant.setup import async_setup_component

from custom_components.spook.dry_run import async_dry_run
import pytest

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .conftest import Calls

_HALL: Final = {"entity_id": "light.hall"}
_LOUNGE: Final = {"entity_id": "light.lounge"}

# Each only uses steps the dry run walks, and none reads its trigger.
AUTOMATIONS: Final = {
    "choose": [
        {
            "choose": [
                {
                    "conditions": [
                        {
                            "condition": "state",
                            "entity_id": "switch.coffee",
                            "state": "on",
                        }
                    ],
                    "sequence": [{"action": "light.turn_off", "target": _LOUNGE}],
                },
                {
                    "conditions": [
                        {
                            "condition": "template",
                            "value_template": "{{ is_state('binary_sensor.door', 'on') }}",
                        }
                    ],
                    "sequence": [
                        {
                            "action": "light.turn_on",
                            "target": _HALL,
                            "data": {"brightness_pct": 60},
                        }
                    ],
                },
            ],
            "default": [
                {"action": "switch.turn_on", "target": {"entity_id": "switch.coffee"}}
            ],
        }
    ],
    "if_else": [
        {
            "if": [{"condition": "state", "entity_id": "light.lounge", "state": "off"}],
            "then": [{"action": "light.turn_on", "target": _LOUNGE}],
            "else": [
                {"action": "notify.phone", "data": {"message": "Already on"}},
                {"action": "light.toggle", "target": _HALL},
            ],
        }
    ],
    "variables_and_scopes": [
        {"variables": {"level": 30}},
        {
            "sequence": [
                {"variables": {"inner": "{{ level * 2 }}"}},
                {
                    "action": "light.turn_on",
                    "target": _HALL,
                    "data": {"brightness": "{{ inner }}"},
                },
            ]
        },
        {
            "action": "notify.phone",
            "data": {"message": "{{ inner | default('gone') }}"},
        },
    ],
    "stops_halfway": [
        {"action": "switch.turn_off", "target": {"entity_id": "switch.coffee"}},
        {"stop": "Enough"},
        {"action": "light.turn_off", "target": _LOUNGE},
    ],
    "condition_step_fails": [
        {"action": "notify.phone", "data": {"message": "Before"}},
        {"condition": "state", "entity_id": "switch.coffee", "state": "on"},
        {"action": "notify.phone", "data": {"message": "After"}},
    ],
    "condition_in_a_nested_sequence": [
        {
            "sequence": [
                {"condition": "state", "entity_id": "switch.coffee", "state": "on"},
                {"action": "notify.phone", "data": {"message": "Inside"}},
            ]
        },
        {"action": "notify.phone", "data": {"message": "After"}},
    ],
    "continue_on_error_around_a_nested_step": [
        {
            "sequence": [
                {
                    "action": "notify.phone",
                    "data": {"message": "{{ states('sensor.nothing') | float }}"},
                }
            ],
            "continue_on_error": True,
        },
        {"action": "notify.phone", "data": {"message": "After"}},
    ],
    "disabled_step": [
        {"action": "light.turn_on", "target": _LOUNGE, "enabled": False},
        {"action": "light.turn_off", "target": _HALL, "enabled": "{{ 1 == 1 }}"},
    ],
    # Waits that take no time: what they leave in `wait` is what core leaves.
    "waits_that_take_no_time": [
        {"delay": 0},
        {
            "wait_template": "{{ is_state('binary_sensor.door', 'on') }}",
            "timeout": 30,
        },
        {"action": "notify.phone", "data": {"message": "{{ wait }}"}},
        {"wait_template": "{{ is_state('switch.coffee', 'on') }}", "timeout": 0},
        {"action": "notify.phone", "data": {"message": "{{ wait }}"}},
        {
            "wait_for_trigger": [{"trigger": "event", "event_type": "never"}],
            "timeout": "{{ 0 }}",
        },
        {"action": "notify.phone", "data": {"message": "{{ wait }}"}},
        {"action": "light.turn_on", "target": _HALL},
    ],
    # Core sets the new `wait` before it checks the template: this one reads
    # completed false, not the true of the wait before, and times out.
    "a_wait_template_that_reads_wait": [
        {"wait_template": "{{ is_state('binary_sensor.door', 'on') }}"},
        {"wait_template": "{{ wait.completed }}", "timeout": 0},
        {"action": "notify.phone", "data": {"message": "{{ wait }}"}},
    ],
    "an_unavailable_entity": [
        {
            "action": "light.turn_on",
            "target": {"entity_id": ["light.lounge", "light.porch"]},
            "data": {"brightness": 153},
        }
    ],
}


def _predicted(answer: dict[str, Any]) -> list[tuple[str, dict[str, Any], set[str]]]:
    """Return the calls the dry run says a run makes."""
    return [
        (step["call"], step.get("data", {}), set(step.get("entities", {})))
        for step in answer["steps"]
        if "call" in step
    ]


@pytest.mark.parametrize("name", sorted(AUTOMATIONS))
async def test_a_dry_run_predicts_the_real_run(
    hass: HomeAssistant, house: Calls, name: str
) -> None:
    """Test the calls a real run makes are the calls the dry run predicted."""
    config = {
        "id": name,
        "alias": name,
        "triggers": [{"trigger": "event", "event_type": "never"}],
        "actions": AUTOMATIONS[name],
    }
    made: list[tuple[str, dict[str, Any], set[str]]] = []

    @callback
    def _called(event: Event) -> None:
        if event.data["domain"] == "automation":
            return
        data = dict(event.data["service_data"])
        entity_ids = data.pop("entity_id", [])
        made.append(
            (
                f"{event.data['domain']}.{event.data['service']}",
                data,
                {entity_ids} if isinstance(entity_ids, str) else set(entity_ids),
            )
        )

    predicted = _predicted(await async_dry_run(hass, "automation", config))

    hass.bus.async_listen(EVENT_CALL_SERVICE, _called)
    assert await async_setup_component(hass, "automation", {"automation": [config]})
    await hass.services.async_call(
        "automation",
        "trigger",
        {"entity_id": f"automation.{name}", "skip_condition": False},
        blocking=True,
    )
    await hass.async_block_till_done()

    assert made == predicted
    assert sum(len(recorded) for recorded in house.values()) == len(predicted)
