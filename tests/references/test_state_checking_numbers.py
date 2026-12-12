"""Tests for telling text from the states of an entity that is always a number."""

# pylint: disable=protected-access
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import MockEntityPlatform
from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.number import NumberEntity
from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorStateClass,
)
from homeassistant.const import UnitOfLength
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.setup import async_setup_component

from custom_components.spook.references import state_checking
from custom_components.spook.references.state_checking import (
    UnknownState,
    async_listen_for_awaited_states,
    async_unknown_states,
)
from custom_components.spook.templates.reading import (
    compared_states,
    state_pairs_in_template,
)

if TYPE_CHECKING:
    from homeassistant.components.recorder import Recorder
    from homeassistant.core import HomeAssistant

FANS = "sensor.fans"
NEVER_HENK = UnknownState(FANS, "Henk", None, always_a_number=True)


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


class _Fans(SensorEntity):
    """A sensor like any integration's, using core's own `state`."""

    _attr_should_poll = False
    entity_id = FANS

    def __init__(self, value: Any = 5, **attributes: Any) -> None:
        """Start out with a value, and what core goes by."""
        self._attr_native_value = value
        for name, attribute in attributes.items():
            setattr(self, f"_attr_{name}", attribute)

    def show(self, value: Any) -> None:
        """Show another value."""
        self._attr_native_value = value
        self.async_write_ha_state()


class _FansOfItsOwn(_Fans):
    """A sensor that works out its state itself, which core says not to."""

    @property
    # pylint: disable-next=overridden-final-method
    def state(self) -> str:  # type: ignore[override]
        """Return whatever it likes."""
        return "5"


class _FansThatFail(_Fans):
    """A sensor whose unit cannot be asked for, once it is added."""

    broken = False

    @property
    def native_unit_of_measurement(self) -> str | None:
        """Return the unit, or fail."""
        if self.broken:
            raise KeyError
        return "fans"


async def _add(hass: HomeAssistant, sensor: _Fans) -> _Fans:
    """Load the sensor integration, and add a sensor to it for real."""
    assert await async_setup_component(hass, "sensor", {})
    component = hass.data[DATA_INSTANCES]["sensor"]
    platform = MockEntityPlatform(hass, domain="sensor", platform_name="haunted")
    component._platforms["haunted"] = platform  # noqa: SLF001
    await platform.async_add_entities([sensor])
    await hass.async_block_till_done()
    assert component.get_entity(FANS) is sensor
    return sensor


async def _add_total(hass: HomeAssistant, value: Any = 5) -> _Fans:
    """Add a sensor counting fans, and wait for the recorder."""
    sensor = await _add(hass, _Fans(value, state_class=SensorStateClass.TOTAL))
    await async_wait_recording_done(hass)
    return sensor


# Which entities are always a number.


@pytest.mark.usefixtures("recorder_mock")
@pytest.mark.parametrize(
    "attributes",
    [
        {"state_class": SensorStateClass.TOTAL},
        {"native_unit_of_measurement": "fans"},
        {"suggested_display_precision": 1},
        {"device_class": SensorDeviceClass.TEMPERATURE},
    ],
    ids=["state class", "unit", "precision", "device class"],
)
async def test_text_for_a_numeric_sensor_is_reported(
    hass: HomeAssistant, attributes: dict[str, Any]
) -> None:
    """Test each of what core goes by makes a sensor one that is never text."""
    await _add(hass, _Fans(**attributes))
    await async_wait_recording_done(hass)

    assert await async_unknown_states(hass, {(FANS, "Henk")}) == {NEVER_HENK}


@pytest.mark.usefixtures("recorder_mock")
@pytest.mark.parametrize(
    "attributes",
    [
        {},
        {"device_class": "haunted"},
        {"device_class": SensorDeviceClass.ENUM, "options": ["5"]},
    ],
    ids=["nothing", "a device class of its own", "enum"],
)
async def test_sensor_core_does_not_hold_to_a_number_is_left_alone(
    hass: HomeAssistant, attributes: dict[str, Any]
) -> None:
    """Test a sensor core lets be text is, even when it only ever was a number."""
    await _add(hass, _Fans("5", **attributes))
    await async_wait_recording_done(hass)

    assert not await async_unknown_states(hass, {(FANS, "Henk")})


@pytest.mark.usefixtures("recorder_mock")
async def test_attributes_alone_do_not_make_a_number(hass: HomeAssistant) -> None:
    """Test a unit that is only customized says nothing about the state."""
    await _add(hass, _Fans("5"))
    hass.states.async_set(FANS, "5", {"unit_of_measurement": "fans"})
    await async_wait_recording_done(hass)

    assert not await async_unknown_states(hass, {(FANS, "Henk")})


