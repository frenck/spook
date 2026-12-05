"""Tests for what part of an automation or script names something.

Every shape of Home Assistant's scripts, through a real automation or
script read the way X-ray reads it: the role is what the readers find in
each part, never more than in the whole.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.helpers import area_registry as ar
from homeassistant.setup import async_setup_component
import pytest

from custom_components.spook.ectoplasms.homeassistant.tools.xray_impact import (
    SpookTool,
)
from custom_components.spook.usage_roles import automation_parts, split_steps
from custom_components.spook.xray import DATA_XRAY
from custom_components.spook.xray_tools import place_row
from custom_components.spook.xray_usage import (
    DATA_XRAY_USAGE,
    async_get_xray_usage,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from custom_components.spook.usage_finding import Place


@pytest.fixture(autouse=True)
async def stop_xray(hass: HomeAssistant) -> Any:
    """Stop X-ray after each test, the way Spook unloading does."""
    yield
    for key in (DATA_XRAY_USAGE, DATA_XRAY):
        if (kept := hass.data.get(key)) is not None:
            kept.async_stop()


def _state(entity_id: str) -> dict[str, Any]:
    """Return a condition on an entity being on."""
    return {"condition": "state", "entity_id": entity_id, "state": "on"}


def _turn_on(entity_id: str) -> dict[str, Any]:
    """Return a step that switches an entity on."""
    return {"action": "homeassistant.turn_on", "target": {"entity_id": entity_id}}


async def _automation(hass: HomeAssistant, **config: Any) -> Place:
    """Return how X-ray reads one automation, set up with this configuration."""
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "tested",
                "alias": "Tested",
                "triggers": [{"trigger": "homeassistant", "event": "start"}],
                **config,
            }
        },
    )
    await hass.async_block_till_done()
    usages = await async_get_xray_usage(hass).async_usages()
    return usages.places[("automation", "automation.tested")]


def _roles(place: Place, kind: str = "entity") -> dict[str, set[str]]:
    """Return the roles of everything of a kind a place names."""
    return {
        value: set(place.roles_of(kind, value)) for value in place.named.get(kind, ())
    }


@pytest.mark.parametrize(
    ("actions", "expected"),
    [
        pytest.param(
            [_turn_on("light.plain")], {"light.plain": {"does"}}, id="plain step"
        ),
        pytest.param(
            [_state("binary_sensor.step"), _turn_on("light.after")],
            {"binary_sensor.step": {"checks"}, "light.after": {"does"}},
            id="condition step",
        ),
        pytest.param(
            [
                {
                    "if": [_state("binary_sensor.if")],
                    "then": [_turn_on("light.then")],
                    "else": [_turn_on("light.else")],
                }
            ],
            {
                "binary_sensor.if": {"checks"},
                "light.then": {"does"},
                "light.else": {"does"},
            },
            id="if",
        ),
        pytest.param(
            [
                {
                    "choose": [
                        {
                            "conditions": "{{ is_state('binary_sensor.option', 'on') }}",
                            "sequence": [_turn_on("light.option")],
                        }
                    ],
                    "default": [_turn_on("light.default")],
                }
            ],
            {
                "binary_sensor.option": {"checks"},
                "light.option": {"does"},
                "light.default": {"does"},
            },
            id="choose",
        ),
        pytest.param(
            [
                {
                    "repeat": {
                        "while": [_state("binary_sensor.while")],
                        "sequence": [_turn_on("light.repeated")],
                    }
                },
                {
                    "repeat": {
                        "until": [_state("binary_sensor.until")],
                        "sequence": [_turn_on("light.repeated")],
                    }
                },
            ],
            {
                "binary_sensor.while": {"checks"},
                "binary_sensor.until": {"checks"},
                "light.repeated": {"does"},
            },
            id="repeat",
        ),
        pytest.param(
            [
                {
                    "parallel": [
                        _turn_on("light.branch"),
                        {"sequence": [_state("binary_sensor.branch")]},
                    ]
                }
            ],
            {"light.branch": {"does"}, "binary_sensor.branch": {"checks"}},
            id="parallel",
        ),
        pytest.param(
            [{"sequence": [_turn_on("light.inner")]}],
            {"light.inner": {"does"}},
            id="sequence",
        ),
        pytest.param(
            [
                {"wait_template": "{{ is_state('binary_sensor.wait', 'on') }}"},
                {
                    "wait_for_trigger": [
                        {"trigger": "state", "entity_id": "binary_sensor.trigger"}
                    ]
                },
            ],
            {"binary_sensor.wait": {"checks"}, "binary_sensor.trigger": {"checks"}},
            id="waits",
        ),
        pytest.param(
            [
                {
                    "if": [_state("binary_sensor.outer")],
                    "then": [
                        {
                            "choose": [
                                {
                                    "conditions": [_state("binary_sensor.inner")],
                                    "sequence": [_turn_on("light.deep")],
                                }
                            ]
                        }
                    ],
                }
            ],
            {
                "binary_sensor.outer": {"checks"},
                "binary_sensor.inner": {"checks"},
                "light.deep": {"does"},
            },
            id="nested",
        ),
    ],
)
async def test_each_shape_says_what_it_does(
    hass: HomeAssistant, actions: list[Any], expected: dict[str, set[str]]
) -> None:
    """Test what each step shape tests checks, and what it does does."""
    place = await _automation(hass, actions=actions)

    assert _roles(place) == expected


async def test_an_automation_starts_checks_and_does(hass: HomeAssistant) -> None:
    """Test the triggers start it, the conditions check, and one in two parts has both."""
    place = await _automation(
        hass,
        triggers=[
            {"trigger": "state", "entity_id": ["binary_sensor.motion", "light.both"]}
        ],
        conditions=[_state("sun.sun")],
        actions=[_turn_on("light.both")],
    )

    assert _roles(place) == {
        "binary_sensor.motion": {"starts"},
        "sun.sun": {"checks"},
        "light.both": {"starts", "does"},
    }


async def test_a_variable_has_the_role_of_where_it_is_used(
    hass: HomeAssistant,
) -> None:
    """Test an entity in a variable has the role of the template that uses it, not every role."""
    place = await _automation(
        hass,
        variables={"lamp": "light.lamp"},
        actions=[
            {
                "action": "light.turn_on",
                "target": {"entity_id": "{{ lamp }}"},
            }
        ],
    )

    assert _roles(place)["light.lamp"] == {"does"}


async def test_a_variables_step_binds_for_the_check_after_it(
    hass: HomeAssistant,
) -> None:
    """Test a room a variables step names checks when a condition after it uses it."""
    place = await _automation(
        hass,
        actions=[
            {"variables": {"room": "kitchen"}},
            {"condition": "template", "value_template": "{{ area_entities(room) }}"},
        ],
    )

    assert _roles(place, "area") == {"kitchen": {"checks"}}


async def test_a_check_in_a_repeat_knows_the_item(hass: HomeAssistant) -> None:
    """Test a test of `repeat.item` checks what the repeat goes through."""
    place = await _automation(
        hass,
        actions=[
            {
                "repeat": {
                    "for_each": ["light.item"],
                    "sequence": [
                        {
                            "if": "{{ is_state(repeat.item, 'on') }}",
                            "then": [_turn_on("light.then")],
                        }
                    ],
                }
            }
        ],
    )

    assert _roles(place) == {"light.item": {"checks"}, "light.then": {"does"}}


async def test_what_only_a_variable_template_names_has_no_role(
    hass: HomeAssistant,
) -> None:
    """Test a template in the variables names its entity, with no role told.

    What uses the variable cannot be told, so it is not said to start, check
    and do all at once. Named outright too, it has the role of where.
    """
    place = await _automation(
        hass,
        variables={"mode": "{{ states('sensor.mode') }}"},
        conditions=[_state("sensor.mode")],
        actions=[
            {"variables": {"level": "{{ states('sensor.level') }}"}},
            {
                "action": "notify.notify",
                "data": {"message": "{{ mode }} {{ level }}"},
            },
        ],
    )

    assert _roles(place) == {"sensor.mode": {"checks"}, "sensor.level": set()}


async def test_an_event_trigger_on_a_device_starts(hass: HomeAssistant) -> None:
    """Test a device an event trigger filters on starts, and one a wait waits for checks."""
    place = await _automation(
        hass,
        triggers=[
            {
                "trigger": "event",
                "event_type": "zha_event",
                "event_data": {"device_id": "0123456789abcdef0123456789abcdef"},
            }
        ],
        actions=[
            {
                "wait_for_trigger": [
                    {
                        "trigger": "event",
                        "event_type": "zha_event",
                        "event_data": {"device_id": "fedcba9876543210fedcba9876543210"},
                    }
                ]
            }
        ],
    )

    assert _roles(place, "device") == {
        "0123456789abcdef0123456789abcdef": {"starts"},
        "fedcba9876543210fedcba9876543210": {"checks"},
    }


async def test_a_service_template_step_does(hass: HomeAssistant) -> None:
    """Test a step written with `service_template` does, like one with `action`."""
    place = await _automation(
        hass,
        actions=[
            {
                "service_template": "light.turn_on",
                "target": {"entity_id": "light.old_style"},
            }
        ],
    )

    assert _roles(place) == {"light.old_style": {"does"}}


async def test_what_a_trigger_sets_binds_for_the_rest(hass: HomeAssistant) -> None:
    """Test a variable a trigger sets binds for the conditions and actions."""
    place = await _automation(
        hass,
        triggers=[
            {
                "trigger": "homeassistant",
                "event": "start",
                "variables": {"lamp": "light.from_the_trigger"},
            }
        ],
        conditions=["{{ is_state(lamp, 'off') }}"],
        actions=[{"action": "light.turn_on", "target": {"entity_id": "{{ lamp }}"}}],
    )

    assert _roles(place) == {"light.from_the_trigger": {"checks", "does"}}


@pytest.mark.parametrize(
    "where",
    [
        pytest.param("variables", id="variables block"),
        pytest.param("step", id="variables step"),
    ],
)
async def test_a_plain_variable_still_does_next_to_a_template_naming_it(
    hass: HomeAssistant, where: str
) -> None:
    """Test a template naming the lamp too does not take the action on it away.

    `lamp` is a plain value, so `{{ lamp }}` is still the lamp without the
    templates: the action does something with it. Also in a variables step.
    """
    variables = {"lamp": "light.lamp", "mode": "{{ states('light.lamp') }}"}
    action = {"action": "light.turn_on", "target": {"entity_id": "{{ lamp }}"}}
    place = await _automation(
        hass,
        **(
            {"variables": variables, "actions": [action]}
            if where == "variables"
            else {"actions": [{"variables": variables}, action]}
        ),
    )

    assert _roles(place) == {"light.lamp": {"does"}}


async def test_a_plain_member_still_does_next_to_a_template_beside_it(
    hass: HomeAssistant,
) -> None:
    """Test a templated member of a variable does not take its plain sibling away."""
    place = await _automation(
        hass,
        variables={
            "devices": {"lamp": "light.lamp", "mode": "{{ states('light.lamp') }}"}
        },
        actions=[
            {
                "action": "light.turn_on",
                "target": {"entity_id": "{{ devices.lamp }}"},
            }
        ],
    )

    assert _roles(place) == {"light.lamp": {"does"}}


async def test_a_trigger_on_a_plain_trigger_variable_starts(
    hass: HomeAssistant,
) -> None:
    """Test a trigger template on a plain `trigger_variables` value starts.

    Also when a variable's template names the same lamp.
    """
    place = await _automation(
        hass,
        trigger_variables={"lamp": "light.lamp"},
        variables={"mode": "{{ states('light.lamp') }}"},
        triggers=[
            {"trigger": "template", "value_template": "{{ is_state(lamp, 'on') }}"}
        ],
        actions=[_turn_on("light.other")],
    )

    assert _roles(place) == {"light.lamp": {"starts"}, "light.other": {"does"}}


async def test_what_only_a_trigger_variable_template_names_has_no_role(
    hass: HomeAssistant,
) -> None:
    """Test a template in a trigger's own variables does not start it.

    It only binds a name: what uses that, nothing says, so no role is told.
    """
    place = await _automation(
        hass,
        triggers=[
            {
                "trigger": "homeassistant",
                "event": "start",
                "variables": {"mode": "{{ states('sensor.mode') }}"},
            }
        ],
        actions=[_turn_on("light.plain")],
    )

    assert _roles(place) == {"light.plain": {"does"}, "sensor.mode": set()}


async def test_what_a_repeat_counts_with_does(hass: HomeAssistant) -> None:
    """Test a template in `count` does, not checks: it only sets how often."""
    place = await _automation(
        hass,
        actions=[
            {
                "repeat": {
                    "count": "{{ states('sensor.count') | int }}",
                    "sequence": [
                        _state("binary_sensor.inside"),
                        _turn_on("light.repeated"),
                    ],
                }
            }
        ],
    )

    assert _roles(place) == {
        "sensor.count": {"does"},
        "binary_sensor.inside": {"checks"},
        "light.repeated": {"does"},
    }


async def test_what_a_repeat_in_a_repeat_counts_with_does(
    hass: HomeAssistant,
) -> None:
    """Test a `count` that uses the outer `repeat.item` does, not checks."""
    place = await _automation(
        hass,
        actions=[
            {
                "repeat": {
                    "for_each": ["sensor.count"],
                    "sequence": [
                        {
                            "repeat": {
                                "count": "{{ states(repeat.item) | int }}",
                                "sequence": [
                                    _state("binary_sensor.inside"),
                                    _turn_on("light.repeated"),
                                ],
                            }
                        }
                    ],
                }
            }
        ],
    )

    assert _roles(place) == {
        "sensor.count": {"does"},
        "binary_sensor.inside": {"checks"},
        "light.repeated": {"does"},
    }


async def test_an_area_and_a_device_have_roles_too(hass: HomeAssistant) -> None:
    """Test an area in a condition checks, and a device in an action does."""
    kitchen = ar.async_get(hass).async_create("Kitchen")
    place = await _automation(
        hass,
        conditions=["{{ area_entities('kitchen') | count > 0 }}"],
        actions=[
            {
                "action": "light.turn_on",
                "target": {"device_id": "0123456789abcdef0123456789abcdef"},
            }
        ],
    )

    assert _roles(place, "area") == {"kitchen": {"checks"}}
    assert place.roles_of("area", kitchen.id, frozenset({"kitchen"})) == {"checks"}
    assert _roles(place, "device") == {"0123456789abcdef0123456789abcdef": {"does"}}


def test_a_step_of_an_unknown_shape_has_no_role() -> None:
    """Test what a step the split does not know holds is named, with no role told."""
    actions = [{"unknown_step": {"entity_id": "light.unknown"}}]

    doing, looking = split_steps(actions)

    assert not doing
    assert not looking


async def test_a_script_checks_and_does(hass: HomeAssistant) -> None:
    """Test a script has no triggers, so it checks and does."""
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "tested": {
                    "sequence": [
                        {
                            "if": [_state("binary_sensor.door")],
                            "then": [_turn_on("light.hall")],
                        }
                    ]
                }
            }
        },
    )
    await hass.async_block_till_done()
    usages = await async_get_xray_usage(hass).async_usages()

    assert _roles(usages.places[("script", "script.tested")]) == {
        "binary_sensor.door": {"checks"},
        "light.hall": {"does"},
    }


def test_the_parts_are_kept_per_configuration() -> None:
    """Test the same configuration hands out the very same parts, for the readers to remember."""
    config = {"triggers": [], "actions": [_turn_on("light.kept")]}

    assert automation_parts(config) is automation_parts(config)


def test_the_tool_row_says_the_roles() -> None:
    """Test a place in the tool's answer says its roles, and leaves out none."""
    row = {
        "id": "automation.tested",
        "name": "Tested",
        "device": False,
        "entities": ["light.lamp"],
        "through": [],
        "off": None,
        "blueprint": None,
        "unsure": [],
    }

    assert place_row("automation", {**row, "roles": ["starts", "does"]})["roles"] == [
        "starts",
        "does",
    ]
    assert "roles" not in place_row("automation", {**row, "roles": []})
    assert "`roles`" in SpookTool.description


async def test_a_trigger_based_template_entity_starts_and_does(
    hass: HomeAssistant,
) -> None:
    """Test the triggers of a trigger based template entity start it, its actions do.

    What its state names has no role told, like a template entity without
    triggers.
    """
    for name in ("Kitchen", "Hall", "Attic"):
        ar.async_get(hass).async_create(name)
    assert await async_setup_component(
        hass,
        "template",
        {
            "template": [
                {
                    "triggers": [
                        {
                            "trigger": "template",
                            "value_template": "{{ area_entities('kitchen') | count }}",
                        }
                    ],
                    "actions": [
                        {
                            "action": "light.turn_on",
                            "target": {"area_id": "hall"},
                        }
                    ],
                    "sensor": [
                        {
                            "name": "Rooms",
                            "state": "{{ area_entities('attic') | count }}",
                        }
                    ],
                }
            ]
        },
    )
    await hass.async_block_till_done()
    usages = await async_get_xray_usage(hass).async_usages()

    assert _roles(usages.places[("yaml_template", "sensor.rooms")], "area") == {
        "kitchen": {"starts"},
        "hall": {"does"},
        "attic": set(),
    }
