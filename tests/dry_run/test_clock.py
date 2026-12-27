"""Tests for what follows the clock, and for a walk at another time than now.

The rest of the home stays as it is. Whatever reads the clock reads the
pretended one, and what cannot be known then is not known, never the answer
of now.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
import threading
from typing import TYPE_CHECKING, Any, Final
from zoneinfo import ZoneInfo

import pytest

from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
from pytest_homeassistant.common import async_mock_service

from custom_components.spook.dry_run import conditions
from custom_components.spook.dry_run.assume import (
    assuming,
    assumptions,
    pretending,
    taking_notes,
)
from custom_components.spook.dry_run.clock import follows_the_clock
from custom_components.spook.dry_run.editor import Question, async_editor_dry_run

from .conftest import automation

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from freezegun.api import FrozenDateTimeFactory

pytestmark = pytest.mark.usefixtures("house")

HOME: Final = ZoneInfo("Europe/Amsterdam")
NOW: Final = datetime(2026, 7, 1, 14, 0, tzinfo=HOME)
TONIGHT: Final = datetime(2026, 7, 1, 23, 0, tzinfo=HOME)
BOO: Final = {"action": "notify.phone", "data": {"message": "Boo"}}


@pytest.fixture(autouse=True)
async def _in_the_afternoon(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Put the home in Amsterdam, on a summer afternoon."""
    await hass.config.async_update(
        time_zone="Europe/Amsterdam", latitude=52.37, longitude=4.9
    )
    freezer.move_to(NOW)


async def _run(hass: HomeAssistant, *steps: Any, **more: Any) -> dict[str, Any]:
    """Return the walk of these steps, tonight unless told otherwise."""
    holds = more.pop("conditions", [])
    more.setdefault("at", TONIGHT)
    answer = await async_editor_dry_run(
        hass,
        Question(
            kind="automation",
            config=automation(*steps, conditions=holds),
            **more,
        ),
    )
    return answer["run"]


async def _holds(
    hass: HomeAssistant, condition: dict[str, Any], **more: Any
) -> bool | None:
    """Return what a condition says tonight."""
    run = await _run(hass, BOO, conditions=[condition], **more)
    return run["conditions"]["result"]


async def _says(hass: HomeAssistant, template: str, **more: Any) -> Any:
    """Return what a template renders tonight, or the codes of why not."""
    run = await _run(hass, {"variables": {"x": template}}, **more)
    said = run["steps"][0]["variables"]
    if "unknown" not in said:
        return said["value"]["x"]
    codes, because = [], said["unknown"][0]["why"]
    while because is not None:
        codes.append(because["code"])
        because = because["facts"].get("because")
    return codes


@pytest.mark.parametrize(
    ("condition", "now", "tonight"),
    [
        ({"condition": "time", "after": "22:00:00"}, False, True),
        ({"condition": "time", "before": "22:00:00"}, True, False),
        ({"condition": "time", "weekday": ["wed"]}, True, True),
        ({"condition": "sun", "after": "sunset"}, False, True),
        ({"condition": "sun", "before": "sunset"}, True, False),
        (
            {"condition": "template", "value_template": "{{ now().hour == 23 }}"},
            False,
            True,
        ),
    ],
)
async def test_a_condition_reads_the_pretended_time(
    hass: HomeAssistant, condition: dict[str, Any], *, now: bool, tonight: bool
) -> None:
    """Test each condition that reads the clock, and the clock is noted."""
    assert await _holds(hass, condition, at=None) is now
    assert await _holds(hass, condition) is tonight

    run = await _run(hass, BOO, conditions=[condition])
    (clock,) = [seen for seen in run["looked_at"] if "clock" in seen]
    assert clock == {
        "step": "condition/0",
        "clock": TONIGHT.isoformat(),
        "now": NOW.isoformat(),
    }


