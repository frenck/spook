"""The entity repairs read their templates with the template reader.

`template_reading.async_entity_ids_in_configuration` is the one way in: a
whole configuration, each template read with what the configuration around
it says. First what that entry point does around the reading, then the five
rulings of plan 5.4 as the repairs see them, then the repairs themselves in
a real Home Assistant, each with a template the old reader got wrong.
"""

# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

import asyncio
import logging
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.components import automation, script
from homeassistant.setup import async_setup_component

from custom_components.spook.base import configuration_cache
from custom_components.spook.templates import reading as template_reading
from custom_components.spook.references.action_extraction import (
    async_extract_entities_from_action_config,
    async_extract_entities_from_value,
    async_unknown_entity_ids,
)
from custom_components.spook.base.configuration_cache import reading_for
from custom_components.spook.ectoplasms.automation.repairs.unknown_entity_references import (
    SpookRepair as AutomationRepair,
)
from custom_components.spook.ectoplasms.script.repairs.unknown_entity_references import (
    SpookRepair as ScriptRepair,
)
from custom_components.spook.ectoplasms.template.repairs.unknown_entity_references import (
    SpookRepair as TemplateRepair,
)
from custom_components.spook.references.extraction import names_given_to_templates
from custom_components.spook.templates.reading import async_entity_ids_in_configuration
import pytest
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir


async def _entity_ids(config: Any) -> set[str]:
    """Return what the entry point finds, with the names all of it gives."""
    shadowed = (
        frozenset() if isinstance(config, str) else names_given_to_templates(config)
    )
    return await async_entity_ids_in_configuration(config, shadowed)


async def test_a_template_on_its_own_writes_out_text() -> None:
    """Handed one template, what it writes out is no reference."""
    template = "{{ 'light.written' }}{{ states('light.looked_up') }}"

    assert await _entity_ids(template) == {"light.looked_up"}


async def test_what_is_written_under_entity_id_is_a_reference() -> None:
    """Where the template sits says whether its output is a reference."""
    config = {
        "action": "light.turn_on",
        "target": {"entity_id": "{{ 'light.' ~ 'kitchen' }}"},
        "data": {"message": "{{ 'light.hallway' }}"},
    }

    assert await _entity_ids(config) == {"light.kitchen"}


async def test_what_the_configuration_gives_is_filled_in() -> None:
    """A name a plain variable gives is followed into the lookup."""
    config = {
        "variables": {"lamp": "light.kitchen"},
        "conditions": [
            {"condition": "template", "value_template": "{{ states(lamp) }}"}
        ],
    }

    assert await _entity_ids(config) == {"light.kitchen"}


_USES_LAMP = {"action": "light.turn_on", "target": {"entity_id": "{{ lamp }}"}}
_SETS_LAMP = {"variables": {"lamp": "light.kitchen"}}

# Where a `variables` key is a block of variables, and where it is only a
# key of somebody's own data.
_VARIABLE_BLOCKS = {
    "of the automation": ({**_SETS_LAMP, "actions": [_USES_LAMP]}, {"light.kitchen"}),
    "of the triggers": (
        {"trigger_variables": {"lamp": "light.kitchen"}, "actions": [_USES_LAMP]},
        {"light.kitchen"},
    ),
    "a step": ({"sequence": [_SETS_LAMP, _USES_LAMP]}, {"light.kitchen"}),
    "a step in an if": (
        {"sequence": [{"if": [], "then": [_SETS_LAMP, _USES_LAMP]}]},
        {"light.kitchen"},
    ),
    "a step in a choose": (
        {
            "sequence": [
                {"choose": [{"conditions": [], "sequence": [_SETS_LAMP]}]},
                _USES_LAMP,
            ]
        },
        {"light.kitchen"},
    ),
    "a step in parallel": (
        {"sequence": [{"parallel": [{"sequence": [_SETS_LAMP, _USES_LAMP]}]}]},
        {"light.kitchen"},
    ),
    "a step in the sequence of a repeat": (
        {"sequence": [{"repeat": {"count": 2, "sequence": [_SETS_LAMP, _USES_LAMP]}}]},
        {"light.kitchen"},
    ),
    "never in the items of a repeat": (
        {
            "sequence": [
                {
                    "repeat": {
                        "for_each": [_SETS_LAMP],
                        "sequence": [_USES_LAMP],
                    }
                }
            ]
        },
        set(),
    ),
    "never in the data of an action": (
        {
            "sequence": [
                {"action": "script.turn_on", "data": _SETS_LAMP},
                _USES_LAMP,
            ]
        },
        set(),
    ),
    "never in the value of a variable": (
        {"sequence": [{"variables": {"payload": _SETS_LAMP}}, _USES_LAMP]},
        set(),
    ),
    "never in the attributes of a template entity": (
        {"attributes": {"extra": [_SETS_LAMP]}, "sequence": [_USES_LAMP]},
        set(),
    ),
}


