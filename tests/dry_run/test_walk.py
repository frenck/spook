"""Tests for walking the steps of an automation or script.

Most of these pin a premise, not only a shape: where the dry run cannot
know, it must say so, and not give the answer the house has now. A walk
that judged a step on a state an earlier step changes would be wrong in
the way that matters.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.helpers import (
    area_registry as ar,
    config_validation as cv,
    device_registry as dr,
    entity_registry as er,
)
import probatio
from pytest_homeassistant.common import MockConfigEntry, async_mock_service

from custom_components.spook.dry_run import DryRunError
import pytest

from .conftest import automation, dry_run

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .conftest import Calls

pytestmark = pytest.mark.usefixtures("house")

HALL_ON = {"action": "light.turn_on", "target": {"entity_id": "light.hall"}}
LOUNGE_ON = {"action": "light.turn_on", "target": {"entity_id": "light.lounge"}}


def _is(entity_id: str, state: str) -> dict[str, Any]:
    """Return a state condition."""
    return {"condition": "state", "entity_id": entity_id, "state": state}


def _step(answer: dict[str, Any], path: str) -> dict[str, Any]:
    """Return the row of a step by its path."""
    return next(step for step in answer["steps"] if step["path"] == path)


async def test_a_change_makes_a_later_read_unknown(hass: HomeAssistant) -> None:
    """Test a condition on a light an earlier step turns on cannot be told.

    The hall is off now. A walk that checked the condition against the house
    would say the run stops there, while a real run turns the light on first.
    """
    answer = await dry_run(hass, automation(HALL_ON, _is("light.hall", "on")))

    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/1"
    assert answer["why"] == "it reads light.hall, which action/0 changes"
    assert answer["changes_nothing"] is None


async def test_a_call_that_changes_nothing_keeps_the_rest_known(
    hass: HomeAssistant,
) -> None:
    """Test a call that is already done taints nothing: the rest is exact."""
    answer = await dry_run(
        hass, automation(LOUNGE_ON, _is("light.lounge", "on"), _is("light.hall", "on"))
    )

    assert _step(answer, "action/0")["entities"] == {"light.lounge": "already"}
    assert _step(answer, "action/1")["result"] is True
    assert answer["ends"] == "condition_failed"
    assert answer["at"] == "action/2"
    assert answer["changes_nothing"] is True


async def test_a_change_reaches_the_device_and_its_groups(hass: HomeAssistant) -> None:
    """Test the taint reaches the device's other entities and the groups.

    Not the other members of a group the entity is in: they stay as they are.
    """
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("test", "desk")}
    )
    entity_registry = er.async_get(hass)
    for domain, object_id in (("light", "desk"), ("sensor", "desk_power")):
        entity_registry.async_get_or_create(
            domain,
            "test",
            object_id,
            device_id=device.id,
            suggested_object_id=object_id,
        )
    hass.states.async_set("light.desk", "off")
    hass.states.async_set("sensor.desk_power", "0")
    hass.states.async_set(
        "light.downstairs", "on", {"entity_id": ["light.desk", "light.lounge"]}
    )
    desk_on = {"action": "light.turn_on", "target": {"entity_id": "light.desk"}}

    reads_power = await dry_run(
        hass, automation(desk_on, _is("sensor.desk_power", "0"))
    )
    reads_group = await dry_run(
        hass, automation(desk_on, _is("light.downstairs", "on"))
    )
    reads_sibling = await dry_run(hass, automation(desk_on, _is("light.lounge", "on")))
    # The group's members change with it, and so do their devices.
    group_reads_power = await dry_run(
        hass,
        automation(
            {"action": "light.turn_off", "target": {"entity_id": "light.downstairs"}},
            _is("sensor.desk_power", "0"),
        ),
    )

    assert reads_power["why"] == "it reads sensor.desk_power, which action/0 changes"
    assert reads_group["why"] == "it reads light.downstairs, which action/0 changes"
    assert reads_sibling["ends"] == "finished"
    assert (
        group_reads_power["why"] == "it reads sensor.desk_power, which action/0 changes"
    )


async def test_a_call_spook_cannot_bound_makes_every_read_unknown(
    hass: HomeAssistant,
) -> None:
    """Test an action that aims at nothing Spook sees taints the whole house.

    A template that reads no state stays known.
    """
    answer = await dry_run(
        hass,
        automation(
            {"action": "shell_command.reboot"},
            {"condition": "template", "value_template": "{{ 1 + 1 == 2 }}"},
            _is("switch.coffee", "off"),
        ),
    )

    assert _step(answer, "action/0")["verdict"] == {
        "unknown": "Spook has no rule for shell_command.reboot, and it aims at no entity"
    }
    assert _step(answer, "action/1")["result"] is True
    assert answer["at"] == "action/2"
    assert (
        answer["why"] == "it reads the house, after action/0 calls shell_command.reboot"
    )


async def test_saying_something_changes_no_state(hass: HomeAssistant) -> None:
    """Test a notification is a change every run, and taints nothing."""
    answer = await dry_run(
        hass,
        automation(
            {"action": "notify.phone", "data": {"message": "Boo"}},
            _is("switch.coffee", "off"),
        ),
    )

    assert _step(answer, "action/0") == {
        "path": "action/0",
        "call": "notify.phone",
        "data": {"message": "Boo"},
        "verdict": "every_run",
    }
    assert answer["ends"] == "finished"
    assert answer["changes_nothing"] is False


async def test_trigger_data_not_given_is_unknown(hass: HomeAssistant) -> None:
    """Test a template reading trigger data nobody gave cannot be told."""
    config = automation(
        {
            "if": [
                {
                    "condition": "template",
                    "value_template": "{{ trigger.to_state.state == 'on' }}",
                }
            ],
            "then": [HALL_ON],
        }
    )

    without = await dry_run(hass, config, trigger={"id": "door"})
    given = await dry_run(
        hass, config, trigger={"id": "door", "data": {"to_state": "on"}}
    )

    assert without["ends"] == "cannot_tell"
    assert without["why"] == (
        "it reads trigger.to_state: the trigger data was not given, so it is not known"
    )
    assert without["trigger"]["not_given"] == ["to_state"]
    assert given["ends"] == "finished"
    assert _step(given, "action/0")["if"] == "then"


async def test_without_a_trigger_reading_it_is_unknown(hass: HomeAssistant) -> None:
    """Test a run without a trigger says reading it is unknown, even its ID."""
    config = automation(
        {
            "choose": [
                {
                    "conditions": [{"condition": "trigger", "id": "door"}],
                    "sequence": [HALL_ON],
                }
            ]
        }
    )

    without = await dry_run(hass, config)
    with_trigger = await dry_run(hass, config, trigger={"index": 0})

    assert without["ends"] == "cannot_tell"
    assert "it reads trigger" in without["why"]
    assert _step(with_trigger, "action/0")["choose"] == 0


async def test_a_response_is_unknown_to_who_reads_it(hass: HomeAssistant) -> None:
    """Test an action's response is unknown, and so is a variable made of it."""
    hass.services.async_register(
        "weather",
        "get_forecasts",
        lambda _call: {},
        supports_response="only",  # type: ignore[arg-type]
    )
    answer = await dry_run(
        hass,
        automation(
            {"action": "weather.get_forecasts", "response_variable": "forecast"},
            {"variables": {"rain": "{{ forecast.rain }}"}},
            {"action": "notify.phone", "data": {"message": "{{ rain }}"}},
        ),
    )

    assert _step(answer, "action/1")["variables"] == {
        "rain": (
            "unknown: it reads rain: it reads forecast: it is the response of "
            "action/0, which only a real run gives"
        )
    }
    assert _step(answer, "action/2")["data"].startswith("unknown: it reads rain")
    assert answer["changes_nothing"] is None


