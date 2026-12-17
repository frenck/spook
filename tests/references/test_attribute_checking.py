"""Tests for telling an attribute an entity has from one it never had."""

# pylint: disable=protected-access
from __future__ import annotations

from datetime import timedelta
from functools import partial
from typing import TYPE_CHECKING

import pytest
from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)
from sqlalchemy.exc import OperationalError

from homeassistant.components.recorder.purge import purge_old_data
from homeassistant.const import (
    ATTR_ENTITY_ID,
    EVENT_STATE_CHANGED,
    STATE_OFF,
    STATE_ON,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
)
from homeassistant.core import State, callback
from homeassistant.helpers.recorder import get_instance
from homeassistant.util import dt as dt_util

from custom_components.spook.references import attribute_checking
from custom_components.spook.references.attribute_checking import (
    DATA_ATTRIBUTE_KNOWLEDGE,
    GENERIC_ATTRIBUTES,
    UnknownAttribute,
    async_domain_attributes,
    async_unknown_attributes,
    did_you_mean,
    names_the_state,
    suggest_name,
)
from custom_components.spook.templates.reading import ProbedAttribute

if TYPE_CHECKING:
    from homeassistant.components.recorder import Recorder
    from homeassistant.core import Event, HomeAssistant


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts.

    The recorder fixtures insist on going first, and the shared fixture that
    enables custom integrations starts Home Assistant. Asking for the
    database first puts them in the order they need.
    """
    _ = recorder_db_url, enable_custom_integrations


@pytest.fixture(name="count_recorder_reads")
def fixture_count_recorder_reads(
    monkeypatch: pytest.MonkeyPatch,
) -> list[dict[str, float | None]]:
    """Note every time the recorder is asked, about which entities, since when.

    `None` is all of an entity's history, a moment is what came after it.
    """
    asked: list[dict[str, float | None]] = []
    original = attribute_checking._read_recorded_attribute_keys  # noqa: SLF001

    def _read(hass: HomeAssistant, since_by_entity: dict[str, float | None]) -> object:
        asked.append(dict(since_by_entity))
        return original(hass, since_by_entity)

    monkeypatch.setattr(attribute_checking, "_read_recorded_attribute_keys", _read)
    return asked


async def _record(hass: HomeAssistant, entity_id: str, *attribute_sets: dict) -> None:
    """Set an entity to each of these attribute sets, and wait for the recorder."""
    for index, attributes in enumerate(attribute_sets):
        hass.states.async_set(entity_id, str(index), attributes)
    await async_wait_recording_done(hass)


# What is valid, from memory.


async def test_domain_enum_is_read_from_core(hass: HomeAssistant) -> None:
    """Test a domain's attributes come from core's own enums.

    The state ones and the capability ones, and also for a domain that spells
    its enum a little differently, like water heaters.
    """
    light = await async_domain_attributes(hass, "light")
    assert "brightness" in light
    assert "supported_color_modes" in light

    assert "operation_mode" in await async_domain_attributes(hass, "water_heater")
    assert "elevation" in await async_domain_attributes(hass, "sun")
    assert await async_domain_attributes(hass, "not_a_domain") == frozenset()


async def test_domain_enum_is_cached(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a domain is only looked up once."""
    assert "brightness" in await async_domain_attributes(hass, "light")

    def _no_more(*_: object) -> None:
        pytest.fail("looked up a second time")

    monkeypatch.setattr(attribute_checking, "_attributes_from_module", _no_more)
    assert "brightness" in await async_domain_attributes(hass, "light")


def test_generic_attributes_cover_what_every_entity_can_carry() -> None:
    """Test the attributes any entity can have are known everywhere."""
    assert {
        "friendly_name",
        "icon",
        "device_class",
        "unit_of_measurement",
        "supported_features",
        "entity_picture",
        "assumed_state",
        "restored",
        "attribution",
        "editable",
        "id",
        "entity_id",
    } <= GENERIC_ATTRIBUTES