@pytest.mark.usefixtures("recorder_mock")
async def test_sensor_with_a_state_of_its_own_is_left_alone(
    hass: HomeAssistant,
) -> None:
    """Test a sensor bringing its own `state` goes around core's check."""
    await _add(hass, _FansOfItsOwn(state_class=SensorStateClass.TOTAL))
    await async_wait_recording_done(hass)

    assert not await async_unknown_states(hass, {(FANS, "Henk")})


@pytest.mark.usefixtures("recorder_mock")
async def test_sensor_that_fails_to_say_is_left_alone(hass: HomeAssistant) -> None:
    """Test an integration failing to say what its sensor is stops nothing."""
    sensor = await _add(hass, _FansThatFail())
    await async_wait_recording_done(hass)
    assert await async_unknown_states(hass, {(FANS, "Henk")})

    sensor.broken = True  # type: ignore[attr-defined]

    assert not await async_unknown_states(hass, {(FANS, "Henk")})


@pytest.mark.usefixtures("recorder_mock")
async def test_state_set_from_outside_is_left_alone(hass: HomeAssistant) -> None:
    """Test a state no integration holds is never judged, whatever it has."""
    hass.states.async_set(FANS, "5", {"unit_of_measurement": "fans"})
    await async_wait_recording_done(hass)

    assert not await async_unknown_states(hass, {(FANS, "Henk")})


@pytest.mark.usefixtures("recorder_mock")
async def test_sensor_not_loaded_yet_is_left_alone(hass: HomeAssistant) -> None:
    """Test the state left of an entity that is not there yet is not judged."""
    assert await async_setup_component(hass, "sensor", {})
    hass.states.async_set(FANS, "unavailable", {"restored": True})
    await async_wait_recording_done(hass)

    assert not await async_unknown_states(hass, {(FANS, "Henk")})


@pytest.mark.usefixtures("recorder_mock")
@pytest.mark.parametrize(
    ("domain", "config"),
    [
        ("counter", {}),
        ("input_number", {"min": 0, "max": 10}),
    ],
)
async def test_text_for_a_number_helper_is_reported(
    hass: HomeAssistant, domain: str, config: dict[str, Any]
) -> None:
    """Test core's own helpers that are a number are never text."""
    assert await async_setup_component(hass, domain, {domain: {"fans": config}})
    await async_wait_recording_done(hass)
    entity_id = f"{domain}.fans"

    assert await async_unknown_states(
        hass, {(entity_id, "Henk"), (entity_id, "5"), (entity_id, "nan")}
    ) == {UnknownState(entity_id, "Henk", None, always_a_number=True)}


def test_number_entity_is_not_held_to_a_number() -> None:
    """Test a number entity is left alone: core shows what it is handed."""
    entity = NumberEntity()
    entity._attr_native_value = "Henk"  # type: ignore[assignment]  # noqa: SLF001

    assert entity.state == "Henk"
    assert not state_checking._is_held_to_a_number("number", entity)  # noqa: SLF001


# What such an entity can be.


@pytest.mark.usefixtures("recorder_mock")
@pytest.mark.parametrize(
    "state",
    ["5", "12.0", " 5 ", "1e3", "-0.5", "+5", "True", "unknown", "unavailable"],
)
async def test_what_reads_as_a_number_is_fine(hass: HomeAssistant, state: str) -> None:
    """Test anything core takes as a number is, also one it never showed."""
    await _add_total(hass)

    assert not await async_unknown_states(hass, {(FANS, state)})


@pytest.mark.parametrize("state", [" 5 ", "1e3", "1_000", True, False])
async def test_core_shows_what_it_takes_as_a_number_as_it_is(
    hass: HomeAssistant, state: object
) -> None:
    """Test why numbers are read generously: core shows what it got."""
    await _add(hass, _Fans(state, state_class=SensorStateClass.TOTAL))

    assert (shown := hass.states.get(FANS))
    assert shown.state == str(state)
    assert state_checking._reads_as_a_number("sensor", shown.state)  # noqa: SLF001