async def test_an_action_that_does_not_exist_stops_the_run(hass: HomeAssistant) -> None:
    """Test a missing action ends in an error, also with continue_on_error."""
    answer = await dry_run(
        hass,
        automation(
            {"action": "light.flicker", "continue_on_error": True},
            HALL_ON,
        ),
    )

    assert _step(answer, "action/0")["not_found"] is True
    assert answer["ends"] == "error"
    assert answer["at"] == "action/0"


async def test_invalid_data_stops_the_run(hass: HomeAssistant) -> None:
    """Test data the action's schema refuses ends in an error."""
    answer = await dry_run(
        hass,
        automation(
            {
                "action": "input_boolean.turn_on",
                "target": {"entity_id": "input_boolean.guest"},
                "data": {"brightness": 100},
            }
        ),
    )

    assert "brightness" in _step(answer, "action/0")["invalid"]
    assert answer["ends"] == "error"


async def test_continue_on_error_goes_on_after_data_that_does_not_render(
    hass: HomeAssistant,
) -> None:
    """Test data that fails to render is passed over with continue_on_error.

    Home Assistant counts it as a hiccup of the call, not a mistake in the
    configuration, so the run goes on.
    """
    broken = {
        "action": "notify.phone",
        "data": {"message": "{{ states('sensor.nothing') | float }}"},
    }

    stops = await dry_run(hass, automation(broken, HALL_ON))
    goes_on = await dry_run(
        hass, automation({**broken, "continue_on_error": True}, HALL_ON)
    )

    assert stops["ends"] == "error"
    assert goes_on["ends"] == "finished"
    assert _step(goes_on, "action/0")["continues"] is True
    assert "light.hall" in _step(goes_on, "action/1")["entities"]


async def test_stop_ends_the_run(hass: HomeAssistant) -> None:
    """Test a stop ends the run, as stopped or as an error."""
    stopped = await dry_run(hass, automation({"stop": "Enough"}, HALL_ON))
    failed = await dry_run(hass, automation({"stop": "Broken", "error": True}, HALL_ON))

    assert stopped["ends"] == "stopped"
    assert stopped["stop"] == "Enough"
    assert failed["ends"] == "error"
    assert failed["error"] == "Broken"
    assert len(stopped["steps"]) == 1


