"""Tests for the logbook.get_events action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from homeassistant.components.person import async_create_person
from homeassistant.core import Context
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers.entityfilter import generate_filter
from homeassistant.helpers.recorder import get_instance
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
import pytest
from sqlalchemy.exc import OperationalError
import voluptuous as vol

from custom_components.spook.runs import timeline as timeline_tools
from custom_components.spook.ectoplasms.logbook.services.get_events import (
    SpookService,
)
from tests.ectoplasms.homeassistant.tools.why_house import (
    async_lights,
    async_recorded,
)

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

_DOOR = "lock.front_door"
_HALLWAY = "light.hallway"


@pytest.fixture
def recorder_config(
    request: pytest.FixtureRequest, tmp_path: Path
) -> dict[str, Any] | None:
    """Return the recorder's configuration: the default, or the one of a house.

    The tests write to the database right away. Home Assistant waits a few
    seconds, which a test asks for with `indirect` parametrizing. In a
    file: a database in memory shows what is not written yet to every
    reader, and the wait would never show.
    """
    if getattr(request, "param", None) != "slow":
        return None
    return {"commit_interval": 5, "db_url": f"sqlite:///{tmp_path / 'house.db'}"}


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
async def logbook(recorder_mock: Any, hass: HomeAssistant) -> None:
    """Set up the recorder, the logbook and the action."""
    _ = recorder_mock
    assert await async_setup_component(hass, "homeassistant", {})

    # The frontend is not installed with the tests. The logbook only adds a
    # panel to it, which works without it.
    hass.config.components.add("frontend")
    assert await async_setup_component(hass, "logbook", {})
    assert SpookService(hass).async_register()

    hass.states.async_set(_DOOR, "locked", {"friendly_name": "Front door"})
    await hass.async_block_till_done()


async def _get(
    hass: HomeAssistant, context: Context | None = None, **data: Any
) -> dict[str, Any]:
    """Get the logbook entries, and return the response."""
    return await hass.services.async_call(  # type: ignore[return-value]
        "logbook",
        "get_events",
        {"entity_id": _DOOR, **data},
        blocking=True,
        return_response=True,
        context=context,
    )


def _states(response: dict[str, Any]) -> list[str | None]:
    """Return the state of each entry, in the order handed back."""
    return [entry["state"] for entry in response["entries"]]


async def _door_at(hass: HomeAssistant, state: str, ago: timedelta) -> None:
    """Have the front door change to a state, this long ago."""
    moment = dt_util.utcnow() - ago
    hass.states.async_set(_DOOR, state, timestamp=moment.timestamp())
    await hass.async_block_till_done()


async def test_who_unlocked_the_front_door(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an entry says when, what, and the person who did it."""
    assert await async_setup_component(hass, "person", {})
    await async_create_person(hass, "Frenck", user_id=hass_admin_user.id)

    hass.states.async_set(
        _DOOR,
        "unlocked",
        {"friendly_name": "Front door"},
        context=Context(user_id=hass_admin_user.id),
    )
    await async_recorded(hass)

    response = await _get(hass, duration={"hours": 1})

    [entry] = response["entries"]
    assert entry["entity_id"] == _DOOR
    assert entry["name"] == "Front door"
    assert entry["state"] == "unlocked"
    assert entry["context_user_id"] == hass_admin_user.id
    assert entry["user"] == "Frenck"
    assert entry["message"] is None
    assert entry["by"] is None
    when = dt_util.parse_datetime(entry["when"])
    assert when is not None
    assert dt_util.utcnow() - when < timedelta(minutes=1)


@pytest.mark.parametrize("recorder_config", ["slow"], indirect=True)
async def test_the_change_that_triggered_it_is_there(hass: HomeAssistant) -> None:
    """Test a change made right before asking is read, written or not yet.

    The recorder writes every few seconds. An automation triggered by the
    door unlocking asks right away, and that unlock is what it asks about.
    """
    hass.states.async_set(_DOOR, "unlocked")
    await hass.async_block_till_done()

    response = await _get(hass, duration={"minutes": 5})

    assert _states(response) == ["unlocked"]


async def test_every_entry_has_every_field(hass: HomeAssistant) -> None:
    """Test fields the logbook does not say are there, empty.

    A template reads `entry.user` without checking it is there first.
    """
    hass.states.async_set(_DOOR, "unlocked")
    hass.bus.async_fire(
        "logbook_entry",
        {"name": "Front door", "message": "was rung", "entity_id": _DOOR},
    )
    await async_recorded(hass)

    response = await _get(hass)

    fields = {
        "when",
        "entity_id",
        "name",
        "state",
        "message",
        "domain",
        "context_user_id",
        "user",
        "by",
    }
    assert [set(entry) for entry in response["entries"]] == [fields, fields]
    rung, unlocked = response["entries"]
    assert rung["message"] == "was rung"
    assert rung["state"] is None
    assert unlocked["user"] is None