@pytest.mark.usefixtures("recorder_mock")
async def test_infinity_made_by_converting_the_unit_is_fine(
    hass: HomeAssistant,
) -> None:
    """Test a number too large for its new unit, which core shows as infinity."""
    far_away = _Fans(
        1e305,
        device_class=SensorDeviceClass.DISTANCE,
        native_unit_of_measurement=UnitOfLength.KILOMETERS,
        suggested_unit_of_measurement=UnitOfLength.MILLIMETERS,
    )
    far_away._attr_unique_id = "far_away"  # noqa: SLF001
    await _add(hass, far_away)
    await async_wait_recording_done(hass)
    assert (state := hass.states.get(FANS))
    assert state.state == "inf"

    assert await async_unknown_states(hass, {(FANS, "inf"), (FANS, "Henk")}) == {
        NEVER_HENK
    }


@pytest.mark.usefixtures("recorder_mock")
@pytest.mark.parametrize("state", ["", "on", "none", "nan", "5 fans", "> 5"])
async def test_what_is_no_number_is_reported(hass: HomeAssistant, state: str) -> None:
    """Test everything core refuses for such a sensor is."""
    await _add_total(hass)

    assert await async_unknown_states(hass, {(FANS, state)}) == {
        UnknownState(FANS, state, None, always_a_number=True)
    }


@pytest.mark.usefixtures("recorder_mock")
async def test_slip_in_unavailable_gets_a_guess(hass: HomeAssistant) -> None:
    """Test `Unavailable` is told what was meant."""
    await _add_total(hass)

    assert await async_unknown_states(hass, {(FANS, "Unavailable")}) == {
        UnknownState(FANS, "Unavailable", "unavailable", always_a_number=True)
    }


@pytest.mark.usefixtures("recorder_mock")
async def test_what_works_anyway_is_fine(hass: HomeAssistant) -> None:
    """Test a guard, and a list with a state that can happen, are left alone."""
    await _add_total(hass)
    guard = compared_states(["Henk"], negative=True)

    for listed in (guard, compared_states(["Henk", "7"])):
        assert not await async_unknown_states(hass, {(FANS, state) for state in listed})

    never = compared_states(["Henk", "Ingrid"])
    assert await async_unknown_states(hass, {(FANS, state) for state in never}) == {
        UnknownState(FANS, state, None, always_a_number=True) for state in never
    }