@pytest.mark.parametrize(
    ("config", "expected"),
    [pytest.param(*case, id=name) for name, case in _VARIABLE_BLOCKS.items()],
)
async def test_only_a_block_of_variables_gives_a_variable(
    config: dict[str, Any], expected: set[str]
) -> None:
    """A `variables` key under somebody's data is that data, not variables."""
    assert await _entity_ids(config) == expected


def _loop(for_each: Any, *steps: dict[str, Any]) -> dict[str, Any]:
    """Return a repeat step over `for_each`, running `steps`."""
    return {"repeat": {"for_each": for_each, "sequence": list(steps)}}


def _turn_on(template: str) -> dict[str, Any]:
    """Return a step that hands a template whole to `entity_id`."""
    return {"action": "light.turn_on", "target": {"entity_id": template}}


def _when(template: str) -> dict[str, Any]:
    """Return a template condition step."""
    return {"condition": "template", "value_template": template}


_NOTIFY = ["notify.mobile_app_one", "notify.mobile_app_two"]
_LIGHTS = ["light.kitchen", "light.hallway"]

# What the items of a `for_each` written out are, where the sequence of
# that repeat uses `repeat.item`. Only where a variable would be a
# reference, and only the part of an item the template takes.
_LOOPS = {
    "an item handed whole to entity_id": (
        {"sequence": [_loop(_LIGHTS, _turn_on("{{ repeat.item }}"))]},
        set(_LIGHTS),
    ),
    "an item looked up": (
        {"sequence": [_loop(_LIGHTS, _when("{{ is_state(repeat.item, 'on') }}"))]},
        set(_LIGHTS),
    ),
    "an item that is an action": (
        {"sequence": [_loop(_NOTIFY, {"action": "{{ repeat.item }}"})]},
        set(),
    ),
    "an item only written in text": (
        {
            "sequence": [
                _loop(
                    _LIGHTS,
                    {
                        "action": "persistent_notification.dismiss",
                        "data": {"notification_id": "light_{{ repeat.item }}"},
                    },
                )
            ]
        },
        set(),
    ),
    "only the key of an item that is looked up": (
        {
            "sequence": [
                _loop(
                    [{"person": "person.alex", "notify": "notify.mobile_app_alex"}],
                    _when("{{ is_state(repeat.item.person, 'home') }}"),
                    {"action": "{{ repeat.item.notify }}"},
                )
            ]
        },
        {"person.alex"},
    ),
    "each loop its own items": (
        {
            "sequence": [
                _loop(_NOTIFY, {"action": "{{ repeat.item }}"}),
                _loop(_LIGHTS, _turn_on("{{ repeat.item }}")),
            ]
        },
        set(_LIGHTS),
    ),
    "the same template in two loops, each with its items": (
        {
            "sequence": [
                _loop(["light.kitchen"], _turn_on("{{ repeat.item }}")),
                _loop(["light.hallway"], _turn_on("{{ repeat.item }}")),
            ]
        },
        set(_LIGHTS),
    ),
    "a repeat inside has a repeat of its own": (
        {
            "sequence": [
                _loop(
                    _NOTIFY,
                    {
                        "repeat": {
                            "count": 3,
                            "sequence": [_turn_on("{{ repeat.item }}")],
                        }
                    },
                )
            ]
        },
        set(),
    ),
    "the while of a repeat inside has its repeat too": (
        {
            "sequence": [
                _loop(
                    _NOTIFY,
                    {
                        "repeat": {
                            "while": [_when("{{ is_state(repeat.item, 'on') }}")],
                            "sequence": [{"delay": 1}],
                        }
                    },
                )
            ]
        },
        set(),
    ),
    "a for_each inside gives its own items": (
        {
            "sequence": [
                _loop(_NOTIFY, _loop(_LIGHTS, _turn_on("{{ repeat.item }}"))),
            ]
        },
        set(_LIGHTS),
    ),
    "a templated for_each inside renders with the items around it": (
        {
            "sequence": [
                _loop(
                    ["group.downstairs"],
                    _loop("{{ expand(repeat.item) | map(attribute='entity_id') }}"),
                )
            ]
        },
        {"group.downstairs"},
    ),
    "never after the loop": (
        {
            "sequence": [
                _loop(_LIGHTS, {"delay": 1}),
                _turn_on("{{ repeat.item }}"),
            ]
        },
        set(),
    ),
    "never from a templated for_each": (
        {"sequence": [_loop("{{ lights }}", _turn_on("{{ repeat.item }}"))]},
        set(),
    ),
    "never from a repeat in the data of an action": (
        {
            "sequence": [
                {
                    "action": "script.turn_on",
                    "data": _loop(_LIGHTS, _turn_on("{{ repeat.item }}")),
                }
            ]
        },
        set(),
    ),
    "a variable called repeat holds outside the loop, not inside": (
        {
            "variables": {"repeat": {"item": "light.porch", "also": "light.garden"}},
            "sequence": [
                _when("{{ is_state(repeat.also, 'on') }}"),
                {
                    "repeat": {
                        "count": 2,
                        "sequence": [_when("{{ is_state(repeat.item, 'off') }}")],
                    }
                },
            ],
        },
        {"light.garden"},
    ),
}