async def test_a_disabled_step_is_skipped(hass: HomeAssistant) -> None:
    """Test a disabled step is skipped, and one enabled by unknown data stops."""
    disabled = await dry_run(hass, automation({**HALL_ON, "enabled": False}))
    unsure = await dry_run(
        hass, automation({**HALL_ON, "enabled": "{{ trigger.id == 'door' }}"})
    )

    assert disabled["steps"] == [{"path": "action/0", "skipped": "disabled"}]
    assert disabled["changes_nothing"] is True
    assert unsure["ends"] == "cannot_tell"
    assert unsure["why"].startswith("whether it is enabled is not known")


async def test_the_conditions_of_an_automation(hass: HomeAssistant) -> None:
    """Test conditions that do not hold end the walk, unless skipped."""
    config = automation(HALL_ON, conditions=[_is("switch.coffee", "on")])

    checked = await dry_run(hass, config)
    skipped = await dry_run(hass, config, skip_conditions=True)

    assert checked["ends"] == "condition_failed"
    assert checked["conditions"]["checked"] == [
        {
            "path": "condition/0",
            "condition": "state",
            "result": False,
            "state": "off",
            "wanted_state": "on",
        }
    ]
    assert checked["changes_nothing"] is True
    assert skipped["conditions"] == {"skipped": True}
    assert skipped["ends"] == "finished"


async def test_a_condition_that_holds_others_shows_its_parts(
    hass: HomeAssistant,
) -> None:
    """Test a `not`, `and` or `or` shows what each part saw, not one part's values.

    Flattened, a `not` around "the switch is unknown" read as a condition
    that wants the switch unknown. A part that was not needed says so.
    """
    not_unknown = {
        "condition": "not",
        "conditions": [
            _is("switch.coffee", "unknown"),
            {
                "condition": "or",
                "conditions": [
                    _is("light.hall", "on"),
                    {
                        "condition": "template",
                        "value_template": "{{ is_state('light.lounge', 'off') }}",
                    },
                ],
            },
        ],
    }
    hall_and_coffee = {
        "condition": "and",
        "conditions": [_is("light.hall", "on"), _is("switch.coffee", "off")],
    }

    answer = await dry_run(
        hass, automation(HALL_ON, conditions=[not_unknown, hall_and_coffee])
    )

    assert answer["conditions"]["checked"] == [
        {
            "path": "condition/0",
            "condition": "not",
            "result": True,
            "parts": [
                {
                    "condition": "state",
                    "result": False,
                    "state": "off",
                    "wanted_state": "unknown",
                },
                {
                    "condition": "or",
                    "result": False,
                    "parts": [
                        {
                            "condition": "state",
                            "result": False,
                            "state": "off",
                            "wanted_state": "on",
                        },
                        {
                            "condition": "template",
                            "result": False,
                            "entities": ["light.lounge"],
                        },
                    ],
                },
            ],
        },
        {
            "path": "condition/1",
            "condition": "and",
            "result": False,
            "parts": [
                {
                    "condition": "state",
                    "result": False,
                    "state": "off",
                    "wanted_state": "on",
                },
                {"condition": "state", "skipped": "not_needed"},
            ],
        },
    ]


async def test_one_condition_that_fails_decides_unknown_ones(
    hass: HomeAssistant,
) -> None:
    """Test a list with a condition that surely fails fails, unknowns or not."""
    answer = await dry_run(
        hass,
        automation(
            HALL_ON,
            {
                "if": [_is("light.hall", "on"), _is("switch.coffee", "on")],
                "then": [LOUNGE_ON],
            },
        ),
    )

    assert _step(answer, "action/1")["if"] == "none"
    assert answer["ends"] == "finished"


async def test_variables_and_scopes(hass: HomeAssistant) -> None:
    """Test variables render in order, each seeing the ones before it.

    One set in a nested sequence is set for the rest of the run, the way
    Home Assistant assigns a variable nothing around it defines.
    """
    answer = await dry_run(
        hass,
        automation(
            {"variables": {"level": 30, "double": "{{ level * 2 }}"}},
            {
                "sequence": [
                    {"variables": {"inner": "{{ double + 1 }}"}},
                    {
                        "action": "light.turn_on",
                        "target": {"entity_id": "light.hall"},
                        "data": {"brightness": "{{ inner }}"},
                    },
                ]
            },
            {
                "action": "notify.phone",
                "data": {"message": "{{ inner | default('gone') }}"},
            },
        ),
        variables={"given": True},
    )

    assert _step(answer, "action/0")["variables"] == {"level": 30, "double": 60}
    assert _step(answer, "action/1/sequence/1")["data"] == {"brightness": 61}
    assert _step(answer, "action/2")["data"] == {"message": 61}


