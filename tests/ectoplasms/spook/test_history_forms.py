"""Tests for the history conditions, and the window they share.

A real recorder with the front door's history written at moments the test
picks. Each condition is set up the way an automation does it, and asked.
Pinned besides the answers: the window as the editor writes it and as
people write it, and that a condition that cannot know raises instead of
saying no.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.exceptions import ConditionError, HomeAssistantError
from homeassistant.helpers import condition as condition_helper
from homeassistant.helpers import translation
from homeassistant.helpers.recorder import get_instance
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.condition import async_get_conditions
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.spook.history_forms import (
    HistoryConditionError,
    window,
)
from custom_components.spook.recorder_database.history_buffer import (
    DATA_HISTORY_BUFFERS,
)
import pytest

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration when it goes looking for the condition platform.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.condition import ConditionChecker

DOOR = "binary_sensor.front_door"


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts."""
    _ = recorder_db_url, enable_custom_integrations


@pytest.fixture(autouse=True)
async def recorder(recorder_mock: Any, hass: HomeAssistant) -> None:
    """Start Home Assistant with a recorder, and Spook's error texts."""
    _ = recorder_mock
    assert await async_setup_component(hass, "homeassistant", {})
    hass.config.components.add(DOMAIN)
    await translation.async_load_integrations(hass, {DOMAIN})