@pytest.mark.parametrize(
    ("config", "expected"),
    [pytest.param(*case, id=name) for name, case in _LOOPS.items()],
)
async def test_the_items_of_a_loop_are_given_to_its_own_loop(
    config: dict[str, Any], expected: set[str]
) -> None:
    """A `for_each` written out gives each item to what it runs as `repeat.item`."""
    assert await _entity_ids(config) == expected


def test_the_items_of_a_loop_go_to_its_own_state_and_attribute_lookups() -> None:
    """The state and attribute readers get what each loop gives, like the entities."""
    config = {
        "sequence": [
            _loop(_NOTIFY, {"action": "{{ repeat.item }}"}),
            _loop(
                _LIGHTS,
                _when("{{ is_state(repeat.item, 'on') }}"),
                _when("{{ state_attr(repeat.item, 'brightness') }}"),
            ),
        ]
    }

    states = template_reading.state_pairs_in_configuration(config)
    attributes = template_reading.attribute_pairs_in_configuration(config)

    assert {entity_id for entity_id, _ in states} == set(_LIGHTS)
    assert {entity_id for entity_id, _ in attributes} == set(_LIGHTS)


def _lamp(template: str) -> dict[str, Any]:
    """Return a variable step that sets `lamp` from a template."""
    return {"variables": {"lamp": template}}