@pytest.mark.parametrize(
    ("template", "tonight"),
    [
        ("{{ now().isoformat() }}", "2026-07-01T23:00:00+02:00"),
        ("{{ utcnow().isoformat() }}", "2026-07-01T21:00:00+00:00"),
        ("{{ today_at('08:00').isoformat() }}", "2026-07-01T08:00:00+02:00"),
        ("{{ relative_time(today_at('20:00')) }}", "3 hours"),
        ("{{ time_since(today_at('20:00')) }}", "3 hours"),
        ("{{ time_until(today_at('23:30')) }}", "30 minutes"),
        ("{{ (now() - timedelta(hours=1)).hour }}", 22),
        ("{{ as_timestamp(now()) }}", TONIGHT.timestamp()),
    ],
)
async def test_a_template_reads_the_pretended_time(
    hass: HomeAssistant, template: str, tonight: Any
) -> None:
    """Test every function of a template that reads the clock."""
    assert await _says(hass, template) == tonight


async def test_tomorrow_is_the_tomorrow_of_the_home(hass: HomeAssistant) -> None:
    """Test a day is that of the home, not that of whoever asks."""
    after_midnight = datetime(2026, 7, 2, 0, 30, tzinfo=HOME)

    assert await _says(hass, "{{ now().day == 2 }}", at=after_midnight)
    assert await _holds(
        hass, {"condition": "time", "weekday": ["thu"]}, at=after_midnight
    )


async def test_a_clock_nobody_can_pretend(hass: HomeAssistant) -> None:
    """Test a template that asks Python for the time says nothing of tonight."""
    assert (await _says(hass, "{{ now().now().hour }}"))[-1] == "clock_not_pretended"


@pytest.mark.parametrize(
    "template",
    [
        "{{ states.switch.coffee.last_changed }}",
        "{{ relative_time(states.switch.coffee.last_updated) }}",
        "{{ now() - states.switch.coffee.last_changed > timedelta(hours=1) }}",
    ],
)
async def test_how_long_it_has_been_so_is_not_known(
    hass: HomeAssistant, template: str
) -> None:
    """Test nothing is made of since when a state is so, at another time."""
    assert "how_long_at_another_time" in await _says(hass, template)
    assert "how_long_at_another_time" not in str(await _says(hass, template, at=None))


