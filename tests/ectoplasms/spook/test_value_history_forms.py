"""Tests for the value history condition, and its threshold.

A real recorder with hourly statistics imported, see
`tests/recorder_database/conftest.py`. The condition is set up the way an
automation does it, and asked. Pinned besides the answers: a threshold
from an entity, any and all in three values, and that a condition that
cannot know raises instead of saying no.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
    do_adhoc_statistics,
)
import voluptuous as vol

from homeassistant.const import EVENT_RECORDER_5MIN_STATISTICS_GENERATED
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import (
    area_registry as ar,
    condition as condition_helper,
    entity_registry as er,
    translation,
)
from homeassistant.helpers.recorder import get_instance
from homeassistant.setup import async_setup_component

from custom_components.spook.condition import async_get_conditions
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.spook.history_forms import (
    HistoryConditionError,
)
from custom_components.spook.ectoplasms.spook.value_history_forms import threshold
from custom_components.spook.recorder_database.value_history_cache import (
    DATA_VALUE_HISTORY,
)
import pytest
from tests.recorder_database.conftest import (
    ENERGY,
    LAST_BLOCK,
    TEMPERATURE,
    async_add_energy,
    async_add_temperature,
)

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration when it goes looking for the condition platform.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.condition import ConditionChecker

pytestmark = pytest.mark.freeze_time("2026-06-17 10:03:20+00:00")

# Ten degrees warmer than the outdoor temperature, every hour.
ATTIC = "sensor.attic_temperature"
NO_STATISTICS = "sensor.no_state_class"
LIMIT = "input_number.limit"


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts."""
    _ = recorder_db_url, enable_custom_integrations


@pytest.fixture(autouse=True)
async def recorder(recorder_mock: Any, hass: HomeAssistant) -> None:
    """Start Home Assistant in Amsterdam, with a recorder and statistics."""
    _ = recorder_mock
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    assert await async_setup_component(hass, "homeassistant", {})
    hass.config.components.add(DOMAIN)
    await translation.async_load_integrations(hass, {DOMAIN})
    await async_add_temperature(hass)
    await async_add_temperature(hass, ATTIC, warmer_by=10)
    await async_add_energy(hass)


async def _condition(
    hass: HomeAssistant,
    *,
    target: dict[str, Any] | None = None,
    **options: Any,
) -> ConditionChecker:
    """Validate and set up the condition, the way an automation does."""
    config = await condition_helper.async_validate_condition_config(
        hass,
        {
            "condition": f"{DOMAIN}.value_history",
            "target": target or {"entity_id": TEMPERATURE},
            "options": options,
        },
    )
    return await condition_helper.async_from_config(hass, config)


def _above(number: float) -> dict[str, Any]:
    """Return a threshold above a number."""
    return {"type": "above", "value": {"number": number}}


async def test_the_condition_is_discovered(hass: HomeAssistant) -> None:
    """Test it turns up in Spook's discovery."""
    assert "value_history" in await async_get_conditions(hass)


class TestThreshold:
    """The threshold, as the editor writes it and by hand."""

    def test_numbers(self) -> None:
        """Test between takes two numbers."""
        validated = threshold(
            {"type": "between", "value_min": {"number": 1}, "value_max": {"number": 5}}
        )

        assert validated["value_min"] == {"number": 1.0}

    def test_an_entity(self) -> None:
        """Test a bound can be an entity, the way the form offers it."""
        validated = threshold(
            {
                "type": "above",
                "value": {
                    "active_choice": "entity",
                    "entity": LIMIT,
                    "number": 3,
                },
            }
        )

        assert validated == {"type": "above", "value": {"entity": LIMIT}}

    def test_any_is_refused(self) -> None:
        """Test any is for triggers on a change, not for a condition."""
        with pytest.raises(vol.Invalid):
            threshold({"type": "any"})


@pytest.mark.parametrize(
    ("threshold_config", "expected"),
    [
        # Yesterday's highest was 25.
        (_above(24.5), True),
        (_above(25), False),
        ({"type": "below", "value": {"number": 25.5}}, True),
        ({"type": "below", "value": {"number": 25}}, False),
        (
            {
                "type": "between",
                "value_min": {"number": 25},
                "value_max": {"number": 30},
            },
            True,
        ),
        (
            {
                "type": "outside",
                "value_min": {"number": 20},
                "value_max": {"number": 30},
            },
            False,
        ),
    ],
)
async def test_the_threshold(
    hass: HomeAssistant, threshold_config: dict[str, Any], *, expected: bool
) -> None:
    """Test the number against each kind of threshold, as Home Assistant does."""
    checker = await _condition(
        hass,
        statistic="highest",
        window={"period": "yesterday"},
        threshold=threshold_config,
    )

    assert checker.async_check() is expected


