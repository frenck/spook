"""Tests for target reference extraction from raw configurations."""

from __future__ import annotations

from typing import Any

import pytest

from custom_components.spook.references.extraction import (
    blueprint_config_to_judge,
    event_payload_keys_to_leave_alone,
    extract_attribute_references_from_config,
    extract_platform_keys_from_config,
    extract_targets_from_config,
    fixed_variables,
    mentioned_only_in_disabled_steps,
    numeric_state_threshold_entities,
    numeric_threshold_entities,
    only_in_disabled_steps,
    state_condition_entities,
    with_blueprint_switches_off,
    without_disabled_steps,
    without_never_rendered,
)
from custom_components.spook.templates.reading import device_ids_in_configuration


def test_repeat_nested_targets_are_found() -> None:
    """Test targets inside repeat sequences are collected.

    Home Assistant's built-in reference walkers miss ``repeat`` entirely;
    this walker is the compensation.
    """
    config = {
        "actions": [
            {
                "repeat": {
                    "count": 3,
                    "sequence": [
                        {
                            "action": "light.turn_on",
                            "target": {"area_id": "attic"},
                        },
                        {
                            "wait_for_trigger": [
                                {
                                    "trigger": "state",
                                    "entity_id": "binary_sensor.motion",
                                },
                            ],
                            "timeout": 10,
                        },
                    ],
                    "until": [
                        {
                            "condition": "device",
                            "device_id": "abcdef0123456789abcdef0123456789",
                            "domain": "light",
                            "type": "is_on",
                        },
                    ],
                },
            },
        ],
    }

    targets = extract_targets_from_config(config)

    assert targets.area_ids == {"attic"}
    assert targets.device_ids == {"abcdef0123456789abcdef0123456789"}


def test_targets_in_triggers_conditions_and_actions() -> None:
    """Test target blocks are collected from every automation section."""
    config = {
        "triggers": [
            {
                "trigger": "light.turned_on",
                "target": {"floor_id": "upstairs", "label_id": ["security"]},
            },
        ],
        "conditions": [
            {
                "condition": "device",
                "device_id": "1234567890abcdef1234567890abcdef",
                "domain": "light",
                "type": "is_on",
            },
        ],
        "actions": [
            {
                "choose": [
                    {
                        "conditions": [],
                        "sequence": [
                            {
                                "action": "light.turn_off",
                                "target": {
                                    "area_id": ["kitchen", "hallway"],
                                },
                            },
                        ],
                    },
                ],
                "default": [
                    {
                        "action": "light.turn_off",
                        "data": {"area_id": "garage"},
                    },
                ],
            },
        ],
    }

    targets = extract_targets_from_config(config)

    assert targets.area_ids == {"kitchen", "hallway", "garage"}
    assert targets.device_ids == {"1234567890abcdef1234567890abcdef"}
    assert targets.floor_ids == {"upstairs"}
    assert targets.label_ids == {"security"}


def test_event_data_and_variables_are_excluded() -> None:
    """Test payload subtrees are not mistaken for references.

    An ``area_id`` inside ``event_data`` filters incoming events, and
    variables only become references where they are used.
    """
    config = {
        "triggers": [
            {
                "trigger": "event",
                "event_type": "custom_event",
                "event_data": {"device_id": "payload", "area_id": "payload"},
            },
        ],
        "variables": {"area_id": "not_a_reference"},
        "actions": [
            {
                "event": "outgoing_event",
                "event_data_template": {"label_id": "payload"},
            },
        ],
    }

    targets = extract_targets_from_config(config)

    assert targets.area_ids == set()
    assert targets.device_ids == set()
    assert targets.label_ids == set()


@pytest.mark.parametrize(
    "value",
    [
        "{{ my_area }}",
        "all",
        "none",
        "",
        42,
        None,
        {"nested": "dict"},
    ],
)
def test_unresolvable_values_are_skipped(value: Any) -> None:
    """Test templated, constant, and non-string values are not collected."""
    config = {"actions": [{"target": {"area_id": value}}]}

    assert extract_targets_from_config(config).area_ids == set()