async def test_for_how_long(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a `for` that holds already surely holds later, and no other does."""
    on_for = {
        "condition": "state",
        "entity_id": "binary_sensor.door",
        "state": "on",
        "for": {"minutes": 10},
    }
    # Just now, and tonight nobody knows.
    assert await _holds(hass, on_for, at=None) is False
    assert await _holds(hass, on_for) is None

    freezer.move_to(NOW + timedelta(minutes=11))
    assert await _holds(hass, on_for, at=None) is True
    assert await _holds(hass, on_for) is True
    # Not at a time that has been: it was not on for that long by then.
    assert await _holds(hass, on_for, at=NOW) is None
    # Another state is another state, however long.
    assert await _holds(hass, {**on_for, "state": "off"}) is False


@pytest.mark.parametrize("expected_lingering_timers", [True])
async def test_what_follows_the_clock_is_not_as_it_is_now(
    hass: HomeAssistant,
) -> None:
    """Test the sun of this afternoon says nothing of tonight."""
    assert await async_setup_component(hass, "sun", {"sun": {}})
    await hass.async_block_till_done()
    up = {"condition": "state", "entity_id": "sun.sun", "state": "above_horizon"}

    assert await _holds(hass, up, at=None) is True
    run = await _run(hass, BOO, conditions=[up])
    assert run["conditions"]["result"] is None
    assert run["end"]["why"]["code"] == "reads_unknown"
    assert run["end"]["why"]["facts"]["because"]["code"] == "state_of_now"
    # It is told, with its state of now: it is the one to give a value.
    assert {
        "step": "condition/0",
        "entity_id": "sun.sun",
        "value": "above_horizon",
        "of_now": True,
    } in run["looked_at"]

    # And with a value it is known.
    assert await _holds(hass, up, assume={"sun.sun": "below_horizon"}) is False


@pytest.mark.parametrize("expected_lingering_timers", [True])
async def test_which_entities_follow_the_clock(hass: HomeAssistant) -> None:
    """Test by what they are, by what made them, and by their template."""
    assert await async_setup_component(
        hass,
        "template",
        {
            "template": [
                {
                    "sensor": [
                        {"name": "Hour", "state": "{{ now().hour }}"},
                        {"name": "Coffee", "state": "{{ states('switch.coffee') }}"},
                    ]
                }
            ]
        },
    )
    assert await async_setup_component(
        hass,
        "binary_sensor",
        {
            "binary_sensor": {
                "platform": "tod",
                "name": "Evening",
                "after": "18:00",
                "before": "23:00",
            }
        },
    )
    hass.states.async_set("calendar.home", "off")
    hass.states.async_set("timer.egg", "idle")
    await hass.async_block_till_done()

    assert follows_the_clock(hass) == {
        "binary_sensor.evening",
        "calendar.home",
        "sensor.hour",
        "timer.egg",
    }


async def test_a_step_that_waits_moves_the_pretended_clock(
    hass: HomeAssistant,
) -> None:
    """Test the time after a wait is not the pretended one anymore."""
    run = await _run(hass, {"delay": 60}, {"condition": "time", "after": "22:00:00"})

    assert run["end"]["how"] == "cannot_tell"
    assert run["end"]["why"]["code"] == "reads_clock"


async def test_a_kind_of_condition_spook_does_not_know(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test one that can change with no state is not known at another time."""
    # Like the ones an integration brings: none is set up here, so one of
    # Home Assistant's own plays the part.
    monkeypatch.setattr(conditions, "_KNOWN_READS", frozenset({"state"}))
    after = {"condition": "time", "after": "22:00:00"}

    assert await _holds(hass, after, at=None) is False
    run = await _run(hass, BOO, conditions=[after])
    assert run["end"]["why"] == {
        "code": "condition_at_another_time",
        "facts": {"kind": "time"},
    }


async def test_nobody_else_sees_the_pretended_time(hass: HomeAssistant) -> None:
    """Test the clock is only another one inside the walk, and is put back."""
    utcnow, now = dt_util.utcnow, dt_util.now
    seen: dict[str, datetime] = {}
    kept: list[Any] = []

    def _look() -> None:
        seen["thread"] = dt_util.utcnow()
        # An integration can take the function along when it is imported.
        kept.append(dt_util.now)

    assumed = assumptions(hass, {}, at=TONIGHT, for_the_editor=True)
    with assuming(assumed), pretending(), taking_notes():
        assert dt_util.utcnow() == TONIGHT
        assert dt_util.now() == TONIGHT
        thread = threading.Thread(target=_look)
        thread.start()
        thread.join()

    assert seen["thread"] == NOW
    assert kept[0]() == NOW
    assert (dt_util.utcnow, dt_util.now) == (utcnow, now)

    # Also after something goes wrong.
    with (
        pytest.raises(RuntimeError),
        assuming(assumed),
        pretending(),
    ):
        raise RuntimeError
    assert (dt_util.utcnow, dt_util.now) == (utcnow, now)


async def test_the_rest_of_home_assistant_goes_on(hass: HomeAssistant) -> None:
    """Test whoever gets a turn during a walk sees the real time and states."""
    seen: list[tuple[datetime, str]] = []

    async def _somebody_else() -> None:
        for _turn in range(200):
            state = hass.states.get("light.hall")
            assert state is not None
            seen.append((dt_util.utcnow(), state.state))
            await asyncio.sleep(0)

    other = hass.async_create_task(_somebody_else())
    steps = [{"variables": {"x": "{{ now() }} {{ states('light.hall') }}"}}] * 50
    run = await _run(hass, *steps, assume={"light.hall": "on"})
    await other

    assert run["steps"][49]["variables"]["value"]["x"].endswith(" on")
    assert set(seen) == {(NOW.astimezone(dt_util.UTC), "off")}


async def test_a_walk_sees_one_moment(hass: HomeAssistant) -> None:
    """Test a state that changes during a walk is not in half of the answer."""
    read = {"variables": {"x": "{{ states('light.hall') }}"}}

    async def _the_light_goes_on() -> None:
        hass.states.async_set("light.hall", "on")

    async_mock_service(hass, "light", "turn_on")
    other = hass.async_create_task(_the_light_goes_on(), eager_start=False)
    run = await _run(hass, *[read] * 10, at=None)
    await other

    said = {step["variables"]["value"]["x"] for step in run["steps"]}
    assert len(said) == 1
