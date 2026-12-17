"""Tests for spook__timeline and spook__automation_runs: what happened."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from datetime import timedelta
import math
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry

from pytest_homeassistant.components.recorder.common import (
    async_recorder_block_till_done,
    async_trigger_db_commit,
)

from homeassistant.components.person import async_create_person
from homeassistant.components.trace.const import DATA_TRACE
from homeassistant.components.trace.models import RestoredTrace
from homeassistant.components.trace.util import _async_store_restored_trace
from homeassistant.core import Context
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.helpers.entityfilter import generate_filter
from homeassistant.helpers.llm import ToolInput
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from sqlalchemy.exc import OperationalError

from custom_components.spook.runs import automation_run_tools
from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.runs import timeline as timeline_tools
from custom_components.spook.runs import trace_errors
from custom_components.spook.runs.history import async_setup_run_history
import pytest
from tests.ectoplasms.homeassistant.tools.conftest import llm_context
from tests.ectoplasms.homeassistant.tools.why_house import (
    async_automations,
    async_lights,
    async_recorded,
)

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

_TIMELINE = "spook__timeline"
_RUNS = "spook__automation_runs"

_MOTION = "binary_sensor.hallway_motion"
_HALLWAY = "light.hallway"
_AUTOMATION = "automation.hallway_motion"

_MOTION_AUTOMATION = {
    "id": "hallway_motion",
    "alias": "Hallway motion",
    "triggers": [{"trigger": "state", "entity_id": _MOTION, "to": "on"}],
    "actions": [{"action": "light.turn_on", "target": {"entity_id": _HALLWAY}}],
}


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
    """Find Spook's tools, with a recorder and a logbook to ask."""
    _ = recorder_mock
    assert await async_setup_component(hass, "homeassistant", {})

    # The frontend is not installed with the tests. The logbook only adds a
    # panel to it, which works without it.
    hass.config.components.add("frontend")
    assert await async_setup_component(hass, "logbook", {})
    hass.config.components.add("spook")
    await llm_tools.async_setup_spook_tools(hass)


@pytest.fixture
def recorder_config(
    request: pytest.FixtureRequest, tmp_path: Path
) -> dict[str, Any] | None:
    """Return how the recorder is set up: like in a house, or the default.

    A house writes every few seconds, to a file. A database in memory shows
    what is not written yet to every reader.
    """
    if getattr(request, "param", None) != "slow":
        return None
    return {"commit_interval": 5, "db_url": f"sqlite:///{tmp_path / 'house.db'}"}


@pytest.fixture
async def hallway(hass: HomeAssistant) -> None:
    """Set up the hallway light, and a motion sensor that is off."""
    await async_lights(hass, "Hallway")
    hass.states.async_set(_MOTION, "off", {"friendly_name": "Hallway motion"})
    await hass.async_block_till_done()


async def _call(
    hass: HomeAssistant, name: str, user: MockUser | None, **tool_args: Any
) -> ToolResult:
    """Call one of Spook's tools the way Home Assistant would."""
    tool = next(
        tool for tool in llm_tools.async_get_spook_tools(hass) if tool.name == name
    )
    return await tool.async_call(
        hass, ToolInput(tool_name=name, tool_args=tool_args), llm_context(user)
    )


# Timeline.