def test_mixed_list_keeps_plain_ids_only() -> None:
    """Test lists keep plain IDs while skipping unresolvable entries."""
    config = {
        "target": {"area_id": ["kitchen", "{{ dynamic }}", "none", 5]},
    }

    assert extract_targets_from_config(config).area_ids == {"kitchen"}


@pytest.mark.parametrize("config", [None, [], {}, "just a string", 42])
def test_empty_or_scalar_configs_yield_nothing(config: Any) -> None:
    """Test degenerate configurations produce no references."""
    targets = extract_targets_from_config(config)

    assert not targets.area_ids
    assert not targets.device_ids
    assert not targets.floor_ids
    assert not targets.label_ids


def test_platform_keys_from_all_sections() -> None:
    """Test trigger and condition keys are collected everywhere."""
    config = {
        "triggers": [
            {"trigger": "state", "entity_id": "light.kitchen"},
            {"platform": "samsung_tv.turned_on"},
        ],
        "conditions": [
            {
                "condition": "or",
                "conditions": [{"condition": "sun", "after": "sunset"}],
            },
        ],
        "actions": [
            {
                "repeat": {
                    "count": 2,
                    "sequence": [
                        {
                            "wait_for_trigger": [{"trigger": "ghost.appeared"}],
                        },
                        {"condition": "template", "value_template": "{{ true }}"},
                    ],
                },
            },
        ],
    }

    keys = extract_platform_keys_from_config(config)

    assert keys.trigger_keys == {"state", "samsung_tv.turned_on", "ghost.appeared"}
    assert keys.condition_keys == {"or", "sun", "template"}


def test_platform_keys_skip_payloads_and_trigger_condition_ids() -> None:
    """Test payload data and trigger condition IDs are not platform keys.

    Service data can hold ``platform`` or ``condition`` keys (a weather
    condition, for example), and the trigger *condition* references
    trigger IDs, not platforms, in its ``trigger`` field.
    """
    config = {
        "triggers": [
            {
                "trigger": "event",
                "event_type": "x",
                "event_data": {"platform": "payload"},
            },
        ],
        "conditions": [{"condition": "trigger", "trigger": "my_trigger_id"}],
        "actions": [
            {
                "action": "weather.set",
                "data": {"condition": "sunny", "platform": "payload"},
            },
        ],
        "use_blueprint": {"input": {"condition": "free-form"}},
    }

    keys = extract_platform_keys_from_config(config)

    assert keys.trigger_keys == {"event"}
    assert keys.condition_keys == {"trigger"}


def test_device_ids_extracted_from_template_config() -> None:
    """Test device_entities() device IDs are pulled from templated config."""
    config = {
        "actions": [
            {
                "action": "light.turn_on",
                "target": {
                    "entity_id": "{{ device_entities('abc123device') }}",
                },
            },
            {
                "action": "notify.notify",
                "data": {
                    "message": (
                        '{{ device_entities("def456device") | length }} devices'
                    ),
                },
            },
        ],
    }

    assert device_ids_in_configuration(config) == {"abc123device", "def456device"}


def test_device_extraction_ignores_non_device_templates() -> None:
    """Test templates without device_entities yield no device IDs."""
    config = {"value_template": "{{ states('sensor.x') }}"}

    assert device_ids_in_configuration(config) == set()


def test_a_device_id_that_is_not_a_registry_id_is_not_a_reference() -> None:
    """Some integrations take a `device_id` of their own making.

    RFLink's `send_command` wants a protocol ID like `newkaku_0000c6c2_1`,
    which is action data rather than a reference to anything in the device
    registry. Collecting it means telling somebody their working automation
    points at a device that does not exist.
    """
    targets = extract_targets_from_config(
        {
            "action": "rflink.send_command",
            "data": {"device_id": "newkaku_0000c6c2_1", "command": "on"},
        }
    )

    assert targets.device_ids == set()


def test_a_real_device_id_in_action_data_is_still_a_reference() -> None:
    """Actions that target devices write them there too, and those count."""
    targets = extract_targets_from_config(
        {
            "action": "light.turn_on",
            "data": {"device_id": "abcdef0123456789abcdef0123456789"},
        }
    )

    assert targets.device_ids == {"abcdef0123456789abcdef0123456789"}