@pytest.mark.parametrize(
    ("statistic", "number", "expected"),
    [
        # Yesterday 25, 15 and 20; the day before 24, 12 and 18.
        ("highest", 0.5, True),
        ("lowest", 3, False),
        ("average", 1.5, True),
    ],
)
async def test_compared_to(
    hass: HomeAssistant, statistic: str, number: float, *, expected: bool
) -> None:
    """Test with Compared to, the difference is checked: now minus then."""
    checker = await _condition(
        hass,
        statistic=statistic,
        window={"period": "yesterday"},
        compared_to="period_before",
        threshold=_above(number),
    )

    assert checker.async_check() is expected


async def test_usage_compared_to_a_day_earlier(hass: HomeAssistant) -> None:
    """Test today's energy so far is 12 kWh more than yesterday until now."""
    checker = await _condition(
        hass,
        target={"entity_id": ENERGY},
        statistic="usage",
        window={
            "active_choice": "period",
            "in_the_last": {"hours": 1},
            "period": "today",
        },
        compared_to="day_before",
        threshold={
            "type": "between",
            "value_min": {"number": 11.5},
            "value_max": {"number": 12.5},
        },
    )

    assert checker.async_check() is True


async def test_a_threshold_from_an_entity(hass: HomeAssistant) -> None:
    """Test an entity's state is the threshold, read when checked."""
    hass.states.async_set(LIMIT, "24")
    checker = await _condition(
        hass,
        statistic="highest",
        window={"period": "yesterday"},
        threshold={"type": "above", "value": {"entity": LIMIT}},
    )

    assert checker.async_check() is True

    hass.states.async_set(LIMIT, "26")
    assert checker.async_check() is False


@pytest.mark.parametrize("state", ["unavailable", None, "nan", "inf", "-inf"])
async def test_a_threshold_entity_without_a_number(
    hass: HomeAssistant, state: str | None
) -> None:
    """Test a threshold without a number is not known, not no."""
    if state is not None:
        hass.states.async_set(LIMIT, state)
    checker = await _condition(
        hass,
        statistic="highest",
        window={"period": "yesterday"},
        threshold={"type": "above", "value": {"entity": LIMIT}},
    )

    with pytest.raises(HistoryConditionError) as caught:
        checker.async_check()

    assert caught.value.translation_key == "value_history_threshold_not_a_number"


@pytest.mark.parametrize(
    ("entity_id", "statistic", "window", "compared_to", "key"),
    [
        (TEMPERATURE, "usage", {"period": "yesterday"}, None, "value_history_no_usage"),
        (
            ENERGY,
            "average",
            {"period": "yesterday"},
            None,
            "value_history_no_highest_lowest_average",
        ),
        (
            NO_STATISTICS,
            "highest",
            {"period": "yesterday"},
            None,
            "value_history_no_statistics",
        ),
        (
            TEMPERATURE,
            "highest",
            {"period": "this_month"},
            None,
            "value_history_before_statistics",
        ),
        (
            TEMPERATURE,
            "highest",
            {"period": "yesterday"},
            "week_before",
            "value_history_before_statistics",
        ),
        (
            TEMPERATURE,
            "highest",
            {"in_the_last": {"minutes": 2}},
            None,
            "value_history_no_data",
        ),
    ],
)
async def test_not_known_says_why(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    entity_id: str,
    statistic: str,
    window: dict[str, Any],
    compared_to: str | None,
    key: str,
) -> None:
    """Test each reason the numbers are not known raises, never says no."""
    options: dict[str, Any] = {"statistic": statistic, "window": window}
    if compared_to is not None:
        options["compared_to"] = compared_to
    checker = await _condition(
        hass, target={"entity_id": entity_id}, threshold=_above(0), **options
    )

    with pytest.raises(HistoryConditionError) as caught:
        checker.async_check()

    assert caught.value.translation_key == key
    assert caught.value.message.startswith(f"{entity_id}: ")


@pytest.fixture
def garden(hass: HomeAssistant) -> str:
    """Put the outdoor temperature and a lamp in the garden."""
    area = ar.async_get(hass).async_create("Garden")
    entities = er.async_get(hass)
    for domain, object_id in (("sensor", "outdoor_temperature"), ("light", "lamp")):
        entry = entities.async_get_or_create(
            domain, "test", object_id, suggested_object_id=object_id
        )
        entities.async_update_entity(entry.entity_id, area_id=area.id)
    hass.states.async_set("light.lamp", "on")
    return area.id


@pytest.mark.parametrize(
    ("behavior", "above", "expected"),
    [
        # Yesterday's highest outside is 25: the lamp does not make it unknown.
        ("all", 20, True),
        ("any", 30, False),
    ],
)
async def test_an_area_asks_only_its_sensors(
    hass: HomeAssistant, garden: str, behavior: str, above: float, *, expected: bool
) -> None:
    """Test a lamp in the area is left out: it keeps no statistics."""
    checker = await _condition(
        hass,
        target={"area_id": garden},
        behavior=behavior,
        statistic="highest",
        window={"period": "yesterday"},
        threshold=_above(above),
    )

    assert checker.async_check() is expected


