"""Where the templates of a draft are a helper of Spook, written by hand."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, HELPER_HINTS, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

TIME_IN_STATE = "{{ now() - states.light.desk.last_changed > timedelta(hours=1) }}"
CALIBRATION = "{{ states('sensor.outside') | float + 1.5 }}"


@pytest.fixture(name="client")
async def fixture_client(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    editor_home: ConfigEntry,
) -> MockHAClientWebSocket:
    """Connect an editor to a home with a light and a sensor."""
    _ = editor_home
    hass.states.async_set("light.desk", "on")
    hass.states.async_set("sensor.outside", "12.5")
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    return client


async def _hints(
    client: MockHAClientWebSocket, text: str, kind: str = "automation"
) -> list[dict[str, Any]]:
    """Ask for the hints, and check that each one is on a template."""
    result = await ask(client, {**HELPER_HINTS, "text": text, "kind": kind})
    assert result["success"], result
    hints = result["result"]["hints"]
    for hint in hints:
        units = text.encode("utf-16-le")[hint["from"] * 2 : hint["to"] * 2]
        assert "{{" in units.decode("utf-16-le")
    return hints


def _condition(template: str, more: str = "") -> str:
    """Return an automation with one template condition."""
    return f"""alias: Hallway 💡
{more}conditions:
  - condition: template
    value_template: "{template}"
actions: []
"""


async def test_time_in_state(client: MockHAClientWebSocket) -> None:
    """The place is that of the template, counted the way the editor counts."""
    text = _condition(TIME_IN_STATE)
    [hint] = await _hints(client, text)

    assert hint["helper"] == "spook_time_in_state"
    assert hint["sources"] == ["light.desk"]
    # The light bulb in front of it is one character, and two units.
    assert hint["from"] == text.index('"{{') + 1


@pytest.mark.parametrize(
    "text",
    [
        # Nothing by hand that a helper does.
        _condition("{{ is_state('light.desk', 'on') }}"),
        # Not in this home, which other checks say.
        _condition(TIME_IN_STATE.replace("desk", "gone")),
        # A name of its own for what the shape is read by.
        _condition(TIME_IN_STATE, "variables:\n  states: 1\n"),
        # Never rendered.
        _condition("{{ true }}", f'description: "{TIME_IN_STATE}"\n'),
        # Somebody else's text, that whoever uses it cannot change.
        f"use_blueprint:\n  path: a.yaml\n  input:\n    b: '{TIME_IN_STATE}'\n",
        # Not certain outside the state of a sensor.
        _condition(CALIBRATION),
        # Not finished.
        "alias: [\n",
        "",
    ],
)
async def test_nothing_to_say(client: MockHAClientWebSocket, text: str) -> None:
    """Without being certain, there is no hint."""
    assert await _hints(client, text) == []


async def test_calibration(client: MockHAClientWebSocket) -> None:
    """The state of a template sensor that is another sensor and a number."""
    text = f"""- sensor:
    - name: Outside
      state: "{CALIBRATION}"
      attributes:
        same: "{CALIBRATION}"
- triggers: []
  sensor:
    state: "{CALIBRATION}"
"""
    [hint] = await _hints(client, text, "template")

    assert hint["helper"] == "spook_calibration"
    assert hint["sources"] == ["sensor.outside"]
    assert text.count("\n", 0, hint["from"]) == 2  # noqa: PLR2004


async def test_only_from_spook(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """The helper for a sum is Home Assistant's own, so there is no hint."""
    hass.states.async_set("sensor.inside", "20")
    template = "{{ [states('sensor.outside') | float, states('sensor.inside') | float] | max }}"

    assert not await _hints(client, f'sensor:\n  state: "{template}"\n', "template")