async def test_a_script_with_fields(hass: HomeAssistant) -> None:
    """Test a script walks its sequence, with the fields it was given."""
    script = {
        "fields": {"room": {}, "level": {}},
        "variables": {"target": "light.{{ room }}"},
        "sequence": [
            {
                "action": "light.turn_on",
                "target": {"entity_id": "{{ target }}"},
                "data": {"brightness": "{{ level | default(255) }}"},
            }
        ],
    }

    answer = await dry_run(hass, script, kind="script", variables={"room": "lounge"})

    assert answer["variables"] == {"target": "light.lounge"}
    assert _step(answer, "sequence/0")["entities"] == {
        "light.lounge": {"changes": {"brightness": [153, 255]}}
    }
    assert answer["notes"] == [
        (
            "Fields not given: level. Templates read them as undefined, like a "
            "run without them."
        )
    ]


async def test_a_random_draw_makes_the_answer_unsure(hass: HomeAssistant) -> None:
    """Test a call with a random draw says so, and changes nothing is unsure."""
    answer = await dry_run(
        hass,
        automation(
            {
                "action": "light.turn_on",
                "target": {"entity_id": "light.lounge"},
                "data": {"brightness": "{{ [153, 153] | random }}"},
            }
        ),
    )

    assert _step(answer, "action/0")["random"] is True
    assert "unknown" in _step(answer, "action/0")["entities"]["light.lounge"]
    assert answer["changes_nothing"] is None


@pytest.mark.parametrize(
    "step",
    [
        {
            "action": "light.turn_on",
            "target": {"entity_id": "{{ ['light.hall', 'light.lounge'] | random }}"},
        },
        {
            "action": "light.turn_on",
            "data": {"entity_id": "{{ ['light.hall', 'light.lounge'] | random }}"},
        },
    ],
)
async def test_what_a_call_aims_at_drawn_at_random_is_not_predicted(
    hass: HomeAssistant, step: dict[str, Any]
) -> None:
    """Test a call aimed at a random entity gets no verdict from one draw."""
    answer = await dry_run(hass, automation(step))

    assert answer["ends"] == "cannot_tell"
    assert answer["at"].startswith("action/0")
    assert answer["changes_nothing"] is None


async def test_what_a_real_start_would_meet(hass: HomeAssistant, house: Calls) -> None:
    """Test the notes: off, running in single mode, a trigger that could not fire."""
    hass.states.async_set("automation.evening", "off", {"current": 1, "mode": "single"})
    config = {
        "triggers": [{"trigger": "state", "entity_id": "switch.coffee", "to": "on"}],
        "actions": [HALL_ON],
    }

    answer = await dry_run(
        hass, config, entity_id="automation.evening", trigger={"index": 0}
    )

    assert answer["notes"] == [
        "It is off: its triggers would not start it.",
        "It runs right now and its mode is single: a real start now would be dropped.",
        (
            "switch.coffee is off now, so with the current state this trigger "
            "could not have just fired."
        ),
    ]
    assert not any(house.values())


async def test_what_cannot_start(hass: HomeAssistant) -> None:
    """Test a draft that does not validate, or a trigger it does not have."""
    with pytest.raises(DryRunError, match="does not validate"):
        await dry_run(hass, {"triggers": [], "actions": [{"nonsense": 1}]})
    with pytest.raises(DryRunError, match="no trigger 3"):
        await dry_run(hass, automation(HALL_ON), trigger={"index": 3})
    with pytest.raises(DryRunError, match="no trigger with ID gone"):
        await dry_run(hass, automation(HALL_ON), trigger={"id": "gone"})


async def test_many_entities_are_counted(hass: HomeAssistant) -> None:
    """Test a call that reaches many entities lists some and counts the rest."""
    answer = await dry_run(
        hass,
        automation(
            {
                "action": "light.turn_on",
                "target": {"entity_id": ["light.lounge", "light.hall", "light.porch"]},
            }
        ),
        limit=2,
    )

    assert list(_step(answer, "action/0")["entities"]) == ["light.hall", "light.lounge"]
    assert _step(answer, "action/0")["more_entities"] == 1


async def test_a_condition_reads_what_it_compares_with(hass: HomeAssistant) -> None:
    """Test a numeric_state held to an input_number a step changes is unknown.

    Home Assistant does not count the input_number as an entity the
    condition reads, but the condition reads it all the same.
    """
    answer = await dry_run(
        hass,
        automation(
            {
                "action": "input_number.set_value",
                "target": {"entity_id": "input_number.level"},
                "data": {"value": 80},
            },
            {
                "condition": "numeric_state",
                "entity_id": "sensor.temperature",
                "above": "input_number.level",
            },
        ),
    )

    assert answer["ends"] == "cannot_tell"
    assert answer["why"] == "it reads input_number.level, which action/0 changes"


