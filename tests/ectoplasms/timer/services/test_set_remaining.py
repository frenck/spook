"""Tests for the timer.set_remaining service."""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import (
    async_capture_events,
    async_fire_time_changed,
    async_mock_restore_state_shutdown_restart,
)
import pytest
import voluptuous as vol

from homeassistant.components.timer import DOMAIN, Timer
from homeassistant.components.timer.const import (
    DATA_TIMER,
    EVENT_TIMER_CHANGED,
    EVENT_TIMER_FINISHED,
)
from homeassistant.const import ATTR_AREA_ID, ATTR_ENTITY_ID
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import area_registry as ar, entity_registry as er
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.const import DOMAIN as SPOOK_DOMAIN
from custom_components.spook.ectoplasms.timer.services import set_remaining

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Callable

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import Event, HomeAssistant

HALLWAY = "timer.hallway"
KITCHEN = "timer.kitchen"

# What the timer has left once it ran two of its ten minutes, in minutes.
_LEFT = 8

_START = datetime(2026, 12, 3, 12, 0, 0, tzinfo=dt_util.UTC)


@pytest.fixture(autouse=True)
async def _timers(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
) -> AsyncIterator[None]:
    """Set up two ten minute timers made in the UI, and the Spook action.

    Both restore across a restart, and both are in the hallway area. Both
    are cancelled again at the end, so no timer is left running.
    """
    freezer.move_to(_START)
    hass_storage[DOMAIN] = {
        "key": DOMAIN,
        "version": 1,
        "data": {
            "items": [
                {
                    "id": "hallway",
                    "name": "Hallway",
                    "duration": "0:10:00",
                    "restore": True,
                },
                {
                    "id": "kitchen",
                    "name": "Kitchen",
                    "duration": "0:10:00",
                    "restore": True,
                },
            ]
        },
    }
    assert await async_setup_component(hass, DOMAIN, {})
    await hass.async_block_till_done()

    area = ar.async_get(hass).async_create("Hallway")
    entities = er.async_get(hass)
    for entity_id in (HALLWAY, KITCHEN):
        entities.async_update_entity(entity_id, area_id=area.id)

    set_remaining.SpookService(hass).async_register()

    yield

    for entity_id in (HALLWAY, KITCHEN):
        await _timer_action(hass, "cancel", entity_id)


@pytest.fixture
def changed(hass: HomeAssistant) -> list[Event]:
    """Return the timer.changed events, as they are fired."""
    return async_capture_events(hass, EVENT_TIMER_CHANGED)


@pytest.fixture
def finished(hass: HomeAssistant) -> list[Event]:
    """Return the timer.finished events, as they are fired."""
    return async_capture_events(hass, EVENT_TIMER_FINISHED)


async def _timer_action(hass: HomeAssistant, service: str, entity_id: str) -> None:
    """Call one of Home Assistant's own timer actions."""
    await hass.services.async_call(
        DOMAIN, service, {ATTR_ENTITY_ID: entity_id}, blocking=True
    )


async def _set_remaining(
    hass: HomeAssistant,
    remaining: Any,
    mode: str | None = None,
    *,
    target: dict[str, Any] | None = None,
    context: Context | None = None,
) -> None:
    """Call the action, on the hallway timer unless told otherwise."""
    data: dict[str, Any] = {"remaining": remaining}
    if mode is not None:
        data["mode"] = mode

    await hass.services.async_call(
        DOMAIN,
        "set_remaining",
        {**data, **(target or {ATTR_ENTITY_ID: HALLWAY})},
        blocking=True,
        context=context,
    )


async def _pass(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, time: timedelta
) -> None:
    """Let some time go by, and have Home Assistant notice."""
    freezer.tick(time)
    async_fire_time_changed(hass, dt_util.utcnow())
    await hass.async_block_till_done()


async def _started_with_left(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, entity_id: str = HALLWAY
) -> None:
    """Start the ten minute timer, and let two minutes go by: eight left."""
    await _timer_action(hass, "start", entity_id)
    await _pass(hass, freezer, timedelta(minutes=2))


