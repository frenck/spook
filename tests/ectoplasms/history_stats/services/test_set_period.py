"""Tests for the history_stats.set_period action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed
from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.history_stats.services import set_period
from tests.ui_helpers.helper_options_helpers import Watched, reloads_that_wait, watching

from .conftest import (
    CONSOLE,
    CONSOLE_TIME,
    CONSOLE_TIME_OPTIONS,
    HISTORY_STATS,
    async_add_history_stats,
    async_set_period,
    async_set_up,
    options_of,
)

if TYPE_CHECKING:
    from collections.abc import Iterator

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

# The console time counts from midnight, and the tests play hours on it. On
# the real clock, a test that starts at 23:12 in the tests' time zone counts
# only the twelve minutes before midnight. Noon on a fixed day, Pacific time.
pytestmark = pytest.mark.freeze_time("2026-06-15 19:00:00+00:00")

TWO_HOURS = {"days": 0, "hours": 2, "minutes": 0, "seconds": 0}

# The console time of the last two hours: no start, so the period ends now.
LAST_TWO_HOURS_OPTIONS = {
    key: value for key, value in CONSOLE_TIME_OPTIONS.items() if key != "start"
} | {"name": "Console time recent", "duration": TWO_HOURS}
LAST_TWO_HOURS = "sensor.console_time_recent"


@pytest.fixture
def watched(hass: HomeAssistant, console_time: MockConfigEntry) -> Iterator[Watched]:
    """Watch the options flows and the reloads of the console time."""
    _ = console_time
    with watching(hass) as watched:
        yield watched


async def async_play(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, state: str, hours: float
) -> None:
    """Turn the console on or off, then let these hours pass, recorded."""
    hass.states.async_set(CONSOLE, state)
    await hass.async_block_till_done()
    freezer.tick(timedelta(hours=hours))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    await async_wait_recording_done(hass)


def state_of(hass: HomeAssistant) -> str:
    """Return the state of the console time."""
    state = hass.states.get(CONSOLE_TIME)
    assert state is not None
    return state.state


def hours(hass: HomeAssistant) -> str:
    """Return the hours of the console time, to the minute or so.

    The sensor counts from whole seconds, so not to the microsecond.
    """
    return f"{float(state_of(hass)):.2f}"


async def async_run_script(
    hass: HomeAssistant, user: MockUser, data: dict[str, Any]
) -> None:
    """Run a script that calls history_stats.set_period with this data.

    A script of the script integration, so its data is rendered the way an
    automation or a script renders it, before the action sees it.
    """
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "change_period": {
                    "sequence": [{"action": "history_stats.set_period", "data": data}]
                }
            }
        },
    )
    await hass.services.async_call(
        "script",
        "change_period",
        blocking=True,
        context=Context(user_id=user.id),
    )
    await hass.async_block_till_done()


@pytest.mark.parametrize(
    ("data", "stored"),
    [
        ({"start": "{{ now() - timedelta(hours=3) }}"}, {}),
        ({"end": "{{ today_at('18:00') }}"}, {}),
        ({"duration": "02:00:00", "end": None}, {"duration": TWO_HOURS}),
    ],
    ids=["start", "end", "duration"],
)
async def test_each_field_changes_only_itself(
    hass: HomeAssistant,
    console_time: MockConfigEntry,
    hass_admin_user: MockUser,
    data: dict[str, Any],
    stored: dict[str, Any],
) -> None:
    """The other settings stay as they were, the additional ones among them.

    Straight from Python, nothing renders the templates: they are stored as
    given.
    """
    await async_set_period(hass, hass_admin_user, entity_id=CONSOLE_TIME, **data)

    changed = {key: value for key, value in data.items() if value is not None}
    assert options_of(console_time) == {
        **{
            key: value for key, value in CONSOLE_TIME_OPTIONS.items() if key not in data
        },
        **changed,
        **stored,
    }


@pytest.mark.parametrize(
    ("duration", "stored"),
    [
        ("36:00:00", {"days": 1, "hours": 12, "minutes": 0, "seconds": 0}),
        ({"minutes": 90}, {"days": 0, "hours": 1, "minutes": 30, "seconds": 0}),
        (45, {"days": 0, "hours": 0, "minutes": 0, "seconds": 45}),
        ({"days": 7}, {"days": 7, "hours": 0, "minutes": 0, "seconds": 0}),
    ],
    ids=["text", "minutes", "seconds", "days"],
)
async def test_the_duration_is_stored_as_the_dialog_does(
    hass: HomeAssistant,
    console_time: MockConfigEntry,
    hass_admin_user: MockUser,
    duration: Any,
    stored: dict[str, float],
) -> None:
    """Days, hours, minutes and seconds: its duration field asks for days."""
    await async_set_period(
        hass, hass_admin_user, entity_id=CONSOLE_TIME, duration=duration, start=None
    )

    assert console_time.options["duration"] == stored
    assert "start" not in console_time.options


@pytest.mark.parametrize(
    ("data", "cleared"),
    [
        ({"start": None, "duration": "02:00:00"}, "start"),
        ({"end": None, "duration": "02:00:00"}, "end"),
    ],
    ids=["start", "end"],
)
async def test_clears_a_template(
    hass: HomeAssistant,
    console_time: MockConfigEntry,
    hass_admin_user: MockUser,
    data: dict[str, Any],
    cleared: str,
) -> None:
    """Null clears it, the way emptying the field in the dialog does."""
    await async_set_period(hass, hass_admin_user, entity_id=CONSOLE_TIME, **data)

    assert options_of(console_time) == {
        **{key: value for key, value in CONSOLE_TIME_OPTIONS.items() if key != cleared},
        "duration": TWO_HOURS,
    }


async def test_clears_the_duration(
    hass: HomeAssistant, console_time: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Of a sensor of the last two hours, which gets a start instead."""
    _ = console_time
    recent = await async_add_history_stats(hass, LAST_TWO_HOURS_OPTIONS)

    await async_set_period(
        hass,
        hass_admin_user,
        entity_id=LAST_TWO_HOURS,
        duration=None,
        start="{{ today_at() }}",
    )

    assert options_of(recent) == {
        **{
            key: value
            for key, value in LAST_TWO_HOURS_OPTIONS.items()
            if key != "duration"
        },
        "start": "{{ today_at() }}",
    }


