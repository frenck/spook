"""Tests that what the agents are told of why, and why not, stays the same.

The answers of `why` and `why_not` are read by agents, word for word. They
share their looking with the answers for the editor, so what they say of one
busy house is kept in `why_answers.json`, down to the last word.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from datetime import timedelta
import json
from pathlib import Path
import re
from typing import TYPE_CHECKING, Any, Final

from pytest_homeassistant.components.recorder.common import (
    async_recorder_block_till_done,
    async_trigger_db_commit,
)

from homeassistant.components.trace.const import DATA_TRACE
from homeassistant.core import Context
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.runs.investigation import WhyError
from custom_components.spook.runs.why import async_why
from custom_components.spook.runs.why_not import async_why_not
import pytest
from tests.ectoplasms.homeassistant.tools.why_house import (
    async_automations,
    async_lights,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_ANSWERS: Final = Path(__file__).with_name("why_answers.json")

_MOTION: Final = "binary_sensor.motion"
_LUX: Final = "sensor.lux"
_WINDOW: Final = timedelta(hours=1)

# What differs from run to run: moments, the IDs of runs and contexts.
_MOMENTS: Final = (
    (re.compile(r"\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?([+-]\d\d:\d\d)?"), "<at>"),
    (re.compile(r"(today|yesterday) at \d\d:\d\d"), "<at>"),
    (re.compile(r"on \d{4}-\d\d-\d\d at \d\d:\d\d"), "<at>"),
    (re.compile(r"(automation|script):[0-9a-f]{32}"), r"\1:<run>"),
    (re.compile(r"\b[0-9A-Z]{26}\b"), "<context>"),
)


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts."""
    _ = recorder_db_url, enable_custom_integrations


def _comparable(answer: Any) -> Any:
    """Return an answer without what differs from run to run."""
    text = json.dumps(answer, indent=2, default=str)
    for pattern, instead in _MOMENTS:
        text = pattern.sub(instead, text)
    return json.loads(text)


async def _told(question: Any) -> Any:
    """Return an answer, or the words why there is none."""
    try:
        return _comparable(await question)
    except WhyError as err:
        return _comparable({"error": str(err)})


def _turns_on(name: str, light: str, **extra: Any) -> dict[str, Any]:
    """Return an automation that turns a light on for motion."""
    return {
        "id": name.lower(),
        "alias": name,
        "triggers": [{"trigger": "state", "entity_id": _MOTION, "to": "on"}],
        "actions": [{"action": "light.turn_on", "target": {"entity_id": light}}],
        **extra,
    }


async def _async_busy_house(hass: HomeAssistant) -> None:
    """Set up automations that each did, or did not, in a way of their own."""
    lights = await async_lights(hass, "Hall", "Porch", "Attic", "Cellar", "Shed")
    hass.states.async_set(_MOTION, "off", {"friendly_name": "Motion"})
    hass.states.async_set(
        _LUX, "34", {"friendly_name": "Lux", "unit_of_measurement": "lx"}
    )
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "attic_on": {
                    "alias": "Attic on",
                    "sequence": [
                        {
                            "action": "light.turn_on",
                            "target": {"entity_id": "light.attic"},
                        }
                    ],
                }
            }
        },
    )
    below = {"condition": "numeric_state", "entity_id": _LUX, "below": 20}
    dark = {"condition": "state", "entity_id": _LUX, "state": "0"}
    await async_automations(
        hass,
        _turns_on("Hall", "light.hall"),
        _turns_on("Porch", "light.porch", conditions=[below]),
        _turns_on(
            "Both",
            "light.porch",
            conditions=[{"condition": "and", "conditions": [dark]}],
        ),
        _turns_on("Attic", "light.attic", actions=[{"action": "script.attic_on"}]),
        _turns_on("Off", "light.porch", initial_state=False),
        _turns_on("Forgets", "light.porch", trace={"stored_traces": 0}),
        _turns_on("One", "light.shed", trace={"stored_traces": 1}),
        _turns_on(
            "Broken",
            "light.shed",
            actions=[
                {"variables": {"x": "{{ 1 / 0 }}"}},
                {"action": "light.turn_on", "target": {"entity_id": "light.shed"}},
            ],
        ),
        _turns_on(
            "Elsewhere",
            "light.shed",
            actions=[
                {
                    "choose": [
                        {
                            "conditions": [below],
                            "sequence": [
                                {
                                    "action": "light.turn_on",
                                    "target": {"entity_id": "light.shed"},
                                }
                            ],
                        }
                    ],
                    "default": [{"event": "nothing_to_do"}],
                }
            ],
        ),
        _turns_on(
            "Waits",
            "light.cellar",
            mode="single",
            actions=[
                {"action": "light.turn_on", "target": {"entity_id": "light.cellar"}},
                {"delay": {"minutes": 10}},
            ],
        ),
        _turns_on(
            "Never",
            "light.cellar",
            triggers=[
                {"trigger": "state", "entity_id": _MOTION, "to": "broken"},
                {"trigger": "numeric_state", "entity_id": _LUX, "above": 100},
                {"trigger": "time", "at": "03:00:00"},
                {"trigger": "webhook", "webhook_id": "secret"},
            ],
        ),
    )
    lights["Attic"].make_unavailable()
    for state in ("on", "off", "on"):
        hass.states.async_set(_MOTION, state, {"friendly_name": "Motion"})
        for _ in range(20):
            await asyncio.sleep(0)

    async_trigger_db_commit(hass)
    await async_recorder_block_till_done(hass)