# What a variable set from `repeat.item` holds: the items of its loop, but
# only for a template that is `repeat.item`, or one key of it, and nothing
# else, and only in that loop and the loops inside it.
_HANDED_ON = {
    "handed whole to entity_id": (
        {
            "sequence": [
                _loop(_LIGHTS, _lamp("{{ repeat.item }}"), _turn_on("{{ lamp }}"))
            ]
        },
        set(_LIGHTS),
    ),
    "looked up": (
        {
            "sequence": [
                _loop(
                    _LIGHTS,
                    _lamp("{{ repeat.item }}"),
                    _when("{{ is_state(lamp, 'on') }}"),
                )
            ]
        },
        set(_LIGHTS),
    ),
    "only the key of a mapping item": (
        {
            "sequence": [
                _loop(
                    [{"entity": "light.kitchen", "notify": "notify.mobile_app_one"}],
                    {
                        "variables": {
                            "lamp": "{{ repeat.item.entity }}",
                            "phone": "{{ repeat.item['notify'] }}",
                        }
                    },
                    _turn_on("{{ lamp }}"),
                    {"action": "{{ phone }}"},
                )
            ]
        },
        {"light.kitchen"},
    ),
    "a key picked by its item key": (
        {
            "sequence": [
                _loop(
                    [{"entity": "light.kitchen"}],
                    _lamp("{{ repeat.item['entity'] }}"),
                    _turn_on("{{ lamp }}"),
                )
            ]
        },
        {"light.kitchen"},
    ),
    "never an action name": (
        {
            "sequence": [
                _loop(_NOTIFY, _lamp("{{ repeat.item }}"), {"action": "{{ lamp }}"})
            ]
        },
        set(),
    ),
    "never through a filter": (
        {
            "sequence": [
                _loop(
                    _LIGHTS, _lamp("{{ repeat.item | lower }}"), _turn_on("{{ lamp }}")
                )
            ]
        },
        set(),
    ),
    "never with text around it": (
        {
            "sequence": [
                _loop(
                    _LIGHTS,
                    _lamp("{{ repeat.item }}_lamp"),
                    _turn_on("{{ lamp }}"),
                )
            ]
        },
        set(),
    ),
    "never in a branch": (
        {
            "sequence": [
                _loop(
                    _LIGHTS,
                    _lamp("{% if true %}{{ repeat.item }}{% endif %}"),
                    _turn_on("{{ lamp }}"),
                )
            ]
        },
        set(),
    ),
    "never next to another value": (
        {
            "sequence": [
                _loop(
                    _LIGHTS,
                    _lamp("{{ repeat.item or 'light.porch' }}"),
                    _turn_on("{{ lamp }}"),
                )
            ]
        },
        {"light.porch"},
    ),
    "never deeper than one key": (
        {
            "sequence": [
                _loop(
                    [{"lamp": {"entity": "light.kitchen"}}],
                    _lamp("{{ repeat.item.lamp.entity }}"),
                    _turn_on("{{ lamp }}"),
                )
            ]
        },
        set(),
    ),
    "never an index of the item": (
        {
            "sequence": [
                _loop(
                    [["light.kitchen"]],
                    _lamp("{{ repeat.item[0] }}"),
                    _turn_on("{{ lamp }}"),
                )
            ]
        },
        set(),
    ),
    "never the item of another name": (
        {
            "sequence": [
                _loop(_LIGHTS, _lamp("{{ trip.item }}"), _turn_on("{{ lamp }}"))
            ],
        },
        set(),
    ),
    "never part of a value": (
        {
            "sequence": [
                _loop(_LIGHTS, _lamp(["{{ repeat.item }}"]), _turn_on("{{ lamp[0] }}"))
            ]
        },
        set(),
    ),
    "never from variables in the data of an action": (
        {
            "sequence": [
                _loop(
                    _LIGHTS,
                    {
                        "action": "script.turn_on",
                        "data": {"variables": {"lamp": "{{ repeat.item }}"}},
                    },
                    _turn_on("{{ lamp }}"),
                )
            ]
        },
        set(),
    ),
    # Jinja's lexer turns a number into an int, and Python refuses one
    # this long. Unreadable, so nothing, and the rest is still read.
    "never from an item picked by a number too long to read": (
        {
            "sequence": [
                _loop(
                    _LIGHTS,
                    _lamp("{{ repeat.item[" + "9" * 4301 + "] }}"),
                    _turn_on("{{ lamp }}"),
                    _turn_on("{{ repeat.item }}"),
                )
            ]
        },
        set(_LIGHTS),
    ),
    "stripped, the way Home Assistant renders it": (
        {
            "sequence": [
                _loop(
                    [" light.kitchen "],
                    _lamp("{{ repeat.item }}"),
                    _when("{{ is_state(lamp, 'on') }}"),
                )
            ]
        },
        {"light.kitchen"},
    ),
    "never from a key called variables in the value of a variable": (
        {
            "sequence": [
                _loop(
                    _LIGHTS,
                    {
                        "variables": {
                            "payload": {"variables": {"lamp": "{{ repeat.item }}"}}
                        }
                    },
                    _turn_on("{{ lamp }}"),
                )
            ]
        },
        set(),
    ),
    "never a variable called repeat into a repeat inside": (
        {
            "sequence": [
                _loop(
                    [{"item": "light.outer"}],
                    {"variables": {"repeat": "{{ repeat.item }}"}},
                    _loop(["light.inner"], _turn_on("{{ repeat.item }}")),
                    {
                        "repeat": {
                            "count": 2,
                            "sequence": [_turn_on("{{ repeat.item }}")],
                        }
                    },
                )
            ]
        },
        {"light.inner"},
    ),
    "never outside the loop, to a variable of the same name": (
        {
            "variables": {"lamp": "light.porch"},
            "sequence": [
                _loop(_LIGHTS, _lamp("{{ repeat.item }}")),
                _turn_on("{{ lamp }}"),
            ],
        },
        {"light.porch"},
    ),
    "never from a variable of the whole automation": (
        {
            "variables": {"lamp": "{{ repeat.item }}"},
            "sequence": [_loop(_LIGHTS, _turn_on("{{ lamp }}"))],
        },
        set(),
    ),
    "each loop its own, under the same name": (
        {
            "sequence": [
                _loop(_NOTIFY, _lamp("{{ repeat.item }}"), {"action": "{{ lamp }}"}),
                _loop(_LIGHTS, _lamp("{{ repeat.item }}"), _turn_on("{{ lamp }}")),
            ]
        },
        set(_LIGHTS),
    ),
    "into a repeat inside the loop": (
        {
            "sequence": [
                _loop(
                    _LIGHTS,
                    _lamp("{{ repeat.item }}"),
                    {"repeat": {"count": 2, "sequence": [_turn_on("{{ lamp }}")]}},
                )
            ]
        },
        set(_LIGHTS),
    ),
    "never out of a loop inside to the one around it": (
        {
            "sequence": [
                _loop(
                    _NOTIFY,
                    _loop(_LIGHTS, _lamp("{{ repeat.item }}")),
                    _turn_on("{{ lamp }}"),
                )
            ]
        },
        set(),
    ),
}