async def test_an_entity_handed_in_the_data_is_tainted(hass: HomeAssistant) -> None:
    """Test the media player tts.speak plays on is not known after it speaks."""
    hass.states.async_set("tts.cloud", "unknown")
    hass.states.async_set("media_player.kitchen", "idle")
    hass.services.async_register("tts", "speak", lambda _call: None)

    answer = await dry_run(
        hass,
        automation(
            {
                "action": "tts.speak",
                "target": {"entity_id": "tts.cloud"},
                "data": {
                    "media_player_entity_id": "media_player.kitchen",
                    "message": "Boo",
                },
            },
            _is("media_player.kitchen", "idle"),
        ),
    )

    assert answer["why"] == "it reads media_player.kitchen, which action/0 may change"


async def test_a_tts_engine_changes_when_it_speaks(hass: HomeAssistant) -> None:
    """Test the state of a tts engine, when it last spoke, is not known after."""
    hass.states.async_set("tts.cloud", "2026-12-04T10:00:00+00:00")
    hass.services.async_register("tts", "speak", lambda _call: None)

    answer = await dry_run(
        hass,
        automation(
            {
                "action": "tts.speak",
                "target": {"entity_id": "tts.cloud"},
                "data": {"message": "Boo"},
            },
            _is("tts.cloud", "2026-12-04T10:00:00+00:00"),
        ),
    )

    assert _step(answer, "action/0")["entities"] == {"tts.cloud": "every_run"}
    assert answer["why"] == "it reads tts.cloud, which action/0 changes"


async def test_an_entity_handed_next_to_unknown_data_is_tainted(
    hass: HomeAssistant,
) -> None:
    """Test a message nobody knows leaves the media player tts.speak plays on."""
    hass.states.async_set("tts.cloud", "unknown")
    hass.states.async_set("media_player.kitchen", "idle")
    hass.services.async_register("tts", "speak", lambda _call: None)

    answer = await dry_run(
        hass,
        automation(
            {
                "action": "tts.speak",
                "target": {"entity_id": "tts.cloud"},
                "data": {
                    "media_player_entity_id": "media_player.kitchen",
                    "message": "{{ trigger.to_state.name }} opened",
                },
            },
            _is("media_player.kitchen", "idle"),
        ),
    )

    assert _step(answer, "action/0")["data"].startswith("unknown: ")
    assert answer["why"] == "it reads media_player.kitchen, which action/0 may change"


async def test_an_unknown_entity_handed_over_taints_the_house(
    hass: HomeAssistant,
) -> None:
    """Test a media player nobody knows can be any player, so none is known."""
    hass.states.async_set("tts.cloud", "unknown")
    hass.states.async_set("media_player.kitchen", "idle")
    hass.services.async_register("tts", "speak", lambda _call: None)

    answer = await dry_run(
        hass,
        automation(
            {
                "action": "tts.speak",
                "target": {"entity_id": "tts.cloud"},
                "data": {
                    "media_player_entity_id": "{{ trigger.entity_id }}",
                    "message": "Boo",
                },
            },
            _is("media_player.kitchen", "idle"),
        ),
    )

    assert answer["ends"] == "cannot_tell"
    assert answer["why"] == (
        "it reads the house, after action/0 hands over media_player_entity_id"
    )


async def test_a_preset_mode_a_fan_does_not_have_stops_the_run(
    hass: HomeAssistant,
) -> None:
    """Test a fan refuses a preset mode it does not list, before it turns on."""
    hass.states.async_set("fan.attic", "off", {"preset_modes": ["eco"]})
    hass.states.async_set("fan.loft", "off")
    async_mock_service(
        hass,
        "fan",
        "turn_on",
        schema=cv.make_entity_service_schema({probatio.Optional("preset_mode"): str}),
    )

    def _turbo(entity_id: str) -> dict[str, Any]:
        return {
            "action": "fan.turn_on",
            "target": {"entity_id": entity_id},
            "data": {"preset_mode": "turbo"},
        }

    refused = await dry_run(hass, automation(_turbo("fan.attic"), HALL_ON))
    not_said = await dry_run(hass, automation(_turbo("fan.loft"), HALL_ON))

    assert refused["ends"] == "error"
    assert refused["at"] == "action/0"
    assert _step(refused, "action/0")["entities"] == {"fan.attic": "refuses"}
    assert not_said["ends"] == "cannot_tell"
    assert not_said["why"] == (
        "fan.loft does not report its preset modes, so whether it takes turbo "
        "is not known"
    )


async def test_a_trigger_named_by_its_registry_id(hass: HomeAssistant) -> None:
    """Test a trigger naming its entity by registry ID hands on the entity ID."""
    entry = er.async_get(hass).async_get_or_create(
        "binary_sensor", "test", "garage", suggested_object_id="garage"
    )
    hass.states.async_set("binary_sensor.garage", "on")
    config = {
        "triggers": [{"trigger": "state", "entity_id": entry.id}],
        "actions": [
            {"action": "notify.phone", "data": {"message": "{{ trigger.entity_id }}"}}
        ],
    }

    answer = await dry_run(hass, config, trigger={"index": 0})

    assert answer["trigger"]["entity_id"] == "binary_sensor.garage"
    assert answer["steps"][0]["data"] == {"message": "binary_sensor.garage"}