@pytest.mark.usefixtures("recorder_mock")
async def test_a_long_list_is_gone_through_once(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a list is not gone through again for every state in it."""
    await _add_total(hass)
    listed = compared_states([f"fan {number}" for number in range(500)])
    asked: list[str] = []
    original = state_checking._reads_as_a_number  # noqa: SLF001

    def _reads(domain: str, state: str) -> bool:
        asked.append(state)
        return original(domain, state)

    monkeypatch.setattr(state_checking, "_reads_as_a_number", _reads)

    found = await async_unknown_states(hass, {(FANS, state) for state in listed})

    assert len(found) == len(listed)
    assert len(asked) < 10 * len(listed)


@pytest.mark.usefixtures("recorder_mock")
@pytest.mark.parametrize(
    "template",
    [
        "{{ states('sensor.fans', with_unit=True) == '5 fans' }}",
        "{{ states('sensor.fans', rounded=True) == 'five' }}",
        "{{ states.sensor.fans.state_with_unit == '5 fans' }}",
        "{{ states('sensor.fans') ~ ' fans' == '5 fans' }}",
        "{{ states('sensor.fans') | replace('5', 'five') == 'five' }}",
        "{{ states('sensor.fans')[:1] == 'H' }}",
        "{{ states('sensor.fans') | default('none') != 'none' }}",
    ],
)
async def test_text_made_from_the_state_is_fine(
    hass: HomeAssistant, template: str
) -> None:
    """Test what a template makes of the state can be text, and is not judged."""
    await _add_total(hass)

    assert not await async_unknown_states(hass, state_pairs_in_template(template))


# What its history says.


async def test_without_a_recorder_nothing_is_said(hass: HomeAssistant) -> None:
    """Test text is not reported when there is no history to agree."""
    await _add(hass, _Fans(state_class=SensorStateClass.TOTAL))

    assert not await async_unknown_states(hass, {(FANS, "Henk"), (FANS, "Unknown")})


@pytest.mark.usefixtures("recorder_mock")
async def test_sensor_that_was_text_before_is_left_alone(hass: HomeAssistant) -> None:
    """Test text in the history of a sensor means nothing is said at all.

    Not about that text, and not about any other.
    """
    hass.states.async_set(FANS, "Ingrid", {"restored": True})
    await async_wait_recording_done(hass)
    await _add_total(hass)

    assert not await async_unknown_states(hass, {(FANS, "Henk"), (FANS, "Ingrid")})


@pytest.mark.usefixtures("recorder_mock")
async def test_sensor_that_offered_options_before_is_left_alone(
    hass: HomeAssistant,
) -> None:
    """Test a sensor that was an enum once may be one again, so it is not judged."""
    sensor = await _add(
        hass, _Fans("5", device_class=SensorDeviceClass.ENUM, options=["5", "Henk"])
    )
    assert not await async_unknown_states(hass, {(FANS, "Henk")})

    sensor._attr_options = None  # noqa: SLF001
    sensor._attr_device_class = None  # noqa: SLF001
    sensor._attr_state_class = SensorStateClass.TOTAL  # noqa: SLF001
    sensor.show(6)
    await async_wait_recording_done(hass)

    assert not await async_unknown_states(hass, {(FANS, "Henk")})


@pytest.mark.usefixtures("recorder_mock")
async def test_state_written_over_from_outside_counts(hass: HomeAssistant) -> None:
    """Test a script writing text over the state of a sensor is taken in."""
    sensor = await _add_total(hass)
    assert await async_unknown_states(hass, {(FANS, "Henk")})

    hass.states.async_set(FANS, "Ingrid")
    assert not await async_unknown_states(hass, {(FANS, "Henk")})

    sensor.show(6)
    await async_wait_recording_done(hass)
    assert not await async_unknown_states(hass, {(FANS, "Henk")})


async def test_busy_sensor_gets_its_turn(
    recorder_mock: Recorder, hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a new number while the recorder is asked does not hold a finding up.

    Nor has the whole history to be read again because of it.
    """
    _ = recorder_mock
    sensor = await _add_total(hass)
    asked: list[dict[str, float | None]] = []
    original = state_checking._read_recorded_states  # noqa: SLF001

    def _read(hass: HomeAssistant, since: dict[str, float | None]) -> object:
        asked.append(dict(since))
        hass.loop.call_soon_threadsafe(sensor.show, 100 + len(asked))
        return original(hass, since)

    monkeypatch.setattr(state_checking, "_read_recorded_states", _read)

    assert await async_unknown_states(hass, {(FANS, "Henk")}) == {NEVER_HENK}
    assert await async_unknown_states(hass, {(FANS, "Henk")}) == {NEVER_HENK}
    assert [since[FANS] is None for since in asked] == [True, False]


@pytest.mark.usefixtures("recorder_mock")
async def test_numbers_of_the_history_are_not_kept(hass: HomeAssistant) -> None:
    """Test only text is remembered, not every number a sensor ever was."""
    sensor = await _add_total(hass)
    for value in range(6, 12):
        sensor.show(value)
    await async_wait_recording_done(hass)

    assert await async_unknown_states(hass, {(FANS, "Henk")}) == {NEVER_HENK}
    assert hass.data[state_checking.DATA_STATE_KNOWLEDGE][FANS].seen == set()

    hass.states.async_set(FANS, "Ingrid")
    sensor.show(12)
    await async_wait_recording_done(hass)

    assert not await async_unknown_states(hass, {(FANS, "Henk")})
    assert hass.data[state_checking.DATA_STATE_KNOWLEDGE][FANS].seen == {"Ingrid"}


async def test_text_shown_while_the_recorder_is_asked_counts(
    recorder_mock: Recorder, hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test text that came and went between the two looks is not missed."""
    _ = recorder_mock
    await _add_total(hass)
    original = state_checking.async_ask_in_time

    async def _ask(*args: Any) -> object:
        answer = await original(*args)
        hass.states.async_set(FANS, "Henk")
        hass.states.async_set(FANS, "5")
        return answer

    monkeypatch.setattr(state_checking, "async_ask_in_time", _ask)

    assert not await async_unknown_states(hass, {(FANS, "Henk")})


async def test_options_offered_while_the_recorder_is_asked_count(
    recorder_mock: Recorder, hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test options that came and went between the two looks are not missed."""
    _ = recorder_mock
    await _add_total(hass)
    original = state_checking.async_ask_in_time

    async def _ask(*args: Any) -> object:
        answer = await original(*args)
        offering = {"device_class": "enum", "options": ["5", "Henk"]}
        hass.states.async_set(FANS, "5", offering)
        hass.states.async_set(FANS, "5")
        return answer

    monkeypatch.setattr(state_checking, "async_ask_in_time", _ask)

    assert not await async_unknown_states(hass, {(FANS, "Henk")})


def _turn_into_an_enum(sensor: _Fans) -> None:
    """Have a sensor offer options, one of them a number in other letters."""
    sensor._attr_state_class = None  # noqa: SLF001
    sensor._attr_device_class = SensorDeviceClass.ENUM  # noqa: SLF001
    sensor._attr_options = ["5", "1E3"]  # noqa: SLF001
    sensor.show("5")


async def test_enum_while_the_recorder_is_asked_reads_the_numbers_after_all(
    recorder_mock: Recorder, hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test numbers left out of the history count once the sensor is an enum."""
    _ = recorder_mock
    # As if the recorder was asked a while after the last `1e3`.
    monkeypatch.setattr(state_checking, "NEWS_OVERLAP", timedelta(0))
    sensor = await _add_total(hass, "1e3")
    sensor.show("5")
    await async_wait_recording_done(hass)
    original = state_checking.async_ask_in_time

    async def _ask(*args: Any) -> object:
        _turn_into_an_enum(sensor)
        return await original(*args)

    with monkeypatch.context() as patched:
        patched.setattr(state_checking, "async_ask_in_time", _ask)
        await async_unknown_states(hass, {(FANS, "Henk")})

    await async_wait_recording_done(hass)

    assert not await async_unknown_states(hass, {(FANS, "1e3")})


@pytest.mark.usefixtures("recorder_mock")
async def test_enum_again_reads_the_numbers_after_all(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test the same for a state it was seen in before, which is no news."""
    monkeypatch.setattr(state_checking, "NEWS_OVERLAP", timedelta(0))
    sensor = await _add_total(hass, "1e3")
    sensor.show("5")
    await async_wait_recording_done(hass)
    assert await async_unknown_states(hass, {(FANS, "Henk")}) == {NEVER_HENK}
    hass.data[state_checking.DATA_STATE_KNOWLEDGE][FANS].seen.add("5")

    _turn_into_an_enum(sensor)
    await async_wait_recording_done(hass)

    assert not await async_unknown_states(hass, {(FANS, "1e3")})


# Looking again once it is no longer a number.


async def _looks(hass: HomeAssistant, sensor: _Fans, value: Any) -> int:
    """Return how many looks showing a value brings."""
    asked: list[None] = []
    stop = async_listen_for_awaited_states(
        hass, lambda: {FANS: frozenset({"Henk"})}, lambda: asked.append(None)
    )
    sensor.show(value)
    await hass.async_block_till_done()
    stop()
    return len(asked)


async def test_looks_again_once_a_sensor_is_no_longer_a_number(
    hass: HomeAssistant,
) -> None:
    """Test a sensor losing what made it a number brings a look, a number not."""
    sensor = await _add(hass, _Fans(state_class=SensorStateClass.TOTAL))
    assert not await _looks(hass, sensor, 6)
    assert not await _looks(hass, sensor, None)

    sensor._attr_state_class = None  # noqa: SLF001

    assert await _looks(hass, sensor, 7) == 1


async def test_looks_again_once_a_number_offers_options(hass: HomeAssistant) -> None:
    """Test a sensor turning into an enum brings one look, not one per update."""
    sensor = await _add(hass, _Fans("5", state_class=SensorStateClass.TOTAL))
    sensor._attr_state_class = None  # noqa: SLF001
    sensor._attr_device_class = SensorDeviceClass.ENUM  # noqa: SLF001
    sensor._attr_options = ["5", "6"]  # noqa: SLF001

    assert await _looks(hass, sensor, "6") == 1
    assert not await _looks(hass, sensor, "5")


async def test_looks_again_once_a_number_is_text(hass: HomeAssistant) -> None:
    """Test text written over the state brings a look, whichever text it is."""
    await _add(hass, _Fans(state_class=SensorStateClass.TOTAL))
    asked: list[None] = []
    stop = async_listen_for_awaited_states(
        hass, lambda: {FANS: frozenset({"Henk"})}, lambda: asked.append(None)
    )

    hass.states.async_set(FANS, "Ingrid")
    await hass.async_block_till_done()
    stop()

    assert len(asked) == 1


async def test_a_reload_halfway_brings_no_look(hass: HomeAssistant) -> None:
    """Test a sensor that is gone for a moment is not taken as no number."""
    sensor = await _add(hass, _Fans(state_class=SensorStateClass.TOTAL))
    await sensor.async_remove()
    asked: list[None] = []
    stop = async_listen_for_awaited_states(
        hass, lambda: {FANS: frozenset({"Henk"})}, lambda: asked.append(None)
    )

    hass.states.async_set(FANS, "unavailable", {"restored": True})
    await hass.async_block_till_done()
    stop()

    assert not asked