async def test_the_action_that_caused_it(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an entry says what caused it, and the user name without a person."""
    await async_lights(hass, "Hallway")
    await hass.services.async_call(
        "light",
        "turn_on",
        {"entity_id": _HALLWAY},
        blocking=True,
        context=Context(user_id=hass_admin_user.id),
    )
    await async_recorded(hass)

    response = await _get(hass, entity_id=_HALLWAY)

    [entry] = response["entries"]
    assert entry["state"] == "on"
    assert entry["by"] == {"action": "light.turn_on"}
    assert entry["user"] == hass_admin_user.name


async def test_newest_first_and_the_limit_keeps_the_newest(
    hass: HomeAssistant,
) -> None:
    """Test the entries come newest first, like the logbook panel shows them.

    A limit leaves out the oldest, and the total says how many there were.
    """
    for state in ("unlocked", "locking", "locked", "open"):
        hass.states.async_set(_DOOR, state)
        await hass.async_block_till_done()
    await async_recorded(hass)

    everything = await _get(hass)
    limited = await _get(hass, limit=2)

    assert _states(everything) == ["open", "locked", "locking", "unlocked"]
    assert _states(limited) == ["open", "locked"]
    assert limited["total"] == 4  # noqa: PLR2004


async def test_entries_of_several_entities_together(hass: HomeAssistant) -> None:
    """Test more than one entity reads as one logbook, each entry saying whose."""
    hass.states.async_set("lock.back_door", "locked")
    await hass.async_block_till_done()
    hass.states.async_set(_DOOR, "unlocked")
    await hass.async_block_till_done()
    hass.states.async_set("lock.back_door", "unlocked")
    await async_recorded(hass)

    response = await _get(hass, entity_id=[_DOOR, "lock.back_door"])

    assert [entry["entity_id"] for entry in response["entries"]] == [
        "lock.back_door",
        _DOOR,
    ]


async def test_the_window(hass: HomeAssistant) -> None:
    """Test each way of saying the window reads the entries in it."""
    await _door_at(hass, "unlocked", timedelta(days=2))
    await _door_at(hass, "locked", timedelta(hours=5))
    await _door_at(hass, "unlocked", timedelta(minutes=30))
    await async_recorded(hass)
    now = dt_util.utcnow()

    # The last day, unless told.
    assert _states(await _get(hass)) == ["unlocked", "locked"]
    # A duration alone is the last stretch of that long.
    assert _states(await _get(hass, duration={"hours": 1})) == ["unlocked"]
    # A start alone is from there until now.
    since = (now - timedelta(hours=6)).isoformat()
    assert _states(await _get(hass, start_date_time=since)) == ["unlocked", "locked"]
    # A start and a duration is from there on.
    assert _states(
        await _get(
            hass,
            start_date_time=(now - timedelta(days=3)).isoformat(),
            duration={"days": 2},
        )
    ) == ["unlocked"]
    # An end alone is the day before it.
    assert _states(
        await _get(hass, end_date_time=(now - timedelta(hours=1)).isoformat())
    ) == ["locked"]


async def test_the_window_comes_back_with_the_entries(hass: HomeAssistant) -> None:
    """Test the response says which window it read, in local time."""
    start = dt_util.now() - timedelta(hours=3)

    response = await _get(
        hass, start_date_time=start.isoformat(), duration={"hours": 2}
    )

    assert response["start"] == start.isoformat()
    assert response["end"] == (start + timedelta(hours=2)).isoformat()


async def test_a_week_at_most(hass: HomeAssistant) -> None:
    """Test a week is read, and longer is refused rather than cut short."""
    await _get(hass, duration={"days": 7})

    with pytest.raises(ServiceValidationError) as raised:
        await _get(hass, duration={"days": 7, "seconds": 1})
    assert raised.value.translation_key == "logbook_window_too_long"
    assert raised.value.translation_placeholders == {"days": "7"}


async def test_an_end_before_the_start_is_refused(hass: HomeAssistant) -> None:
    """Test a window that ends before it starts is refused."""
    now = dt_util.utcnow()

    with pytest.raises(ServiceValidationError) as raised:
        await _get(
            hass,
            start_date_time=now.isoformat(),
            end_date_time=(now - timedelta(hours=1)).isoformat(),
        )
    assert raised.value.translation_key == "logbook_window_backwards"


@pytest.mark.parametrize("limit", [0, 1001])
async def test_the_limit_has_a_cap(hass: HomeAssistant, limit: int) -> None:
    """Test a limit of nothing, or over a thousand, does not pass."""
    with pytest.raises(vol.Invalid):
        await _get(hass, limit=limit)


async def test_the_same_as_the_logbook_websocket(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test the entries are the ones the logbook panel gets, newest first."""
    await async_lights(hass, "Hallway")
    for service in ("turn_on", "turn_off", "turn_on"):
        await hass.services.async_call(
            "light",
            service,
            {"entity_id": _HALLWAY},
            blocking=True,
            context=Context(user_id=hass_admin_user.id),
        )
    hass.states.async_set(_DOOR, "unlocked")
    hass.bus.async_fire(
        "logbook_entry",
        {"name": "Front door", "message": "was rung", "entity_id": _DOOR},
    )
    await async_recorded(hass)
    end = dt_util.utcnow() + timedelta(seconds=1)
    start = end - timedelta(hours=1)

    response = await _get(
        hass,
        entity_id=[_DOOR, _HALLWAY],
        start_date_time=start.isoformat(),
        end_date_time=end.isoformat(),
    )
    client = await hass_ws_client(hass)
    await client.send_json_auto_id(
        {
            "type": "logbook/get_events",
            "start_time": start.isoformat(),
            "end_time": end.isoformat(),
            "entity_ids": [_DOOR, _HALLWAY],
        }
    )
    panel = (await client.receive_json())["result"]

    assert len(panel) == 5  # noqa: PLR2004
    assert [
        (
            entry["when"],
            entry["entity_id"],
            entry["state"],
            entry["message"],
            entry["context_user_id"],
        )
        for entry in response["entries"]
    ] == [
        (
            dt_util.as_local(dt_util.utc_from_timestamp(entry["when"])).isoformat(),
            entry.get("entity_id"),
            entry.get("state"),
            entry.get("message"),
            entry.get("context_user_id"),
        )
        for entry in reversed(panel)
    ]


async def test_no_entities_is_refused(hass: HomeAssistant) -> None:
    """Test an empty list is refused, not read as the whole house.

    An empty list is what a blueprint passes for an input left empty, and
    the logbook reads no entities as all of them.
    """
    hass.states.async_set("light.porch", "on")
    await async_recorded(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await _get(hass, entity_id=[])
    assert raised.value.translation_key == "logbook_entities_required"


async def test_a_sensor_that_measures_all_the_time_is_refused(
    hass: HomeAssistant,
) -> None:
    """Test an entity the logbook never shows is said, not handed back empty."""
    hass.states.async_set("sensor.temperature", "21.5", {"unit_of_measurement": "°C"})

    with pytest.raises(ServiceValidationError) as raised:
        await _get(hass, entity_id=[_DOOR, "sensor.temperature"])
    assert raised.value.translation_key == "logbook_left_out_measured"
    assert raised.value.translation_placeholders == {"entity_id": "sensor.temperature"}


async def test_an_entity_the_recorder_leaves_out_is_refused(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test an entity the recorder is set to leave out is said so."""
    monkeypatch.setattr(
        get_instance(hass), "entity_filter", generate_filter([], [], [], [_DOOR])
    )

    with pytest.raises(ServiceValidationError) as raised:
        await _get(hass)
    assert raised.value.translation_key == "logbook_left_out_by_recorder"


async def test_an_entity_the_logbook_leaves_out_is_refused(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test an entity the logbook is set to leave out is said so."""
    monkeypatch.setattr(
        hass.data["logbook"], "entity_filter", generate_filter([], [], [], [_DOOR])
    )

    with pytest.raises(ServiceValidationError) as raised:
        await _get(hass)
    assert raised.value.translation_key == "logbook_left_out_by_logbook"


async def test_an_entity_that_is_gone_is_read(hass: HomeAssistant) -> None:
    """Test an entity Home Assistant no longer knows is read, not refused.

    A removed entity keeps its rows, and those are what is asked about.
    """
    hass.states.async_set("lock.old_door", "unlocked")
    await hass.async_block_till_done()
    hass.states.async_set("lock.old_door", "locked")
    await hass.async_block_till_done()
    hass.states.async_remove("lock.old_door")
    await async_recorded(hass)

    response = await _get(hass, entity_id="lock.old_door")

    assert "locked" in _states(response)


@pytest.mark.usefixtures("hass_owner_user")
async def test_a_user_who_is_not_an_admin_may_read(hass: HomeAssistant) -> None:
    """Test a user who is not an admin may read it, like the logbook panel.

    The logbook's websocket command is not for admins only. The owner is
    there first, or the user made here would be the owner.
    """
    hass.states.async_set(_DOOR, "unlocked")
    await async_recorded(hass)
    user = await hass.auth.async_create_user("Guest", group_ids=["system-users"])
    assert not user.is_admin

    response = await _get(hass, context=Context(user_id=user.id))

    assert _states(response) == ["unlocked"]


async def test_not_while_the_recorder_cannot_answer(hass: HomeAssistant) -> None:
    """Test the action says the logbook cannot be read, while it cannot."""
    with (
        patch.object(timeline_tools, "recorder_can_answer", return_value=False),
        pytest.raises(HomeAssistantError) as raised,
    ):
        await _get(hass)
    assert raised.value.translation_key == "logbook_not_ready"


async def test_a_database_error_stays_in_the_log(hass: HomeAssistant) -> None:
    """Test what the database said is not handed on: it can hold the query."""
    failure = OperationalError("SELECT * FROM states WHERE state = 'hunter2'", {}, None)
    with (
        patch.object(timeline_tools, "async_ask_in_time", side_effect=failure),
        pytest.raises(HomeAssistantError) as raised,
    ):
        await _get(hass)
    assert raised.value.translation_key == "logbook_unreadable"
    assert "hunter2" not in str(raised.value.translation_placeholders)
