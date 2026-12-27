"""Tests for the spook__clear_statistics tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from homeassistant.components.energy.data import async_get_manager
from homeassistant.components.recorder.statistics import (
    async_update_statistics_metadata,
)
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.recorder import get_instance

from custom_components.spook.recorder_database.database import async_statistics_held
from custom_components.spook.recorder_database.statistics_fixing import (
    NOT_WHAT_WAS_SHOWN,
)
import pytest
from tests.ectoplasms.recorder.tools.conftest import HOURS, async_add_statistics
from tests.energy_settings_helpers import async_save_energy

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.recorder.tools.conftest import CallTool

_NAME = "spook__clear_statistics"
_GONE = "sensor.old_meter"
_METER = "sensor.meter"


def _not_recording(entity_id: str) -> Any:
    """Return the recorder's filter once this entity is excluded."""
    return lambda recorded: recorded != entity_id


@pytest.fixture
async def gone(hass: HomeAssistant) -> str:
    """Return a statistic whose sensor is gone."""
    await async_add_statistics(hass, _GONE, "kWh")
    return _GONE


@pytest.mark.usefixtures("settled")
async def test_the_preview_shows_the_problem_and_the_history(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, gone: str
) -> None:
    """Test without confirm the statistic, its problem and its rows are shown."""
    result = await call(_NAME, hass_admin_user, statistic_ids=[gone])

    assert not result.error
    data = result.data
    assert data["action"] == "nothing_cleared"
    assert data["confirm"]
    (statistic,) = data["statistics"]
    assert statistic["statistic_id"] == gone
    assert statistic["problems"] == [{"kind": "no_state"}]
    assert statistic["unit"] == "kWh"
    assert statistic["hours"] == HOURS
    assert statistic["from"] < statistic["to"]
    assert "on_energy_dashboard" not in statistic
    assert data["used_by"] == []

    # Nothing went.
    assert gone in await async_statistics_held(hass, [gone])


@pytest.mark.usefixtures("settled")
async def test_the_preview_shows_the_energy_dashboard(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, gone: str
) -> None:
    """Test a statistic the energy dashboard draws says where it is drawn."""
    manager = await async_get_manager(hass)
    await async_save_energy(
        manager,
        {"device_consumption": [{"stat_consumption": gone, "name": "Old meter"}]},
    )

    result = await call(_NAME, hass_admin_user, statistic_ids=[gone])

    assert not result.error
    assert result.data["statistics"][0]["on_energy_dashboard"] == ["device"]


@pytest.mark.usefixtures("settled")
async def test_a_confirmed_preview_clears_the_statistics(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, gone: str
) -> None:
    """Test confirming with the token of the preview clears the history."""
    result = await call(_NAME, hass_admin_user, statistic_ids=[gone], confirm=True)

    assert not result.error
    assert result.data["action"] == "cleared"
    assert "orphaned statistics" in result.data["next"]
    assert await async_statistics_held(hass, [gone]) == {}


@pytest.mark.usefixtures("settled")
async def test_a_token_of_another_preview_clears_nothing(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, gone: str
) -> None:
    """Test a confirm token that is not of this preview is refused."""
    result = await call(_NAME, hass_admin_user, statistic_ids=[gone], confirm="nope")

    assert result.error
    assert result.data["error"] == NOT_WHAT_WAS_SHOWN
    assert gone in await async_statistics_held(hass, [gone])


@pytest.mark.usefixtures("settled")
async def test_a_preview_that_changed_since_clears_nothing(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, gone: str
) -> None:
    """Test a statistic that went onto the energy dashboard since is kept."""
    preview = await call(_NAME, hass_admin_user, statistic_ids=[gone])

    manager = await async_get_manager(hass)
    await async_save_energy(
        manager,
        {"device_consumption": [{"stat_consumption": gone, "name": "Old meter"}]},
    )
    result = await call(
        _NAME, hass_admin_user, statistic_ids=[gone], confirm=preview.data["confirm"]
    )

    assert result.error
    assert result.data["error"] == NOT_WHAT_WAS_SHOWN
    assert gone in await async_statistics_held(hass, [gone])


@pytest.mark.usefixtures("settled")
async def test_a_stored_unit_that_changed_since_clears_nothing(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, gone: str
) -> None:
    """Test statistics stored in another unit since the preview are kept.

    The problem stays the same, only the unit shown changed.
    """
    preview = await call(_NAME, hass_admin_user, statistic_ids=[gone])

    done = asyncio.Event()
    async_update_statistics_metadata(
        hass,
        gone,
        new_unit_class=None,
        new_unit_of_measurement="beans",
        on_done=lambda: hass.loop.call_soon_threadsafe(done.set),
    )
    await done.wait()

    result = await call(
        _NAME, hass_admin_user, statistic_ids=[gone], confirm=preview.data["confirm"]
    )

    assert result.error
    assert result.data["error"] == NOT_WHAT_WAS_SHOWN
    assert (await async_statistics_held(hass, [gone]))[gone]["unit"] == "beans"


