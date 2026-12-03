"""Tests for the tools about helpers: suggest, list, and where one fits."""

# pylint: disable=wrong-import-order,redefined-outer-name,protected-access
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry, MockUser

from homeassistant.core import Context
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component

from custom_components.spook import configuration_cache, helper_tools, llm_tools
from custom_components.spook.catalog_search import CatalogIndex, CatalogItem
from custom_components.spook.const import DOMAIN
from custom_components.spook.helper_candidates import (
    MIN_MAX,
    Shape,
    calibration_shape,
    min_max_shape,
    time_in_state_shapes,
)
from custom_components.spook.helper_needs import HELPERS, SPOOK
import pytest

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult


def _context(user: MockUser | None) -> LLMContext:
    """Return the context a conversation agent hands a tool."""
    return LLMContext(
        platform="test",
        context=None if user is None else Context(user_id=user.id),
        language="en",
        assistant="conversation",
        device_id=None,
    )


async def _call(
    hass: HomeAssistant, name: str, user: MockUser | None, **tool_args: Any
) -> ToolResult:
    """Call one of Spook's tools the way Home Assistant would."""
    offered = llm_tools.async_get_spook_tools(hass)
    tool = next(tool for tool in offered if tool.name == name)
    return await tool.async_call(
        hass, ToolInput(tool_name=name, tool_args=tool_args), _context(user)
    )


@pytest.fixture(autouse=True)
async def spook_tools(hass: HomeAssistant) -> None:
    """Find Spook's tools, the way setting Spook up does."""
    assert await async_setup_component(hass, "homeassistant", {})
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


# Suggesting a helper.


@pytest.mark.parametrize(
    ("queries", "helper"),
    [
        (["sensor reads too high"], "spook_calibration"),
        (["temperature reads a few degrees off"], "spook_calibration"),
        (["how long has the door been open"], "spook_time_in_state"),
        (["invert a binary sensor"], "spook_inverse"),
        (["turn an attribute into a sensor"], "spook_attribute_as_sensor"),
        (["show a lock without being able to unlock it"], "spook_read_only"),
        (["remind me to replace the water filter"], "spook_recurring_task"),
        (["when is the next chore due"], "spook_recurring_task"),
        (["write a note on a device"], "spook_device_note"),
        (["note which battery the smoke alarm takes"], "spook_device_note"),
        (["average of several sensors"], "min_max"),
        (["energy from power"], "integration"),
        (["switch that is really a light"], "switch_as_x"),
        (["smooth a noisy sensor"], "filter"),
        (["count how many times"], "counter"),
        (["kalibratie"], "spook_calibration"),
        (["onderhoud"], "spook_recurring_task"),
    ],
)
async def test_suggest_helper(
    hass: HomeAssistant, hass_admin_user: MockUser, queries: list[str], helper: str
) -> None:
    """Test a need in plain words finds the helper made for it, first."""
    result = await _call(
        hass, "spook__suggest_helper", hass_admin_user, queries=queries
    )

    assert not result.error
    assert result.data["helpers"][0]["helper"] == helper
    assert result.data["helpers"][0]["matched"]


@pytest.mark.parametrize(
    ("queries", "helpers"),
    [
        # The device, where the helper names what it measures.
        (["thermometer shows a degree too much"], {"spook_calibration"}),
        (["hygrometer reads too low"], {"spook_calibration"}),
        (["energy meter is off by a few percent"], {"spook_calibration"}),
        (["my plug reads too much power"], {"spook_calibration"}),
        # A count, asked for without the word.
        (["how many times did the dog door open"], {"history_stats", "counter"}),
        (["hoe vaak gaat de deurbel"], {"history_stats", "counter"}),
        (["number of times the washer ran this week"], {"history_stats"}),
    ],
)
async def test_suggest_helper_in_other_words(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    queries: list[str],
    helpers: set[str],
) -> None:
    """Test a need asked for in everyday words still finds its helper first."""
    result = await _call(
        hass, "spook__suggest_helper", hass_admin_user, queries=queries
    )

    assert not result.error
    assert result.data["helpers"][0]["helper"] in helpers