@pytest.mark.parametrize(
    ("config", "expected"),
    [pytest.param(*case, id=name) for name, case in _HANDED_ON.items()],
)
async def test_a_variable_set_from_the_item_holds_the_items(
    config: dict[str, Any], expected: set[str]
) -> None:
    """A variable that is `repeat.item` and nothing else holds what its loop goes over."""
    assert await _entity_ids(config) == expected


def test_a_variable_set_from_the_item_goes_to_state_lookups() -> None:
    """The state reader gets what a variable set from `repeat.item` holds too."""
    config = {
        "sequence": [
            _loop(_NOTIFY, _lamp("{{ repeat.item }}"), {"action": "{{ lamp }}"}),
            _loop(
                _LIGHTS,
                _lamp("{{ repeat.item }}"),
                _when("{{ is_state(lamp, 'on') }}"),
            ),
        ]
    }

    states = template_reading.state_pairs_in_configuration(config)

    assert {entity_id for entity_id, _ in states} == set(_LIGHTS)


async def test_the_names_handed_in_hide_the_lookup() -> None:
    """A name the whole configuration gives is not Home Assistant's lookup.

    Handed in, not taken from the part read: a copy without its disabled
    steps still has a `states` of its own, and then `states.light.kitchen`
    names no entity.
    """
    template = "{{ states.light.kitchen.state }}"

    assert await async_entity_ids_in_configuration(template) == {"light.kitchen"}
    assert not await async_entity_ids_in_configuration(template, frozenset({"states"}))


async def test_action_names_are_left_out() -> None:
    """An existing action is no entity, whatever a template does with it."""
    config = {"entity_id": "{{ 'script.turn_on' }}, {{ 'light.kitchen' }}"}

    assert await async_entity_ids_in_configuration(
        config, known_services={"script.turn_on"}
    ) == {"light.kitchen"}


async def test_nothing_in_nothing() -> None:
    """An empty configuration, or none, names nothing."""
    assert await async_entity_ids_in_configuration({}) == set()
    assert await async_entity_ids_in_configuration(None) == set()


async def test_the_same_template_is_read_once(monkeypatch: pytest.MonkeyPatch) -> None:
    """A template that comes back under the same kind of key is read once."""
    read: list[str] = []
    original = template_reading.read_template

    def _counting(template: str, shadowed: frozenset[str] = frozenset()) -> Any:
        read.append(template)
        return original(template, shadowed)

    monkeypatch.setattr(template_reading, "_remembered_reading", _counting)
    template = "{{ states('sensor.duplicated') }}"
    config = {"first": template, "second": {"nested": template}, "entity_id": template}

    assert await async_entity_ids_in_configuration(config) == {"sensor.duplicated"}
    # Once as text, once under `entity_id`, where its output counts too.
    assert read == [template, template]


