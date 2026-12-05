"""Tests for the verdict per entity: would this call change it, by its state now."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.light.const import DATA_PROFILES
from homeassistant.core import State

from custom_components.spook.dry_run.verdicts import MayRefuse, judge, refusal
import pytest

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_DIMMABLE = {
    "supported_color_modes": ["color_temp"],
    "min_color_temp_kelvin": 2000,
    "max_color_temp_kelvin": 6500,
    "supported_features": 4,
}
_ON_LIGHT = State(
    "light.lounge",
    "on",
    {
        **_DIMMABLE,
        "color_mode": "color_temp",
        "brightness": 153,
        "color_temp_kelvin": 2700,
        "effect": "none",
    },
)
_RGB_LIGHT = State("light.strip", "on", {"supported_color_modes": ["rgb"]})
_NUMBER = {"min": 0, "max": 100}
_OPTIONS = {"options": ["home", "away", "eco"]}
_TEXT = {"min": 0, "max": 10, "pattern": None}
_OFF_LIGHT = State("light.hall", "off", _DIMMABLE)
_ON_OFF_LIGHT = State("light.porch", "off", {"supported_color_modes": ["onoff"]})


@pytest.mark.parametrize(
    ("action", "data", "state", "verdict"),
    [
        # On and off.
        ("switch.turn_on", {}, State("switch.coffee", "on"), "already"),
        (
            "switch.turn_on",
            {},
            State("switch.coffee", "off"),
            {"changes": {"state": ["off", "on"]}},
        ),
        ("input_boolean.turn_off", {}, State("input_boolean.guest", "off"), "already"),
        (
            "homeassistant.turn_off",
            {},
            State("switch.coffee", "on"),
            {"changes": {"state": ["on", "off"]}},
        ),
        (
            "automation.turn_off",
            {"stop_actions": True},
            State("automation.a", "off"),
            "already",
        ),
        (
            "fan.turn_on",
            {"percentage": 50},
            State("fan.attic", "on", {"percentage": 50}),
            "already",
        ),
        (
            "fan.turn_on",
            {"percentage": 75},
            State("fan.attic", "on", {"percentage": 50}),
            {"changes": {"percentage": [50, 75]}},
        ),
        (
            "siren.turn_on",
            {"tone": "fire"},
            State("siren.hall", "off"),
            {"unknown": "it asks for tone, which Spook does not judge yet"},
        ),
        # Lights.
        ("light.turn_on", {}, _ON_LIGHT, "already"),
        ("light.turn_on", {"brightness_pct": 60}, _ON_LIGHT, "already"),
        ("light.turn_on", {"brightness": 153, "transition": 5}, _ON_LIGHT, "already"),
        (
            "light.turn_on",
            {"brightness": 200},
            _ON_LIGHT,
            {"changes": {"brightness": [153, 200]}},
        ),
        ("light.turn_on", {"color_temp_kelvin": 2700}, _ON_LIGHT, "already"),
        (
            "light.turn_on",
            {"brightness_pct": 60},
            _OFF_LIGHT,
            {"changes": {"state": ["off", "on"], "brightness": [None, 153]}},
        ),
        # A light that cannot dim gets no brightness from Home Assistant.
        (
            "light.turn_on",
            {"brightness": 100},
            _ON_OFF_LIGHT,
            {"changes": {"state": ["off", "on"]}},
        ),
        # Asked for no brightness, Home Assistant turns a light off.
        (
            "light.turn_on",
            {"brightness_pct": 0},
            _ON_LIGHT,
            {"changes": {"state": ["on", "off"]}},
        ),
        ("light.turn_off", {"transition": 2}, _OFF_LIGHT, "already"),
        (
            "light.turn_on",
            {"rgb_color": [255, 0, 0]},
            _ON_LIGHT,
            {"unknown": "it asks for rgb_color, which Spook does not judge yet"},
        ),
        # A brightness step stops at full: at 255, it changes nothing.
        (
            "light.turn_on",
            {"brightness_step_pct": 10},
            _ON_LIGHT,
            {
                "unknown": (
                    "it steps the brightness, which stops at full and at off; "
                    "Spook does not judge that yet"
                )
            },
        ),
        # Home Assistant leaves out a flash for a light that cannot flash.
        ("light.turn_on", {"flash": "short"}, _ON_LIGHT, "already"),
        (
            "light.turn_on",
            {"flash": "short"},
            State(
                "light.lounge", "on", {**_ON_LIGHT.attributes, "supported_features": 12}
            ),
            "every_run",
        ),
        # Every run.
        ("light.toggle", {}, _ON_LIGHT, "every_run"),
        ("tts.speak", {"message": "Boo"}, State("tts.cloud", "unknown"), "every_run"),
        # A button's state is when it was last pressed.
        ("button.press", {}, State("button.restart", "unknown"), "every_run"),
        ("timer.start", {}, State("timer.laundry", "active"), "every_run"),
        # Steps, which stop at the end of their range.
        (
            "input_number.increment",
            {},
            State("input_number.level", "4.0", {**_NUMBER, "step": 1}),
            {"changes": {"state": ["4.0", 5.0]}},
        ),
        (
            "input_number.increment",
            {},
            State("input_number.level", "100.0", {**_NUMBER, "step": 1}),
            "already",
        ),
        (
            "input_number.decrement",
            {},
            State("input_number.level", "0.5", {**_NUMBER, "step": 1}),
            {"changes": {"state": ["0.5", 0.0]}},
        ),
        # Spook's own increment can take an amount and cycle round.
        (
            "input_number.increment",
            {"cycle": True},
            State("input_number.level", "100.0", {**_NUMBER, "step": 1}),
            {
                "unknown": "input_number.increment with an amount or cycle is not judged yet"
            },
        ),
        (
            "input_number.decrement",
            {"amount": 5},
            State("input_number.level", "4.0", {**_NUMBER, "step": 1}),
            {
                "unknown": "input_number.decrement with an amount or cycle is not judged yet"
            },
        ),
        (
            "input_number.increment",
            {},
            State("input_number.level", "4"),
            {"unknown": "input_number.level does not say its value, step and range"},
        ),
        (
            "counter.decrement",
            {},
            State("counter.visits", "4"),
            {
                "unknown": (
                    "counter.decrement steps from where counter.visits is, and "
                    "stops at the end of its range, which Spook does not judge yet"
                )
            },
        ),
        (
            "light.increase_brightness",
            {},
            _ON_LIGHT,
            {
                "unknown": (
                    "light.increase_brightness steps from where light.lounge is, "
                    "and stops at the end of its range, which Spook does not "
                    "judge yet"
                )
            },
        ),
        (
            "input_select.select_next",
            {"cycle": True},
            State("input_select.mode", "away", _OPTIONS),
            "every_run",
        ),
        # Not cycling, the last option stays where it is.
        (
            "input_select.select_next",
            {"cycle": False},
            State("input_select.mode", "eco", _OPTIONS),
            {
                "unknown": (
                    "input_select.select_next steps from where input_select.mode "
                    "is, and stops at the end of its range, which Spook does not "
                    "judge yet"
                )
            },
        ),
        # Options and texts are the same only as written: "01" is no "1".
        (
            "input_select.select_option",
            {"option": "1"},
            State("input_select.code", "01", {"options": ["01", "1"]}),
            {"changes": {"state": ["01", "1"]}},
        ),
        (
            "input_text.set_value",
            {"value": "1"},
            State("input_text.code", "01", _TEXT),
            {"changes": {"state": ["01", "1"]}},
        ),
        # Plain setters.
        (
            "input_number.set_value",
            {"value": 40},
            State("input_number.level", "40.0", _NUMBER),
            "already",
        ),
        (
            "number.set_value",
            {"value": "41"},
            State("number.level", "40", _NUMBER),
            {"changes": {"state": ["40", "41"]}},
        ),
        (
            "input_select.select_option",
            {"option": "away"},
            State("input_select.mode", "home", _OPTIONS),
            {"changes": {"state": ["home", "away"]}},
        ),
        (
            "select.select_option",
            {"option": "eco"},
            State("select.mode", "eco", _OPTIONS),
            "already",
        ),
        (
            "input_text.set_value",
            {"value": "hi"},
            State("input_text.note", "hi", _TEXT),
            "already",
        ),
        (
            "text.set_value",
            {"value": "hi"},
            State("text.note", "ho", _TEXT),
            {"changes": {"state": ["ho", "hi"]}},
        ),
        (
            "input_select.select_first",
            {},
            State("input_select.mode", "home", {"options": ["home", "away"]}),
            "already",
        ),
        (
            "select.select_last",
            {},
            State("select.mode", "home", {"options": ["home", "away"]}),
            {"changes": {"state": ["home", "away"]}},
        ),
        # A setter only judges what the entity says it takes.
        (
            "input_number.set_value",
            {"value": 40},
            State("input_number.level", "40.0"),
            {"unknown": "input_number.level does not say its range"},
        ),
        (
            "select.select_option",
            {"option": "eco"},
            State("select.mode", "eco"),
            {"unknown": "select.mode does not list its options"},
        ),
        (
            "input_text.set_value",
            {"value": "far too long a text"},
            State("input_text.note", "hi", _TEXT),
            {
                "unknown": (
                    "input_text.note may not take this text: it says nothing "
                    "of what it takes, or the text is too long, too short or "
                    "off its pattern"
                )
            },
        ),
        # Clamped like light.turn_on clamps, and asked for no brightness, off.
        (
            "light.turn_on",
            {"brightness": 300},
            _ON_LIGHT,
            {"changes": {"brightness": [153, 255]}},
        ),
        (
            "light.turn_on",
            {"brightness_pct": 0.1},
            _ON_LIGHT,
            {"changes": {"state": ["on", "off"]}},
        ),
        (
            "light.turn_on",
            {"brightness": "0"},
            _ON_LIGHT,
            {"changes": {"state": ["on", "off"]}},
        ),
        (
            "light.turn_on",
            {"brightness_pct": "high"},
            _ON_LIGHT,
            {"unknown": "the brightness it asks for is no number"},
        ),
        # A color temperature an RGB light gets as a color.
        (
            "light.turn_on",
            {"color_temp_kelvin": 3000},
            _RGB_LIGHT,
            {
                "unknown": (
                    "it asks for a color temperature, which Home Assistant "
                    "turns into a color for this light"
                )
            },
        ),
        # An effect a light without effects never gets.
        ("light.turn_on", {"effect": "rainbow"}, _RGB_LIGHT, "already"),
        (
            "light.turn_on",
            {"effect": "rainbow"},
            _ON_LIGHT,
            {"changes": {"effect": ["none", "rainbow"]}},
        ),
        # A group is all its members together.
        (
            "light.turn_on",
            {},
            State("light.downstairs", "on", {"entity_id": ["light.a", "light.b"]}),
            {
                "unknown": (
                    "light.downstairs is a group: Home Assistant hands the call "
                    "on to its members, each as it is"
                )
            },
        ),
        # Home Assistant's turn_on hands its data on, not judged.
        (
            "homeassistant.turn_on",
            {"brightness_pct": "high"},
            _ON_LIGHT,
            {
                "unknown": (
                    "homeassistant.turn_on hands its data on to light.turn_on, "
                    "which Spook does not judge"
                )
            },
        ),
        # No rule.
        (
            "cover.open_cover",
            {},
            State("cover.garage", "closed"),
            {"unknown": "Spook has no rule for cover.open_cover yet"},
        ),
        (
            "sonos.join",
            {},
            State("media_player.kitchen", "playing"),
            {
                "unknown": (
                    "media_player.kitchen is no sonos entity; what sonos.join "
                    "does with it is up to the action"
                )
            },
        ),
    ],
)
async def test_judge(
    hass: HomeAssistant,
    action: str,
    data: dict[str, Any],
    state: State,
    verdict: str | dict[str, Any],
) -> None:
    """Test each row of the table judges the way it says."""
    domain, service = action.split(".")
    assert judge(hass, domain, service, data, state) == verdict


async def test_a_default_light_profile_is_not_judged(hass: HomeAssistant) -> None:
    """Test a light with a default profile is unknown: the profile fills it in."""

    class _Profiles:  # pylint: disable=too-few-public-methods
        data = {"group.all_lights.default": object()}

    hass.data[DATA_PROFILES] = _Profiles()  # type: ignore[assignment]

    assert judge(hass, "light", "turn_on", {}, _ON_LIGHT) == {
        "unknown": "a default light profile applies to it"
    }
    assert judge(hass, "light", "turn_on", {"brightness": 200}, _OFF_LIGHT) == {
        "unknown": "a default light profile applies to it"
    }


async def test_a_default_light_profile_leaves_a_light_that_is_on(
    hass: HomeAssistant,
) -> None:
    """Test a call with data to a light that is on only gets the transition."""

    class _Profiles:  # pylint: disable=too-few-public-methods
        data = {"group.all_lights.default": object()}

    hass.data[DATA_PROFILES] = _Profiles()  # type: ignore[assignment]

    assert judge(hass, "light", "turn_on", {"brightness": 153}, _ON_LIGHT) == "already"


@pytest.mark.parametrize(
    ("action", "data", "state", "refused"),
    [
        (
            "input_number.set_value",
            {"value": 140},
            State("input_number.level", "40", _NUMBER),
            ("140 is outside the range of input_number.level, 0 to 100.", True),
        ),
        (
            "number.set_value",
            {"value": -1},
            State("number.level", "40", _NUMBER),
            ("-1 is outside the range of number.level, 0 to 100.", False),
        ),
        (
            "input_select.select_option",
            {"option": "party"},
            State("input_select.mode", "home", _OPTIONS),
            ("party is not an option of input_select.mode.", False),
        ),
        (
            "input_number.set_value",
            {"value": 40},
            State("input_number.level", "4", _NUMBER),
            None,
        ),
        # Not saying its range is no refusal: the verdict is unknown instead.
        ("number.set_value", {"value": 400}, State("number.level", "40"), None),
        (
            "fan.turn_on",
            {"preset_mode": "turbo"},
            State("fan.attic", "off", {"preset_modes": ["eco"]}),
            ("turbo is not a preset mode of fan.attic.", False),
        ),
        (
            "fan.turn_on",
            {"preset_mode": "eco"},
            State("fan.attic", "off", {"preset_modes": ["eco"]}),
            None,
        ),
        (
            "fan.turn_on",
            {"preset_mode": "eco"},
            State("fan.attic", "off", {"preset_modes": None}),
            ("eco is not a preset mode of fan.attic.", False),
        ),
        ("fan.turn_on", {}, State("fan.attic", "off"), None),
    ],
)
def test_refusal(
    action: str,
    data: dict[str, Any],
    state: State,
    refused: tuple[str, bool] | None,
) -> None:
    """Test what an action refuses, and whether continue_on_error lets it pass."""
    domain, service = action.split(".")
    assert refusal(domain, service, data, state) == refused


def test_a_fan_that_does_not_list_its_preset_modes_may_refuse() -> None:
    """Test a preset mode for a fan that lists none is no verdict either way."""
    with pytest.raises(MayRefuse):
        refusal("fan", "turn_on", {"preset_mode": "eco"}, State("fan.attic", "off"))