def _attributes(hass: HomeAssistant, entity_id: str = HALLWAY) -> dict[str, Any]:
    """Return the attributes of the timer's state."""
    return dict(hass.states.get(entity_id).attributes)


def _finishes_at(time: timedelta) -> str:
    """Return the finishes_at attribute for a timer with this much left now."""
    return (dt_util.utcnow().replace(microsecond=0) + time).isoformat()


async def _assert_finishes_after(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    finished: list[Event],
    time: timedelta,
    entity_id: str = HALLWAY,
) -> None:
    """Check the timer runs until just before this time, and then finishes.

    Both halves, on purpose: a timer that finishes at the old moment still
    looks finished afterwards, and freezegun fires a moment that passed long
    ago as readily as one just now.
    """
    await _pass(hass, freezer, time - timedelta(seconds=1))
    assert hass.states.get(entity_id).state == "active"
    assert not finished

    await _pass(hass, freezer, timedelta(seconds=2))
    assert hass.states.get(entity_id).state == "idle"
    assert [event.data[ATTR_ENTITY_ID] for event in finished] == [entity_id]


async def test_exact_on_a_running_timer(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    finished: list[Event],
    changed: list[Event],
) -> None:
    """Test exact sets the time left, both ways, and the timer keeps to it."""
    await _started_with_left(hass, freezer)

    await _set_remaining(hass, {"minutes": 3})

    attributes = _attributes(hass)
    assert hass.states.get(HALLWAY).state == "active"
    assert attributes["remaining"] == "0:03:00"
    assert attributes["finishes_at"] == _finishes_at(timedelta(minutes=3))
    assert attributes["duration"] == "0:10:00"
    assert [event.data for event in changed] == [{ATTR_ENTITY_ID: HALLWAY}]

    await _assert_finishes_after(hass, freezer, finished, timedelta(minutes=3))


async def test_a_longer_time_does_not_finish_at_the_old_moment(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    finished: list[Event],
) -> None:
    """Test the moment it was going to finish is gone, not only moved on."""
    await _started_with_left(hass, freezer)

    await _set_remaining(hass, {"minutes": 9})

    await _assert_finishes_after(hass, freezer, finished, timedelta(minutes=9))


@pytest.mark.parametrize(
    "case",
    [
        pytest.param(("exact", 3, 3), id="exact-shorter"),
        pytest.param(("exact", 9, 9), id="exact-longer"),
        pytest.param(("at_least", 9, 9), id="at-least-adds"),
        pytest.param(("at_least", 5, _LEFT), id="at-least-never-takes-off"),
        pytest.param(("at_most", 3, 3), id="at-most-takes-off"),
        pytest.param(("at_most", 9, _LEFT), id="at-most-never-adds"),
    ],
)
@pytest.mark.parametrize("paused", [False, True], ids=["running", "paused"])
async def test_the_modes(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    changed: list[Event],
    paused: bool,  # noqa: FBT001
    case: tuple[str, int, int],
) -> None:
    """Test each mode, on a running and on a paused timer with eight left.

    Each case is the mode, the minutes asked for, and the minutes left after.
    """
    mode, asked, left = case
    await _started_with_left(hass, freezer)
    if paused:
        await _timer_action(hass, "pause", HALLWAY)
    before = hass.states.get(HALLWAY)

    await _set_remaining(hass, {"minutes": asked}, mode)

    after = hass.states.get(HALLWAY)
    if left == _LEFT:
        # Nothing changed, so nothing was written and nothing was told.
        assert after is before
        assert not changed
        return

    assert after.state == before.state
    assert after.attributes["remaining"] == f"0:0{left}:00"
    assert [event.data for event in changed] == [{ATTR_ENTITY_ID: HALLWAY}]

    if paused:
        assert "finishes_at" not in after.attributes
    else:
        assert after.attributes["finishes_at"] == _finishes_at(timedelta(minutes=left))