async def test_reading_yields_by_the_clock(monkeypatch: pytest.MonkeyPatch) -> None:
    """Reading a configuration's templates hands the loop back by the clock.

    Without a time limit nothing in there waits for anything; with one that
    is always exceeded, there is a turn before every template. What is found
    stays the same either way. #2005.
    """
    config = {
        "first": "{{ states('sensor.one') }}",
        "second": "{{ states('sensor.two') }}",
        "third": "{{ states('sensor.three') }}",
    }
    expected = {"sensor.one", "sensor.two", "sensor.three"}
    calls: list[float] = []
    original_sleep = asyncio.sleep

    async def _counting_sleep(delay: float, result: object = None) -> object:
        calls.append(delay)
        return await original_sleep(delay, result)

    monkeypatch.setattr(asyncio, "sleep", _counting_sleep)

    monkeypatch.setattr(template_reading, "YIELD_AFTER", float("inf"))
    assert await async_entity_ids_in_configuration(config) == expected
    assert not calls

    monkeypatch.setattr(template_reading, "YIELD_AFTER", -1.0)
    assert await async_entity_ids_in_configuration(config) == expected
    assert calls == [0] * len(config)


async def test_reading_the_variables_yields_by_the_clock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The templated variables of a configuration are read with turns in between.

    What a configuration gives its templates is read before the templates
    themselves, and a templated variable is a template to read too. With a
    time limit that is always exceeded, there is a turn before each one, not
    one turn after all of them. A plain variable needs no reading, and gets
    no turn. #2005.
    """
    config = {
        "variables": {
            "first": "{{ 'sensor.one' }}",
            "second": "{{ 'sensor.two' }}",
            "plain": "sensor.three",
        },
        "value_template": "{{ states(first) ~ states(second) ~ states(plain) }}",
    }
    happened: list[str] = []
    original_sleep = asyncio.sleep
    original_reading = template_reading.read_template

    async def _counting_sleep(delay: float, result: object = None) -> object:
        happened.append("turn")
        return await original_sleep(delay, result)

    remembered: dict[tuple[str, frozenset[str]], Any] = {}

    def _reading(template: str, shadowed: frozenset[str] = frozenset()) -> Any:
        # Only what is read, not what is looked up again once it was.
        if (template, shadowed) not in remembered:
            happened.append(template)
            remembered[template, shadowed] = original_reading(template, shadowed)
        return remembered[template, shadowed]

    monkeypatch.setattr(asyncio, "sleep", _counting_sleep)
    monkeypatch.setattr(template_reading, "_remembered_reading", _reading)
    monkeypatch.setattr(template_reading, "YIELD_AFTER", -1.0)

    assert await async_entity_ids_in_configuration(config) == {
        "sensor.one",
        "sensor.two",
        "sensor.three",
    }
    first, second = config["variables"]["first"], config["variables"]["second"]
    assert happened == [
        # The variables, each read after a turn of its own.
        "turn",
        first,
        "turn",
        second,
        # Then every template, the variables among them, already read.
        "turn",
        "turn",
        "turn",
        config["value_template"],
    ]


async def test_one_template_cannot_take_the_rest_down(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Should the reader raise all the same, the other templates are still read."""
    original = template_reading.read_template

    def _breaking(template: str, shadowed: frozenset[str] = frozenset()) -> Any:
        if "broken" in template:
            msg = "spooked"
            raise RuntimeError(msg)
        return original(template, shadowed)

    monkeypatch.setattr(template_reading, "_remembered_reading", _breaking)
    config = {
        "first": "{{ states('sensor.broken') }}",
        "second": "{{ states('sensor.fine') }}",
    }

    with caplog.at_level(logging.DEBUG, logger="custom_components.spook"):
        assert await async_entity_ids_in_configuration(config) == {"sensor.fine"}

    assert "Failed to read the template" in caplog.text
    assert all(record.levelno == logging.DEBUG for record in caplog.records)


