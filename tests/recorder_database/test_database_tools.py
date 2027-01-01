"""Tests for the tools that ask the recorder: what fills it, what is broken."""

# pylint: disable=wrong-import-order,redefined-outer-name,too-few-public-methods
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.recorder.statistics import ValidationIssue
from homeassistant.core import Context, CoreState
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component
from homeassistant.util.hass_dict import HassKey

from custom_components.spook.recorder_database import database as house_recorder
from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN
from custom_components.spook.recorder_database.questions import RecorderDidNotAnswer
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts.

    The recorder fixtures insist on going first, and the shared fixture that
    enables custom integrations starts Home Assistant.
    """
    _ = recorder_db_url, enable_custom_integrations


@pytest.fixture(autouse=True)
async def spook_tools(recorder_mock: Any, hass: HomeAssistant) -> None:
    """Find Spook's tools, with a recorder to ask."""
    _ = recorder_mock
    assert await async_setup_component(hass, "homeassistant", {})
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


def _context(user: MockUser | None) -> LLMContext:
    """Return the context a conversation agent hands a tool."""
    return LLMContext(
        platform="test",
        context=None if user is None else Context(user_id=user.id),
        language="en",
        assistant="conversation",
        device_id=None,
    )


async def _call(
    hass: HomeAssistant, name: str, user: MockUser | None, **tool_args: Any
) -> ToolResult:
    """Call one of Spook's tools the way Home Assistant would."""
    offered = llm_tools.async_get_spook_tools(hass)
    tool = next(tool for tool in offered if tool.name == name)
    return await tool.async_call(
        hass, ToolInput(tool_name=name, tool_args=tool_args), _context(user)
    )


# What fills the database.

_CACHE: HassKey[Any] = HassKey("test_database_usage")


class _Cache:
    """Home Assistant's cache of its database report, as the tool sees it."""

    def __init__(self, report: Any, answer: asyncio.Event | None = None) -> None:
        """Hand back this report, once the answer is let go of."""
        self.report = report
        self.answer = answer
        self.asked = 0

    async def async_refresh(self, _instance: Any) -> Any:
        """Return the report, waiting for the answer when there is one."""
        self.asked += 1
        if self.answer is not None:
            await self.answer.wait()
        return self.report