async def test_only_triggers_that_hand_on_an_entity_get_one(
    hass: HomeAssistant,
) -> None:
    """Test an event trigger gets no entity_id filled in."""
    config = {
        "triggers": [
            {
                "trigger": "event",
                "event_type": "call_service",
                "event_data": {"entity_id": "light.hall"},
            }
        ],
        "actions": [
            {"action": "notify.phone", "data": {"message": "{{ trigger.entity_id }}"}}
        ],
    }

    answer = await dry_run(hass, config, trigger={"index": 0})

    assert "entity_id" not in answer["trigger"]
    assert answer["steps"][0]["data"].startswith("unknown: it reads trigger.entity_id")


async def test_data_that_aims_is_split_like_the_schema_splits_it(
    hass: HomeAssistant,
) -> None:
    """Test entity IDs in one string reach each entity, the way the schema splits them."""
    async_mock_service(
        hass,
        "light",
        "turn_on",
        schema=cv.make_entity_service_schema({}, extra=probatio.ALLOW_EXTRA),
    )
    answer = await dry_run(
        hass,
        automation(
            {
                "action": "light.turn_on",
                "data": {"entity_id": "light.hall, light.lounge"},
            }
        ),
    )

    assert set(_step(answer, "action/0")["entities"]) == {"light.hall", "light.lounge"}


async def test_an_unknown_value_keeps_what_the_data_aims_at(
    hass: HomeAssistant,
) -> None:
    """Test a brightness nobody knows leaves the light the data names."""
    answer = await dry_run(
        hass,
        automation(
            {
                "action": "light.turn_on",
                "data": {
                    "entity_id": "light.hall",
                    "brightness": "{{ trigger.to_state.attributes.level }}",
                },
            },
            _is("light.hall", "off"),
        ),
    )

    assert list(_step(answer, "action/0")["entities"]) == ["light.hall"]
    assert "unknown" in _step(answer, "action/0")["entities"]["light.hall"]
    # And it is tainted: a later look at the hall cannot be told.
    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/1"


async def test_data_that_aims_somewhere_unknown_cannot_be_told(
    hass: HomeAssistant,
) -> None:
    """Test data that aims with what nobody gave ends the walk."""
    answer = await dry_run(
        hass,
        automation(
            {
                "action": "light.turn_on",
                "data": {"entity_id": "{{ trigger.entity_id }}", "brightness": 10},
            }
        ),
    )

    assert answer["ends"] == "cannot_tell"
    assert answer["why"].startswith("what it aims at is not known")


async def test_entity_id_none_leaves_the_area(hass: HomeAssistant) -> None:
    """Test an entity_id of none next to an area still reaches the area."""
    area = ar.async_get(hass).async_create("Kitchen")
    entry = er.async_get(hass).async_get_or_create(
        "light", "test", "kitchen", suggested_object_id="kitchen"
    )
    er.async_get(hass).async_update_entity(entry.entity_id, area_id=area.id)
    hass.states.async_set("light.kitchen", "off")

    answer = await dry_run(
        hass,
        automation(
            {
                "action": "light.turn_on",
                "target": {"entity_id": "none", "area_id": area.id},
            }
        ),
    )

    assert _step(answer, "action/0")["entities"] == {
        "light.kitchen": {"changes": {"state": ["off", "on"]}}
    }


async def test_a_script_that_does_not_exist_stops_the_run(
    hass: HomeAssistant,
) -> None:
    """Test a script that is not there is an error, not a run Spook cannot follow."""
    answer = await dry_run(hass, automation({"action": "script.no_such_script"}))

    assert answer["ends"] == "error"
    assert _step(answer, "action/0")["not_found"] is True


async def test_a_refusal_leaves_the_others_changed(hass: HomeAssistant) -> None:
    """Test the entities that take a call change, also when another refuses it.

    Home Assistant calls every entity before it raises the refusal. With
    continue_on_error, the run goes on, and select.a is party by then.
    """
    async_mock_service(hass, "select", "select_option")
    hass.states.async_set("select.a", "home", {"options": ["home", "party"]})
    hass.states.async_set("select.b", "home", {"options": ["home"]})

    answer = await dry_run(
        hass,
        automation(
            {
                "action": "select.select_option",
                "target": {"entity_id": ["select.a", "select.b"]},
                "data": {"option": "party"},
                "continue_on_error": True,
            },
            _is("select.a", "home"),
        ),
    )

    assert _step(answer, "action/0")["entities"] == {
        "select.a": {"changes": {"state": ["home", "party"]}},
        "select.b": "refuses",
    }
    assert answer["ends"] == "cannot_tell"
    assert answer["why"] == "it reads select.a, which action/0 changes"


async def test_a_later_call_on_a_changed_entity_is_unknown(
    hass: HomeAssistant,
) -> None:
    """Test a call on an entity an earlier step changes is not judged on now."""
    answer = await dry_run(
        hass,
        automation(
            HALL_ON, {"action": "light.turn_off", "target": {"entity_id": "light.hall"}}
        ),
    )

    assert _step(answer, "action/1")["entities"] == {
        "light.hall": {"unknown": "it reads light.hall, which action/0 changes"}
    }