# The five rulings of plan 5.4, each a configuration as the repairs read it.
_RULINGS = {
    "1: `states.repeat.state` looks up an entity that never exists": (
        {
            "sequence": [
                {
                    "repeat": {
                        "for_each": ["switch.pump"],
                        "sequence": [
                            {
                                "condition": "template",
                                "value_template": "{{ states.repeat.state == 'on' }}",
                            }
                        ],
                    }
                }
            ]
        },
        {"repeat.state"},
    ),
    "2: a variable handed out with `stop` counts": (
        {
            "sequence": [
                {"variables": {"result": {"lamp": "{{ 'light.kitchen' }}"}}},
                {"stop": "Done", "response_variable": "result"},
            ]
        },
        {"light.kitchen"},
    ),
    "3: a subscript on an action response is no reference": (
        {
            "sequence": [
                {
                    "action": "weather.get_forecasts",
                    "target": {"entity_id": "weather.home"},
                    "response_variable": "forecast",
                },
                {
                    "variables": {
                        "high": "{{ forecast['weather.home'].forecast[0].temperature }}"
                    }
                },
            ]
        },
        set(),
    ),
    "4: plain-string variables are followed into lookups": (
        {
            "variables": {"lamp": "light.kitchen"},
            "sequence": [
                {
                    "condition": "template",
                    "value_template": "{{ is_state(lamp, 'on') }}",
                }
            ],
        },
        {"light.kitchen"},
    ),
    "5: a call on an imported macro module counts": (
        {
            "sequence": [
                {
                    "condition": "template",
                    "value_template": (
                        "{% import 'tools.jinja' as tools %}"
                        "{{ tools.is_on('light.kitchen') }}"
                    ),
                }
            ]
        },
        {"light.kitchen"},
    ),
}


@pytest.mark.parametrize(
    ("config", "expected"),
    [pytest.param(*case, id=ruling) for ruling, case in _RULINGS.items()],
)
async def test_the_rulings_hold(config: dict[str, Any], expected: set[str]) -> None:
    """Each ruling of plan 5.4 holds for the templates the repairs read."""
    assert await _entity_ids(config) == expected


# One template the old reader got wrong both ways. A branch under `if false`
# never renders, and the old reader took it (matrix row
# `a_lookup_under_if_false`). Two literals joined are the entity ID `states`
# looks up, and the old reader missed it (corpus
# `plus-concatenation-entity-literal`). And one both readers report: the
# text of a `raw` block is a template rendered further on, so what it looks
# up is a real, indirect reference (matrix row `a_lookup_in_raw`).
_TEMPLATE = (
    "{% if false %}{{ states('sensor.dead_ghost') }}{% endif %}"
    "{{ states('sensor.' ~ 'joined_ghost') }}"
    "{% raw %}{{ states('sensor.raw_ghost') }}{% endraw %}"
)
_NEW_READER_FINDS = {"sensor.joined_ghost", "sensor.raw_ghost"}
_REPORTED = "- `sensor.joined_ghost`\n- `sensor.raw_ghost`"


async def test_the_template_is_read_right() -> None:
    """The template below is read the way Home Assistant runs it."""
    assert await async_entity_ids_in_configuration(_TEMPLATE) == _NEW_READER_FINDS


def _reported(issue_registry: ir.IssueRegistry, issue_id: str) -> str | None:
    """Return the entities an issue reports, if there is one."""
    issue = async_issue_about(issue_registry, issue_id)
    if issue is None or issue.translation_placeholders is None:
        return None
    return issue.translation_placeholders["entities"]