async def test_suggest_helper_says_who_makes_it(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a suggestion says whose helper it is, and how it is made."""
    result = await _call(
        hass,
        "spook__suggest_helper",
        hass_admin_user,
        queries=["a sensor that reads too high or too low"],
        limit=1,
    )

    assert result.data["helpers"] == [
        {
            "helper": "spook_calibration",
            "name": "Calibration",
            "by": "Spook",
            "setup": "config_flow",
            "makes": ["sensor"],
            "why": result.data["helpers"][0]["why"],
            "matched": result.data["helpers"][0]["matched"],
        }
    ]


async def test_suggest_helper_without_a_match(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a need no helper answers says so, and what to try."""
    result = await _call(
        hass, "spook__suggest_helper", hass_admin_user, queries=["pizza delivery"]
    )

    assert not result.error
    assert result.data["total"] == 0
    assert result.data["helpers"] == []
    assert "template helper" in result.data["hint"]


async def test_suggest_helper_without_words(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test queries of nothing are refused, not answered with everything."""
    result = await _call(hass, "spook__suggest_helper", hass_admin_user, queries=["?"])

    assert result.error
    assert "no words" in result.data["error"]


async def test_the_tools_are_for_administrators(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test a user who is not an administrator is refused by each of them."""
    for name, args in (
        ("spook__suggest_helper", {"queries": ["counter"]}),
        ("spook__list_helpers", {}),
        ("spook__helper_candidates", {}),
    ):
        result = await _call(hass, name, hass_read_only_user, **args)

        assert result.error
        assert "administrators" in result.data["error"]


def test_every_spook_helper_is_on_the_list() -> None:
    """Test every helper Spook ships has its needs listed."""
    shipped = {
        path.parent.name
        for path in (
            Path(__file__).parents[1] / "custom_components" / "spook" / "integrations"
        ).glob("*/manifest.json")
        if '"integration_type": "helper"' in path.read_text(encoding="utf-8")
    }

    assert shipped == {helper.domain for helper in HELPERS if helper.made_by == SPOOK}


async def test_list_features_has_spook_helpers(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test Spook's helpers are among its features, and on their own."""
    result = await _call(hass, "spook__list_features", hass_admin_user, kind="helpers")

    assert set(result.data) == {"helpers"}
    assert {helper["name"] for helper in result.data["helpers"]} == {
        "spook_attribute_as_sensor",
        "spook_calibration",
        "spook_count",
        "spook_device_note",
        "spook_inverse",
        "spook_read_only",
        "spook_recurring_task",
        "spook_time_in_state",
    }


# Listing the helpers.


async def test_list_helpers_of_an_empty_house(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a house without helpers says so, and what to try."""
    result = await _call(hass, "spook__list_helpers", hass_admin_user)

    assert not result.error
    assert result.data["total"] == 0
    assert "spook__suggest_helper" in result.data["hint"]


async def test_list_helpers(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    hass_storage: dict[str, Any],
    entity_registry: er.EntityRegistry,
) -> None:
    """Test UI helpers, config entry helpers and YAML helpers, with what they read."""
    hass_storage["input_boolean"] = {
        "version": 1,
        "minor_version": 1,
        "key": "input_boolean",
        "data": {"items": [{"id": "vacation", "name": "Vacation"}]},
    }
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"guests": {"name": "Guests"}}}
    )

    bedroom = entity_registry.async_get_or_create(
        "sensor", "hue", "bedroom", suggested_object_id="bedroom"
    )
    derivative = MockConfigEntry(
        domain="derivative", title="Bedroom change", options={"source": bedroom.id}
    )
    derivative.add_to_hass(hass)
    entity_registry.async_get_or_create(
        "sensor",
        "derivative",
        derivative.entry_id,
        config_entry=derivative,
        suggested_object_id="bedroom_change",
    )
    MockConfigEntry(
        domain="min_max",
        title="Average",
        options={"entity_ids": ["sensor.bedroom", "sensor.attic"]},
    ).add_to_hass(hass)
    # Not a helper at all.
    MockConfigEntry(domain="hue", title="Bridge").add_to_hass(hass)

    result = await _call(hass, "spook__list_helpers", hass_admin_user)

    assert not result.error
    assert result.data["helpers"] == [
        {
            "entity_id": "sensor.bedroom_change",
            "name": "Bedroom change",
            "domain": "derivative",
            "kind": "config_entry",
            "reads": ["sensor.bedroom"],
        },
        {
            "entity_id": "input_boolean.guests",
            "name": "Guests",
            "domain": "input_boolean",
            "kind": "yaml",
        },
        {
            "entity_id": "input_boolean.vacation",
            "name": "Vacation",
            "domain": "input_boolean",
            "kind": "ui",
        },
        {
            "entity_id": None,
            "name": "Average",
            "domain": "min_max",
            "kind": "config_entry",
            "reads": ["sensor.attic", "sensor.bedroom"],
        },
    ]

    result = await _call(
        hass, "spook__list_helpers", hass_admin_user, domain="input_boolean", limit=1
    )
    assert result.data["total"] == 2  # noqa: PLR2004
    assert [row["entity_id"] for row in result.data["helpers"]] == [
        "input_boolean.guests"
    ]
    assert result.data["next"].startswith("1 more")

    result = await _call(hass, "spook__list_helpers", hass_admin_user, domain="timer")
    assert result.data["total"] == 0
    assert "'timer'" in result.data["hint"]


async def test_list_helpers_template_and_group_from_yaml(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a template entity and a group from YAML say what they read."""
    hass.states.async_set("sensor.kitchen", "20")
    hass.states.async_set("light.kitchen", "on")
    assert await async_setup_component(
        hass,
        "template",
        {
            "template": [
                {
                    "sensor": [
                        {
                            "name": "Kitchen doubled",
                            "state": "{{ states('sensor.kitchen') | float * 2 }}",
                        }
                    ]
                }
            ]
        },
    )
    assert await async_setup_component(
        hass, "group", {"group": {"downstairs": {"entities": ["light.kitchen"]}}}
    )
    await hass.async_block_till_done()

    result = await _call(hass, "spook__list_helpers", hass_admin_user)

    rows = {row["entity_id"]: row for row in result.data["helpers"]}
    assert rows["sensor.kitchen_doubled"]["kind"] == "yaml"
    assert rows["sensor.kitchen_doubled"]["reads"] == ["sensor.kitchen"]
    assert rows["group.downstairs"]["reads"] == ["light.kitchen"]
    # A template is never handed out, only what it reads.
    assert "states(" not in str(result.data)


# Where a helper would do better.


@pytest.mark.parametrize(
    "template",
    [
        "{{ now() - states.binary_sensor.door.last_changed }}",
        "{{ (now() - states['binary_sensor.door'].last_changed).total_seconds() }}",
        "{{ as_timestamp(now()) - as_timestamp(states.binary_sensor.door.last_changed) }}",
        "{{ utcnow() - states.binary_sensor.door['last_changed'] > timedelta(minutes=5) }}",
        "{{ relative_time(states.binary_sensor.door.last_changed) }}",
        "{{ states.binary_sensor.door.last_changed | time_since }}",
    ],
)
def test_time_in_state_shapes(template: str) -> None:
    """Test each way of working out the time since a last change is found."""
    [shape] = time_in_state_shapes(template)

    assert shape.sources == ("binary_sensor.door",)


@pytest.mark.parametrize(
    "template",
    [
        # Moves when only an attribute changes, which the helper does not count.
        "{{ now() - states.binary_sensor.door.last_updated }}",
        # A timestamp on one side only is not a time since.
        "{{ as_timestamp(now()) - states.binary_sensor.door.last_changed }}",
        # The last change itself is not a time since it.
        "{{ states.binary_sensor.door.last_changed }}",
        # Which entity is up to whoever renders it.
        "{{ now() - states[door].last_changed }}",
        "{{ now() - states.binary_sensor.door.last_changed",
        # `states` is something else in here.
        (
            "{% set states = snapshots %}"
            "{{ now() - states.binary_sensor.door.last_changed }}"
        ),
        (
            "{% for states in snapshots %}"
            "{{ now() - states.binary_sensor.door.last_changed }}{% endfor %}"
        ),
        "{% set now = then %}{{ now() - states.binary_sensor.door.last_changed }}",
    ],
)
def test_time_in_state_shapes_skipped(template: str) -> None:
    """Test what is not clearly the time in a state is left alone."""
    assert time_in_state_shapes(template) == []


def test_time_in_state_shapes_with_states_given() -> None:
    """Test a configuration that gives `states` a value of its own is left alone."""
    template = "{{ now() - states.binary_sensor.door.last_changed }}"

    assert time_in_state_shapes(template, frozenset({"states"})) == []
    assert time_in_state_shapes(template, frozenset({"door"}))


def test_time_in_state_shapes_deep() -> None:
    """Test a template nested deeper than Python recurses is still read."""
    chain = " + ".join(["1"] * 3000)
    template = f"{{{{ {chain} + (now() - states.binary_sensor.door.last_changed) }}}}"

    [shape] = time_in_state_shapes(template)

    assert shape.sources == ("binary_sensor.door",)


@pytest.mark.parametrize(
    ("template", "factor", "offset"),
    [
        ("{{ states('sensor.temp') | float + 1.5 }}", 1.0, 1.5),
        ("{{ states('sensor.temp') | float(0) - 2 }}", 1.0, -2.0),
        ("{{ states('sensor.temp') | float * 1.1 + 0.5 }}", 1.1, 0.5),
        ("{{ -0.5 + states.sensor.temp.state | float }}", 1.0, -0.5),
        ("{{ float(states('sensor.temp')) / 10 }}", 0.1, 0.0),
        ("  {{ 'sensor.temp' | states | float + 1 }}\n", 1.0, 1.0),
    ],
)
def test_calibration_shape(template: str, factor: float, offset: float) -> None:
    """Test a sensor times a factor plus an offset is a calibration."""
    shape = calibration_shape(template)

    assert shape is not None
    assert shape.sources == ("sensor.temp",)
    assert shape.factor == pytest.approx(factor)
    assert shape.offset == pytest.approx(offset)


@pytest.mark.parametrize(
    "template",
    [
        # Nothing to correct.
        "{{ states('sensor.temp') | float }}",
        # An integer cuts off the decimals, which no helper does.
        "{{ states('sensor.temp') | int + 1 }}",
        # Text around it.
        "{{ states('sensor.temp') | float + 1 }} degrees",
        # A statement before it.
        "{% set x = 1 %}{{ states('sensor.temp') | float + x }}",
        # Upside down.
        "{{ 20 - states('sensor.temp') | float }}",
        # Two sensors.
        "{{ states('sensor.temp') | float + states('sensor.other') | float * 2 }}",
        # Not a sensor.
        "{{ states('input_number.temp') | float + 1 }}",
        # Rounded: the helper has no rounding, so it would show more decimals.
        "{{ (states('sensor.temp') | float * 1.1 + 0.5) | round(1) }}",
        "{{ (states('sensor.temp') | float + 0.5) | round(1, 'floor') }}",
        # No float holds these.
        "{{ states('sensor.temp') | float + " + "9" * 400 + " }}",
        "{{ states('sensor.temp') | float * 1e999 }}",
        # `float` is something else in here.
        "{% set float = 2 %}{{ states('sensor.temp') | float + 1 }}",
    ],
)
def test_calibration_shape_skipped(template: str) -> None:
    """Test what is not clearly one sensor corrected is left alone."""
    assert calibration_shape(template) is None


_TWO = ("sensor.a", "sensor.b")


@pytest.mark.parametrize(
    ("template", "combined", "sources"),
    [
        ("{{ states('sensor.a') | float + states('sensor.b') | float }}", "sum", _TWO),
        (
            (
                "{{ (states('sensor.a') | float + states('sensor.b') | float"
                " + states('sensor.c') | float) / 3 }}"
            ),
            "mean",
            ("sensor.a", "sensor.b", "sensor.c"),
        ),
        (
            "{{ [states('sensor.a') | float, states('sensor.b') | float] | max }}",
            "max",
            _TWO,
        ),
        (
            "{{ min(states('sensor.a') | float, states('sensor.b') | float) }}",
            "min",
            _TWO,
        ),
        (
            "{{ average([states('sensor.a') | float, states('sensor.b') | float]) }}",
            "mean",
            _TWO,
        ),
    ],
)
def test_min_max_shape(template: str, combined: str, sources: tuple[str, ...]) -> None:
    """Test a sum, average, minimum or maximum of a few sensors is a min/max."""
    shape = min_max_shape(template)

    assert shape is not None
    assert shape.combined == combined
    assert shape.sources == sources


@pytest.mark.parametrize(
    "template",
    [
        # Divided by one less than there are: not an average.
        "{{ (states('sensor.a') | float + states('sensor.b') | float) / 3 }}",
        # The same sensor twice.
        "{{ states('sensor.a') | float + states('sensor.a') | float }}",
        # A number in the sum.
        "{{ states('sensor.a') | float + states('sensor.b') | float + 1 }}",
        # Not a plain sum: it starts at a hundred.
        (
            "{{ [states('sensor.a') | float, states('sensor.b') | float]"
            " | sum(start=100) }}"
        ),
        "{{ [states('sensor.a') | float, states('sensor.b') | float] | max(**x) }}",
        # One sensor only.
        "{{ [states('sensor.a') | float] | max }}",
        # Rounded its own way, which the helper does not follow.
        "{{ [states('sensor.a') | float, states('sensor.b') | float] | max | round }}",
    ],
)
def test_min_max_shape_skipped(template: str) -> None:
    """Test what is not clearly a few sensors put together is left alone."""
    assert min_max_shape(template) is None


async def test_helper_candidates(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test candidates are found where they are, and what is unsure is not."""
    hass.states.async_set("binary_sensor.door", "on")
    hass.states.async_set("sensor.temp", "21.3")
    hass.states.async_set("sensor.a", "1")
    hass.states.async_set("sensor.b", "2")
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "door",
                    "alias": "Door open too long",
                    "triggers": [{"trigger": "event", "event_type": "check"}],
                    "conditions": [
                        {
                            "condition": "template",
                            "value_template": (
                                "{{ now() - states.binary_sensor.door.last_changed"
                                " > timedelta(minutes=5) }}"
                            ),
                        }
                    ],
                    "actions": [],
                },
                {
                    "id": "ghost",
                    "alias": "Gone",
                    "triggers": [{"trigger": "event", "event_type": "check"}],
                    "conditions": [
                        {
                            "condition": "template",
                            "value_template": (
                                "{{ now() - states.binary_sensor.gone.last_changed"
                                " > timedelta(minutes=5) }}"
                            ),
                        }
                    ],
                    "actions": [],
                },
            ]
        },
    )
    assert await async_setup_component(
        hass,
        "template",
        {
            "template": [
                {
                    "sensor": [
                        {
                            "name": "Temp corrected",
                            "state": "{{ states('sensor.temp') | float - 1.5 }}",
                        },
                        {
                            "name": "Average",
                            "state": (
                                "{{ (states('sensor.a') | float"
                                " + states('sensor.b') | float) / 2 }}"
                            ),
                        },
                        {
                            # Not sure: an integer, and text after it.
                            "name": "Temp in words",
                            "state": "{{ states('sensor.temp') | int + 1 }} degrees",
                        },
                    ]
                }
            ]
        },
    )
    await hass.async_block_till_done()

    result = await _call(hass, "spook__helper_candidates", hass_admin_user)

    assert not result.error
    by_helper = {row["helper"]: row for row in result.data["candidates"]}
    assert set(by_helper) == {"spook_time_in_state", "spook_calibration", "min_max"}
    assert result.data["total"] == 3  # noqa: PLR2004

    assert by_helper["spook_time_in_state"]["where"] == {
        "kind": "automation",
        "entity_id": "automation.door_open_too_long",
        "name": "Door open too long",
    }
    assert by_helper["spook_time_in_state"]["sources"] == ["binary_sensor.door"]
    assert by_helper["spook_calibration"]["where"]["entity_id"] == (
        "sensor.temp_corrected"
    )
    assert by_helper["spook_calibration"]["offset"] == -1.5  # noqa: PLR2004
    assert by_helper["min_max"]["type"] == "mean"
    assert by_helper["min_max"]["sources"] == ["sensor.a", "sensor.b"]

    # A template is never handed out, only what it reads.
    assert "states" not in str(result.data["candidates"])

    result = await _call(hass, "spook__helper_candidates", hass_admin_user, limit=1)
    assert len(result.data["candidates"]) == 1
    assert result.data["next"].startswith("2 more")


async def test_helper_candidates_in_a_house_without_any(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test no candidates is said, with what was looked at."""
    result = await _call(hass, "spook__helper_candidates", hass_admin_user)

    assert not result.error
    assert result.data["total"] == 0
    assert "spook__suggest_helper" in result.data["hint"]


async def test_helper_candidates_skip_what_is_never_rendered(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an example in a description, a disabled step or a variable is no candidate."""
    hass.states.async_set("binary_sensor.door", "on")
    time_since = "{{ now() - states.binary_sensor.door.last_changed }}"
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "described",
                    "alias": "Described",
                    "description": f"Works out {time_since}",
                    "triggers": [{"trigger": "event", "event_type": "check"}],
                    "actions": [],
                },
                {
                    "id": "disabled",
                    "alias": "Disabled",
                    "triggers": [{"trigger": "event", "event_type": "check"}],
                    "conditions": [
                        {
                            "condition": "template",
                            "value_template": time_since,
                            "enabled": False,
                        }
                    ],
                    "actions": [],
                },
                {
                    "id": "shadowed",
                    "alias": "Shadowed",
                    "variables": {"states": "{{ {} }}"},
                    "triggers": [{"trigger": "event", "event_type": "check"}],
                    "conditions": [
                        {"condition": "template", "value_template": time_since}
                    ],
                    "actions": [],
                },
            ]
        },
    )
    await hass.async_block_till_done()

    result = await _call(hass, "spook__helper_candidates", hass_admin_user)

    assert not result.error
    assert result.data["total"] == 0


def test_find_candidates_past_a_template_too_deep() -> None:
    """Test a template nested deeper than Python recurses leaves the others be."""
    place = helper_tools._Place("template entity", "sensor.deep", "Deep")  # noqa: SLF001
    deep_sum = " + ".join(["states('sensor.a') | float"] * 3000)
    templates = [
        helper_tools._Template(  # noqa: SLF001
            place, f"{{{{ {deep_sum} }}}}", sensor_state=True, names_given=frozenset()
        ),
        helper_tools._Template(  # noqa: SLF001
            place,
            "{{ states('sensor.temp') | float + 1 }}",
            sensor_state=True,
            names_given=frozenset(),
        ),
    ]

    [candidate] = helper_tools.find_candidates(templates)

    assert candidate.shape.helper == "spook_calibration"


async def test_helper_tools_read_without_remembering(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test configurations put together for one listing are not remembered."""
    remembered: list[bool] = []
    reading = helper_tools.templates_in_configuration

    def _read(config: Any) -> Any:
        remembered.append(configuration_cache._REMEMBERING.get())  # noqa: SLF001
        return reading(config)

    hass.states.async_set("sensor.temp", "21.3")
    MockConfigEntry(
        domain="template",
        title="Temp corrected",
        options={
            "template_type": "sensor",
            "state": "{{ states('sensor.temp') | float * 1.02 }}",
        },
    ).add_to_hass(hass)

    with patch.object(helper_tools, "templates_in_configuration", _read):
        await _call(hass, "spook__helper_candidates", hass_admin_user)

    assert remembered
    assert not any(remembered)


async def test_helper_candidates_from_a_template_helper(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a template sensor made in the UI is looked at too, its state only."""
    hass.states.async_set("sensor.temp", "21.3")
    MockConfigEntry(
        domain="template",
        title="Temp corrected",
        options={
            "template_type": "sensor",
            "state": "{{ states('sensor.temp') | float * 1.02 }}",
        },
    ).add_to_hass(hass)
    MockConfigEntry(
        domain="template",
        title="Warm",
        options={
            "template_type": "binary_sensor",
            "state": "{{ states('sensor.temp') | float + 1 }}",
        },
    ).add_to_hass(hass)

    result = await _call(hass, "spook__helper_candidates", hass_admin_user)

    [row] = result.data["candidates"]
    assert row["helper"] == "spook_calibration"
    assert row["where"] == {
        "kind": "template helper",
        "entity_id": None,
        "name": "Temp corrected",
    }
    assert row["factor"] == pytest.approx(1.02)


async def test_helper_candidates_skip_a_sensor_waiting_for_triggers(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a trigger based template sensor is no calibration or min/max.

    It takes a sample when a trigger fires, where a helper follows every
    change of what it reads.
    """
    hass.states.async_set("sensor.temp", "21.3")
    assert await async_setup_component(
        hass,
        "template",
        {
            "template": [
                {
                    "triggers": [{"trigger": "event", "event_type": "sample"}],
                    "sensor": [
                        {
                            "name": "Temp sampled",
                            "state": "{{ states('sensor.temp') | float - 1.5 }}",
                        }
                    ],
                }
            ]
        },
    )
    await hass.async_block_till_done()

    result = await _call(hass, "spook__helper_candidates", hass_admin_user)

    assert result.data["total"] == 0


@pytest.mark.parametrize("blueprint", [None, "motion_light.yaml"])
async def test_helper_candidates_leave_blueprints_alone(
    hass: HomeAssistant, hass_admin_user: MockUser, blueprint: str | None
) -> None:
    """Test a template a blueprint made is no candidate: nobody can change it."""
    hass.states.async_set("binary_sensor.door", "on")
    hass.data.setdefault(DATA_INSTANCES, {})["automation"] = SimpleNamespace(
        entities=[
            SimpleNamespace(
                entity_id="automation.door",
                referenced_blueprint=blueprint,
                raw_config={
                    "conditions": [
                        {
                            "condition": "template",
                            "value_template": (
                                "{{ now() - states.binary_sensor.door.last_changed"
                                " > timedelta(minutes=5) }}"
                            ),
                        }
                    ]
                },
            )
        ]
    )

    result = await _call(hass, "spook__helper_candidates", hass_admin_user)

    assert result.data["total"] == (0 if blueprint else 1)


def test_a_sum_says_it_goes_unknown() -> None:
    """Test the why of a sum: core's sum is unknown while any source is."""
    # pylint: disable-next=protected-access
    place = helper_tools._Place("template entity", "sensor.total", "Total")  # noqa: SLF001
    sources = ("sensor.a", "sensor.b")

    summed = helper_tools.candidate_row(
        helper_tools.Candidate(place, Shape(MIN_MAX, sources, combined="sum"))
    )
    averaged = helper_tools.candidate_row(
        helper_tools.Candidate(place, Shape(MIN_MAX, sources, combined="mean"))
    )

    assert "unknown while any of them is unavailable" in summed["why"]
    assert "leaves out a source that is unavailable" in averaged["why"]


async def test_list_helpers_tells_disabled_ones_apart(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    hass_storage: dict[str, Any],
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a disabled helper from YAML is not taken for one made in the UI.

    Disabled, neither has a state to say whether it is editable.
    """
    hass_storage["input_boolean"] = {
        "version": 1,
        "minor_version": 1,
        "key": "input_boolean",
        "data": {"items": [{"id": "vacation", "name": "Vacation"}]},
    }
    for object_id in ("vacation", "guests"):
        entity_registry.async_get_or_create(
            "input_boolean",
            "input_boolean",
            object_id,
            suggested_object_id=object_id,
            disabled_by=er.RegistryEntryDisabler.USER,
        )
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"guests": {"name": "Guests"}}}
    )

    result = await _call(hass, "spook__list_helpers", hass_admin_user)

    kinds = {row["entity_id"]: row["kind"] for row in result.data["helpers"]}
    assert kinds == {"input_boolean.vacation": "ui", "input_boolean.guests": "yaml"}
    assert all(row["disabled"] for row in result.data["helpers"])


# A times of the day waits for its next moment.
@pytest.mark.parametrize("expected_lingering_timers", [True])
async def test_list_helpers_from_yaml_that_read_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a helper from YAML that reads no entity is listed too."""
    assert await async_setup_component(
        hass,
        "binary_sensor",
        {
            "binary_sensor": [
                {
                    "platform": "tod",
                    "name": "Office hours",
                    "after": "08:00",
                    "before": "17:00",
                }
            ]
        },
    )
    await hass.async_block_till_done()

    result = await _call(hass, "spook__list_helpers", hass_admin_user)

    assert result.data["helpers"] == [
        {
            "entity_id": "binary_sensor.office_hours",
            "name": "Office hours",
            "domain": "tod",
            "kind": "yaml",
        }
    ]


def test_catalog_finds_helpers_by_domain_only() -> None:
    """Test Home Assistant, the maker of helpers, is no integration of them."""
    index = CatalogIndex(
        [
            CatalogItem(
                kind="action",
                id="light.turn_on",
                domain="light",
                integration="Light",
                name="Turn on",
            ),
            *(
                CatalogItem(
                    kind="helper",
                    id=helper.domain,
                    domain=helper.domain,
                    integration=helper.made_by,
                    name=helper.name,
                    description=helper.why,
                    other_words=helper.needs,
                )
                for helper in HELPERS
            ),
        ]
    )

    assert not index.has_integration("Home Assistant")
    assert not index.has_integration("Spook")
    assert index.has_integration("min_max")
    assert [
        hit.thing.id
        for hit in index.search(["average of several sensors"], integration="min_max")
    ] == ["min_max"]


async def test_a_count_helper_reads_the_entities_picked_by_hand(
    hass: HomeAssistant,
) -> None:
    """Test a count reads what its target picks, not what it excludes or `all`."""
    entry = MockConfigEntry(
        domain="spook_count",
        options={
            "target": {
                "entity_id": ["light.desk", "all"],
                "area_id": ["living_room"],
                "exclude": {"entity_id": ["light.porch"]},
            }
        },
    )

    reads = await helper_tools._async_entry_reads(hass, entry)  # noqa: SLF001

    assert reads == {"light.desk"}