def test_without_disabled_steps_leaves_out_what_is_parked() -> None:
    """Disabled list items go, however deep; everything else stays."""
    config = {
        "triggers": [
            {"trigger": "state", "entity_id": "light.a"},
            {"enabled": False, "trigger": "state", "entity_id": "light.b"},
        ],
        "actions": [
            {
                "if": [],
                "then": [
                    {"enabled": False, "action": "light.turn_on"},
                    {"action": "light.turn_off"},
                ],
            }
        ],
    }

    assert without_disabled_steps(config) == {
        "triggers": [{"trigger": "state", "entity_id": "light.a"}],
        "actions": [{"if": [], "then": [{"action": "light.turn_off"}]}],
    }


def test_with_blueprint_switches_off_turns_off_what_a_template_switches() -> None:
    """A templated `enabled` reads false; a boolean, as text or not, stays."""
    config = {
        "triggers": [
            {"trigger": "state", "entity_id": "light.a", "enabled": "{{ x }}"},
            {"trigger": "state", "entity_id": "light.b", "enabled": "off"},
            {"trigger": "state", "entity_id": "light.c", "enabled": True},
        ],
        "actions": [
            {
                "action": "light.turn_on",
                "enabled": "{{ y }}",
                # Data is data, even when it looks like a step.
                "data": {"enabled": "{{ z }}"},
            },
            {
                "repeat": {
                    # And so are the items a repeat goes over.
                    "for_each": [{"enabled": "{{ true }}", "value": "{{ w }}"}],
                    "sequence": [],
                }
            },
        ],
    }

    assert with_blueprint_switches_off(config) == {
        "triggers": [
            {"trigger": "state", "entity_id": "light.a", "enabled": False},
            {"trigger": "state", "entity_id": "light.b", "enabled": "off"},
            {"trigger": "state", "entity_id": "light.c", "enabled": True},
        ],
        "actions": [
            {
                "action": "light.turn_on",
                "enabled": False,
                "data": {"enabled": "{{ z }}"},
            },
            {
                "repeat": {
                    "for_each": [{"enabled": "{{ true }}", "value": "{{ w }}"}],
                    "sequence": [],
                }
            },
        ],
    }
    # A copy: the configuration Home Assistant holds is left as it is.
    assert config["triggers"][0]["enabled"] == "{{ x }}"


def test_without_disabled_steps_leaves_service_data_alone() -> None:
    """Service data is payload: an `enabled` key in there is not a step."""
    config = [
        {
            "action": "script.turn_on",
            "data": {"items": [{"enabled": False, "area_id": "kitchen"}]},
        }
    ]

    assert without_disabled_steps(config) == config


def test_without_disabled_steps_leaves_trigger_variables_alone() -> None:
    """Trigger variables are payload too: an `enabled` key there is a value."""
    config = {
        "trigger_variables": {"rooms": [{"enabled": False, "area_id": "kitchen"}]},
        "triggers": [],
    }

    assert without_disabled_steps(config) == config


def test_without_disabled_steps_leaves_attributes_alone() -> None:
    """Attributes of a template entity are data: one called `enabled` too."""
    config = {
        "sensor": [
            {
                "state": "{{ 1 }}",
                "attributes": {
                    "enabled": "off",
                    "other": "{{ states('light.gone') }}",
                },
            }
        ],
    }

    assert without_disabled_steps(config) == config


def test_only_in_disabled_steps() -> None:
    """What only a parked step names, and nothing a running one names too."""
    config = [
        {"enabled": False, "action": "light.turn_on", "target": {"area_id": "attic"}},
        {"enabled": False, "action": "light.turn_on", "target": {"area_id": "hall"}},
        {"action": "light.turn_off", "target": {"area_id": "hall"}},
    ]

    left_out = only_in_disabled_steps(
        config, lambda found: extract_targets_from_config(found).area_ids
    )

    assert "attic" in left_out
    assert "hall" not in left_out