async def test_a_refusal_after_a_change_cannot_be_told(hass: HomeAssistant) -> None:
    """Test whether a changed entity refuses a call is not judged on now."""
    async_mock_service(hass, "input_select", "set_options")
    async_mock_service(hass, "input_select", "select_option")
    hass.states.async_set("input_select.mode", "home", {"options": ["home", "away"]})

    answer = await dry_run(
        hass,
        automation(
            {
                "action": "input_select.set_options",
                "target": {"entity_id": "input_select.mode"},
                "data": {"options": ["home", "party"]},
            },
            {
                "action": "input_select.select_option",
                "target": {"entity_id": "input_select.mode"},
                "data": {"option": "party"},
            },
        ),
    )

    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/1"


async def test_a_disabled_condition_is_not_read(hass: HomeAssistant) -> None:
    """Test a condition disabled by a template is skipped before its body is read."""
    answer = await dry_run(
        hass,
        automation(
            {"stop": "Done"},
            conditions=[
                {
                    "condition": "template",
                    "value_template": "{{ trigger.to_state.state == 'on' }}",
                    "enabled": "{{ false }}",
                }
            ],
        ),
    )

    assert answer["conditions"]["checked"][0]["skipped"] == "disabled"
    assert answer["ends"] == "stopped"


async def test_a_key_named_enabled_in_variables_is_read(hass: HomeAssistant) -> None:
    """Test a variable with an enabled key reads the house like any other."""
    answer = await dry_run(
        hass,
        automation(
            HALL_ON,
            {"variables": {"payload": {"enabled": "{{ states('light.hall') }}"}}},
            {
                "condition": "template",
                "value_template": "{{ payload.enabled == 'off' }}",
            },
        ),
    )

    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/2"


async def test_trigger_variables_see_the_ones_before_them(hass: HomeAssistant) -> None:
    """Test trigger variables render one by one, like Home Assistant sets them up."""
    answer = await dry_run(
        hass,
        automation(
            {"variables": {"level": "{{ derived }}"}},
            trigger_variables={"base": 5, "derived": "{{ base + 1 }}"},
        ),
    )

    assert answer["ends"] == "finished"
    assert _step(answer, "action/0")["variables"] == {"level": 6}


async def test_a_variable_drawn_at_random_decides_nothing(
    hass: HomeAssistant,
) -> None:
    """Test a branch on a coin flip kept in a variable is not predicted."""
    answer = await dry_run(
        hass,
        automation(
            {"variables": {"coin": "{{ [true, false] | random }}"}},
            {
                "if": [{"condition": "template", "value_template": "{{ coin }}"}],
                "then": [HALL_ON],
            },
        ),
    )

    assert answer["ends"] == "cannot_tell"
    assert answer["at"].startswith("action/1")
    assert answer["changes_nothing"] is None


@pytest.mark.parametrize(
    ("step", "at"),
    [
        ({**HALL_ON, "enabled": "{{ [true, false] | random }}"}, "action/0"),
        (
            {
                "if": [
                    {
                        "condition": "template",
                        "value_template": "{{ [true, false] | random }}",
                    }
                ],
                "then": [HALL_ON],
            },
            "action/0",
        ),
    ],
)
async def test_a_random_decision_is_not_predicted(
    hass: HomeAssistant, step: dict[str, Any], at: str
) -> None:
    """Test a draw deciding whether something runs is no answer for a real run."""
    answer = await dry_run(hass, automation(step))

    assert answer["changes_nothing"] is None
    assert answer["ends"] == "cannot_tell"
    assert answer["at"].startswith(at)


@pytest.mark.parametrize("domain", ["automation", "homeassistant"])
@pytest.mark.parametrize(
    ("data", "ends"),
    [
        ({}, "stopped"),
        ({"stop_actions": False}, "finished"),
        ({"stop_actions": "false"}, "finished"),
    ],
)
async def test_an_automation_turning_itself_off_stops_its_run(
    hass: HomeAssistant, house: Calls, domain: str, data: dict[str, Any], ends: str
) -> None:
    """Test turning itself off ends the run, unless told not to stop it."""
    hass.states.async_set("automation.evening", "on")
    async_mock_service(hass, "automation", "turn_off")
    if domain == "homeassistant":
        async_mock_service(hass, "homeassistant", "turn_off")

    answer = await dry_run(
        hass,
        automation(
            {
                "action": f"{domain}.turn_off",
                "target": {"entity_id": "automation.evening"},
                "data": data,
            },
            HALL_ON,
        ),
        entity_id="automation.evening",
        trigger={"index": 0},
    )

    assert answer["ends"] == ends
    walked = [step["path"] for step in answer["steps"]]
    assert ("action/1" in walked) is (ends == "finished")
    assert not any(house.values())


