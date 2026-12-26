"""What an agent can ask of a dry run, to see that the answers stay the same.

Between them they meet every reason, note, verdict and error the walk can give
an agent, in the house of `test_why_answers`.
"""

from __future__ import annotations

from typing import Any, Final

_HALL: Final = {"entity_id": "light.hall"}
_LOUNGE: Final = {"entity_id": "light.lounge"}
_DOOR_IS: Final = {"condition": "state", "entity_id": "binary_sensor.door"}
_NOTIFY: Final = {"action": "notify.phone", "data": {"message": "Boo"}}
_TOGGLE_HALL: Final = {"action": "light.toggle", "target": _HALL}
_TURNS_HALL_ON: Final = {"action": "light.turn_on", "target": _HALL}
_TRIGGER: Final = {
    "trigger": "state",
    "entity_id": "binary_sensor.door",
    "to": "off",
    "id": "door",
    "variables": {"who": "{{ trigger.to_state.state }}"},
}


def _automation(*actions: dict[str, Any], **extra: Any) -> dict[str, Any]:
    """Return an automation the door starts, with these actions."""
    return {"triggers": [_TRIGGER], "actions": list(actions), **extra}


def _steps(*actions: dict[str, Any], **more: Any) -> dict[str, Any]:
    """Return a question about these steps, as an automation."""
    return {"kind": "automation", "config": _automation(*actions), **more}


def _starting(trigger: dict[str, Any], **extra: Any) -> dict[str, Any]:
    """Return a question about an automation started by this trigger."""
    return {
        "kind": "automation",
        "config": _automation(_NOTIFY, **extra),
        "trigger": trigger,
    }


def _on(entity_id: str, action: str, **data: Any) -> dict[str, Any]:
    """Return a question about one call on one entity."""
    return _steps(
        {"action": action, "target": {"entity_id": entity_id}, "data": data}
        if data
        else {"action": action, "target": {"entity_id": entity_id}}
    )