def test_mentioned_only_in_disabled_steps_ignores_what_the_key_means() -> None:
    """Whatever key a parked step holds a string under, it is parked.

    Home Assistant reads keys Spook's walkers do not, and both read disabled
    steps. A string that only shows up in those cannot be named by anything
    that runs.
    """
    config = {
        "triggers": [
            {"enabled": False, "trigger": "time", "at": "input_datetime.parked"},
            {"enabled": "{{ false }}", "trigger": "time", "at": "input_datetime.maybe"},
            {"trigger": "time", "at": "input_datetime.both"},
        ],
        "actions": [
            {"enabled": False, "scene": "scene.parked"},
            {"enabled": False, "scene": "input_datetime.both"},
        ],
    }

    parked = mentioned_only_in_disabled_steps(config)

    assert {"input_datetime.parked", "scene.parked"} <= parked
    assert "input_datetime.maybe" not in parked
    assert "input_datetime.both" not in parked


def test_mentioned_only_in_disabled_steps_reads_running_steps_like_core() -> None:
    """Home Assistant lowercases an entity ID and splits a comma separated list.

    A running step that names `scene.parked` that way still names it.
    """
    config = [
        {"enabled": False, "scene": "scene.parked"},
        {
            "action": "scene.turn_on",
            "target": {"entity_id": "light.kitchen, Scene.Parked"},
        },
    ]

    assert "scene.parked" not in mentioned_only_in_disabled_steps(config)


def test_without_disabled_steps_takes_off_as_home_assistant_does() -> None:
    """`enabled` is a boolean the way Home Assistant reads one: text and 0 too.

    A template there decides while running, so its step stays.
    """
    config = {
        "actions": [
            {"action": "light.turn_on", "enabled": "false"},
            {"action": "light.turn_on", "enabled": "Off"},
            {"action": "light.turn_on", "enabled": 0},
            {"action": "light.toggle", "enabled": "{{ is_state('x', 'on') }}"},
            {"action": "light.turn_off", "enabled": "on"},
        ],
    }

    assert without_disabled_steps(config) == {
        "actions": [
            {"action": "light.toggle", "enabled": "{{ is_state('x', 'on') }}"},
            {"action": "light.turn_off", "enabled": "on"},
        ],
    }


def test_without_disabled_steps_leaves_out_a_single_parked_step() -> None:
    """One step written without a list is parked all the same."""
    config = {
        "triggers": {"trigger": "state", "entity_id": "light.a"},
        "actions": {"enabled": False, "action": "light.turn_on"},
    }

    assert without_disabled_steps(config) == {
        "triggers": {"trigger": "state", "entity_id": "light.a"}
    }


def test_without_disabled_steps_leaves_variables_alone() -> None:
    """Variables are payload: an `enabled` key in there is not a parked step."""
    config = {
        "variables": {
            "settings": {"enabled": False, "lamp": "light.kitchen"},
            "items": [{"enabled": False, "value": "{{ states('light.hall') }}"}],
        },
        "actions": [{"enabled": False, "action": "light.turn_on"}],
    }

    assert without_disabled_steps(config) == {
        "variables": config["variables"],
        "actions": [],
    }


@pytest.mark.parametrize(
    "config",
    [
        {"trigger": "numeric_state", "above": "input_number.limit"},
        {"platform": "numeric_state", "above": "input_number.limit"},
        {"condition": "numeric_state", "below": "input_number.limit"},
        {"condition": "numeric_state", "below": "Input_Number.Limit"},
    ],
)
def test_a_numeric_state_threshold_entity_is_found(config: dict[str, Any]) -> None:
    """Test the entity a numeric state threshold is read from is found."""
    assert numeric_state_threshold_entities(config) == {"input_number.limit"}


@pytest.mark.parametrize(
    "config",
    [
        # A number, or a number written as text.
        {"condition": "numeric_state", "above": 5},
        {"condition": "numeric_state", "above": "5"},
        # Home Assistant refuses a template or another domain there.
        {"condition": "numeric_state", "above": "{{ states('sensor.limit') }}"},
        {"condition": "numeric_state", "above": "light.kitchen"},
        # Only a numeric state trigger or condition has a threshold.
        {"condition": "state", "above": "sensor.limit"},
        {"trigger": "template", "below": "sensor.limit"},
        {"above": "sensor.limit"},
    ],
)
def test_a_numeric_state_threshold_that_is_no_entity_is_left_alone(
    config: dict[str, Any],
) -> None:
    """Test a threshold that is no entity, or no threshold, is not read."""
    assert numeric_state_threshold_entities(config) == set()