async def test_database_usage_puts_the_busiest_entity_first(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the entity that changes most tops the list, with domain totals."""
    for value in range(5):
        hass.states.async_set("sensor.chatty", str(value))
    hass.states.async_set("light.quiet", "on")
    await async_wait_recording_done(hass)

    with patch.object(house_recorder, "DATA_DATABASE_USAGE", None):
        result = await _call(hass, "spook__database_usage", hass_admin_user, limit=1)

    assert not result.error
    assert result.data["entities"] == [{"entity_id": "sensor.chatty", "states": 5}]
    assert result.data["domains"][0] == {
        "domain": "sensor",
        "entities": 1,
        "states": 5,
    }
    assert result.data["database"]["engine"] == "sqlite"
    assert result.data["database"]["bytes"] > 0
    assert "counted the rows" in result.data["note"]
    assert "higher limit" in result.data["next"]


async def test_database_usage_takes_home_assistants_own_report(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a Home Assistant with its own report has its bytes shown."""

    def _report() -> dict[str, Any]:
        return {
            "total_bytes": 4096,
            "free_bytes": 0,
            "wal_bytes": 512,
            "tables": [
                {"table": "states", "bytes": 1024},
                {"table": "statistics", "bytes": 2048},
            ],
            "entities": [
                {
                    "entity_id": "sensor.small",
                    "states": 10,
                    "states_bytes": 10,
                    "attributes_bytes": 5,
                },
                {
                    "entity_id": "sensor.big",
                    "states": 2,
                    "states_bytes": 600,
                    "attributes_bytes": 400,
                },
            ],
            "statistics": [
                {
                    "statistic_id": "sensor.big",
                    "source": "recorder",
                    "statistics": 3,
                    "statistics_short_term": 7,
                    "statistics_bytes": 30,
                    "statistics_short_term_bytes": 70,
                }
            ],
        }

    cache = _Cache(_report())
    with patch.object(house_recorder, "DATA_DATABASE_USAGE", _CACHE):
        hass.data[_CACHE] = cache
        result = await _call(hass, "spook__database_usage", hass_admin_user)

    assert not result.error
    # By bytes, not by rows: two big states outweigh ten small ones.
    assert result.data["entities"] == [
        {"entity_id": "sensor.big", "states": 2, "bytes": 1000},
        {"entity_id": "sensor.small", "states": 10, "bytes": 15},
    ]
    assert result.data["statistics"] == [
        {"statistic_id": "sensor.big", "rows": 10, "bytes": 100}
    ]
    assert result.data["tables"][0] == {"table": "statistics", "bytes": 2048}
    assert result.data["database"]["wal_bytes"] == _report()["wal_bytes"]
    assert "note" not in result.data

    # Asked of Home Assistant's cache, never by walking the database again.
    assert cache.asked == 1


async def test_database_usage_gives_up_on_a_slow_report(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a report that takes too long is said to be, not waited for."""
    never = _Cache(None, answer=asyncio.Event())
    with (
        patch.object(house_recorder, "DATA_DATABASE_USAGE", _CACHE),
        patch.object(house_recorder, "RECORDER_ANSWERS_WITHIN", 0.05),
    ):
        hass.data[_CACHE] = never
        result = await _call(hass, "spook__database_usage", hass_admin_user)

    assert result.error
    assert "did not answer within" in result.data["error"]


async def test_database_usage_asks_for_no_report_once_home_assistant_stops(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the walk of the whole database does not start at shutdown."""
    cache = _Cache(None)
    hass.set_state(CoreState.stopping)
    with patch.object(house_recorder, "DATA_DATABASE_USAGE", _CACHE):
        hass.data[_CACHE] = cache
        result = await _call(hass, "spook__database_usage", hass_admin_user)
    hass.set_state(CoreState.running)

    assert result.error
    assert "stopping" in result.data["error"]
    assert not cache.asked


async def test_database_usage_says_when_it_could_not_look(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a recorder that does not answer is an answer, not an empty list."""
    with (
        patch.object(house_recorder, "DATA_DATABASE_USAGE", None),
        patch.object(
            house_recorder,
            "async_ask_in_time",
            side_effect=RecorderDidNotAnswer("The recorder did not answer"),
        ),
    ):
        result = await _call(hass, "spook__database_usage", hass_admin_user)

    assert result.error
    assert result.data["error"].startswith("Spook could not look")


# Broken long-term statistics.


async def test_statistics_problems_of_a_clean_house_say_so(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test no problems says the check ran and found none."""
    result = await _call(hass, "spook__statistics_problems", hass_admin_user)

    assert not result.error
    assert result.data["total"] == 0
    assert "no problems" in result.data["hint"]


async def test_statistics_problems_are_grouped_with_the_fix(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test each kind comes with Home Assistant's words, and waiting is told.

    A statistic without a state whose entity is only disabled is waiting for
    it, and is never to be deleted.
    """
    er.async_get(hass).async_get_or_create(
        "sensor",
        "test",
        "resting",
        suggested_object_id="resting",
        disabled_by=er.RegistryEntryDisabler.USER,
    )

    def _validation(_hass: HomeAssistant) -> dict[str, list[ValidationIssue]]:
        return {
            "sensor.power": [
                ValidationIssue(
                    "units_changed",
                    {
                        "statistic_id": "sensor.power",
                        "state_unit": "kW",
                        "metadata_unit": "kWh",
                        "state_unit_class": None,
                    },
                )
            ],
            "sensor.gone": [
                ValidationIssue("no_state", {"statistic_id": "sensor.gone"})
            ],
            "sensor.resting": [
                ValidationIssue("no_state", {"statistic_id": "sensor.resting"})
            ],
        }

    with patch.object(house_recorder, "validate_statistics", _validation):
        result = await _call(hass, "spook__statistics_problems", hass_admin_user)

    assert not result.error
    assert result.data["total"] == len(_validation(hass))

    units = result.data["kinds"]["units_changed"]
    assert units["items"] == [
        {"statistic_id": "sensor.power", "state_unit": "kW", "metadata_unit": "kWh"}
    ]
    assert units["fix"].startswith("If the historic statistic values")
    assert units["where"] == "/config/tools/statistics"

    # The page is for a person. An agent is told which tool does the same.
    assert "spook__change_statistics_unit" in units["next"]

    no_state = result.data["kinds"]["no_state"]
    assert no_state["items"] == [
        {"statistic_id": "sensor.gone"},
        {"statistic_id": "sensor.resting", "known_to_home_assistant": True},
    ]
    assert "spook__clear_statistics" in no_state["next"]
    assert "not known_to_home_assistant" in no_state["next"]

    with patch.object(house_recorder, "validate_statistics", _validation):
        result = await _call(
            hass,
            "spook__statistics_problems",
            hass_admin_user,
            kind="no_state",
            limit=1,
        )

    assert set(result.data["kinds"]) == {"no_state"}
    assert "1 more" in result.data["kinds"]["no_state"]["next"]
    assert "spook__clear_statistics" in result.data["kinds"]["no_state"]["next"]