async def test_a_named_entity_has_to_be_a_sensor(hass: HomeAssistant) -> None:
    """Test a light named outright is refused when the condition is set up."""
    with pytest.raises(vol.Invalid, match=r"light\.lamp is not one"):
        await _condition(
            hass,
            target={"entity_id": [TEMPERATURE, "light.lamp"]},
            statistic="highest",
            window={"period": "yesterday"},
            threshold=_above(0),
        )


async def test_excluded_from_the_recorder(hass: HomeAssistant) -> None:
    """Test a sensor the recorder does not keep is not known."""
    with patch.object(get_instance(hass), "entity_filter", lambda _: False):
        checker = await _condition(
            hass,
            statistic="highest",
            window={"period": "yesterday"},
            threshold=_above(0),
        )

    with pytest.raises(HistoryConditionError) as caught:
        checker.async_check()

    assert caught.value.translation_key == "history_entity_excluded"


@pytest.mark.parametrize(
    ("behavior", "entity_ids", "expected"),
    [
        # Above 30: the attic's 35 passes, outside's 25 does not.
        ("any", [TEMPERATURE, ATTIC], True),
        ("all", [TEMPERATURE, ATTIC], False),
        ("all", [ATTIC], True),
        # One not known only matters when the others leave it open.
        ("any", [ATTIC, NO_STATISTICS], True),
        ("all", [TEMPERATURE, NO_STATISTICS], False),
        ("any", [TEMPERATURE, NO_STATISTICS], None),
        ("all", [ATTIC, NO_STATISTICS], None),
    ],
)
async def test_any_and_all_never_guess(
    hass: HomeAssistant, behavior: str, entity_ids: list[str], *, expected: bool | None
) -> None:
    """Test each sensor answers on its own, and not known stays not known."""
    checker = await _condition(
        hass,
        target={"entity_id": entity_ids},
        behavior=behavior,
        statistic="highest",
        window={"period": "yesterday"},
        threshold=_above(30),
    )

    if expected is not None:
        assert checker.async_check() is expected
        return

    with pytest.raises(HistoryConditionError) as caught:
        checker.async_check()

    assert caught.value.translation_key == "value_history_no_statistics"
    assert caught.value.message.startswith(f"{NO_STATISTICS}: ")


async def test_a_time_trigger_at_a_whole_5_minutes_gets_an_answer(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test right after a whole 5 minutes, the condition still answers.

    The recorder works those 5 minutes out a few seconds later: until then
    the window ends 5 minutes earlier. Further behind, the recorder is
    stuck, and the condition says it does not know yet.
    """
    checker = await _condition(
        hass, statistic="highest", window={"period": "today"}, threshold=_above(27)
    )
    assert checker.async_check() is True

    freezer.move_to(LAST_BLOCK + timedelta(minutes=5, seconds=3))
    assert checker.async_check() is True

    freezer.move_to(LAST_BLOCK + timedelta(minutes=10, seconds=3))
    with pytest.raises(HistoryConditionError) as caught:
        checker.async_check()
    assert caught.value.translation_key == "value_history_not_yet"

    do_adhoc_statistics(hass)
    await async_wait_recording_done(hass)
    hass.bus.async_fire(EVENT_RECORDER_5MIN_STATISTICS_GENERATED)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert checker.async_check() is True


async def test_conditions_share_and_unload(hass: HomeAssistant) -> None:
    """Test the same question is read once, and let go with the last condition."""
    options: dict[str, Any] = {
        "statistic": "highest",
        "window": {"period": "yesterday"},
    }
    first = await _condition(hass, threshold=_above(1), **options)
    second = await _condition(hass, threshold=_above(2), **options)

    assert len(hass.data[DATA_VALUE_HISTORY].entries) == 1

    second.async_unload()
    assert len(hass.data[DATA_VALUE_HISTORY].entries) == 1

    first.async_unload()
    assert DATA_VALUE_HISTORY not in hass.data
    assert not hass.bus.async_listeners().get(EVENT_RECORDER_5MIN_STATISTICS_GENERATED)


async def test_the_window_as_the_editor_writes_it(hass: HomeAssistant) -> None:
    """Test a window left empty is refused in the words of the form."""
    with pytest.raises(HomeAssistantError) as caught:
        await _condition(
            hass,
            statistic="highest",
            window={"active_choice": "period", "in_the_last": {"hours": 1}},
            threshold=_above(1),
        )

    assert caught.value.translation_key == "history_window_period_empty"