def test_mentioned_only_in_disabled_steps_reads_parked_steps_like_core() -> None:
    """A parked step writing an entity ID with capitals is read lowercased too.

    Home Assistant's own list holds `scene.parked` for `Scene.Parked`, and that
    is what has to drop out.
    """
    config = [
        {"enabled": False, "scene": "Scene.Parked"},
        {"action": "light.turn_on", "target": {"entity_id": "light.kitchen"}},
    ]

    assert "scene.parked" in mentioned_only_in_disabled_steps(config)


def test_numeric_threshold_entities_with_a_type_that_is_no_text() -> None:
    """A threshold type that is a list is no threshold, and no crash either."""
    config = {
        "trigger": "light.brightness_crossed_threshold",
        "options": {
            "threshold": {"type": ["above"], "value": {"entity": "input_number.x"}}
        },
    }

    assert numeric_threshold_entities(config) == set()


@pytest.mark.parametrize(
    ("config", "expected"),
    [
        (
            {"condition": "state", "state": "input_select.mode"},
            {"input_select.mode"},
        ),
        (
            {"condition": "state", "state": ["home", "input_number.level"]},
            {"input_number.level"},
        ),
        (
            {"condition": "state", "attribute": "a", "state": "input_text.wanted"},
            {"input_text.wanted"},
        ),
        # Home Assistant does not lower case it, so this is a state.
        ({"condition": "state", "state": "input_select.Mode"}, set()),
        # Only five input domains count.
        ({"condition": "state", "state": "sensor.mode"}, set()),
        ({"condition": "state", "state": "input_button.press"}, set()),
        ({"condition": "state", "state": "{{ states('input_select.mode') }}"}, set()),
        ({"condition": "state", "state": 5}, set()),
        # A state trigger takes its states as written.
        ({"trigger": "state", "to": "input_select.mode"}, set()),
        ({"platform": "state", "to": "input_select.mode"}, set()),
        ({"state": "input_select.mode"}, set()),
    ],
)
def test_state_condition_entities(config: dict[str, Any], expected: set[str]) -> None:
    """Test only an input helper a state condition compares with is read."""
    assert state_condition_entities(config) == expected


def test_without_never_rendered_keeps_attributes_of_any_name() -> None:
    """The attributes of a template entity are named freely, and all rendered.

    One called `description` is an attribute like any other. The entity's
    own description, and a step's alias, are still never rendered.
    """
    config = {
        "description": "{{ states('light.one') }}",
        "attributes": {
            "description": "{{ states('light.two') }}",
            "alias": "{{ states('light.three') }}",
        },
        "actions": [{"alias": "{{ states('light.four') }}", "action": "x.y"}],
    }

    assert without_never_rendered(config) == {
        "attributes": {
            "description": "{{ states('light.two') }}",
            "alias": "{{ states('light.three') }}",
        },
        "actions": [{"action": "x.y"}],
    }


def test_without_never_rendered_leaves_a_note_out() -> None:
    """A note is kept with a step and never rendered, unlike one in its data."""
    config = {
        "triggers": [{"note": "{{ states('light.one') }}", "trigger": "x"}],
        "actions": [
            {
                "note": "{{ states('light.two') }}",
                "action": "notify.phone",
                "data": {"note": "{{ states('light.three') }}"},
            }
        ],
    }

    assert without_never_rendered(config) == {
        "triggers": [{"trigger": "x"}],
        "actions": [
            {
                "action": "notify.phone",
                "data": {"note": "{{ states('light.three') }}"},
            }
        ],
    }


@pytest.mark.parametrize("event_type", [42, 4.2, True, {"half": "way"}])
def test_an_event_type_of_another_shape_names_no_integration(event_type: Any) -> None:
    """Test an event type that is no text or list is somebody's own, not an error.

    A draft somebody is still typing can hold anything there. It names no
    integration, so its payload is left alone, like any other own event.
    """
    config = {
        "trigger": "event",
        "event_type": event_type,
        "event_data": {"entity_id": "light.gone"},
    }

    assert event_payload_keys_to_leave_alone(config) == frozenset(
        {"event_data", "event_data_template"}
    )