@pytest.mark.parametrize(
    ("data", "count"),
    [
        ({"duration": "02:00:00"}, "3"),
        ({"start": None}, "1"),
        ({"start": None, "end": None, "duration": "02:00:00"}, "1"),
        ({"start": None, "end": None}, "0"),
    ],
    ids=["three", "one", "only the duration", "none"],
)
async def test_exactly_two_of_three(
    hass: HomeAssistant,
    console_time: MockConfigEntry,
    hass_admin_user: MockUser,
    data: dict[str, Any],
    count: str,
) -> None:
    """Home Assistant's own rule, told in Spook's words before any flow."""
    with watching(hass) as watched, pytest.raises(ServiceValidationError) as raised:
        await async_set_period(hass, hass_admin_user, entity_id=CONSOLE_TIME, **data)

    assert raised.value.translation_key == "history_stats_two_of_three"
    assert raised.value.translation_placeholders == {
        "entity_id": CONSOLE_TIME,
        "count": count,
    }
    assert str(raised.value) == (
        f"{CONSOLE_TIME} would have {count} of start, end and duration. A history "
        "stats sensor takes exactly two: the period follows from those"
    )
    assert options_of(console_time) == CONSOLE_TIME_OPTIONS
    watched.flows.assert_not_called()


async def test_a_second_sensor_with_three_stops_the_first(
    hass: HomeAssistant, console_time: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """A start for both: the second has a duration, so it would have three.

    Neither changes.
    """
    recent = await async_add_history_stats(hass, LAST_TWO_HOURS_OPTIONS)

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_period(
            hass,
            hass_admin_user,
            entity_id=[CONSOLE_TIME, LAST_TWO_HOURS],
            start="{{ today_at('06:00') }}",
        )

    assert raised.value.translation_placeholders == {
        "entity_id": LAST_TWO_HOURS,
        "count": "3",
    }
    assert options_of(console_time) == CONSOLE_TIME_OPTIONS
    assert options_of(recent) == LAST_TWO_HOURS_OPTIONS


async def test_a_rendered_start_stays_that_moment(
    hass: HomeAssistant,
    console_time: MockConfigEntry,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
) -> None:
    """A script renders the template before the action sees it.

    The sensor gets the time it rendered to, and counts from that moment:
    the hour played before it does not count, the half hour after it does.
    """
    await async_play(hass, freezer, "on", 1)
    assert hours(hass) == "1.00"
    now = dt_util.now()

    await async_run_script(
        hass, hass_admin_user, {"entity_id": CONSOLE_TIME, "start": "{{ now() }}"}
    )
    await async_play(hass, freezer, "on", 0.5)

    assert console_time.options["start"] == str(now)
    assert hours(hass) == "0.50"


async def test_a_raw_template_stays_a_template(
    hass: HomeAssistant, console_time: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Inside raw tags, the script hands the template over as written."""
    await async_run_script(
        hass,
        hass_admin_user,
        {
            "entity_id": CONSOLE_TIME,
            "start": "{% raw %}{{ today_at('06:00') }}{% endraw %}",
        },
    )

    assert console_time.options["start"] == "{{ today_at('06:00') }}"
    assert console_time.state is ConfigEntryState.LOADED


@pytest.mark.parametrize(
    "data",
    [
        {"start": "{{ now( }}"},
        {"end": ["{{ now() }}"]},
        {"duration": "-01:00:00"},
        {"duration": "a while"},
    ],
    ids=["broken template", "not a template", "negative", "not a duration"],
)
async def test_what_the_dialog_refuses_is_refused(
    hass: HomeAssistant,
    watched: Watched,
    hass_admin_user: MockUser,
    data: dict[str, Any],
) -> None:
    """Checked the way its template and duration fields check them."""
    with pytest.raises(vol.Invalid):
        await async_set_period(hass, hass_admin_user, entity_id=CONSOLE_TIME, **data)

    watched.flows.assert_not_called()


async def test_something_to_change_is_needed(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Only the entities is a call that changes nothing, more likely a mistake."""
    with pytest.raises(ServiceValidationError) as raised:
        await async_set_period(hass, hass_admin_user, entity_id=CONSOLE_TIME)

    assert raised.value.translation_key == "helper_options_nothing_to_change"
    assert raised.value.translation_placeholders == {"fields": "start, end, duration"}
    watched.flows.assert_not_called()


async def test_the_same_period_again_does_not_reload(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """A sensor that has it already is left alone: no flow, no reload."""
    await async_set_period(
        hass,
        hass_admin_user,
        entity_id=CONSOLE_TIME,
        start="{{ today_at() }}",
        end="{{ now() }}",
        duration=None,
    )

    watched.assert_untouched()


async def test_a_cleared_part_is_gone_for_the_next_change(
    hass: HomeAssistant, console_time: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Clearing takes the setting away, so the next call counts two parts."""
    await async_set_period(
        hass, hass_admin_user, entity_id=CONSOLE_TIME, start=None, duration="168:00:00"
    )
    assert "start" not in console_time.options

    await async_set_period(
        hass, hass_admin_user, entity_id=CONSOLE_TIME, duration="48:00:00"
    )

    assert "start" not in console_time.options
    assert console_time.options["duration"] == {
        "days": 2,
        "hours": 0,
        "minutes": 0,
        "seconds": 0,
    }


async def test_the_same_duration_in_another_shape_does_not_reload(
    hass: HomeAssistant, console_time: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Stored as 24 hours, given as a day: the same length, left alone."""
    _ = console_time
    entry = await async_add_history_stats(
        hass,
        {
            **{
                key: value
                for key, value in CONSOLE_TIME_OPTIONS.items()
                if key != "start"
            },
            "name": "Console day",
            "duration": {"hours": 24},
        },
    )

    with watching(hass) as watched:
        await async_set_period(
            hass,
            hass_admin_user,
            entity_id="sensor.console_day",
            duration={"days": 1},
        )

    watched.assert_untouched()
    assert entry.options["duration"] == {"hours": 24}


async def test_a_period_another_sensor_has_is_refused(
    hass: HomeAssistant, console_time: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Home Assistant ends the flow: the same sensor twice.

    Two sensors by the same name on the same console, one ending at six.
    Ending the other at six too makes them the same. Told in Spook's words,
    naming the sensor, which stays as it was.
    """
    await async_add_history_stats(
        hass, {**CONSOLE_TIME_OPTIONS, "end": "{{ today_at('18:00') }}"}
    )
    assert hass.states.get("sensor.console_time_2") is not None

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_period(
            hass, hass_admin_user, entity_id=CONSOLE_TIME, end="{{ today_at('18:00') }}"
        )

    assert raised.value.translation_key == "helper_options_same_as_another"
    assert raised.value.translation_placeholders == {"entity_id": CONSOLE_TIME}
    assert options_of(console_time) == CONSOLE_TIME_OPTIONS
    assert console_time.state is ConfigEntryState.LOADED
    assert not hass.config_entries.options.async_progress()


async def test_the_sensor_follows_the_new_period(
    hass: HomeAssistant,
    console_time: MockConfigEntry,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
) -> None:
    """Two hours on, then one off: the last hour and a half held half an hour.

    Read back from the recorder by the sensor that reloaded: what the
    documentation says a change does.
    """
    _ = console_time
    await async_play(hass, freezer, "on", 2)
    await async_play(hass, freezer, "off", 1)
    assert hours(hass) == "2.00"

    await async_set_period(
        hass, hass_admin_user, entity_id=CONSOLE_TIME, start=None, duration="01:30:00"
    )

    assert hours(hass) == "0.50"


async def test_the_documented_reset_button(
    hass: HomeAssistant,
    console_time: MockConfigEntry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """The example of the documentation, as an automation.

    Pressing the button starts the period at that moment, rendered on
    purpose. Before the press, the hour played counts. After it, only what
    came after.
    """
    assert await async_setup_component(
        hass, "input_button", {"input_button": {"reset_console_time": {}}}
    )
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "alias": "Reset the console time",
                "triggers": [
                    {
                        "trigger": "state",
                        "entity_id": "input_button.reset_console_time",
                        "not_from": "unavailable",
                    }
                ],
                "actions": [
                    {
                        "action": "history_stats.set_period",
                        "data": {"entity_id": CONSOLE_TIME, "start": "{{ now() }}"},
                    }
                ],
            }
        },
    )
    await async_play(hass, freezer, "on", 1)
    assert hours(hass) == "1.00"
    pressed = dt_util.now()

    await hass.services.async_call(
        "input_button",
        "press",
        {"entity_id": "input_button.reset_console_time"},
        blocking=True,
    )
    await hass.async_block_till_done()
    assert console_time.options["start"] == str(pressed)
    assert console_time.options["end"] == "{{ now() }}"
    assert hours(hass) == "0.00"

    await async_play(hass, freezer, "on", 0.25)
    assert hours(hass) == "0.25"


async def test_a_sensor_from_yaml_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Its settings are in the YAML, and it is not in the entity registry.

    Next to one made in the UI, so the integration is there either way.
    """
    hass.states.async_set(CONSOLE, "off")
    assert await async_setup_component(
        hass,
        "sensor",
        {
            "sensor": {
                "platform": HISTORY_STATS,
                "name": "From YAML",
                "entity_id": CONSOLE,
                "state": "on",
                "start": "{{ today_at() }}",
                "end": "{{ now() }}",
            }
        },
    )
    await hass.async_block_till_done()
    assert hass.states.get("sensor.from_yaml") is not None
    assert er.async_get(hass).async_get("sensor.from_yaml") is None
    await async_set_up(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_period(
            hass, hass_admin_user, entity_id="sensor.from_yaml", end="{{ now() }}"
        )

    assert raised.value.translation_key == "helper_options_from_yaml"
    assert not hass.config_entries.options.async_progress()


async def test_an_entity_of_another_integration_is_refused(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Registered or not, it is no history stats sensor."""
    er.async_get(hass).async_get_or_create(
        "sensor", "template", "cellar", suggested_object_id="cellar"
    )

    for entity_id in (CONSOLE, "sensor.cellar"):
        with pytest.raises(ServiceValidationError) as raised:
            await async_set_period(
                hass, hass_admin_user, entity_id=entity_id, end="{{ now() }}"
            )

        assert raised.value.translation_key == "helper_options_not_a_helper"
        assert raised.value.translation_placeholders == {
            "entity_id": entity_id,
            "integration": HISTORY_STATS,
        }

    watched.flows.assert_not_called()


async def test_refused_for_a_non_admin(
    hass: HomeAssistant,
    console_time: MockConfigEntry,
    watched: Watched,
    hass_read_only_user: MockUser,
) -> None:
    """Changing how a helper is set up is for admins, as in the interface."""
    with pytest.raises(Unauthorized):
        await async_set_period(
            hass, hass_read_only_user, entity_id=CONSOLE_TIME, end="{{ now() }}"
        )

    assert options_of(console_time) == CONSOLE_TIME_OPTIONS
    watched.flows.assert_not_called()


async def test_waits_for_history_stats(hass: HomeAssistant) -> None:
    """Without the history stats integration there is nothing to change."""
    service = set_period.SpookService(hass)

    assert not service.async_register()
    assert not hass.services.has_service(HISTORY_STATS, "set_period")


async def test_the_next_step_sees_the_sensor_back(
    hass: HomeAssistant, console_time: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """The action returns once the sensor is back, not while it reloads.

    Read right after the call, before anything else gets to run: set up
    again, over a period that starts in the future, so unknown.
    """
    with reloads_that_wait(hass):
        await hass.services.async_call(
            HISTORY_STATS,
            "set_period",
            {"entity_id": CONSOLE_TIME, "start": "{{ now() + timedelta(days=1) }}"},
            blocking=True,
            context=Context(user_id=hass_admin_user.id),
        )

    assert console_time.state is ConfigEntryState.LOADED
    assert state_of(hass) == "unknown"


async def test_a_start_that_is_no_time_is_taken_as_the_dialog_does(
    hass: HomeAssistant, console_time: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """What the documentation says about a template that renders to no time.

    The dialog checks that a template is one, not what it renders to. The
    sensor then cannot set up, and Home Assistant keeps trying.
    """
    await async_set_period(hass, hass_admin_user, entity_id=CONSOLE_TIME, start="soon")

    assert console_time.options["start"] == "soon"
    assert console_time.state is ConfigEntryState.SETUP_RETRY
    assert state_of(hass) == "unavailable"


@pytest.mark.skipif(
    set_period.CONF_PERIOD is None, reason="Home Assistant 2027.1 brought presets"
)
async def test_a_preset_becomes_a_custom_period(
    hass: HomeAssistant,
    console_time: MockConfigEntry,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
) -> None:
    """A sensor of a preset like today measures the period it is given.

    A preset leaves start, end and duration alone. Changed by the action,
    the sensor gets a custom period, the way picking custom in the dialog
    does. Without that, the new start would be stored and never read.
    """
    _ = console_time
    entry = MockConfigEntry(
        domain=HISTORY_STATS,
        title="Console time today",
        version=2,
        minor_version=2,
        options={
            key: value
            for key, value in CONSOLE_TIME_OPTIONS.items()
            if key not in ("start", "end")
        }
        | {"name": "Console time today", "period": "today"},
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    # Noon: an hour on, then from half past twelve on.
    await async_play(hass, freezer, "on", 1)
    await async_set_period(
        hass,
        hass_admin_user,
        entity_id="sensor.console_time_today",
        start="{{ today_at('12:30') }}",
        end="{{ now() }}",
    )

    assert entry.options["period"] == "custom"
    assert entry.options["start"] == "{{ today_at('12:30') }}"
    assert hass.states.get("sensor.console_time_today").state == "0.5"