@pytest.mark.usefixtures("recorder_mock")
async def test_the_answers_stay_the_same(hass: HomeAssistant) -> None:
    """Test every answer about a busy house, word for word."""
    await _async_busy_house(hass)
    now = dt_util.utcnow()
    long_ago = now - timedelta(days=100)

    lights = ("hall", "porch", "attic", "cellar", "shed")
    answers = {
        **{
            f"why {light}": await _told(async_why(hass, f"light.{light}", None))
            for light in lights
        },
        "why at a moment": await _told(async_why(hass, "light.hall", now)),
        "why motion": await _told(async_why(hass, _MOTION, None)),
        "why automation": await _told(async_why(hass, "automation.hall", None)),
        "why long ago": await _told(async_why(hass, "light.hall", long_ago)),
        **{
            f"why not {light}": await _told(
                async_why_not(hass, f"light.{light}", None, None)
            )
            for light in lights
        },
        "why not motion": await _told(async_why_not(hass, _MOTION, None, None)),
        "why not since long ago": await _told(
            async_why_not(hass, "light.hall", long_ago, None)
        ),
        "why not long ago": await _told(
            async_why_not(hass, "light.hall", long_ago, long_ago + _WINDOW)
        ),
    }

    # Traces are kept until a crash, the recorder keeps the runs.
    hass.data[DATA_TRACE].clear()
    answers["why without traces"] = await _told(async_why(hass, "light.hall", None))
    answers["why not without traces"] = await _told(
        async_why_not(hass, "light.shed", None, None)
    )

    # Stopped, so the delay is not left behind.
    await hass.services.async_call(
        "automation", "turn_off", {"entity_id": "all"}, blocking=True
    )

    kept = json.loads(_ANSWERS.read_text(encoding="utf-8"))
    assert answers == kept["with the recorder"]


async def test_the_answers_without_a_recorder_stay_the_same(
    hass: HomeAssistant,
) -> None:
    """Test the answers when there is only the state now, and the traces."""
    await async_lights(hass, "Hall")
    hass.states.async_set(_MOTION, "off", {"friendly_name": "Motion"})
    await async_automations(
        hass,
        _turns_on("Hall", "light.hall"),
        _turns_on("Off", "light.hall", initial_state=False),
    )
    hass.states.async_set(_MOTION, "on", {"friendly_name": "Motion"})
    await hass.async_block_till_done()
    hass.states.async_set(
        _LUX, "34", {"friendly_name": "Lux"}, context=Context(user_id="gone")
    )
    hass.states.async_set(_LUX, "34", {"friendly_name": "Lux", "other": True})
    long_ago = dt_util.utcnow() - timedelta(days=1)

    kept = json.loads(_ANSWERS.read_text(encoding="utf-8"))
    assert {
        "why hall": await _told(async_why(hass, "light.hall", None)),
        "why lux": await _told(async_why(hass, _LUX, None)),
        "why long ago": await _told(async_why(hass, "light.hall", long_ago)),
        "why nothing": await _told(async_why(hass, "light.nothing", None)),
        "why not hall": await _told(async_why_not(hass, "light.hall", None, None)),
    } == kept["without the recorder"]