async def test_clearing_the_tts_cache_is_not_speaking(hass: HomeAssistant) -> None:
    """Test tts.clear_cache does not count as saying something every run."""
    hass.services.async_register("tts", "clear_cache", lambda _call: None)

    answer = await dry_run(hass, automation({"action": "tts.clear_cache"}))

    assert answer["changes_nothing"] is None


async def test_spooks_automation_run_is_not_followed(hass: HomeAssistant) -> None:
    """Test Spook's automation.run starts another run, like automation.trigger."""
    hass.states.async_set("automation.chained", "on")
    async_mock_service(hass, "automation", "run")

    answer = await dry_run(
        hass,
        automation(
            {"action": "automation.run", "target": {"entity_id": "automation.chained"}}
        ),
    )

    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/0"


async def test_a_value_template_of_a_numeric_state_is_not_bounded(
    hass: HomeAssistant,
) -> None:
    """Test a numeric_state value template, read per entity, after a change."""
    answer = await dry_run(
        hass,
        automation(
            {
                "action": "input_number.set_value",
                "target": {"entity_id": "input_number.level"},
                "data": {"value": 80},
            },
            {
                "condition": "or",
                "conditions": [
                    {
                        "condition": "numeric_state",
                        "entity_id": "sensor.temperature",
                        "value_template": (
                            "{{ states(state.attributes.limit_entity) | float }}"
                        ),
                        "above": 10,
                    }
                ],
            },
        ),
    )

    assert answer["ends"] == "cannot_tell"
    assert "value template of a numeric_state" in answer["why"]


async def test_toggling_itself_after_a_change_is_not_predicted(
    hass: HomeAssistant, house: Calls
) -> None:
    """Test a toggle of itself, after a step turned it off, cannot be told."""
    hass.states.async_set("automation.evening", "on")
    async_mock_service(hass, "automation", "turn_off")
    async_mock_service(hass, "automation", "toggle")
    myself = {"entity_id": "automation.evening"}

    answer = await dry_run(
        hass,
        automation(
            {
                "action": "automation.turn_off",
                "target": myself,
                "data": {"stop_actions": False},
            },
            {"action": "automation.toggle", "target": myself},
            HALL_ON,
        ),
        entity_id="automation.evening",
        trigger={"index": 0},
    )

    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/1"
    assert not any(house.values())


async def test_an_amount_spooks_increment_may_refuse_is_not_predicted(
    hass: HomeAssistant, house: Calls
) -> None:
    """Test an increment by an amount, which can be refused, cannot be told."""
    async_mock_service(hass, "input_number", "increment")

    answer = await dry_run(
        hass,
        automation(
            {
                "action": "input_number.increment",
                "target": {"entity_id": "input_number.level"},
                "data": {"amount": 0.5},
            },
            HALL_ON,
        ),
    )

    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/0"
    assert not any(house.values())


async def test_changing_how_the_house_is_set_up_is_not_followed(
    hass: HomeAssistant, house: Calls
) -> None:
    """Test a call that moves an entity out of its area ends the walk.

    A later template on area_id, or a target by area, reads the setup, and
    the walk does not follow it changing.
    """
    async_mock_service(hass, "homeassistant", "remove_entity_from_area")

    answer = await dry_run(
        hass,
        automation(
            {
                "action": "homeassistant.remove_entity_from_area",
                "data": {"entity_id": "light.hall"},
            },
            HALL_ON,
        ),
    )

    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/0"
    assert not any(house.values())


async def test_a_text_it_may_refuse_is_not_predicted(
    hass: HomeAssistant, house: Calls
) -> None:
    """Test a text longer than a text entity takes ends the walk."""
    hass.states.async_set(
        "text.code", "1234", {"min": 0, "max": 4, "pattern": "[0-9]*", "mode": "text"}
    )
    async_mock_service(hass, "text", "set_value")

    answer = await dry_run(
        hass,
        automation(
            {
                "action": "text.set_value",
                "target": {"entity_id": "text.code"},
                "data": {"value": "12345"},
            },
            HALL_ON,
        ),
    )

    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/0"
    assert not any(house.values())


async def test_a_given_trigger_state_keeps_its_moments(hass: HomeAssistant) -> None:
    """Test last_changed given with a trigger state is the one templates read."""
    config = automation(
        {
            "if": [
                {
                    "condition": "template",
                    "value_template": (
                        "{{ trigger.from_state.last_changed.year == 2020 }}"
                    ),
                }
            ],
            "then": [HALL_ON],
        }
    )
    from_state = {"state": "off", "last_changed": "2020-01-01T00:00:00+00:00"}

    answer = await dry_run(
        hass,
        config,
        trigger={"id": "door", "data": {"from_state": from_state, "to_state": "on"}},
    )

    assert _step(answer, "action/0")["if"] == "then"

    with pytest.raises(DryRunError, match=r"from_state\.last_changed is not a date"):
        await dry_run(
            hass,
            config,
            trigger={
                "id": "door",
                "data": {"from_state": {"state": "off", "last_changed": "soon"}},
            },
        )
