"""Tests for the steps only the editor gets walked: an event, and a chance."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

import pytest

from homeassistant.const import MATCH_ALL
from homeassistant.core import callback

from custom_components.spook.dry_run import conditions
from custom_components.spook.dry_run.editor import Question, async_editor_dry_run

from .conftest import automation, dry_run

if TYPE_CHECKING:
    from homeassistant.core import Event, HomeAssistant

pytestmark = pytest.mark.usefixtures("house")

EVENT: Final = {"event": "boo", "event_data": {"who": "{{ 1 + 1 }}"}}
DOOR_OPEN: Final = {
    "condition": "state",
    "entity_id": "binary_sensor.door",
    "state": "on",
}


async def _run(hass: HomeAssistant, *steps: Any, **more: Any) -> dict[str, Any]:
    """Return the walk of these steps."""
    answer = await async_editor_dry_run(
        hass, Question(kind="automation", config=automation(*steps, **more))
    )
    return answer["run"]


async def test_an_event_is_told_and_not_fired(hass: HomeAssistant) -> None:
    """Test the walk goes on after an event nobody listens for."""
    heard: list[Event] = []

    @callback
    def _heard(event: Event) -> None:
        heard.append(event)

    # What listens to everything, like the recorder, changes nothing.
    hass.bus.async_listen(MATCH_ALL, _heard)

    run = await _run(hass, EVENT, DOOR_OPEN)
    await hass.async_block_till_done()

    assert run["steps"][0] == {
        "kind": "event",
        "path": "action/0",
        "event": "boo",
        "verdict": {"is": "every_run"},
        "data": {"value": {"who": 2}},
    }
    assert run["changes"] == "something"
    assert run["end"] == {"how": "finished"}
    assert not heard


async def test_whoever_listens_can_change_anything(hass: HomeAssistant) -> None:
    """Test nothing of the home is known after an event somebody waits for."""
    hass.bus.async_listen("boo", callback(lambda _event: None))

    run = await _run(hass, EVENT, DOOR_OPEN)

    assert run["steps"][0]["listened"]["code"] == "step_fires"
    assert run["end"]["how"] == "cannot_tell"
    assert run["end"]["why"]["code"] == "reads_house"


async def test_an_event_with_data_that_is_not_known(hass: HomeAssistant) -> None:
    """Test it is fired all the same, as Home Assistant does."""
    run = await _run(
        hass,
        {"event": "boo", "event_data": {"who": "{{ trigger.x }}"}},
        {"event": "boo", "event_data": {"who": "{{ 1 / 0 }}"}},
        {"event": "boo", "event_data": {"who": "{{ [1, 2] | random }}"}},
    )

    unknown, broken, drawn = run["steps"]
    assert unknown["data"]["unknown"][0]["why"]["code"] == "reads_unknown"
    assert broken["template_errors"][0]["code"] == "home_assistant"
    assert drawn["data"]["unknown"][0]["why"]["code"] == "drawn"
    assert run["end"] == {"how": "finished"}


async def test_a_condition_that_draws_is_not_known(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test one draw is no prediction of the next, for the editor."""
    # The kind Spook brings is not set up here, so another plays the part.
    monkeypatch.setattr(conditions, "_DRAWS", frozenset({"state"}))

    run = await _run(hass, DOOR_OPEN)

    assert run["end"]["why"] == {"code": "condition_draws", "facts": {"kind": "state"}}


async def test_an_agent_is_still_told_it_stops_there(hass: HomeAssistant) -> None:
    """Test the answers for an agent stay what they were."""
    answer = await dry_run(hass, automation(EVENT))

    assert answer["ends"] == "cannot_tell"
    assert answer["why"] == "it fires an event, which the dry run does not walk yet"