QUESTIONS: Final[dict[str, dict[str, Any]]] = {
    # What it is asked with.
    "no_reasons": _steps(_NOTIFY),
    "the_trigger_it_could_not_be": _starting({"id": "door"}),
    "a_trigger_with_its_data": _starting(
        {"index": 0, "data": {"to_state": "off", "from_state": {"state": "on"}}}
    ),
    "a_trigger_that_is_not_there": _starting({"index": 4}),
    "a_trigger_id_that_is_not_there": _starting({"id": "window"}),
    "no_trigger_named": _starting({"data": {}}),
    "a_state_of_nobody": {
        "kind": "automation",
        "config": {
            "triggers": [{"trigger": "event", "event_type": "boo"}],
            "actions": [_NOTIFY],
        },
        "trigger": {"index": 0, "data": {"to_state": "on"}},
    },
    "a_moment_that_is_none": _starting(
        {"index": 0, "data": {"to_state": {"state": "on", "last_changed": "noon"}}}
    ),
    "a_disabled_trigger": {
        "kind": "automation",
        "config": {
            "triggers": [{"trigger": "event", "event_type": "boo", "enabled": False}],
            "actions": [_NOTIFY],
        },
        "trigger": {"index": 0},
    },
    "invalid": _steps({"action": "light.turn_on", "nonsense": True}),
    "assumed": _steps(
        {**_DOOR_IS, "state": "off"}, assume={"binary_sensor.door": "off"}
    ),
    "assumed_nowhere": _steps(_NOTIFY, assume={"binary_sensor.gone": "off"}),
    "assumed_no_entity": _steps(_NOTIFY, assume={"door": "off"}),
    "assumed_no_state": _steps(_NOTIFY, assume={"binary_sensor.door": True}),
    "assumed_wrong_keys": _steps(
        _NOTIFY, assume={"binary_sensor.door": {"state": "on", "unit": "x"}}
    ),
    "assumed_no_attributes": _steps(
        _NOTIFY, assume={"binary_sensor.door": {"attributes": ["x"]}}
    ),
    "a_script_without_its_field": {
        "kind": "script",
        "config": {
            "fields": {"room": {}, "level": {}},
            "sequence": [
                {
                    "action": "notify.phone",
                    "data": {"message": "{{ room }} {{ level is defined }}"},
                }
            ],
        },
        "variables": {"room": "Hall"},
    },
    "trigger_variables_that_fail": {
        "kind": "automation",
        "config": _automation(_NOTIFY, trigger_variables={"x": "{{ 1 / 0 }}"}),
    },
    "variables_that_fail": {
        "kind": "automation",
        "config": _automation(_NOTIFY, variables={"x": "{{ 'a' | int }}"}),
    },
    # What a step reads.
    "reads_the_trigger": _steps(
        {"variables": {"state": "{{ trigger.to_state.state }}"}},
        {"action": "notify.phone", "data": {"message": "{{ state }} {{ who }}"}},
    ),
    "reads_a_key_of_the_trigger": {
        "kind": "automation",
        "config": _automation(
            {"action": "notify.phone", "data": {"message": "{{ trigger.for }}"}},
            {"variables": {"all": "{{ trigger }}"}},
        ),
        "trigger": {"id": "door"},
    },
    "reads_the_context": _steps(
        {"action": "notify.phone", "data": {"message": "{{ context.id }}"}}
    ),
    "reads_what_a_step_changes": _steps(
        _TOGGLE_HALL, {"condition": "state", **_HALL, "state": "on"}
    ),
    "reads_what_a_step_may_change": _steps(
        {"action": "notify.phone", "data": {"message": "Boo", "on": "light.hall"}},
        {"condition": "template", "value_template": "{{ states.light.hall.state }}"},
    ),
    "reads_the_house_after_a_call": _steps(
        {"action": "shell_command.reboot"}, {**_DOOR_IS, "state": "on"}
    ),
    "reads_the_clock_after_a_wait": _steps(
        {"delay": 5}, {"condition": "time", "after": "10:00:00"}
    ),
    "reads_the_house_after_a_wait": _steps(
        {"delay": {"minutes": 5}},
        {"action": "notify.phone", "data": {"message": "{{ now() }}"}},
        {"variables": {"door": "{{ states('binary_sensor.door') }}"}},
        {"if": [{**_DOOR_IS, "state": "on"}], "then": [_NOTIFY]},
    ),
    "reads_a_response": _steps(
        {"action": "answers.ask", "response_variable": "answer"},
        {"action": "notify.phone", "data": {"message": "{{ answer.text }}"}},
        {"stop": "Done", "response_variable": "answer"},
    ),
    "reads_a_response_that_may_fail": _steps(
        {
            "action": "answers.ask",
            "response_variable": "answer",
            "continue_on_error": True,
        },
        {"stop": "Done", "response_variable": "answer"},
    ),
    # Where it stops.
    "a_scene": _steps(_NOTIFY, {"scene": "scene.evening"}),
    "side_by_side": _steps({"parallel": [_NOTIFY]}),
    "again_and_again": _steps({"repeat": {"count": 2, "sequence": [_NOTIFY]}}),
    "an_event": _steps({"event": "boo"}),
    "a_script_call": _steps(
        {"action": "script.turn_on", "target": {"entity_id": "script.x"}}
    ),
    "the_setup": _steps({"action": "homeassistant.reload_all"}),
    "enabled_at_random": _steps({**_NOTIFY, "enabled": "{{ [1, 0] | random }}"}),
    "enabled_by_the_trigger": _steps({**_NOTIFY, "enabled": "{{ trigger.id == 'x' }}"}),
    "disabled": _steps({**_NOTIFY, "enabled": False}),
    "a_stop": _steps({"stop": "Enough"}),
    "a_stop_with_an_error": _steps({"stop": "Broken", "error": True}),
    "a_stop_without_its_response": _steps({"stop": "Done", "response_variable": "x"}),
    "a_nested_sequence_that_ends": _steps(
        {"sequence": [{**_DOOR_IS, "state": "off"}]}, _NOTIFY
    ),
    "a_choice": _steps(
        {
            "choose": [
                {"conditions": [{**_DOOR_IS, "state": "off"}], "sequence": []},
                {"conditions": [{**_DOOR_IS, "state": "on"}], "sequence": [_NOTIFY]},
            ],
            "default": [],
        }
    ),
    "a_choice_that_reads_the_trigger": _steps(
        {
            "choose": [
                {
                    "conditions": [{"condition": "trigger", "id": "door"}],
                    "sequence": [_NOTIFY],
                }
            ]
        }
    ),
    "a_conversation": _steps(
        {"set_conversation_response": "{{ trigger.sentence }}"},
        {"set_conversation_response": None},
    ),
    # Conditions.
    "conditions_that_hold_others": {
        "kind": "automation",
        "config": _automation(
            _NOTIFY,
            conditions=[
                {"or": [{**_DOOR_IS, "state": "on"}, {**_DOOR_IS, "state": "off"}]},
                {"not": [{**_DOOR_IS, "state": "on"}]},
            ],
        ),
    },
    "conditions_left_out": {
        "kind": "automation",
        "config": _automation(_NOTIFY, conditions=[{**_DOOR_IS, "state": "off"}]),
        "skip_conditions": True,
    },
    "a_condition_that_draws": {
        "kind": "automation",
        "config": _automation(_NOTIFY, conditions=["{{ [true, false] | random }}"]),
    },
    "a_condition_that_fails": {
        "kind": "automation",
        "config": _automation(
            _NOTIFY,
            conditions=[
                {"condition": "state", "entity_id": "light.gone", "state": "on"}
            ],
        ),
    },
    "a_condition_after_a_change": _steps(
        _TOGGLE_HALL,
        {
            "condition": "numeric_state",
            "entity_id": "input_number.level",
            "value_template": "{{ state.state }}",
            "above": 3,
        },
    ),
    # Waits.
    "a_delay_at_random": _steps({"delay": "{{ range(1, 9) | random }}"}),
    "a_delay_by_the_trigger": _steps({"delay": "{{ trigger.for }}"}),
    "a_delay_that_is_none": _steps({"delay": "{{ 'soon' }}"}),
    "a_wait_that_may_time_out": _steps(
        {
            "wait_template": "{{ is_state('binary_sensor.door', 'off') }}",
            "timeout": 5,
            "continue_on_timeout": False,
        }
    ),
    "a_wait_that_times_out": _steps(
        {"wait_template": "{{ false }}", "timeout": 0, "continue_on_timeout": False}
    ),
    "a_wait_for_the_house": _steps(
        {"wait_template": "{{ is_state('binary_sensor.door', 'off') }}", "timeout": 5},
        {"action": "notify.phone", "data": {"message": "{{ wait.completed }}"}},
    ),
    "a_wait_at_random": _steps(
        {"wait_template": "{{ [1, 0] | random }}", "timeout": 0},
        {"action": "notify.phone", "data": {"message": "{{ wait.completed }}"}},
    ),
    "a_wait_not_known_to_time_out": _steps(
        {
            "wait_template": "{{ trigger.id == 'x' }}",
            "timeout": 0,
            "continue_on_timeout": False,
        }
    ),
    "a_wait_forever": _steps({"wait_template": "{{ false }}"}),
    "a_wait_for_a_trigger": _steps(
        {
            "wait_for_trigger": [
                {"trigger": "event", "event_type": "boo", "variables": {"x": "{{ 1 }}"}}
            ]
        },
        {"action": "notify.phone", "data": {"message": "{{ wait.trigger }}"}},
        {"stop": "Done", "response_variable": "x"},
    ),
    # What it calls, on what, with what.
    "an_action_not_known": _steps({"action": "light.{{ trigger.id }}"}),
    "a_target_not_known": _steps(
        {"action": "light.turn_on", "target": {"entity_id": "{{ trigger.entity_id }}"}}
    ),
    "a_target_drawn": _steps(
        {
            "action": "light.turn_on",
            "target": {"entity_id": "{{ ['light.hall', 'light.lounge'] | random }}"},
        }
    ),
    "a_target_in_data_not_known": _steps(
        {"action": "light.turn_on", "data": {"entity_id": "{{ trigger.entity_id }}"}}
    ),
    "data_not_known": _steps(
        {
            "action": "light.turn_on",
            "target": _HALL,
            "data": {"brightness": "{{ trigger.id }}", "flash": "short"},
        }
    ),
    "data_drawn": _steps(
        {"action": "notify.phone", "data": {"message": "{{ [1, 2] | random }}"}}
    ),
    "a_number_not_known": _steps(
        {
            "action": "input_number.set_value",
            "target": {"entity_id": "input_number.level"},
            "data": {"value": "{{ trigger.id }}"},
        }
    ),
    "a_key_it_does_not_take": _steps(
        {
            "action": "input_number.set_value",
            "target": {"entity_id": "input_number.level"},
            "data": {"value": "{{ trigger.id }}", "nonsense": 1},
        }
    ),
    "an_action_not_there": _steps({"action": "light.blink", "target": _HALL}),
    "an_action_that_only_answers": _steps({"action": "answers.ask"}),
    "an_action_that_never_answers": _steps({**_NOTIFY, "response_variable": "answer"}),
    "invalid_data": _steps(
        {
            "action": "input_number.set_value",
            "target": {"entity_id": "input_number.level"},
            "data": {"value": "much"},
        }
    ),
    "an_error_passed_over": _steps(
        {
            "action": "input_select.select_option",
            "target": {"entity_id": "input_select.mode"},
            "data": {"option": "gone"},
            "continue_on_error": True,
        }
    ),
    "a_template_that_fails": _steps(
        {
            "action": "notify.phone",
            "data": {"message": "{{ states('sensor.gone') | float }}"},
        }
    ),
    "features_it_lacks": _on("input_boolean.guest", "fan.oscillate", oscillating=True),
    "another_variable_drawn": _steps(
        {"variables": {"dice": "{{ range(1, 7) | random }}"}},
        {"action": "notify.phone", "data": {"message": "{{ dice }}"}},
    ),
    "everywhere": _steps({"action": "light.turn_off", "target": {"entity_id": "all"}}),
    # What it does to each entity.
    "already": _on("light.lounge", "light.turn_on", brightness=153),
    "changes": _on("light.lounge", "light.turn_on", brightness=20),
    "off": _on("light.lounge", "light.turn_off"),
    "missing_and_unavailable": _steps(
        {
            "action": "light.turn_on",
            "target": {"entity_id": ["light.porch", "light.gone"]},
        }
    ),
    "a_group": _on("light.downstairs", "light.turn_on"),
    "data_handed_on": _on("light.lounge", "homeassistant.turn_on", brightness=3),
    "asks_for_more": _on("light.lounge", "light.turn_on", white=True),
    "a_brightness_step": _on("light.lounge", "light.turn_on", brightness_step=10),
    "a_brightness_that_is_none": _on("light.lounge", "light.turn_on", brightness="x"),
    "a_color_temperature": _on("light.color", "light.turn_on", color_temp_kelvin=3000),
    "a_color_temperature_too_far": _on(
        "light.white", "light.turn_on", color_temp_kelvin=9000
    ),
    "no_rule": _on("light.lounge", "light.dance"),
    "another_domain": _on("light.lounge", "switch.turn_on"),
    "a_number_out_of_range": _on(
        "input_number.level", "input_number.set_value", value=900
    ),
    "a_number_without_a_range": _on("number.bare", "number.set_value", value=9),
    "a_number_that_steps": _on("input_number.level", "input_number.increment"),
    "a_number_that_steps_far": _on(
        "input_number.level", "input_number.increment", cycle=True
    ),
    "a_number_with_an_amount": _on(
        "input_number.level", "input_number.increment", amount=3
    ),
    "a_number_without_a_step": _on("input_number.bare", "input_number.increment"),
    "a_select_that_steps": _on("input_select.mode", "input_select.select_next"),
    "a_select_that_cycles": _on(
        "input_select.mode", "input_select.select_next", cycle=True
    ),
    "a_select_first": _on("input_select.mode", "input_select.select_first"),
    "a_select_without_options": _on("select.bare", "select.select_first"),
    "an_option_of_nobody": _on("select.bare", "select.select_option", option="x"),
    "a_text": _on("text.bare", "text.set_value", value="x"),
    "a_text_left_alone": _on("input_text.bare", "input_text.set_value", value="x"),
    "a_setter_without_its_value": _on("select.mode", "select.select_option", x=1),
    "a_fan_without_modes": _on("fan.bare", "fan.turn_on", preset_mode="eco"),
    "a_fan_without_that_mode": _on("fan.modes", "fan.turn_on", preset_mode="eco"),
    "every_run": _on("light.hall", "light.toggle"),
    # Notifications.
    "a_notification_shown": _steps(
        {
            "action": "persistent_notification.create",
            "data": {"message": "Boo", "notification_id": "boo"},
        },
        {
            "action": "persistent_notification.create",
            "data": {"message": "{{ trigger.id }}", "notification_id": "boo"},
        },
        {
            "action": "persistent_notification.create",
            "data": {"message": "Boo", "notification_id": "boo"},
        },
        {
            "action": "persistent_notification.dismiss",
            "data": {"notification_id": "gone"},
        },
    ),
    "a_phone_tag": _steps(
        {
            "action": "notify.mobile_app_pixel",
            "data": {"message": "Boo", "data": {"tag": "boo"}},
        },
        {
            "action": "notify.mobile_app_pixel",
            "data": {"message": "clear_notification", "data": {"tag": "boo"}},
        },
        {
            "action": "notify.mobile_app_pixel",
            "data": {"message": "Boo", "data": {"tag": "boo", "alert_once": True}},
        },
    ),
    # An automation that turns itself off.
    "itself": {
        "kind": "automation",
        "entity_id": "automation.itself",
        "config": _automation(
            {
                "action": "automation.turn_off",
                "target": {"entity_id": "automation.itself"},
            },
            _NOTIFY,
        ),
    },
    "itself_with_unknown_stop": {
        "kind": "automation",
        "entity_id": "automation.itself",
        "config": _automation(
            {
                "action": "automation.turn_off",
                "target": {"entity_id": "automation.itself"},
                "data": {"stop_actions": "{{ trigger.id == 'x' }}"},
            },
        ),
    },
    "itself_with_a_strange_stop": {
        "kind": "automation",
        "entity_id": "automation.itself",
        "config": _automation(
            {
                "action": "homeassistant.turn_off",
                "target": {"entity_id": "automation.itself"},
                "data": {"stop_actions": "maybe"},
            },
        ),
    },
    "itself_twice": {
        "kind": "automation",
        "entity_id": "automation.itself",
        "config": _automation(
            {
                "action": "automation.toggle",
                "target": {"entity_id": "automation.other"},
            },
            {"action": "shell_command.reboot"},
            {
                "action": "automation.toggle",
                "target": {"entity_id": "automation.itself"},
            },
        ),
    },
    "off_and_busy": {
        "kind": "automation",
        "entity_id": "automation.busy",
        "config": _automation(_NOTIFY),
    },
}