# The example of issue #3245, after the Cover Control Automation blueprint.
POSITION_SOURCE = {
    "variables": {
        "blind": "cover.example",
        "position_source": "current_position_attr",
        "current_position": (
            "{% set source = position_source %}"
            "{% if source == 'current_position_attr' %}"
            "{{ state_attr(blind, 'current_position') }}"
            "{% elif source == 'position_attr' %}"
            "{{ state_attr(blind, 'position') }}"
            "{% endif %}"
        ),
    },
    "triggers": [{"trigger": "state", "entity_id": "input_boolean.example"}],
    "actions": [
        {
            "if": [
                (
                    "{{ position_source == 'position_attr'"
                    " and state_attr(blind, 'position') is none }}"
                )
            ],
            "then": [{"stop": "This cover has no position attribute"}],
        }
    ],
}


def test_a_branch_a_blueprint_input_rules_out_names_no_attribute() -> None:
    """Test an attribute read only where an input picks another way is left out.

    The blueprint reads `current_position` or `position`, by the input. Only
    the one picked is ever read. Issue #3245.
    """
    judged = blueprint_config_to_judge(POSITION_SOURCE, made_from_blueprint=True)

    assert extract_attribute_references_from_config(judged).pairs == {
        ("cover.example", "current_position")
    }


def test_a_branch_a_blueprint_input_picks_is_still_read() -> None:
    """Test the attribute of the way the input picks is read."""
    config = {
        **POSITION_SOURCE,
        "variables": {
            **POSITION_SOURCE["variables"],
            "position_source": "position_attr",
        },
    }
    judged = blueprint_config_to_judge(config, made_from_blueprint=True)

    assert extract_attribute_references_from_config(judged).pairs == {
        ("cover.example", "position")
    }


def test_a_branch_somebody_rules_out_themselves_is_still_read() -> None:
    """Test the same, written by hand, is still read: they can fix what it guards."""
    judged = blueprint_config_to_judge(POSITION_SOURCE, made_from_blueprint=False)

    assert extract_attribute_references_from_config(judged).pairs == {
        ("cover.example", "current_position"),
        ("cover.example", "position"),
    }


@pytest.mark.parametrize(
    ("config", "expected"),
    [
        ({"variables": {"x": "a"}}, {"x": {"a"}}),
        # Set again later in the run: either of them.
        (
            {"variables": {"x": "a"}, "actions": [{"variables": {"x": "b"}}]},
            {"x": {"a", "b"}},
        ),
        ({"trigger_variables": {"x": "a"}}, {"x": {"a"}}),
        # Set by a template too: anything.
        (
            {"variables": {"x": "a"}, "actions": [{"variables": {"x": "{{ y }}"}}]},
            {},
        ),
        # Home Assistant makes a number, a boolean or a list of these.
        ({"variables": {"x": "1"}}, {}),
        ({"variables": {"x": "True"}}, {}),
        ({"variables": {"x": "['a']"}}, {}),
        ({"variables": {"x": 1}}, {}),
        # Also given by a step.
        (
            {"variables": {"x": "a"}, "actions": [{"response_variable": "x"}]},
            {},
        ),
        # An item a repeat goes over is data, whatever its keys are called.
        (
            {
                "variables": {"x": "a"},
                "actions": [
                    {
                        "repeat": {
                            "for_each": [{"response_variable": "x"}],
                            "sequence": [],
                        }
                    }
                ],
            },
            {"x": {"a"}},
        ),
        # Whoever calls a script hands it any variable they like.
        ({"variables": {"x": "a"}, "sequence": []}, {}),
        ({"sequence": [{"variables": {"x": "a"}}]}, {}),
        # Home Assistant's own.
        ({"variables": {"trigger": "a", "repeat": "a"}}, {}),
        # What a trigger hands the template it renders on a message.
        ({"trigger_variables": {"value": "a", "value_json": "a"}}, {}),
        # The data of an action belongs to what is called.
        ({"actions": [{"data": {"variables": {"x": "a"}}}]}, {}),
    ],
)
def test_fixed_variables(config: dict[str, Any], expected: dict[str, set[str]]) -> None:
    """Test a variable is fixed only when every value it may hold is known text."""
    assert fixed_variables(config) == expected