async def test_a_statistic_without_a_problem_is_refused(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a working sensor's statistics are not cleared, and why is said."""
    hass.states.async_set(
        "sensor.fine", "2", {"unit_of_measurement": "kWh", "state_class": "measurement"}
    )
    await async_add_statistics(hass, "sensor.fine", "kWh")

    result = await call(_NAME, hass_admin_user, statistic_ids=["sensor.fine"])

    assert result.error
    assert "finds no problem with sensor.fine" in result.data["error"]
    assert "Nothing was cleared" in result.data["error"]


@pytest.mark.usefixtures("settled")
async def test_a_statistic_home_assistant_still_knows_is_refused(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the history of a disabled entity is waiting for it, so it stays."""
    er.async_get(hass).async_get_or_create(
        "sensor",
        "test",
        "resting",
        suggested_object_id="resting",
        disabled_by=er.RegistryEntryDisabler.USER,
    )
    await async_add_statistics(hass, "sensor.resting", "kWh")

    result = await call(
        _NAME, hass_admin_user, statistic_ids=["sensor.resting"], confirm=True
    )

    assert result.error
    assert "still knows sensor.resting" in result.data["error"]
    assert "sensor.resting" in await async_statistics_held(hass, ["sensor.resting"])


async def test_a_statistic_gone_only_briefly_is_refused(
    call: CallTool, hass_admin_user: MockUser, gone: str
) -> None:
    """Test a statistic is only cleared once it looked abandoned for a while."""
    result = await call(_NAME, hass_admin_user, statistic_ids=[gone])

    assert result.error
    assert "less than a quarter of an hour" in result.data["error"]


@pytest.mark.usefixtures("settled")
async def test_someone_who_is_not_an_administrator_is_refused(
    hass: HomeAssistant, call: CallTool, hass_read_only_user: MockUser, gone: str
) -> None:
    """Test only an administrator clears statistics, or even previews it."""
    for user in (hass_read_only_user, None):
        result = await call(_NAME, user, statistic_ids=[gone], confirm=True)

        assert result.error
    assert gone in await async_statistics_held(hass, [gone])


# What Home Assistant's own check reports for the meter, by how its state is
# set: the statistics are in "seeds", with the mean an imported sensor has.
_PROBLEMS = {
    "units_changed": {"unit_of_measurement": "grains", "state_class": "measurement"},
    "state_class_removed": {"unit_of_measurement": "seeds"},
    "mean_type_changed": {
        "unit_of_measurement": "seeds",
        "state_class": "total_increasing",
    },
    "entity_no_longer_recorded": {
        "unit_of_measurement": "seeds",
        "state_class": "measurement",
    },
}


@pytest.mark.parametrize("kind", sorted(_PROBLEMS))
async def test_each_problem_the_statistics_page_clears_for_is_cleared(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, kind: str
) -> None:
    """Test statistics with any problem the Statistics page clears go.

    The problem comes from Home Assistant's own check, not made up.
    """
    await async_add_statistics(hass, _METER, "seeds")
    hass.states.async_set(_METER, "40", _PROBLEMS[kind])

    with patch.object(
        get_instance(hass),
        "entity_filter",
        _not_recording(_METER) if kind == "entity_no_longer_recorded" else None,
    ):
        preview = await call(_NAME, hass_admin_user, statistic_ids=[_METER])
        assert not preview.error, preview.data
        assert kind in {
            problem["kind"] for problem in preview.data["statistics"][0]["problems"]
        }

        result = await call(
            _NAME,
            hass_admin_user,
            statistic_ids=[_METER],
            confirm=preview.data["confirm"],
        )

    assert not result.error
    assert result.data["action"] == "cleared"
    assert await async_statistics_held(hass, [_METER]) == {}


async def test_an_entity_that_is_not_recorded_has_nothing_to_clear(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a sensor excluded from recording is refused: it has no statistics.

    Its fix is recording it again, which clearing does nothing for.
    """
    hass.states.async_set(
        _METER, "40", {"unit_of_measurement": "seeds", "state_class": "measurement"}
    )

    with patch.object(get_instance(hass), "entity_filter", _not_recording(_METER)):
        result = await call(_NAME, hass_admin_user, statistic_ids=[_METER])

    assert result.error
    assert "entity_not_recorded" in result.data["error"]
    assert "Nothing was cleared" in result.data["error"]