async def test_the_automation_repair_reports_what_the_reader_finds(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """An automation's template is reported the way the new reader reads it."""
    assert await async_setup_component(
        hass,
        automation.DOMAIN,
        {
            automation.DOMAIN: [
                {
                    "id": "haunted",
                    "alias": "Haunted",
                    "triggers": [{"trigger": "event", "event_type": "poke"}],
                    "conditions": [
                        {"condition": "template", "value_template": _TEMPLATE}
                    ],
                    "actions": [],
                }
            ]
        },
    )
    await hass.async_block_till_done()

    await AutomationRepair(hass)._async_inspect_with_cleanup()

    assert (
        _reported(
            issue_registry,
            "automation_unknown_entity_references_automation.haunted",
        )
        == _REPORTED
    )


async def test_the_script_repair_reports_what_the_reader_finds(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """A script's template is reported the way the new reader reads it."""
    assert await async_setup_component(
        hass,
        script.DOMAIN,
        {
            script.DOMAIN: {
                "haunted": {
                    "sequence": [{"condition": "template", "value_template": _TEMPLATE}]
                }
            }
        },
    )
    await hass.async_block_till_done()

    await ScriptRepair(hass)._async_inspect_with_cleanup()

    assert (
        _reported(issue_registry, "script_unknown_entity_references_script.haunted")
        == _REPORTED
    )


async def test_the_template_helper_repair_reports_what_the_reader_finds(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """A template helper's template is reported the way the new reader reads it."""
    entry = MockConfigEntry(
        domain="template",
        title="Haunted",
        options={"name": "Haunted", "template_type": "sensor", "state": _TEMPLATE},
    )
    entry.add_to_hass(hass)

    await TemplateRepair(hass).async_inspect()

    assert (
        _reported(
            issue_registry, f"template_unknown_entity_references_{entry.entry_id}"
        )
        == _REPORTED
    )


@pytest.mark.parametrize(
    ("action", "expected"),
    [
        # A whole templated value is the value it writes out, the same as
        # `sensor: sensor.member_one_address` written plainly.
        (
            {
                "action": "script.notify_member",
                "data": {"sensor": "{{ 'sensor.member_one_address' }}"},
            },
            {"sensor.member_one_address"},
        ),
        (
            {
                "action": "script.turn_on",
                "target": {"entity_id": "script.notify_member"},
                "data": {"variables": {"sensor": "{{ 'sensor.member_one_address' }}"}},
            },
            {"sensor.member_one_address"},
        ),
        # Under `data_template`, the old name of `data`, the same.
        (
            {
                "action": "script.notify_member",
                "data_template": {"sensor": "{{ 'sensor.member_one_address' }}"},
            },
            {"sensor.member_one_address"},
        ),
        # A list of them, item by item.
        (
            {
                "action": "script.notify_member",
                "data": {"sensors": ["{{ 'sensor.member_one_address' }}"]},
            },
            {"sensor.member_one_address"},
        ),
        # Words for people: what is written is text, only lookups count.
        (
            {
                "action": "notify.phone",
                "data": {"message": "{{ 'sensor.member_one_address' }}"},
            },
            set(),
        ),
        (
            {
                "action": "notify.phone",
                "data": {"message": "{{ states('sensor.member_one_address') }}"},
            },
            {"sensor.member_one_address"},
        ),
        # A list in a field of words is words too, item by item.
        (
            {
                "action": "notify.phone",
                "data": {"message": ["{{ 'sensor.member_one_address' }}"]},
            },
            set(),
        ),
        # Written next to other text, it is no value of its own.
        (
            {
                "action": "script.notify_member",
                "data": {"sensor": "{{ 'sensor.member_one' }}_address"},
            },
            set(),
        ),
    ],
)
async def test_a_templated_value_of_an_action_is_what_it_writes(
    hass: HomeAssistant, action: dict[str, Any], expected: set[str]
) -> None:
    """A template that is a whole data value names what it writes, outside text fields."""
    found = await async_extract_entities_from_action_config(
        hass, [action], known_services=set()
    )

    assert {entity_id for entity_id in found if entity_id.startswith("sensor.")} == (
        expected
    )


async def test_a_value_read_on_its_own_is_not_kept_with_the_automation(
    hass: HomeAssistant,
) -> None:
    """A configuration put together for one reading is not remembered with its owner.

    A new one every round would otherwise pile up for as long as the
    automation lives.
    """

    class _Owner:  # pylint: disable=too-few-public-methods
        """Something to keep readings with, like an automation."""

    owner = _Owner()
    value = "{{ states('sensor.member_one_address') }}"
    with reading_for(owner):
        for _ in range(3):
            assert await async_extract_entities_from_value(
                hass, value, known_services=set()
            ) == {"sensor.member_one_address"}
            assert await async_unknown_entity_ids(
                hass,
                [value],
                known_entity_ids=set(),
                known_services=set(),
            ) == {"sensor.member_one_address"}

    kept = configuration_cache._READINGS.get(owner, {})
    assert all(not readings for readings in kept.values())