@pytest.mark.usefixtures("recorder_mock")
async def test_known_from_memory_is_not_reported(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test the enum, generic and current attributes are all fine.

    With a recorder that remembers nothing at all, so each of them has to
    stand on its own. `brightness` is not on the light right now, because it
    is off, and still something lights have. `custom` is on the sensor right
    now.
    """

    def _remembers_nothing(_hass: HomeAssistant, entity_ids: list[str]) -> dict:
        return {entity_id: (set(), True, False) for entity_id in entity_ids}

    monkeypatch.setattr(
        attribute_checking, "_read_recorded_attribute_keys", _remembers_nothing
    )
    hass.states.async_set("light.kitchen", "off", {"friendly_name": "Kitchen"})
    hass.states.async_set("sensor.custom", "1", {"custom": True})

    assert not await async_unknown_attributes(
        hass,
        {
            ("light.kitchen", "brightness"),
            ("light.kitchen", "icon"),
            ("sensor.custom", "custom"),
        },
    )


async def test_entity_without_state_is_left_alone(hass: HomeAssistant) -> None:
    """Test an entity that does not exist is another repair's business."""
    assert not await async_unknown_attributes(hass, {("light.gone", "Brightness")})


async def test_without_history_only_case_is_reported(hass: HomeAssistant) -> None:
    """Test without a recorder, only a difference in case is a finding.

    `Brightness` next to a real `brightness` is never meant. `whatever` might
    be an attribute that has not shown up yet, and nothing can say otherwise.
    """
    hass.states.async_set("light.kitchen", "on", {"brightness": 255})

    assert await async_unknown_attributes(
        hass,
        {("light.kitchen", "Brightness"), ("light.kitchen", "whatever")},
    ) == {
        UnknownAttribute("light.kitchen", "Brightness", "brightness"),
    }


async def test_case_is_not_judged_for_what_is_kept_out_by_name(
    hass: HomeAssistant,
) -> None:
    """Test an attribute the entity keeps out of the recorder by name is real.

    Names are case-sensitive: an entity can carry `Temperature` next to
    `temperature`, and naming it to leave out of the recorder says so.
    """
    hass.states.async_set(
        "sensor.both",
        "1",
        {"temperature": 20},
        state_info={"unrecorded_attributes": frozenset({"Temperature"})},
    )

    assert not await async_unknown_attributes(hass, {("sensor.both", "Temperature")})


# What is valid, from the recorder.


@pytest.mark.usefixtures("recorder_mock")
async def test_attribute_only_in_history_is_fine(
    hass: HomeAssistant,
) -> None:
    """Test an attribute the entity had before, but not now, is not reported."""
    await _record(
        hass, "sensor.weather_alert", {"alert": "storm"}, {"other": 1}, {"other": 2}
    )

    assert not await async_unknown_attributes(hass, {("sensor.weather_alert", "alert")})


@pytest.mark.usefixtures("recorder_mock")
async def test_attribute_never_had_is_reported(
    hass: HomeAssistant,
) -> None:
    """Test an attribute absent from every source is reported, with a guess."""
    await _record(hass, "sensor.weather_alert", {"alert": "storm"}, {"other": 1})

    assert await async_unknown_attributes(
        hass,
        {("sensor.weather_alert", "alerts"), ("sensor.weather_alert", "nothing")},
    ) == {
        UnknownAttribute("sensor.weather_alert", "alerts", "alert"),
        UnknownAttribute("sensor.weather_alert", "nothing", None),
    }


@pytest.mark.usefixtures("recorder_mock")
async def test_attribute_probed_for_is_only_reported_for_a_slip(
    hass: HomeAssistant,
) -> None:
    """Test an attribute only asked about is reported for a slip alone.

    Asking whether an entity has an attribute works fine on one that never
    had it, as long as another kind of light has it. A slip of one it has
    never finds it, and neither does an attribute no light has. Issue #3229.
    """
    hass.states.async_set("light.zha_group", "on", {"off_with_transition": False})
    await _record(hass, "light.kitchen", {"off_brightness": 80}, {"other": 1})

    assert await async_unknown_attributes(
        hass,
        {
            ("light.kitchen", ProbedAttribute("off_with_transition")),
            ("light.kitchen", ProbedAttribute("off_brightnes")),
            ("light.kitchen", ProbedAttribute("Other")),
            ("light.kitchen", ProbedAttribute("old_state")),
        },
    ) == {
        UnknownAttribute(
            "light.kitchen", ProbedAttribute("off_brightnes"), "off_brightness"
        ),
        UnknownAttribute("light.kitchen", ProbedAttribute("Other"), "other"),
        UnknownAttribute("light.kitchen", ProbedAttribute("old_state"), None),
    }


@pytest.mark.usefixtures("recorder_mock")
async def test_attribute_read_and_probed_for_are_judged_apart(
    hass: HomeAssistant,
) -> None:
    """Test a probe and an outright read of the same attribute keep their own verdicts.

    One automation may only ask about what another reads outright. Each is
    told what holds for it: a slip is a slip for both, an attribute another
    light has is only missing for the read.
    """
    hass.states.async_set("light.zha_group", "on", {"off_with_transition": False})
    await _record(hass, "light.kitchen", {"brightness": 80})

    assert await async_unknown_attributes(
        hass,
        {
            ("light.kitchen", ProbedAttribute("Brightness")),
            ("light.kitchen", "Brightness"),
            ("light.kitchen", ProbedAttribute("off_with_transition")),
            ("light.kitchen", "off_with_transition"),
        },
    ) == {
        UnknownAttribute("light.kitchen", ProbedAttribute("Brightness"), "brightness"),
        UnknownAttribute("light.kitchen", "Brightness", "brightness"),
        UnknownAttribute("light.kitchen", "off_with_transition", None),
    }


@pytest.mark.usefixtures("recorder_mock")
async def test_attribute_probed_for_waits_for_an_unavailable_light(
    hass: HomeAssistant,
) -> None:
    """Test a probe is not judged while a light could still have it.

    Unavailable, a light shows none of the attributes of its integration.
    One never seen otherwise could have it. Once seen, what it showed
    counts, also after it is gone again.
    """
    await _record(hass, "light.kitchen", {"off_brightness": 80})
    hass.states.async_set("light.zha_group", STATE_UNAVAILABLE, {})
    probe = {("light.kitchen", ProbedAttribute("off_with_transition"))}

    assert await async_unknown_attributes(hass, probe) == set()

    hass.states.async_set("light.zha_group", "on", {"off_with_transition": False})
    assert await async_unknown_attributes(hass, probe) == set()

    hass.states.async_set("light.zha_group", STATE_UNAVAILABLE, {})
    assert await async_unknown_attributes(hass, probe) == set()

    hass.states.async_set("light.zha_group", "on", {})
    assert await async_unknown_attributes(hass, probe) == set()


@pytest.mark.usefixtures("recorder_mock")
async def test_unavailable_entity_history_cannot_prove_attribute_is_unknown(
    hass: HomeAssistant,
) -> None:
    """Test unavailable state attributes absent from history are not judged.

    Core omits integration-specific attributes while an entity is unavailable,
    so a complete retained history is not complete knowledge of what it supports.
    A case-only mistake next to an attribute it still shows remains certain.
    """
    await _record(
        hass,
        "media_player.projector",
        {"friendly_name": "Projector"},
    )
    hass.states.async_set(
        "media_player.projector",
        STATE_UNAVAILABLE,
        {"friendly_name": "Projector"},
    )
    await async_wait_recording_done(hass)

    assert await async_unknown_attributes(
        hass,
        {
            ("media_player.projector", "adb_response"),
            ("media_player.projector", "Friendly_Name"),
        },
    ) == {
        UnknownAttribute("media_player.projector", "Friendly_Name", "friendly_name"),
    }


_METEOALARM = "binary_sensor.meteoalarm"
_METEOALARM_QUIET = {"friendly_name": "MeteoAlarm", "device_class": "safety"}
_METEOALARM_ALERT = {
    **_METEOALARM_QUIET,
    "headline": "Storm",
    "description": "Wind",
    "effective": "now",
}


@pytest.mark.usefixtures("recorder_mock")
async def test_inactive_only_history_cannot_prove_an_attribute_is_unknown(
    hass: HomeAssistant,
) -> None:
    """Test off-only history is not proof a dynamic attribute was never there.

    MeteoAlarm carries `headline`, `description` and `effective` only while
    it is on, and drops them while off. Unavailable and unknown, a network
    blip while nothing is alerted, drop them too. Once the recorder has
    purged every on state, what is left cannot say they do not exist. A
    case-only mistake next to an attribute it still shows remains certain.
    Issue #2020.
    """
    for state in (STATE_OFF, STATE_UNAVAILABLE, STATE_UNKNOWN, STATE_OFF):
        hass.states.async_set(_METEOALARM, state, _METEOALARM_QUIET)
    await async_wait_recording_done(hass)

    assert await async_unknown_attributes(
        hass,
        {
            (_METEOALARM, "headline"),
            (_METEOALARM, "description"),
            (_METEOALARM, "effective"),
            (_METEOALARM, "Friendly_Name"),
        },
    ) == {
        UnknownAttribute(_METEOALARM, "Friendly_Name", "friendly_name"),
    }
    answer = hass.data[DATA_ATTRIBUTE_KNOWLEDGE][_METEOALARM].answer
    assert answer is not None
    assert not answer.complete


@pytest.mark.usefixtures("recorder_mock")
async def test_attributes_seen_while_on_stay_known_once_off(
    hass: HomeAssistant,
) -> None:
    """Test attributes from an earlier on state are known once it is off.

    The history did include an active state, so it is whole. One the entity
    never had is still reported, with the name it was one letter from.
    """
    hass.states.async_set(_METEOALARM, STATE_ON, _METEOALARM_ALERT)
    hass.states.async_set(_METEOALARM, STATE_OFF, _METEOALARM_QUIET)
    await async_wait_recording_done(hass)

    assert await async_unknown_attributes(
        hass,
        {
            (_METEOALARM, "headline"),
            (_METEOALARM, "description"),
            (_METEOALARM, "effective"),
            (_METEOALARM, "hedline"),
        },
    ) == {
        UnknownAttribute(_METEOALARM, "hedline", "headline"),
    }
    answer = hass.data[DATA_ATTRIBUTE_KNOWLEDGE][_METEOALARM].answer
    assert answer is not None
    assert answer.complete


@pytest.mark.usefixtures("recorder_mock")
async def test_becoming_active_clears_an_inactive_only_answer(
    hass: HomeAssistant,
    count_recorder_reads: list[dict[str, float | None]],
) -> None:
    """Test turning on, with no new attribute key, is read from scratch.

    The first look cannot say `missing` was never an attribute. Once the
    entity is on, that incomplete answer is stale, and the next look reads
    the whole history again. Then it can.
    """
    hass.states.async_set(_METEOALARM, STATE_OFF, _METEOALARM_QUIET)
    await async_wait_recording_done(hass)
    assert not await async_unknown_attributes(hass, {(_METEOALARM, "missing")})

    hass.states.async_set(_METEOALARM, STATE_ON, _METEOALARM_QUIET)
    await async_wait_recording_done(hass)

    assert await async_unknown_attributes(hass, {(_METEOALARM, "missing")}) == {
        UnknownAttribute(_METEOALARM, "missing", None),
    }
    assert count_recorder_reads == [
        {_METEOALARM: None},
        {_METEOALARM: None},
    ]


async def test_active_history_is_retried_after_recorder_lag(
    hass: HomeAssistant,
    recorder_mock: Recorder,
    count_recorder_reads: list[dict[str, float | None]],
) -> None:
    """Test an active state can reach the recorder after the first read."""
    hass.states.async_set(_METEOALARM, STATE_OFF, _METEOALARM_QUIET)
    await async_wait_recording_done(hass)

    events: list[Event] = []

    @callback
    def _remember(event: Event) -> None:
        if event.data[ATTR_ENTITY_ID] == _METEOALARM:
            events.append(event)

    # Hold back the active event until after the first look.
    unsubscribe = hass.bus.async_listen(EVENT_STATE_CHANGED, _remember)
    recorder_mock.set_enable(False)
    hass.states.async_set(_METEOALARM, STATE_ON, _METEOALARM_QUIET)
    await async_wait_recording_done(hass)
    unsubscribe()
    recorder_mock.set_enable(True)

    missing = {(_METEOALARM, "missing")}
    assert not await async_unknown_attributes(hass, missing)
    assert count_recorder_reads == [{_METEOALARM: None}]

    assert len(events) == 1
    event = events[0]
    recorder_mock.queue_task(event)
    await async_wait_recording_done(hass)

    assert await async_unknown_attributes(hass, missing) == {
        UnknownAttribute(_METEOALARM, "missing", None),
    }
    assert count_recorder_reads == [{_METEOALARM: None}, {_METEOALARM: None}]
    answer = hass.data[DATA_ATTRIBUTE_KNOWLEDGE][_METEOALARM].answer
    assert answer is not None
    assert answer.complete


@pytest.mark.usefixtures("recorder_mock")
async def test_second_activation_retries_inactive_only_history_after_purge(
    hass: HomeAssistant,
    count_recorder_reads: list[dict[str, float | None]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a new on state calls for a full read after older ones were purged."""
    hass.states.async_set(_METEOALARM, STATE_ON, _METEOALARM_QUIET)
    await async_wait_recording_done(hass)
    missing = {(_METEOALARM, "missing")}
    expected = {UnknownAttribute(_METEOALARM, "missing", None)}
    assert await async_unknown_attributes(hass, missing) == expected

    cutoff = dt_util.utcnow()
    hass.states.async_set(_METEOALARM, STATE_OFF, _METEOALARM_QUIET)
    await async_wait_recording_done(hass)
    recorder = get_instance(hass)
    await recorder.async_add_executor_job(
        partial(purge_old_data, recorder, cutoff, repack=False)
    )

    tomorrow = dt_util.utcnow() + timedelta(days=1, minutes=1)
    with monkeypatch.context() as patch:
        patch.setattr(attribute_checking.dt_util, "utcnow", lambda: tomorrow)
        assert not await async_unknown_attributes(hass, missing)
        answer = hass.data[DATA_ATTRIBUTE_KNOWLEDGE][_METEOALARM].answer
        assert answer is not None
        assert answer.inactive_only
        assert not answer.complete

    hass.states.async_set(_METEOALARM, STATE_ON, _METEOALARM_QUIET)
    await async_wait_recording_done(hass)
    assert await async_unknown_attributes(hass, missing) == expected
    assert count_recorder_reads == [{_METEOALARM: None}] * 3


@pytest.mark.usefixtures("recorder_mock")
async def test_later_off_states_do_not_undo_a_complete_history(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test rows since the last read being off do not hide an unknown attribute.

    The full read already saw an on state. No overlap, so the next read's
    rows are only the off state that came after it, and that must not make
    the history incomplete.
    """
    monkeypatch.setattr(attribute_checking, "NEWS_OVERLAP", timedelta(0))
    hass.states.async_set(_METEOALARM, STATE_ON, _METEOALARM_ALERT)
    await async_wait_recording_done(hass)
    missing = {(_METEOALARM, "missing")}
    assert await async_unknown_attributes(hass, missing) == {
        UnknownAttribute(_METEOALARM, "missing", None),
    }

    hass.states.async_set(_METEOALARM, STATE_OFF, _METEOALARM_QUIET)
    await async_wait_recording_done(hass)

    assert await async_unknown_attributes(hass, missing) == {
        UnknownAttribute(_METEOALARM, "missing", None),
    }
    answer = hass.data[DATA_ATTRIBUTE_KNOWLEDGE][_METEOALARM].answer
    assert answer is not None
    assert answer.complete


@pytest.mark.usefixtures("recorder_mock")
async def test_unrecorded_attribute_is_not_judged_by_history(
    hass: HomeAssistant,
) -> None:
    """Test an attribute the recorder leaves out cannot be missing from it."""
    hass.states.async_set(
        "sensor.quiet",
        "1",
        {},
        state_info={"unrecorded_attributes": frozenset({"secret"})},
    )
    await async_wait_recording_done(hass)

    assert not await async_unknown_attributes(hass, {("sensor.quiet", "secret")})


async def test_entity_the_recorder_leaves_out_has_no_history(
    recorder_mock: Recorder,
    hass: HomeAssistant,
) -> None:
    """Test an entity excluded from recording is only checked for case."""
    await _record(hass, "sensor.excluded", {"value": 1})
    recorder_mock.entity_filter = lambda entity_id: entity_id != "sensor.excluded"

    assert await async_unknown_attributes(
        hass, {("sensor.excluded", "nothing"), ("sensor.excluded", "Value")}
    ) == {UnknownAttribute("sensor.excluded", "Value", "value")}


@pytest.mark.usefixtures("recorder_mock")
async def test_too_much_history_is_not_judged(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test an entity with more history than is read is only checked for case.

    The part not read might have had the attribute.
    """
    monkeypatch.setattr(attribute_checking, "MOST_ATTRIBUTE_SETS_PER_ENTITY", 2)
    await _record(hass, "sensor.chatty", {"old": 1}, {"new": 2}, {"new": 3})

    assert not await async_unknown_attributes(hass, {("sensor.chatty", "old")})
    assert not await async_unknown_attributes(hass, {("sensor.chatty", "nothing")})


@pytest.mark.usefixtures("recorder_mock")
async def test_recorder_error_means_no_history(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a failing query is no history, not a finding, and not remembered."""
    await _record(hass, "sensor.broken", {"value": 1})

    def _fail(*_: object) -> None:
        statement = "SELECT"
        raise OperationalError(statement, {}, Exception("database is locked"))

    monkeypatch.setattr(attribute_checking, "_read_recorded_attribute_keys", _fail)

    assert not await async_unknown_attributes(hass, {("sensor.broken", "nothing")})
    assert hass.data[DATA_ATTRIBUTE_KNOWLEDGE]["sensor.broken"].answer is None


@pytest.mark.usefixtures("recorder_mock")
async def test_damaged_attribute_set_means_no_history(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test an attribute set that does not parse is no history, not a crash."""
    await _record(hass, "sensor.damaged", {"value": 1})

    def _damaged(_shared_attrs: str) -> None:
        message = "not JSON"
        raise ValueError(message)

    monkeypatch.setattr(attribute_checking, "json_loads_object", _damaged)

    assert not await async_unknown_attributes(hass, {("sensor.damaged", "nothing")})
    assert hass.data[DATA_ATTRIBUTE_KNOWLEDGE]["sensor.damaged"].answer is None


@pytest.mark.usefixtures("recorder_mock")
async def test_recorder_is_asked_once_for_everything(
    hass: HomeAssistant,
    count_recorder_reads: list[dict[str, float | None]],
) -> None:
    """Test one round asks the recorder once, and only about the leftovers."""
    await _record(hass, "sensor.one", {"a": 1})
    await _record(hass, "sensor.two", {"b": 1})
    hass.states.async_set("light.kitchen", "on", {"brightness": 1})

    await async_unknown_attributes(
        hass,
        {
            ("sensor.one", "x"),
            ("sensor.two", "y"),
            ("sensor.two", "b"),
            ("light.kitchen", "brightness"),
        },
    )

    assert count_recorder_reads == [{"sensor.one": None, "sensor.two": None}]


@pytest.mark.usefixtures("recorder_mock")
async def test_recorder_is_not_asked_what_it_never_kept(
    hass: HomeAssistant,
    count_recorder_reads: list[dict[str, float | None]],
) -> None:
    """Test the recorder is left alone about attributes it leaves out."""
    hass.states.async_set(
        "sensor.quiet",
        "1",
        {},
        state_info={"unrecorded_attributes": frozenset({"secret"})},
    )
    await async_wait_recording_done(hass)

    await async_unknown_attributes(hass, {("sensor.quiet", "secret")})

    assert not count_recorder_reads


@pytest.mark.usefixtures("recorder_mock")
async def test_history_is_remembered(
    hass: HomeAssistant,
    count_recorder_reads: list[dict[str, float | None]],
) -> None:
    """Test all of the history is read once, and after that only what is new.

    What was known is never asked about at all.
    """
    await _record(hass, "sensor.one", {"gone": 1}, {"a": 1})

    for _ in range(3):
        assert await async_unknown_attributes(hass, {("sensor.one", "x")})
        assert not await async_unknown_attributes(hass, {("sensor.one", "gone")})

    first, *after = count_recorder_reads
    assert first == {"sensor.one": None}
    assert len(after) == 2  # noqa: PLR2004
    assert all(read["sensor.one"] is not None for read in after)


@pytest.mark.usefixtures("recorder_mock")
async def test_attribute_that_came_and_went_between_rounds_counts(
    hass: HomeAssistant,
) -> None:
    """Test an attribute that showed up and left again between two rounds counts.

    Spook did not see it come by, but the recorder did, and reading what it
    wrote since the last round finds it.
    """
    await _record(hass, "sensor.one", {"a": 1})
    assert await async_unknown_attributes(hass, {("sensor.one", "x")})

    await _record(hass, "sensor.one", {"a": 1, "x": 1}, {"a": 1})

    assert not await async_unknown_attributes(hass, {("sensor.one", "x")})


@pytest.mark.usefixtures("recorder_mock")
async def test_attributes_too_big_to_keep_mean_no_whole_history(
    hass: HomeAssistant,
) -> None:
    """Test a state whose attributes the recorder did not keep leaves a gap.

    Too big, and the recorder keeps an empty set instead. Whatever was in
    there is not in the history, so absence from it means nothing.
    """
    await _record(hass, "sensor.huge", {"a": 1, "x": "spooky" * 4000}, {"a": 1})

    assert not await async_unknown_attributes(hass, {("sensor.huge", "x")})
    assert not await async_unknown_attributes(hass, {("sensor.huge", "nothing")})


@pytest.mark.usefixtures("recorder_mock")
async def test_history_is_asked_again_for_a_new_key(
    hass: HomeAssistant,
    count_recorder_reads: list[dict[str, float | None]],
) -> None:
    """Test an entity showing a key it did not have is worth asking about again."""
    await _record(hass, "sensor.one", {"a": 1})
    assert await async_unknown_attributes(hass, {("sensor.one", "x")})

    # Same keys, new values: only what is new is read.
    await _record(hass, "sensor.one", {"a": 2})
    assert await async_unknown_attributes(hass, {("sensor.one", "x")})
    assert count_recorder_reads[-1]["sensor.one"] is not None

    await _record(hass, "sensor.one", {"a": 2, "b": 1})
    assert await async_unknown_attributes(hass, {("sensor.one", "x")})
    assert count_recorder_reads[-1] == {"sensor.one": None}


@pytest.mark.usefixtures("recorder_mock")
async def test_history_is_asked_again_after_a_day(
    hass: HomeAssistant,
    count_recorder_reads: list[dict[str, float | None]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test what the recorder said goes stale after a day."""
    await _record(hass, "sensor.one", {"a": 1})
    assert await async_unknown_attributes(hass, {("sensor.one", "x")})

    tomorrow = dt_util.utcnow() + timedelta(days=1, minutes=1)
    monkeypatch.setattr(attribute_checking.dt_util, "utcnow", lambda: tomorrow)
    assert await async_unknown_attributes(hass, {("sensor.one", "x")})

    assert count_recorder_reads == [{"sensor.one": None}, {"sensor.one": None}]


@pytest.mark.usefixtures("recorder_mock")
async def test_what_was_seen_is_kept_after_a_purge(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a key the recorder once showed stays known, even once purged."""
    await _record(hass, "sensor.one", {"old": 1}, {"a": 1})
    assert not await async_unknown_attributes(hass, {("sensor.one", "old")})

    def _purged(_hass: HomeAssistant, entity_ids: list[str]) -> dict:
        return {entity_id: ({"a"}, True, False) for entity_id in entity_ids}

    monkeypatch.setattr(attribute_checking, "_read_recorded_attribute_keys", _purged)
    tomorrow = dt_util.utcnow() + timedelta(days=2)
    monkeypatch.setattr(attribute_checking.dt_util, "utcnow", lambda: tomorrow)

    assert not await async_unknown_attributes(hass, {("sensor.one", "old")})


@pytest.mark.usefixtures("recorder_mock")
async def test_history_is_bounded_in_the_database(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test only the newest states are read, and more than that is not whole.

    `old` is only in a state older than the bound, so it is never read, and
    the answer says it is not the whole history.
    """
    monkeypatch.setattr(attribute_checking, "MOST_STATES_PER_ENTITY", 2)
    await _record(hass, "sensor.long", {"old": 1}, {"a": 1}, {"a": 2}, {"a": 3})

    recorded = await get_instance(hass).async_add_executor_job(
        attribute_checking._read_recorded_attribute_keys,  # noqa: SLF001
        hass,
        {"sensor.long": None, "sensor.never_recorded": None},
    )

    assert recorded == {"sensor.long": ({"a"}, False, False)}


@pytest.fixture(name="recorder_remembers_only_a")
def fixture_recorder_remembers_only_a(
    monkeypatch: pytest.MonkeyPatch,
) -> list[list[str]]:
    """Stand in for the recorder, remembering the whole history and only `a`."""
    asked: list[list[str]] = []

    def _only_a(_hass: HomeAssistant, entity_ids: list[str]) -> dict:
        asked.append(list(entity_ids))
        return {entity_id: ({"a"}, True, False) for entity_id in entity_ids}

    monkeypatch.setattr(attribute_checking, "_read_recorded_attribute_keys", _only_a)
    return asked


@pytest.mark.usefixtures("recorder_mock")
async def test_seen_once_is_known_for_good(
    hass: HomeAssistant,
    recorder_remembers_only_a: list[list[str]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test an attribute seen on the entity once is never reported again.

    Not when it is gone again, and not once what the recorder said has gone
    stale either: what was seen is never asked about again.
    """
    hass.states.async_set("sensor.one", "1", {"a": 1})
    assert await async_unknown_attributes(hass, {("sensor.one", "x")})

    hass.states.async_set("sensor.one", "1", {"a": 1, "x": 1})
    assert not await async_unknown_attributes(hass, {("sensor.one", "x")})

    hass.states.async_set("sensor.one", "1", {"a": 1})
    assert not await async_unknown_attributes(hass, {("sensor.one", "x")})

    later = dt_util.utcnow() + timedelta(days=2)
    monkeypatch.setattr(attribute_checking.dt_util, "utcnow", lambda: later)
    assert not await async_unknown_attributes(hass, {("sensor.one", "x")})

    assert len(recorder_remembers_only_a) == 1


@pytest.mark.usefixtures("recorder_mock")
async def test_a_change_while_asking_counts(
    hass: HomeAssistant,
    recorder_remembers_only_a: list[list[str]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the entity is looked at again after the recorder answered.

    It gained `x` while the recorder was being asked, so `x` is not unknown.
    """
    hass.states.async_set("sensor.one", "1", {"a": 1})
    asking = attribute_checking._async_ask_the_recorder  # noqa: SLF001

    async def _changes_while_asking(hass: HomeAssistant, entity_ids: list[str]) -> None:
        await asking(hass, entity_ids)
        hass.states.async_set("sensor.one", "1", {"a": 1, "x": 1})

    monkeypatch.setattr(
        attribute_checking, "_async_ask_the_recorder", _changes_while_asking
    )

    assert not await async_unknown_attributes(hass, {("sensor.one", "x")})
    assert recorder_remembers_only_a


@pytest.mark.usefixtures("recorder_mock")
async def test_passing_through_while_asking_is_not_judged(
    hass: HomeAssistant,
    recorder_remembers_only_a: list[list[str]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test an entity that changed while the recorder was asked is not judged.

    It showed `x` and dropped it again while the recorder was being asked,
    which may not have written that down yet. Its history is not whole for
    this round.
    """
    hass.states.async_set("sensor.one", "1", {"a": 1})
    asking = attribute_checking._async_ask_the_recorder  # noqa: SLF001

    async def _passes_through(hass: HomeAssistant, entity_ids: list[str]) -> None:
        await asking(hass, entity_ids)
        hass.states.async_set("sensor.one", "1", {"a": 1, "x": 1})
        hass.states.async_set("sensor.one", "1", {"a": 1})

    monkeypatch.setattr(attribute_checking, "_async_ask_the_recorder", _passes_through)

    assert not await async_unknown_attributes(hass, {("sensor.one", "x")})
    assert recorder_remembers_only_a


# Did you mean.


@pytest.mark.parametrize(
    ("name", "known", "expected"),
    [
        # Case and separators.
        ("Brightness", {"brightness", "color_temp"}, "brightness"),
        # Each of these is more than one edit away, so only folding finds it.
        ("color temp kelvin", {"color_temp", "color_temp_kelvin"}, "color_temp_kelvin"),
        ("colorTempKelvin", {"color_temp", "color_temp_kelvin"}, "color_temp_kelvin"),
        ("Color-Temp-Kelvin", {"color_temp", "color_temp_kelvin"}, "color_temp_kelvin"),
        # One edit, each kind.
        ("brighness", {"brightness"}, "brightness"),
        ("brightnesss", {"brightness"}, "brightness"),
        ("brigthness", {"brightness"}, "brightness"),
        ("brightnoss", {"brightness"}, "brightness"),
    ],
)
def test_suggestion(name: str, known: set[str], expected: str) -> None:
    """Test a suggestion is made when it is near certain."""
    assert suggest_name(name, known) == expected


@pytest.mark.parametrize(
    ("name", "known"),
    [
        # Too short to call a one letter difference a slip.
        ("mode", {"node"}),
        # Two edits away, the kind of near miss a percentage would happily
        # call 80% alike.
        ("brghtnss", {"brightness"}),
        ("temprature", {"temperature_unit"}),
        # More than one candidate qualifies.
        ("color_tamp", {"color_temp", "color_ramp"}),
        ("Color Temp", {"color_temp", "colortemp"}),
        # Nothing alike at all.
        ("whatever", {"brightness"}),
    ],
)
def test_no_suggestion(name: str, known: set[str]) -> None:
    """Test no suggestion is made when it would be a guess."""
    assert suggest_name(name, known) is None


@pytest.mark.parametrize(
    ("written", "differs"),
    [
        ("preset_modes ", "has a space at the end"),
        (" preset_modes", "has a space at the start"),
        (" preset_modes ", "has a space at the start and the end"),
        # A tab or a space that does not break reads as a space just the same.
        ("preset_modes\t", "has a space at the end"),
        ("preset_modes\u00a0", "has a space at the end"),
        # A zero-width space, pasted along from somewhere.
        ("preset_modes\u200b", "has a character in it that does not show"),
        ("preset\u200b_modes", "has a character in it that does not show"),
        # A soft hyphen, and marks that have no shape of their own: the
        # grapheme joiner and a variation selector.
        ("preset_modes\u00ad", "has a character in it that does not show"),
        ("preset_modes\u034f", "has a character in it that does not show"),
        ("preset_modes\ufe0f", "has a character in it that does not show"),
    ],
)
def test_a_suggestion_that_looks_the_same_says_what_differs(
    written: str, differs: str
) -> None:
    """Test a name that only differs out of sight is not shown twice as is.

    Home Assistant looks a name up exactly as written, so the finding is
    true, and "`preset_modes` (did you mean `preset_modes`?)" helps nobody.
    The suggestion comes from the same guess a repair makes. #2047.
    """
    suggestion = suggest_name(written, {"preset_modes", "hvac_modes"})

    assert suggestion == "preset_modes"
    assert did_you_mean(written, suggestion) == (
        f" ({differs}, did you mean `preset_modes`?)"
    )
    assert did_you_mean(written, suggestion, as_code=False) == (
        f" ({differs}, did you mean preset_modes?)"
    )


@pytest.mark.parametrize(
    ("written", "suggestion"),
    [
        # Differences the eye does see are left to it.
        ("Preset_modes", "preset_modes"),
        ("preset modes", "preset_modes"),
        ("preset_mode", "preset_modes"),
        # A space inside a name leaves a gap, also one that does not break.
        ("preset\u00a0_modes", "preset_modes"),
        # An accent changes what is seen.
        ("preset_modes\u0301", "preset_modes"),
        # Not a name at all: the value of an attribute that is a number.
        (2, "3"),
    ],
)
def test_a_suggestion_that_looks_different_is_given_as_is(
    written: object, suggestion: str
) -> None:
    """Test nothing is added when the difference shows on screen."""
    assert did_you_mean(written, suggestion) == f" (did you mean `{suggestion}`?)"
    assert did_you_mean(written, suggestion, as_code=False) == (
        f" (did you mean {suggestion}?)"
    )


@pytest.mark.parametrize(
    ("entity_id", "attribute", "expected"),
    [
        ("climate.bedroom", "hvac_mode", True),
        ("light.kitchen", "state", True),
        ("light.kitchen", "State", True),
        # Only a climate entity is in its HVAC mode.
        ("water_heater.boiler", "hvac_mode", False),
        ("climate.bedroom", "hvac_modes", False),
        ("climate.bedroom", "preset_mode", False),
    ],
)
def test_names_the_state(entity_id: str, attribute: str, *, expected: bool) -> None:
    """Test which attributes somebody names are the state itself."""
    assert names_the_state(entity_id, attribute) is expected


@pytest.mark.usefixtures("recorder_mock")
async def test_state_with_unrecorded_wildcard(
    hass: HomeAssistant,
) -> None:
    """Test an entity keeping all its attributes out of the recorder is not judged."""
    hass.states.async_set(
        "sensor.private",
        "1",
        {"value": 1},
        state_info={"unrecorded_attributes": frozenset({"*"})},
    )
    await async_wait_recording_done(hass)

    assert not await async_unknown_attributes(hass, {("sensor.private", "nothing")})
    assert isinstance(hass.states.get("sensor.private"), State)