@pytest.mark.usefixtures("hallway")
async def test_a_light_turned_on_by_a_person(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an entry says which person turned the light on."""
    assert await async_setup_component(hass, "person", {})
    await async_create_person(hass, "Frenck", user_id=hass_admin_user.id)

    await hass.services.async_call(
        "light",
        "turn_on",
        {"entity_id": _HALLWAY},
        blocking=True,
        context=Context(user_id=hass_admin_user.id),
    )
    await async_recorded(hass)

    result = await _call(hass, _TIMELINE, hass_admin_user, entity_id=_HALLWAY)

    assert not result.error
    assert result.data["entity_id"] == _HALLWAY
    assert result.data["name"] == "Hallway"
    turned_on = result.data["entries"][-1]
    assert turned_on["state"] == "on"
    # The entity asked about is not repeated on every entry.
    assert "entity_id" not in turned_on
    assert turned_on["by"]["person"] == "Frenck"
    assert turned_on["by"]["action"] == "light.turn_on"
    assert "next" not in result.data


@pytest.mark.parametrize("recorder_config", ["slow"], indirect=True)
async def test_a_change_not_written_yet_is_there(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a change made right before asking is read, written or not yet."""
    hass.states.async_set(_MOTION, "off")
    await hass.async_block_till_done()
    hass.states.async_set(_MOTION, "on")
    await hass.async_block_till_done()

    result = await _call(hass, _TIMELINE, hass_admin_user, entity_id=_MOTION)

    assert not result.error
    assert [entry["state"] for entry in result.data["entries"]] == ["on"]


@pytest.mark.usefixtures("hallway")
async def test_a_light_turned_on_by_an_automation(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an entry names the automation that caused it, and its trigger."""
    await async_automations(hass, _MOTION_AUTOMATION)
    hass.states.async_set(_MOTION, "on")
    await async_recorded(hass)

    result = await _call(hass, _TIMELINE, hass_admin_user, entity_id=_HALLWAY)

    assert not result.error
    turned_on = result.data["entries"][-1]
    assert turned_on["state"] == "on"
    assert turned_on["by"]["automation"] == _AUTOMATION
    assert turned_on["by"]["name"] == "Hallway motion"
    assert _MOTION in turned_on["by"]["trigger"]


@pytest.mark.usefixtures("hallway")
async def test_the_whole_house(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test the house shows every entity, the automation run among them."""
    await async_automations(hass, _MOTION_AUTOMATION)
    hass.states.async_set(_MOTION, "on")
    await async_recorded(hass)

    result = await _call(hass, _TIMELINE, hass_admin_user)

    assert not result.error
    assert result.data["house"] is True
    entries = result.data["entries"]
    assert {"entity_id": _MOTION, "state": "on"}.items() <= next(
        entry
        for entry in entries
        if entry.get("entity_id") == _MOTION and entry.get("state") == "on"
    ).items()
    run = next(entry for entry in entries if entry.get("entity_id") == _AUTOMATION)
    assert run["message"].startswith("triggered by")
    assert result.data["total"] == len(entries)


@pytest.mark.usefixtures("hallway")
async def test_an_area_by_its_name(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an area found by name shows its entities, and no others."""
    area = ar.async_get(hass).async_create("Hallway")
    er.async_get(hass).async_update_entity(_HALLWAY, area_id=area.id)

    await hass.services.async_call(
        "light", "turn_on", {"entity_id": _HALLWAY}, blocking=True
    )
    hass.states.async_set(_MOTION, "on")
    await async_recorded(hass)

    result = await _call(hass, _TIMELINE, hass_admin_user, area="hallway")

    assert not result.error
    assert result.data["area_id"] == area.id
    entity_ids = {entry.get("entity_id") for entry in result.data["entries"]}
    assert entity_ids == {_HALLWAY}


async def test_an_area_through_the_parent_device(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an entity of a child device is in the area of the parent.

    Neither the entity nor the child device has an area of its own. The
    entry also tells its moment to the microsecond, the one spook__why takes.
    """
    kitchen = ar.async_get(hass).async_create("Kitchen")
    entry = MockConfigEntry(domain="hue")
    entry.add_to_hass(hass)
    device_registry = dr.async_get(hass)
    bridge = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("hue", "bridge")}
    )
    device_registry.async_update_device(bridge.id, area_id=kitchen.id)
    child = device_registry.async_get_or_create_child(
        config_entry_id=entry.entry_id,
        identifiers={("hue", "switch")},
        parent_device_id=bridge.id,
    )
    er.async_get(hass).async_get_or_create(
        "switch",
        "hue",
        "switch",
        suggested_object_id="kitchen_switch",
        config_entry=entry,
        device_id=child.id,
    )
    hass.states.async_set("switch.kitchen_switch", "off")
    await hass.async_block_till_done()
    hass.states.async_set("switch.kitchen_switch", "on")
    await async_recorded(hass)

    result = await _call(hass, _TIMELINE, hass_admin_user, area="kitchen")

    assert not result.error
    [found] = [
        row
        for row in result.data["entries"]
        if row.get("entity_id") == "switch.kitchen_switch"
    ]
    changed = hass.states.get("switch.kitchen_switch").last_changed
    when = dt_util.parse_datetime(found["when"])
    assert abs(when - changed) < timedelta(milliseconds=1)


@pytest.mark.usefixtures("hallway")
async def test_a_logbook_message_leaves_out_a_password(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a message written to the logbook loses a password in it."""
    await hass.services.async_call(
        "logbook",
        "log",
        {
            "name": "Hallway",
            "message": "called http://admin:hunter2@camera.local/snap",
            "entity_id": _HALLWAY,
        },
        blocking=True,
    )
    await async_recorded(hass)

    result = await _call(hass, _TIMELINE, hass_admin_user, entity_id=_HALLWAY)

    [found] = [row for row in result.data["entries"] if "message" in row]
    assert "hunter2" not in found["message"]
    assert "camera.local" in found["message"]


async def test_an_unknown_area(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test an area that is not there is refused, with where to look."""
    result = await _call(hass, _TIMELINE, hass_admin_user, area="attic")

    assert result.error
    assert "spook__manifest" in result.data["error"]


async def test_entity_and_area_together_are_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test asking for both an entity and an area is refused."""
    result = await _call(
        hass, _TIMELINE, hass_admin_user, entity_id=_HALLWAY, area="hallway"
    )

    assert result.error
    assert "not both" in result.data["error"]


async def test_a_sensor_that_measures_all_the_time(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a sensor the logbook leaves out says so, not an empty list."""
    hass.states.async_set("sensor.temperature", "21.5", {"unit_of_measurement": "°C"})

    result = await _call(
        hass, _TIMELINE, hass_admin_user, entity_id="sensor.temperature"
    )

    assert result.error
    assert "measures continuously" in result.data["error"]


@pytest.mark.usefixtures("hallway")
async def test_the_limit_shows_the_most_recent(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a cut-off list keeps the latest entries, and says how to go back."""
    for state in ("on", "off", "on", "off"):
        hass.states.async_set(_MOTION, state)
        await hass.async_block_till_done()
    await async_recorded(hass)

    result = await _call(hass, _TIMELINE, hass_admin_user, entity_id=_MOTION, limit=2)

    assert not result.error
    # The state it started with is not a change, so not in the logbook.
    assert result.data["total"] == 4  # noqa: PLR2004
    assert [entry["state"] for entry in result.data["entries"]] == ["on", "off"]
    assert "2 earlier entries" in result.data["next"]
    assert "end_time" in result.data["next"]


@pytest.mark.usefixtures("hallway")
async def test_a_quiet_window_says_it_looked(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a window without entries says the logbook had nothing in it."""
    await async_recorded(hass)
    end = dt_util.utcnow() - timedelta(hours=1)

    result = await _call(
        hass,
        _TIMELINE,
        hass_admin_user,
        entity_id=_HALLWAY,
        start_time=(end - timedelta(hours=1)).isoformat(),
        end_time=end.isoformat(),
    )

    assert not result.error
    assert result.data["entries"] == []
    assert "no entries in this window" in result.data["hint"]
    assert "not proof nothing changed" in result.data["hint"]


async def test_a_window_the_recorder_no_longer_keeps(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a window older than the recorder keeps is refused."""
    long_ago = dt_util.utcnow() - timedelta(days=100)

    result = await _call(
        hass,
        _TIMELINE,
        hass_admin_user,
        start_time=long_ago.isoformat(),
        end_time=(long_ago + timedelta(hours=1)).isoformat(),
    )

    assert result.error
    assert "The recorder keeps" in result.data["error"]


async def test_a_window_reaching_too_far_back_is_moved(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a window that starts before what is kept starts at what is kept."""
    long_ago = dt_util.utcnow() - timedelta(days=100)

    result = await _call(
        hass, _TIMELINE, hass_admin_user, start_time=long_ago.isoformat()
    )

    assert not result.error
    assert "so the window starts at" in result.data["notes"][0]


async def test_the_timeline_is_not_told_without_a_user(
    hass: HomeAssistant,
) -> None:
    """Test who came and went is only told to a signed-in administrator."""
    result = await _call(hass, _TIMELINE, None)

    assert result.error
    assert "signed-in administrator" in result.data["error"]


def test_no_timeline_without_the_logbook(hass: HomeAssistant) -> None:
    """Test the timeline is only on offer while the logbook is loaded."""
    hass.config.components.remove("logbook")

    names = {tool.name for tool in llm_tools.async_get_spook_tools(hass)}

    assert _TIMELINE not in names


async def _pages(
    hass: HomeAssistant, user: MockUser, limit: int, **tool_args: Any
) -> list[list[str]]:
    """Return the states on every page, following the next line to the end."""
    pages = []
    while True:
        result = await _call(hass, _TIMELINE, user, limit=limit, **tool_args)
        assert not result.error
        pages.append([entry["state"] for entry in result.data["entries"]])
        if "next" not in result.data:
            return pages
        start_time = result.data["next_page"]["start_time"]
        end_time = result.data["next_page"]["end_time"]
        assert f"start_time '{start_time}'" in result.data["next"]
        assert f"end_time '{end_time}'" in result.data["next"]
        tool_args["start_time"] = start_time
        tool_args["end_time"] = end_time


async def test_pages_join_without_overlap_or_gap(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test following next reads every entry once, in order."""
    states = ["one", "two", "three", "four", "five", "six", "seven"]
    for state in states:
        hass.states.async_set("sensor.word", state)
        await hass.async_block_till_done()
    await async_recorded(hass)

    pages = await _pages(hass, hass_admin_user, limit=2, entity_id="sensor.word")

    # Newest page first, oldest first on each page. The first state is not
    # a change, so not in the logbook.
    read = [state for page in reversed(pages) for state in page]
    assert read == states[1:]


async def test_next_keeps_the_start_of_the_window(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test next carries the start, so later pages stay in the window asked."""
    for state in ("one", "two", "three"):
        hass.states.async_set("sensor.word", state)
        await hass.async_block_till_done()
    await async_recorded(hass)

    result = await _call(
        hass, _TIMELINE, hass_admin_user, entity_id="sensor.word", limit=1
    )

    start_time = result.data["next_page"]["start_time"]
    assert f"start_time '{start_time}'" in result.data["next"]
    start = dt_util.parse_datetime(start_time)
    assert start is not None
    assert start.replace(microsecond=0) == dt_util.parse_datetime(
        result.data["window"]["start"]
    )


async def test_a_moment_with_more_entries_than_the_limit(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test entries of one moment are shown together, over the limit if need be."""
    area = ar.async_get(hass).async_create("Study")
    registry = er.async_get(hass)
    for name in ("word", "one", "two", "three"):
        registry.async_get_or_create("sensor", "test", name, suggested_object_id=name)
        registry.async_update_entity(f"sensor.{name}", area_id=area.id)

    for name in ("word", "one", "two", "three"):
        hass.states.async_set(f"sensor.{name}", "before")
    hass.states.async_set("sensor.word", "earlier")
    await hass.async_block_till_done()

    # Three changes written at one and the same moment, after the earlier one.
    moment = dt_util.utcnow().timestamp()
    for state in ("one", "two", "three"):
        hass.states.async_set(f"sensor.{state}", state, timestamp=moment)
    await hass.async_block_till_done()
    await async_recorded(hass)

    pages = await _pages(hass, hass_admin_user, limit=2, area="Study")

    assert sorted(pages[0]) == ["one", "three", "two"]
    read = [state for page in pages for state in page]
    assert sorted(read) == sorted(["earlier", "one", "two", "three"])

    result = await _call(hass, _TIMELINE, hass_admin_user, area="Study", limit=2)
    assert "none is lost" in result.data["over_limit"]


async def test_the_house_is_read_a_day_at_a_time(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a long window of the house is cut to its last day, and says so."""
    three_days_ago = dt_util.utcnow() - timedelta(days=3)

    result = await _call(
        hass, _TIMELINE, hass_admin_user, start_time=three_days_ago.isoformat()
    )

    assert not result.error
    start = dt_util.parse_datetime(result.data["window"]["start"])
    end = dt_util.parse_datetime(result.data["window"]["end"])
    assert start is not None
    assert end is not None
    assert end - start <= timedelta(days=1, seconds=1)
    [note] = result.data["notes"]
    assert "one day at a time" in note
    assert "end_time" in note


@pytest.mark.usefixtures("hallway")
async def test_an_entity_is_read_over_the_whole_window(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the window of one entity is not cut to a day."""
    three_days_ago = dt_util.utcnow() - timedelta(days=3)

    result = await _call(
        hass,
        _TIMELINE,
        hass_admin_user,
        entity_id=_HALLWAY,
        start_time=three_days_ago.isoformat(),
    )

    assert not result.error
    assert "notes" not in result.data


async def test_an_entity_home_assistant_does_not_know(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a mistyped entity ID is not answered with a quiet day."""
    result = await _call(hass, _TIMELINE, hass_admin_user, entity_id="light.halway")

    assert not result.error
    assert result.data["entries"] == []
    assert "hint" not in result.data
    [note] = result.data["notes"]
    assert "does not know light.halway" in note


async def test_an_area_leaves_out_what_the_logbook_leaves_out(
    hass: HomeAssistant, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test an area does not show an entity the logbook is set to leave out."""
    monkeypatch.setattr(
        hass.data["logbook"], "entity_filter", generate_filter([], [], [], [_MOTION])
    )
    area = ar.async_get(hass).async_create("Bedroom")
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("test", "bedroom")}
    )
    dr.async_get(hass).async_update_device(device.id, area_id=area.id)
    registry = er.async_get(hass)
    registry.async_get_or_create(
        "binary_sensor",
        "test",
        "motion",
        suggested_object_id="hallway_motion",
        device_id=device.id,
    )
    registry.async_get_or_create("switch", "test", "fan", suggested_object_id="fan")
    registry.async_update_entity("switch.fan", area_id=area.id)

    hass.states.async_set(_MOTION, "off")
    hass.states.async_set("switch.fan", "off")
    await hass.async_block_till_done()
    hass.states.async_set(_MOTION, "on")
    hass.states.async_set("switch.fan", "on")
    # Found by its device, about the entity that is left out.
    hass.bus.async_fire(
        "logbook_entry",
        {
            "name": "Motion",
            "message": "saw someone",
            "entity_id": _MOTION,
            "device_id": device.id,
        },
    )
    await async_recorded(hass)

    result = await _call(hass, _TIMELINE, hass_admin_user, area="Bedroom")

    assert not result.error
    entity_ids = {entry.get("entity_id") for entry in result.data["entries"]}
    assert entity_ids == {"switch.fan"}


async def test_an_area_of_only_what_the_logbook_leaves_out(
    hass: HomeAssistant, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test an area with nothing the logbook keeps is refused, not read."""
    monkeypatch.setattr(
        hass.data["logbook"], "entity_filter", generate_filter([], [], [], [_MOTION])
    )
    area = ar.async_get(hass).async_create("Landing")
    registry = er.async_get(hass)
    registry.async_get_or_create(
        "binary_sensor", "test", "motion", suggested_object_id="hallway_motion"
    )
    registry.async_update_entity(_MOTION, area_id=area.id)

    result = await _call(hass, _TIMELINE, hass_admin_user, area="Landing")

    assert result.error
    assert "left out of the logbook" in result.data["error"]


async def test_an_end_with_no_day_before_it(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an end in the first day there is gives an error, not a crash."""
    result = await _call(
        hass, _TIMELINE, hass_admin_user, end_time="0001-01-01T00:00:00+00:00"
    )

    assert result.error
    assert "too far back" in result.data["error"]


async def test_an_entry_on_the_edge_of_two_windows_is_in_one(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an entry right on the moment two windows meet is in the later one."""
    hass.states.async_set("sensor.word", "before")
    await hass.async_block_till_done()
    edge = dt_util.utcnow() - timedelta(minutes=1)
    hass.states.async_set("sensor.word", "edge", timestamp=edge.timestamp())
    await async_recorded(hass)

    later = await _call(
        hass,
        _TIMELINE,
        hass_admin_user,
        entity_id="sensor.word",
        start_time=edge.isoformat(),
    )
    earlier = await _call(
        hass,
        _TIMELINE,
        hass_admin_user,
        entity_id="sensor.word",
        start_time=(edge - timedelta(hours=1)).isoformat(),
        end_time=edge.isoformat(),
    )

    assert [entry["state"] for entry in later.data["entries"]] == ["edge"]
    assert "edge" not in [entry["state"] for entry in earlier.data["entries"]]


def test_entries_in_one_microsecond_are_one_moment() -> None:
    """Test two entries the next page cannot tell apart are not split."""
    moment = dt_util.utcnow().replace(microsecond=500).timestamp()
    entries = [{"when": moment}, {"when": math.nextafter(moment, math.inf)}]
    assert entries[0]["when"] != entries[1]["when"]

    # pylint: disable-next=protected-access
    assert timeline_tools._cut(entries, 1) == 0  # noqa: SLF001


async def test_a_database_error_stays_in_the_log(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test what the database said is not handed over, it can hold the query."""
    failure = OperationalError("SELECT * FROM states WHERE state = 'hunter2'", {}, None)
    with patch.object(timeline_tools, "async_ask_in_time", side_effect=failure):
        result = await _call(hass, _TIMELINE, hass_admin_user, entity_id=_HALLWAY)

    assert result.error
    assert "the database gave an error" in result.data["error"]
    assert "hunter2" not in result.data["error"]


def test_the_limit_says_a_moment_can_go_over_it(hass: HomeAssistant) -> None:
    """Test the limit is described as one a moment can go over."""
    tool = next(
        tool for tool in llm_tools.async_get_spook_tools(hass) if tool.name == _TIMELINE
    )

    [description] = [
        key.description for key in tool.parameters.schema if str(key) == "limit"
    ]
    assert "over_limit" in description


# Automation runs.


@pytest.mark.usefixtures("hallway")
async def test_runs_that_finished(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a finished run says its trigger, how long it took, and its trace."""
    async_setup_run_history(hass)
    await async_automations(hass, _MOTION_AUTOMATION)
    hass.states.async_set(_MOTION, "on")
    await hass.async_block_till_done()

    result = await _call(hass, _RUNS, hass_admin_user, entity_id=_AUTOMATION)

    assert not result.error
    assert result.data["name"] == "Hallway motion"
    assert result.data["keeps_traces"] == 5  # noqa: PLR2004
    assert result.data["kept"] == 1
    assert result.data["runs_since_spook_started_at_least"] == 1
    assert "lower bound" in result.data["note"]
    [run] = result.data["runs"]
    assert run["ended"] == "finished"
    assert _MOTION in run["trigger"]
    assert run["seconds"] >= 0
    assert run["trace_id"].startswith("automation:")


@pytest.mark.usefixtures("hallway")
async def test_runs_that_went_wrong(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a failed condition, a stop with its reason, and an error."""
    await async_automations(
        hass,
        {
            "id": "picky",
            "alias": "Picky",
            "triggers": [{"trigger": "event", "event_type": "picky"}],
            "conditions": [{"condition": "template", "value_template": "{{ false }}"}],
            "actions": [],
        },
        {
            "id": "stopper",
            "alias": "Stopper",
            "triggers": [{"trigger": "event", "event_type": "stopper"}],
            "actions": [{"stop": "Nobody home"}],
        },
        {
            "id": "broken",
            "alias": "Broken",
            "triggers": [{"trigger": "event", "event_type": "broken"}],
            "actions": [
                {
                    "action": "light.turn_on",
                    "target": {"entity_id": _HALLWAY},
                    "data": {"brightness": "bright"},
                }
            ],
        },
    )
    for event_type in ("picky", "stopper", "broken"):
        hass.bus.async_fire(event_type)
    await hass.async_block_till_done()

    picky = await _call(hass, _RUNS, hass_admin_user, entity_id="automation.picky")
    assert picky.data["runs"][0]["ended"] == "conditions_failed"

    stopper = await _call(hass, _RUNS, hass_admin_user, entity_id="automation.stopper")
    [stopped] = stopper.data["runs"]
    assert stopped["ended"] == "stopped"
    assert stopped["reason"] == "Nobody home"

    broken = await _call(hass, _RUNS, hass_admin_user, entity_id="automation.broken")
    [failed] = broken.data["runs"]
    assert failed["ended"] == "error"
    assert failed["error"]
    assert failed["at_step"].startswith("action/0")


@pytest.mark.usefixtures("hallway")
async def test_a_stop_loses_a_secret_in_its_reason(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a stop reason with a login in a URL loses the password."""
    await async_automations(
        hass,
        {
            "id": "stopper",
            "alias": "Stopper",
            "triggers": [{"trigger": "event", "event_type": "stopper"}],
            "actions": [
                {
                    "stop": "Cannot reach http://admin:hunter2@192.168.1.2/api",
                    "error": True,
                }
            ],
        },
    )
    hass.bus.async_fire("stopper")
    await hass.async_block_till_done()

    result = await _call(hass, _RUNS, hass_admin_user, entity_id="automation.stopper")

    [stopped] = result.data["runs"]
    assert stopped["ended"] == "stopped"
    assert stopped["as_error"] is True
    assert "hunter2" not in stopped["reason"]
    assert stopped["reason"].startswith("Cannot reach http://")


async def test_the_step_that_ended_the_run(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the failed step is the one that ended the run, not an earlier one."""

    async def _fail(call: Any) -> None:
        raise HomeAssistantError(call.data["what"])

    hass.services.async_register("test", "fail", _fail)
    await async_automations(
        hass,
        {
            "id": "twice",
            "alias": "Twice",
            "triggers": [{"trigger": "event", "event_type": "twice"}],
            "actions": [
                {
                    "action": "test.fail",
                    "data": {"what": "first"},
                    "continue_on_error": True,
                },
                {"action": "test.fail", "data": {"what": "second"}},
            ],
        },
    )
    hass.bus.async_fire("twice")
    await hass.async_block_till_done()

    result = await _call(hass, _RUNS, hass_admin_user, entity_id="automation.twice")

    [failed] = result.data["runs"]
    assert failed["error"] == "second"
    assert failed["at_step"] == "action/1"


async def test_an_error_goes_before_a_stop_in_parallel(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a branch that failed ended the run, though another one stopped."""

    async def _fail(_call: Any) -> None:
        message = "The bulb flickered"
        raise HomeAssistantError(message)

    hass.services.async_register("test", "fail", _fail)
    await async_automations(
        hass,
        {
            "id": "both",
            "alias": "Both",
            "triggers": [{"trigger": "event", "event_type": "both"}],
            "actions": [{"parallel": [{"action": "test.fail"}, {"stop": "Done here"}]}],
        },
    )
    hass.bus.async_fire("both")
    await hass.async_block_till_done()

    result = await _call(hass, _RUNS, hass_admin_user, entity_id="automation.both")

    [failed] = result.data["runs"]
    assert failed["ended"] == "error"
    assert failed["error"] == "The bulb flickered"
    assert "reason" not in failed


async def test_a_trigger_described_with_a_password(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a trigger description loses a password in it."""
    await async_automations(hass, _MOTION_AUTOMATION)
    await hass.services.async_call(
        "automation",
        "trigger",
        {"entity_id": _AUTOMATION, "skip_condition": True},
        blocking=True,
    )
    await hass.async_block_till_done()
    # Home Assistant 2027.1 keeps the runs in a bucket per way they ended,
    # where 2026.12 has one bucket of runs. Both still hand out all of them.
    [trace] = hass.data[DATA_TRACE]["automation.hallway_motion"].all_traces()
    trace.set_trigger_description("called http://admin:hunter2@camera.local/snap")

    result = await _call(hass, _RUNS, hass_admin_user, entity_id=_AUTOMATION)

    [run] = result.data["runs"]
    assert "hunter2" not in run["trigger"]
    assert "camera.local" in run["trigger"]


async def test_more_runs_than_can_be_asked_for(
    hass: HomeAssistant, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test at the most that can be asked for, a higher limit is not suggested."""
    monkeypatch.setattr(automation_run_tools, "MAX_LIMIT", 2)
    await async_automations(hass, _MOTION_AUTOMATION)
    for state in ("on", "off", "on", "off", "on"):
        hass.states.async_set(_MOTION, state)
        await hass.async_block_till_done()

    result = await _call(hass, _RUNS, hass_admin_user, entity_id=_AUTOMATION, limit=2)

    assert "higher limit" not in result.data["next"]
    assert "most that can be asked for at once (2)" in result.data["next"]


@pytest.mark.usefixtures("hallway")
async def test_runs_newest_first_with_a_limit(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the newest run comes first, and the rest is said to be kept."""
    await async_automations(hass, _MOTION_AUTOMATION)
    for state in ("on", "off", "on", "off", "on"):
        hass.states.async_set(_MOTION, state)
        await hass.async_block_till_done()

    result = await _call(hass, _RUNS, hass_admin_user, entity_id=_AUTOMATION, limit=2)

    assert result.data["kept"] == 3  # noqa: PLR2004
    first, second = result.data["runs"]
    assert first["started"] >= second["started"]
    assert "1 older runs" in result.data["next"]


@pytest.mark.usefixtures("hallway")
async def test_restored_and_live_runs_in_order(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a run from before a restart sorts by its moment, not its text.

    A restored trace holds its start as JSON text, a live one as a datetime.
    The restored run started a second before the live one, on the same day.
    It says nothing of how it ended, which still reads as a word.
    """
    await async_automations(hass, _MOTION_AUTOMATION)
    hass.states.async_set(_MOTION, "on")
    await hass.async_block_till_done()

    [live] = hass.data[DATA_TRACE]["automation.hallway_motion"].all_traces()
    live_start = live.as_short_dict()["timestamp"]["start"]
    restored_start = (live_start - timedelta(seconds=1)).isoformat()
    short = {
        "last_step": None,
        "run_id": "restored",
        "state": "stopped",
        "timestamp": {"start": restored_start, "finish": restored_start},
        "domain": "automation",
        "item_id": "hallway_motion",
        "trigger": "before the restart",
    }
    restored = RestoredTrace(
        {
            "short_dict": short,
            "extended_dict": {
                **short,
                "trace": {},
                "config": {},
                "blueprint_inputs": None,
                "context": {"id": "restored", "parent_id": None, "user_id": None},
            },
        }
    )
    _async_store_restored_trace(hass, restored)

    result = await _call(hass, _RUNS, hass_admin_user, entity_id=_AUTOMATION, limit=1)

    [newest] = result.data["runs"]
    assert newest["trace_id"] == f"automation:{live.run_id}"
    assert result.data["kept"] == 2  # noqa: PLR2004

    result = await _call(hass, _RUNS, hass_admin_user, entity_id=_AUTOMATION)

    assert result.data["runs"][1]["ended"] == "unknown"


@pytest.mark.usefixtures("hallway")
async def test_an_error_leaves_out_what_a_template_read(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an error keeps what went wrong, not the value or the template."""
    await async_automations(
        hass,
        {
            "id": "leaky",
            "alias": "Leaky",
            "triggers": [{"trigger": "event", "event_type": "leaky"}],
            "actions": [
                {
                    "action": "light.turn_on",
                    "target": {"entity_id": _HALLWAY},
                    "data": {"brightness": "{{ 'secret-token' | float }}"},
                }
            ],
        },
    )
    hass.bus.async_fire("leaky")
    await hass.async_block_till_done()

    result = await _call(hass, _RUNS, hass_admin_user, entity_id="automation.leaky")

    [run] = result.data["runs"]
    assert run["ended"] == "error"
    assert "secret-token" not in run["error"]
    assert "float" in run["error"]


def test_an_error_loses_a_secret_in_a_url() -> None:
    """Test a login in a URL in an error goes, the way diagnostics lose it."""
    message = trace_errors.safe_error_message(
        "Cannot connect to http://admin:hunter2@192.168.1.2/api"
    )

    assert "hunter2" not in message
    assert "Cannot connect to" in message


async def test_an_automation_that_never_ran(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test no runs is said as no runs kept, with what its state says."""
    await async_automations(hass, _MOTION_AUTOMATION)

    result = await _call(hass, _RUNS, hass_admin_user, entity_id=_AUTOMATION)

    assert not result.error
    assert result.data["runs"] == []
    assert "never ran" in result.data["hint"]


async def test_an_automation_without_an_id(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an automation without an id says no traces are kept of it."""
    await async_automations(
        hass,
        {
            "alias": "No id",
            "triggers": [{"trigger": "event", "event_type": "nothing"}],
            "actions": [],
        },
    )

    result = await _call(hass, _RUNS, hass_admin_user, entity_id="automation.no_id")

    assert result.error
    assert "no id" in result.data["error"]


async def test_not_an_automation(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test something that is not an automation is refused."""
    await async_automations(hass)

    result = await _call(hass, _RUNS, hass_admin_user, entity_id=_HALLWAY)

    assert result.error
    assert "No automation" in result.data["error"]


async def test_runs_that_keep_no_traces(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an automation set to keep no traces says so."""
    await async_automations(hass, {**_MOTION_AUTOMATION, "trace": {"stored_traces": 0}})

    result = await _call(hass, _RUNS, hass_admin_user, entity_id=_AUTOMATION)

    assert result.error
    assert "keep no traces" in result.data["error"]


async def test_a_run_still_going(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a run that is still going says so."""
    await async_automations(
        hass,
        {
            "id": "slow",
            "alias": "Slow",
            "triggers": [{"trigger": "event", "event_type": "slow"}],
            "actions": [{"delay": {"minutes": 10}}],
        },
    )
    hass.bus.async_fire("slow")
    await asyncio.sleep(0)
    await asyncio.sleep(0)

    result = await _call(hass, _RUNS, hass_admin_user, entity_id="automation.slow")

    assert result.data["runs"][0]["ended"] == "still_running"
    assert "seconds" not in result.data["runs"][0]

    await hass.services.async_call(
        "automation", "turn_off", {"entity_id": "all"}, blocking=True
    )
    async_trigger_db_commit(hass)
    await async_recorder_block_till_done(hass)
