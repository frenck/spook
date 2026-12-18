"""Tests that the verdict per entity holds against what a real run does.

Lights that really turn on and off, a light group, and an input_number:
each automation is dry run first, then run for real by Home Assistant, and
what each entity is afterwards is held against the verdict. `already` must
leave it as it was, `changes` must end where the dry run said. `unknown`
claims nothing, which is the point of it: these are the cases where a
confident verdict was wrong before.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from pytest_homeassistant.common import (
    async_mock_service,
    setup_test_component_platform,
)

from homeassistant.components.light import (
    ColorMode,
    LightEntity,
    LightEntityFeature,
    LightServiceArgument,
)
from homeassistant.const import EVENT_CALL_SERVICE
from homeassistant.core import Event, State, callback
from homeassistant.setup import async_setup_component

from custom_components.spook.dry_run import async_dry_run
import pytest

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


class _Lamp(LightEntity):  # pylint: disable=too-many-instance-attributes
    """A light that does what it is told, and nothing it is not."""

    _attr_should_poll = False
    _attr_min_color_temp_kelvin = 2000
    _attr_max_color_temp_kelvin = 6500

    def __init__(  # noqa: PLR0913 # pylint: disable=too-many-arguments
        self,
        name: str,
        mode: ColorMode,
        *,
        on: bool = False,
        brightness: int | None = None,
        effects: bool = False,
        available: bool = True,
    ) -> None:
        """Set the lamp up, on or off."""
        self._attr_name = name
        self._attr_unique_id = name
        self.entity_id = f"light.{name}"
        self._attr_supported_color_modes = {mode}
        self._attr_color_mode = mode
        self._attr_is_on = on
        self._attr_brightness = brightness
        self._attr_available = available
        if effects:
            self._attr_supported_features = LightEntityFeature.EFFECT
            self._attr_effect_list = ["rainbow"]

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Turn on, with what it was given."""
        self._attr_is_on = True
        if LightServiceArgument.BRIGHTNESS in kwargs:
            self._attr_brightness = kwargs[LightServiceArgument.BRIGHTNESS]
        if LightServiceArgument.COLOR_TEMP_KELVIN in kwargs:
            self._attr_color_temp_kelvin = kwargs[
                LightServiceArgument.COLOR_TEMP_KELVIN
            ]
        if LightServiceArgument.RGB_COLOR in kwargs:
            self._attr_rgb_color = kwargs[LightServiceArgument.RGB_COLOR]
        if LightServiceArgument.EFFECT in kwargs:
            self._attr_effect = kwargs[LightServiceArgument.EFFECT]
        self.async_write_ha_state()

    async def async_turn_off(self, **kwargs: Any) -> None:  # noqa: ARG002
        """Turn off."""
        self._attr_is_on = False
        self.async_write_ha_state()


@pytest.fixture
async def lit_house(hass: HomeAssistant) -> None:
    """Set up real lights, a light group, an input_number and a notifier."""
    setup_test_component_platform(
        hass,
        "light",
        [
            _Lamp("desk", ColorMode.BRIGHTNESS, on=True, brightness=200),
            _Lamp("hall", ColorMode.BRIGHTNESS),
            _Lamp("strip", ColorMode.RGB, on=True, brightness=100),
            _Lamp("porch", ColorMode.BRIGHTNESS, available=False),
            _Lamp("reading", ColorMode.COLOR_TEMP, on=True, brightness=80),
        ],
    )
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(
        hass,
        "light",
        {
            "light": [
                {"platform": "test"},
                {
                    "platform": "group",
                    "name": "Downstairs",
                    "entities": ["light.desk", "light.hall"],
                },
            ]
        },
    )
    assert await async_setup_component(
        hass,
        "input_number",
        {"input_number": {"level": {"min": 0, "max": 100, "initial": 40}}},
    )
    async_mock_service(hass, "notify", "phone")
    await hass.async_block_till_done()


def _call(target: str, **data: Any) -> dict[str, Any]:
    """Return a light.turn_on step."""
    return {"action": "light.turn_on", "target": {"entity_id": target}, "data": data}


_AFTER: Final = {"action": "notify.phone", "data": {"message": "after"}}

CASES: Final = {
    "a_group_with_one_member_on": [_call("light.downstairs")],
    "a_percentage_that_rounds_to_off": [_call("light.desk", brightness_pct=0.1)],
    "a_brightness_past_the_top": [_call("light.desk", brightness=300)],
    "a_color_temperature_for_an_rgb_light": [
        _call("light.strip", color_temp_kelvin=3000)
    ],
    "an_effect_for_a_light_without_effects": [_call("light.desk", effect="rainbow")],
    "a_number_out_of_range": [
        {
            "action": "input_number.set_value",
            "target": {"entity_id": "input_number.level"},
            "data": {"value": 140},
            "continue_on_error": True,
        },
        _AFTER,
    ],
    "all_lights_with_one_unavailable": [_call("all", brightness=120)],
    "entity_ids_in_one_string": [
        {
            "action": "light.turn_on",
            "data": {"entity_id": "light.hall, light.desk", "brightness": 200},
        }
    ],
    "all_lights_but_some": [
        {
            "action": "light.turn_on",
            "target": {
                "entity_id": "all",
                "exclude": {
                    "entity_id": ["light.downstairs", "light.reading", "light.strip"]
                },
            },
            "data": {"brightness": 200},
        }
    ],
}


def _same(before: Any, after: Any) -> bool:
    """Return whether two values are the same, numbers by their value."""
    try:
        return float(before) == float(after)
    except TypeError, ValueError:
        return before == after