async def test_exact_to_the_time_it_already_has_left(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    changed: list[Event],
) -> None:
    """Test asking for what it has left already leaves the timer alone."""
    await _started_with_left(hass, freezer)
    before = hass.states.get(HALLWAY)

    await _set_remaining(hass, {"minutes": 8})

    assert hass.states.get(HALLWAY) is before
    assert not changed


async def test_at_most_finishes_at_the_earlier_moment(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    finished: list[Event],
) -> None:
    """Test a timer that got less time left finishes then, not later."""
    await _started_with_left(hass, freezer)

    await _set_remaining(hass, {"minutes": 1}, "at_most")

    await _assert_finishes_after(hass, freezer, finished, timedelta(minutes=1))


async def test_a_paused_timer_stays_paused_and_resumes_from_it(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    finished: list[Event],
) -> None:
    """Test a paused timer keeps still, and runs the new time once started."""
    await _started_with_left(hass, freezer)
    await _timer_action(hass, "pause", HALLWAY)

    await _set_remaining(hass, {"minutes": 3})

    # Paused is paused: no time passes for it.
    await _pass(hass, freezer, timedelta(minutes=30))
    assert hass.states.get(HALLWAY).state == "paused"
    assert not finished

    await _timer_action(hass, "start", HALLWAY)

    assert _attributes(hass)["finishes_at"] == _finishes_at(timedelta(minutes=3))
    await _assert_finishes_after(hass, freezer, finished, timedelta(minutes=3))


@pytest.mark.parametrize("paused", [False, True], ids=["running", "paused"])
async def test_more_than_the_duration_grows_the_duration(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    paused: bool,  # noqa: FBT001
) -> None:
    """Test a timer never has more time left than its duration says.

    Home Assistant 2026.11 refuses `timer.change` beyond the duration, so
    the duration grows along.
    """
    await _started_with_left(hass, freezer)
    if paused:
        await _timer_action(hass, "pause", HALLWAY)

    await _set_remaining(hass, {"minutes": 25})

    assert _attributes(hass)["remaining"] == "0:25:00"
    assert _attributes(hass)["duration"] == "0:25:00"