@pytest.fixture
async def door(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> datetime:
    """Give the front door an hour of history, and return when it began.

    Closed, open from 10 to 20 minutes, open again from 40 to 45, and
    asked at 60 minutes.
    """
    began = dt_util.utcnow()
    for minutes, state in (
        (1, "off"),
        (10, "on"),
        (20, "off"),
        (40, "on"),
        (45, "off"),
    ):
        freezer.move_to(began + timedelta(minutes=minutes))
        hass.states.async_set(DOOR, state)
    await async_wait_recording_done(hass)
    freezer.move_to(began + timedelta(minutes=60))
    return began


async def _condition(
    hass: HomeAssistant, condition: str, **options: Any
) -> ConditionChecker:
    """Validate and set up a history condition, the way an automation does."""
    config = await condition_helper.async_validate_condition_config(
        hass,
        {"condition": f"{DOMAIN}.{condition}", "options": {"entity": DOOR, **options}},
    )
    return await condition_helper.async_from_config(hass, config)


async def test_the_conditions_are_discovered(hass: HomeAssistant) -> None:
    """Test all four turn up in Spook's discovery."""
    conditions = await async_get_conditions(hass)

    assert {"was", "time_spent", "how_often", "last_time"} <= set(conditions)


@pytest.mark.usefixtures("door")
@pytest.mark.parametrize(
    ("in_the_last", "state", "expected"),
    [
        # Closed since 45: open in the last 20 minutes, not in the last 10.
        ({"minutes": 20}, "on", True),
        ({"minutes": 10}, "on", False),
        ({"minutes": 10}, "off", True),
    ],
)
async def test_was(
    hass: HomeAssistant, in_the_last: dict[str, int], state: str, *, expected: bool
) -> None:
    """Test was looks at every moment in the window."""
    checker = await _condition(
        hass, "was", state=state, window={"in_the_last": in_the_last}
    )

    assert checker.async_check() is expected


@pytest.mark.usefixtures("door")
@pytest.mark.parametrize(
    ("comparison", "duration", "expected"),
    [
        # Open 15 minutes in the last 55: 10 to 20, and 40 to 45.
        ("at_least", {"minutes": 15}, True),
        ("at_least", {"minutes": 16}, False),
        ("less_than", {"minutes": 16}, True),
        ("less_than", {"minutes": 15}, False),
    ],
)
async def test_time_spent(
    hass: HomeAssistant, comparison: str, duration: dict[str, int], *, expected: bool
) -> None:
    """Test time spent adds up the stretches in the window."""
    checker = await _condition(
        hass,
        "time_spent",
        state="on",
        window={"in_the_last": {"minutes": 55}},
        comparison=comparison,
        duration=duration,
    )

    assert checker.async_check() is expected


@pytest.mark.usefixtures("door")
@pytest.mark.parametrize(
    ("in_the_last", "comparison", "times", "expected"),
    [
        ({"minutes": 55}, "at_least", 2, True),
        ({"minutes": 55}, "at_least", 3, False),
        ({"minutes": 55}, "at_most", 2, True),
        # From 15 on, open already: only the opening at 40 counts.
        ({"minutes": 45}, "at_most", 1, True),
        ({"minutes": 45}, "at_least", 2, False),
    ],
)
async def test_how_often(
    hass: HomeAssistant,
    in_the_last: dict[str, int],
    comparison: str,
    times: int,
    *,
    expected: bool,
) -> None:
    """Test how often counts going into the state, not being in it at the start."""
    checker = await _condition(
        hass,
        "how_often",
        state="on",
        window={"in_the_last": in_the_last},
        comparison=comparison,
        times=times,
    )

    assert checker.async_check() is expected


@pytest.mark.usefixtures("door")
@pytest.mark.parametrize(
    ("comparison", "how_long_ago", "expected"),
    [
        # Last open until 45, so 15 minutes ago.
        ("less_than", {"minutes": 20}, True),
        ("less_than", {"minutes": 10}, False),
        ("more_than", {"minutes": 10}, True),
        ("more_than", {"minutes": 20}, False),
        # Exactly 15 minutes ago is neither more nor less than 15 minutes.
        ("more_than", {"minutes": 15}, False),
        ("less_than", {"minutes": 15}, False),
    ],
)
async def test_last_time(
    hass: HomeAssistant,
    comparison: str,
    how_long_ago: dict[str, int],
    *,
    expected: bool,
) -> None:
    """Test last time is when the last stretch ended."""
    checker = await _condition(
        hass,
        "last_time",
        state="on",
        comparison=comparison,
        how_long_ago=how_long_ago,
    )

    assert checker.async_check() is expected


async def test_last_time_while_still_in_it(
    hass: HomeAssistant, door: datetime, freezer: FrozenDateTimeFactory
) -> None:
    """Test a stretch still going is now, so less than any time ago."""
    checker = await _condition(
        hass,
        "last_time",
        state="on",
        comparison="less_than",
        how_long_ago={"minutes": 1},
    )
    assert checker.async_check() is False

    freezer.move_to(door + timedelta(minutes=61))
    hass.states.async_set(DOOR, "on")
    freezer.move_to(door + timedelta(minutes=70))

    assert checker.async_check() is True


async def test_keeps_up_with_what_happens(
    hass: HomeAssistant, door: datetime, freezer: FrozenDateTimeFactory
) -> None:
    """Test a change after setup is in the next answer, without the database."""
    checker = await _condition(
        hass, "was", state="on", window={"in_the_last": {"minutes": 5}}
    )
    assert checker.async_check() is False

    freezer.move_to(door + timedelta(minutes=61))
    with patch(
        "custom_components.spook.recorder_database.history.async_ask_in_time"
    ) as asked:
        hass.states.async_set(DOOR, "on")
        assert checker.async_check() is True
    asked.assert_not_called()


@pytest.mark.usefixtures("door")
async def test_older_than_kept_raises_instead_of_no(hass: HomeAssistant) -> None:
    """Test a window older than the recorder keeps is an error, not a no.

    Under `not`, a no would have turned "no data" into a yes.
    """
    checker = await _condition(
        hass, "was", state="on", window={"in_the_last": {"days": 30}}
    )

    with pytest.raises(HistoryConditionError) as caught:
        checker.async_check()

    assert caught.value.translation_key == "history_before_keep_days"
    assert "keeps 10 days of history" in str(caught.value)

    negated = await condition_helper.async_from_config(
        hass,
        await condition_helper.async_validate_condition_config(
            hass,
            {
                "condition": "not",
                "conditions": [
                    {
                        "condition": f"{DOMAIN}.was",
                        "options": {
                            "entity": DOOR,
                            "state": "on",
                            "window": {"in_the_last": {"days": 30}},
                        },
                    }
                ],
            },
        ),
    )
    with pytest.raises(ConditionError):
        negated.async_check()


@pytest.mark.usefixtures("door")
async def test_older_than_recorded_raises(hass: HomeAssistant) -> None:
    """Test a window starting before the first row says from when it knows."""
    checker = await _condition(
        hass, "was", state="on", window={"in_the_last": {"hours": 3}}
    )

    with pytest.raises(HistoryConditionError) as caught:
        checker.async_check()

    assert caught.value.translation_key == "history_before_recorded"


async def test_excluded_entity_raises(hass: HomeAssistant) -> None:
    """Test an entity the recorder does not keep is an error at every check."""
    with patch.object(get_instance(hass), "entity_filter", lambda _: False):
        checker = await _condition(
            hass, "was", state="on", window={"in_the_last": {"minutes": 5}}
        )

    with pytest.raises(HistoryConditionError) as caught:
        checker.async_check()

    assert caught.value.translation_key == "history_entity_excluded"
    assert DOOR in str(caught.value)


@pytest.mark.usefixtures("door")
async def test_conditions_share_and_unload(hass: HomeAssistant) -> None:
    """Test two conditions on one entity share a buffer, freed by the last."""
    first = await _condition(
        hass, "was", state="on", window={"in_the_last": {"minutes": 20}}
    )
    second = await _condition(
        hass,
        "last_time",
        state="on",
        comparison="less_than",
        how_long_ago={"minutes": 30},
    )
    buffer = hass.data[DATA_HISTORY_BUFFERS][DOOR]
    assert buffer.reach == timedelta(minutes=30)

    second.async_unload()
    assert buffer.reach == timedelta(minutes=20)

    first.async_unload()
    assert DOOR not in hass.data[DATA_HISTORY_BUFFERS]


@pytest.mark.usefixtures("door")
async def test_tells_when_the_entity_changes(hass: HomeAssistant) -> None:
    """Test whoever tracks the condition hears about a change of the entity."""
    checker = await _condition(
        hass, "was", state="on", window={"in_the_last": {"minutes": 5}}
    )
    told: list[bool] = []

    stop = await checker.async_track_changes(lambda: told.append(True))
    hass.states.async_set(DOOR, "on")
    stop()
    hass.states.async_set(DOOR, "off")

    assert told == [True]
    assert checker.needs_polling


class TestWindow:
    """The window, as the editor writes it and as people write it."""

    @pytest.mark.parametrize(
        ("written", "expected"),
        [
            ({"in_the_last": {"days": 3}}, {"in_the_last": timedelta(days=3)}),
            ({"period": "this_month"}, {"period": "this_month"}),
            ({"days": 3}, {"in_the_last": timedelta(days=3)}),
            ("today", {"period": "today"}),
            (
                {
                    "active_choice": "period",
                    "in_the_last": {"hours": 1},
                    "period": "today",
                },
                {"period": "today"},
            ),
        ],
    )
    def test_accepted(self, written: Any, expected: dict[str, Any]) -> None:
        """Test each shape comes out with only the choice that counts."""
        assert window(written) == expected

    @pytest.mark.parametrize(
        ("written", "key"),
        [
            ({}, "history_window_missing"),
            ("nonsense", "history_window_missing"),
            ({"days": 3, "period": "today"}, "history_window_missing"),
            ({"in_the_last": {"days": 0}}, "history_window_in_the_last_empty"),
            ({"active_choice": "period"}, "history_window_period_empty"),
        ],
    )
    def test_refused(self, written: Any, key: str) -> None:
        """Test each refusal says which part of the window is wrong."""
        with pytest.raises(HomeAssistantError) as caught:
            window(written)

        assert caught.value.translation_key == key
