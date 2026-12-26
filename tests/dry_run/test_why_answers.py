"""Tests that what the agents are told of a dry run stays the same.

An agent reads the answers word for word. They are made from the same reasons
the editor gets as codes with facts, so what they say of one house is kept in
`why_answers.json`, down to the last word. It was written before the reasons had
codes at all.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.light.const import LightEntityFeature
from homeassistant.core import ServiceCall, SupportsResponse
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import MockConfigEntry, async_mock_service

from custom_components.spook.dry_run import DryRunError, async_dry_run
import pytest

from .questions import QUESTIONS

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


_ANSWERS: Final = Path(__file__).with_name("why_answers.json")
_MODES: Final = {"options": ["day", "night"]}


async def async_fill_the_house(hass: HomeAssistant) -> None:
    """Add what the questions name, next to what the house has."""
    assert await async_setup_component(
        hass, "input_select", {"input_select": {"mode": _MODES}}
    )
    for integration in ("persistent_notification", "automation"):
        assert await async_setup_component(hass, integration, {})

    for entity_id, state, attributes in (
        ("light.downstairs", "on", {"entity_id": ["light.hall", "light.lounge"]}),
        ("light.color", "on", {"supported_color_modes": ["hs"]}),
        (
            "light.white",
            "on",
            {
                "supported_color_modes": ["color_temp"],
                "min_color_temp_kelvin": 2000,
                "max_color_temp_kelvin": 6500,
                "supported_features": LightEntityFeature.FLASH,
            },
        ),
        ("number.bare", "3", {}),
        ("input_number.bare", "3", {}),
        ("input_text.bare", "x", {}),
        ("select.bare", "day", {}),
        ("select.mode", "day", _MODES),
        ("text.bare", "x", {}),
        ("fan.bare", "off", {}),
        ("fan.modes", "off", {"preset_modes": ["boost"]}),
        ("automation.itself", "on", {"mode": "single", "current": 0}),
        ("automation.other", "on", {}),
        ("automation.busy", "off", {"mode": "single", "current": 1}),
    ):
        hass.states.async_set(entity_id, state, attributes)

    MockConfigEntry(
        domain="mobile_app", data={"device_name": "Pixel", "os_name": "Android"}
    ).add_to_hass(hass)
    for name in (
        "automation.toggle",
        "automation.turn_off",
        "fan.oscillate",
        "fan.turn_on",
        "homeassistant.reload_all",
        "input_number.increment",
        "input_select.select_next",
        "light.dance",
        "notify.mobile_app_pixel",
        "number.set_value",
        "script.turn_on",
        "select.select_first",
        "select.select_option",
        "text.set_value",
        "input_text.set_value",
    ):
        async_mock_service(hass, *name.split("."))

    async def _ask(_call: ServiceCall) -> dict[str, Any]:
        """Answer."""
        return {"text": "Boo"}

    hass.services.async_register(
        "answers", "ask", _ask, supports_response=SupportsResponse.ONLY
    )


async def async_told(hass: HomeAssistant, question: dict[str, Any]) -> Any:
    """Return what an agent is told, or the words why it is told nothing."""
    question = deepcopy(question)
    try:
        answer = await async_dry_run(
            hass, question.pop("kind"), question.pop("config"), **question
        )
    except DryRunError as err:
        answer = {"error": str(err)}
    return json.loads(json.dumps(answer))


@pytest.mark.parametrize("name", sorted(QUESTIONS))
@pytest.mark.usefixtures("house")
async def test_an_agent_is_told_the_same(hass: HomeAssistant, name: str) -> None:
    """Test an answer is the one it always was, word for word."""
    await async_fill_the_house(hass)
    kept = json.loads(_ANSWERS.read_text(encoding="utf-8"))

    assert await async_told(hass, QUESTIONS[name]) == kept[name]