async def test_last_transition_stays(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a change is no transition, as with Home Assistant's timer.change."""
    await _started_with_left(hass, freezer)
    assert _attributes(hass)["last_transition"] == "started"

    await _set_remaining(hass, {"minutes": 3})

    assert _attributes(hass)["last_transition"] == "started"


async def test_the_change_carries_the_callers_context(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    changed: list[Event],
) -> None:
    """Test the new state and the event say who asked, for the logbook."""
    await _started_with_left(hass, freezer)
    context = Context()

    await _set_remaining(hass, {"minutes": 3}, context=context)

    assert hass.states.get(HALLWAY).context is context
    assert changed[0].context is context


async def test_an_idle_timer_named_refuses_the_whole_call(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    changed: list[Event],
) -> None:
    """Test an idle timer is not started: that is what timer.start is for.

    Every timer is checked before any changes, so the running one named
    along with it is left as it was too.
    """
    await _started_with_left(hass, freezer)
    before = hass.states.get(HALLWAY)

    with pytest.raises(ServiceValidationError) as raised:
        await _set_remaining(
            hass, {"minutes": 3}, target={ATTR_ENTITY_ID: [HALLWAY, KITCHEN]}
        )

    assert raised.value.translation_domain == SPOOK_DOMAIN
    assert raised.value.translation_key == "timer_set_remaining_idle"
    assert raised.value.translation_placeholders == {"entity_id": KITCHEN}
    assert hass.states.get(HALLWAY) is before
    assert hass.states.get(KITCHEN).state == "idle"
    assert not changed


async def test_an_idle_timer_in_an_area_is_passed_over(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    changed: list[Event],
) -> None:
    """Test the running timers in an area change, and the idle one is skipped."""
    await _started_with_left(hass, freezer)
    area = ar.async_get(hass).async_get_area_by_name("Hallway")

    await _set_remaining(hass, {"minutes": 3}, target={ATTR_AREA_ID: area.id})

    assert _attributes(hass)["remaining"] == "0:03:00"
    assert hass.states.get(KITCHEN).state == "idle"
    assert "remaining" not in _attributes(hass, KITCHEN)
    assert [event.data for event in changed] == [{ATTR_ENTITY_ID: HALLWAY}]


async def test_only_what_the_caller_may_control(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_read_only_user: MockUser,
    changed: list[Event],
) -> None:
    """Test one timer out of reach refuses the call, before any timer changes."""
    await _started_with_left(hass, freezer)
    await _started_with_left(hass, freezer, KITCHEN)
    hass_read_only_user.mock_policy({"entities": {"entity_ids": {HALLWAY: True}}})
    context = Context(user_id=hass_read_only_user.id)

    with pytest.raises(Unauthorized):
        await _set_remaining(
            hass,
            {"minutes": 3},
            target={ATTR_ENTITY_ID: [HALLWAY, KITCHEN]},
            context=context,
        )

    assert not changed

    await _set_remaining(hass, {"minutes": 3}, context=context)

    assert _attributes(hass)["remaining"] == "0:03:00"


async def test_all_timers_is_every_running_one(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    changed: list[Event],
) -> None:
    """Test `all` names no timer outright: the idle one is passed over."""
    await _started_with_left(hass, freezer)

    await _set_remaining(hass, {"minutes": 3}, target={ATTR_ENTITY_ID: "all"})

    assert _attributes(hass)["remaining"] == "0:03:00"
    assert hass.states.get(KITCHEN).state == "idle"
    assert [event.data for event in changed] == [{ATTR_ENTITY_ID: HALLWAY}]


@pytest.mark.parametrize(
    "remaining",
    [
        pytest.param(0, id="zero"),
        pytest.param("00:00:00", id="zero-as-text"),
        pytest.param({"seconds": 0.5}, id="half-a-second"),
        pytest.param({"minutes": -1}, id="negative"),
    ],
)
async def test_no_time_left_is_refused(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    remaining: Any,
) -> None:
    """Test less than a second is refused: finishing is what timer.finish does."""
    await _started_with_left(hass, freezer)

    with pytest.raises(vol.Invalid):
        await _set_remaining(hass, remaining)

    assert _attributes(hass)["remaining"] == "0:10:00"


async def test_a_fraction_of_a_second_is_dropped(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    finished: list[Event],
) -> None:
    """Test the timer keeps to whole seconds, like Home Assistant's own."""
    await _started_with_left(hass, freezer)

    await _set_remaining(hass, {"seconds": 90.7})

    attributes = _attributes(hass)
    assert attributes["remaining"] == "0:01:30"
    assert attributes["finishes_at"] == _finishes_at(timedelta(seconds=90))
    await _assert_finishes_after(hass, freezer, finished, timedelta(seconds=90))


async def _restart(hass: HomeAssistant) -> None:
    """Stop the timers and set them up again, from what was stored.

    Home Assistant writes the states down when it stops, and a timer that
    restores reads its own back when it is added again.
    """
    await async_mock_restore_state_shutdown_restart(hass)

    component = hass.data[DATA_TIMER].component
    for entity_id in (HALLWAY, KITCHEN):
        timer = component.get_entity(entity_id)
        # pylint: disable-next=protected-access
        config = timer._config  # noqa: SLF001
        await timer.async_remove()
        await component.async_add_entities([Timer.from_storage(config)])

    await hass.async_block_till_done()


async def test_a_running_timer_restores_with_its_new_time(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    finished: list[Event],
) -> None:
    """Test a restart keeps the new time, and the timer finishes on it."""
    await _started_with_left(hass, freezer)
    await _set_remaining(hass, {"minutes": 25})

    await _restart(hass)

    attributes = _attributes(hass)
    assert hass.states.get(HALLWAY).state == "active"
    assert attributes["remaining"] == "0:25:00"
    assert attributes["finishes_at"] == _finishes_at(timedelta(minutes=25))
    assert attributes["duration"] == "0:25:00"
    await _assert_finishes_after(hass, freezer, finished, timedelta(minutes=25))


async def test_a_paused_timer_restores_with_its_new_time(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a restart keeps a paused timer paused, with the new time left."""
    await _started_with_left(hass, freezer)
    await _timer_action(hass, "pause", HALLWAY)
    await _set_remaining(hass, {"minutes": 25})

    await _restart(hass)

    attributes = _attributes(hass)
    assert hass.states.get(HALLWAY).state == "paused"
    assert attributes["remaining"] == "0:25:00"
    assert attributes["duration"] == "0:25:00"


# What the action reaches for inside Home Assistant's timer, and what each
# should be in a running, a paused and an idle timer. None is "is None".
_TIMER_INSIDES: dict[str, dict[str, type | Callable[[Any], bool] | None]] = {
    "_end": {"active": datetime, "paused": None, "idle": None},
    "_remaining": {"active": timedelta, "paused": timedelta, "idle": None},
    "_running_duration": {
        "active": timedelta,
        "paused": timedelta,
        "idle": timedelta,
    },
    "_listener": {"active": callable, "paused": None, "idle": None},
    "_async_finished": {"active": callable, "paused": callable, "idle": callable},
}


async def test_the_timer_still_has_what_the_action_reaches_for(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the private parts of Home Assistant's timer are still there.

    The action works on the timer itself, since Home Assistant has no way
    in for it. When this fails, Home Assistant changed its timer, and the
    two functions at the top of set_remaining.py need to follow.
    """
    timer = hass.data[DATA_TIMER].component.get_entity(HALLWAY)

    def check(state: str) -> None:
        assert timer.state == state
        for name, expected in _TIMER_INSIDES.items():
            where = (
                f"Home Assistant's timer ({state}) has no {name} the way "
                "timer.set_remaining expects it anymore; see "
                "homeassistant/components/timer/entity.py, and _time_left "
                "and _set_time_left in Spook's set_remaining.py"
            )
            assert hasattr(timer, name), where

            value = getattr(timer, name)
            want = expected[state]
            if want is None:
                assert value is None, where
            elif want is callable:
                assert callable(value), where
            else:
                assert isinstance(value, want), where

    check("idle")

    await _started_with_left(hass, freezer)
    check("active")

    await _timer_action(hass, "pause", HALLWAY)
    check("paused")


async def test_all_timers_but_one_left_out(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    changed: list[Event],
) -> None:
    """Test `all` with a timer excluded leaves that one alone."""
    await _started_with_left(hass, freezer)
    await _started_with_left(hass, freezer, KITCHEN)

    await _set_remaining(
        hass,
        {"minutes": 3},
        target={ATTR_ENTITY_ID: "all", "exclude": {ATTR_ENTITY_ID: KITCHEN}},
    )

    assert _attributes(hass)["remaining"] == "0:03:00"
    assert _attributes(hass, KITCHEN)["remaining"] == "0:10:00"
    assert [event.data for event in changed] == [{ATTR_ENTITY_ID: HALLWAY}]


async def test_more_time_than_a_date_holds_is_refused(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    finished: list[Event],
) -> None:
    """Test a time past the last date refuses, and the timer keeps its moment.

    Found out before anything changes: otherwise the timer would have lost
    the moment it was going to finish, and never finish at all.
    """
    await _started_with_left(hass, freezer)
    before = _attributes(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await _set_remaining(hass, {"days": 3_000_000})

    assert raised.value.translation_domain == SPOOK_DOMAIN
    assert raised.value.translation_key == "timer_set_remaining_too_long"
    assert _attributes(hass) == before
    await _assert_finishes_after(hass, freezer, finished, timedelta(minutes=_LEFT))