def _hold_to(verdict: Any, before: State, after: State) -> None:
    """Fail when an entity did not end where its verdict said."""
    if verdict in ("already", "refuses", "skipped_unavailable"):
        assert after.state == before.state, after.entity_id
        assert after.attributes == before.attributes, after.entity_id
    elif isinstance(verdict, dict) and "changes" in verdict:
        for key, (_, wanted) in verdict["changes"].items():
            actual = after.state if key == "state" else after.attributes.get(key)
            assert _same(actual, wanted), (after.entity_id, key, actual, wanted)
    else:
        assert isinstance(verdict, dict), verdict
        assert "unknown" in verdict


async def _run_for_real(hass: HomeAssistant, name: str, config: dict[str, Any]) -> None:
    """Set the automation up, and run it the way its trigger would."""
    assert await async_setup_component(hass, "automation", {"automation": [config]})
    await hass.services.async_call(
        "automation",
        "trigger",
        {"entity_id": f"automation.{name}", "skip_condition": False},
        blocking=True,
    )
    await hass.async_block_till_done()


@pytest.mark.usefixtures("lit_house")
@pytest.mark.parametrize("name", sorted(CASES))
async def test_each_verdict_holds_against_a_real_run(
    hass: HomeAssistant, name: str
) -> None:
    """Test every entity ends where the dry run said, or the dry run said unknown."""
    config = {
        "id": name,
        "alias": name,
        "triggers": [{"trigger": "event", "event_type": "never"}],
        "actions": CASES[name],
    }
    answer = await async_dry_run(hass, "automation", config)
    before = {state.entity_id: state for state in hass.states.async_all()}

    called: list[str] = []

    @callback
    def _heard(event: Event) -> None:
        if event.data["domain"] != "automation":
            called.append(f"{event.data['domain']}.{event.data['service']}")

    hass.bus.async_listen(EVENT_CALL_SERVICE, _heard)
    await _run_for_real(hass, name, config)

    # The same actions. Not the same list: a light group hands the call on
    # to its members with a call of its own.
    assert set(called) == {step["call"] for step in answer["steps"] if "call" in step}
    for step in answer["steps"]:
        for entity_id, verdict in step.get("entities", {}).items():
            _hold_to(verdict, before[entity_id], hass.states.get(entity_id))


@pytest.mark.usefixtures("lit_house")
async def test_the_verdicts_the_cases_are_about(hass: HomeAssistant) -> None:
    """Test the cases above say what they are about, not just something.

    A verdict of unknown passes the test above every time, so this pins
    which are unknown, which are exact, and where the run ends.
    """

    async def _answer(name: str) -> dict[str, Any]:
        return await async_dry_run(
            hass,
            "automation",
            {
                "triggers": [{"trigger": "event", "event_type": "x"}],
                "actions": CASES[name],
            },
        )

    group = await _answer("a_group_with_one_member_on")
    tiny = await _answer("a_percentage_that_rounds_to_off")
    top = await _answer("a_brightness_past_the_top")
    color = await _answer("a_color_temperature_for_an_rgb_light")
    effect = await _answer("an_effect_for_a_light_without_effects")
    number = await _answer("a_number_out_of_range")
    every = await _answer("all_lights_with_one_unavailable")
    split = await _answer("entity_ids_in_one_string")
    but_some = await _answer("all_lights_but_some")

    assert "unknown" in group["steps"][0]["entities"]["light.downstairs"]
    assert tiny["steps"][0]["entities"]["light.desk"] == {
        "changes": {"state": ["on", "off"]}
    }
    assert top["steps"][0]["entities"]["light.desk"] == {
        "changes": {"brightness": [200, 255]}
    }
    assert "unknown" in color["steps"][0]["entities"]["light.strip"]
    assert effect["steps"][0]["entities"]["light.desk"] == "already"
    assert number["steps"][0]["refused_by"] == "input_number.level"
    assert number["ends"] == "error"
    assert every["steps"][0]["entities"]["light.porch"] == "skipped_unavailable"
    assert "unknown" in every["steps"][0]["entities"]["light.downstairs"]
    assert split["steps"][0]["entities"] == {
        "light.desk": "already",
        "light.hall": {"changes": {"state": ["off", "on"], "brightness": [None, 200]}},
    }
    assert but_some["steps"][0]["entities"] == {
        "light.desk": "already",
        "light.hall": {"changes": {"state": ["off", "on"], "brightness": [None, 200]}},
        "light.porch": "skipped_unavailable",
    }


@pytest.mark.usefixtures("lit_house")
async def test_the_variables_of_a_trigger_win(hass: HomeAssistant) -> None:
    """Test a trigger's own variables reach the run, and beat the automation's.

    Fired for real by its event, the run sets the brightness the trigger's
    variables say; the dry run of that trigger says the same.
    """
    config = {
        "id": "trigger_variables",
        "alias": "Trigger variables",
        "triggers": [
            {
                "trigger": "event",
                "event_type": "dim",
                "variables": {"level": "{{ 25 * 2 }}"},
            }
        ],
        "variables": {"level": 10},
        "actions": [_call("light.desk", brightness="{{ level }}")],
    }

    given = await async_dry_run(hass, "automation", config, trigger={"index": 0})
    without = await async_dry_run(hass, "automation", config)
    assert await async_setup_component(hass, "automation", {"automation": [config]})
    hass.bus.async_fire("dim")
    await hass.async_block_till_done()

    assert given["steps"][0]["data"] == {"brightness": 50}
    assert (
        hass.states.get("light.desk").attributes["brightness"]
        == given["steps"][0]["data"]["brightness"]
    )
    assert without["steps"][0]["data"].startswith("unknown: it reads level")
