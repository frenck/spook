"""Tests for the sensors of Spook's happiness.

Their entity IDs, unique IDs and attribute names are what people put on
dashboards and in automations, so they are pinned here exactly.
"""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.components.sensor import (
    ATTR_OPTIONS,
    SensorEntityCapabilityAttribute,
)
from homeassistant.const import (
    ATTR_DEVICE_CLASS,
    ATTR_FRIENDLY_NAME,
    ATTR_ICON,
    ATTR_UNIT_OF_MEASUREMENT,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
    Platform,
)
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_send

from custom_components import spook
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.happiness import sensor as happiness_sensor
from custom_components.spook.happiness.catalogue import (
    CHECKS,
    HOME_ASSISTANT_AGE,
    MODEL_VERSION,
    Lens,
)
from custom_components.spook.happiness.gathering import (
    SIGNAL_HAPPINESS_CHANGED,
    async_get_happiness,
)
from custom_components.spook.happiness.model import measure_happiness
from custom_components.spook.happiness.readings import (
    CheckState,
    Reading,
    age_reading,
)
from custom_components.spook.repairs import RepairSetupState
from tests.happiness.happiness_helpers import pass_time

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant, State

    from custom_components.spook.happiness.model import Happiness

pytestmark = pytest.mark.usefixtures("skip_dependency_setup")

# The names that ship, by unique ID. Forever, once released.
ENTITY_IDS = {
    "happiness_overall": "sensor.spook_happiness",
    "happiness_mood": "sensor.spook_mood",
    "happiness_configuration": "sensor.spook_happiness_configuration",
    "happiness_reliable": "sensor.spook_happiness_reliable",
    "happiness_up_to_date": "sensor.spook_happiness_up_to_date",
    "happiness_recoverable": "sensor.spook_happiness_recoverable",
    "happiness_secure": "sensor.spook_happiness_secure",
    "happiness_system": "sensor.spook_happiness_system",
}
LENS_SENSORS = {lens: f"sensor.spook_happiness_{lens}" for lens in Lens}

COUNTS = {
    "checks_passed",
    "checks_failed",
    "checks_off",
    "checks_ignored",
    "checks_could_not_look",
    "checks_nothing_to_look_at",
    "findings_ignored",
}

PASSED = Reading(CheckState.PASSED)
FAILED = Reading(CheckState.FAILED)
NOT_LOOKED = Reading(CheckState.COULD_NOT_LOOK)


class _NoRepairs:
    """A repair manager with no rules, set up from the start."""

    setup_state = RepairSetupState.SET_UP
    repairs: frozenset[Any] = frozenset()
    rules: dict[str, Any] = {}

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the repair manager."""
        self.hass = hass

    async def async_setup(self, *, spread_first_inspections: bool = False) -> None:
        """Set up no repairs."""

    async def async_on_unload(self) -> None:
        """Unload no repairs."""

    def async_note_the_unload(self) -> None:
        """Note an unload, with no rules to stop."""


class _NoServices:
    """A service manager that registers no actions."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the service manager."""
        self.hass = hass

    async def async_setup(self) -> None:
        """Set up no actions."""

    def async_on_unload(self) -> None:
        """Unload no actions."""


@pytest.fixture(name="spook_entry")
def fixture_spook_entry(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> MockConfigEntry:
    """Have Spook ready to set up, with its real sensor platform and little else.

    The actions and the repairs stay out: setting them up takes long, and
    the sensors only follow the happiness, whatever it is made of.
    """
    monkeypatch.setattr(spook, "PLATFORMS", [Platform.SENSOR])
    monkeypatch.setattr(spook, "link_sub_integrations", lambda _hass: set())
    monkeypatch.setattr(spook, "SpookServiceManager", _NoServices)
    monkeypatch.setattr(spook, "SpookRepairManager", _NoRepairs)

    # Set up alongside Spook as its dependencies, which these tests skip.
    hass.config.components.update({"homeassistant", "repairs"})

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    return entry


async def _set_up(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    """Set Spook up."""
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()


def _happiness(**readings: Reading) -> Happiness:
    """Return the happiness with a home where every check passes but these."""
    home = {check.key: PASSED for check in CHECKS}
    home[HOME_ASSISTANT_AGE] = age_reading(0)

    return measure_happiness(home | readings)


async def _send(hass: HomeAssistant, happiness: Happiness) -> None:
    """Send a new happiness, the way the gathering does."""
    async_dispatcher_send(hass, SIGNAL_HAPPINESS_CHANGED, happiness)
    await hass.async_block_till_done()


def _state(hass: HomeAssistant, entity_id: str) -> State:
    """Return the state of an entity, which has to be there."""
    state = hass.states.get(entity_id)
    assert state is not None, f"{entity_id} is not there"
    return state


def _happiness_entities(hass: HomeAssistant, entry: MockConfigEntry) -> dict[str, str]:
    """Return the happiness entities of Spook in the registry, by unique ID."""
    return {
        entity.unique_id: entity.entity_id
        for entity in er.async_entries_for_config_entry(
            er.async_get(hass), entry.entry_id
        )
        if entity.unique_id.startswith("happiness_")
    }


async def test_the_names_that_ship(
    hass: HomeAssistant, spook_entry: MockConfigEntry
) -> None:
    """Test a fresh install gets exactly the entity IDs and unique IDs decided.

    All on one device of their own, and none of them diagnostic: they are
    what people put on a dashboard.
    """
    await _set_up(hass, spook_entry)

    assert _happiness_entities(hass, spook_entry) == ENTITY_IDS

    entity_registry = er.async_get(hass)
    device_registry = dr.async_get(hass)
    devices = [
        device
        for device in dr.async_entries_for_config_entry(
            device_registry, spook_entry.entry_id
        )
        if (DOMAIN, "happiness") in device.identifiers
    ]
    assert len(devices) == 1
    device = devices[0]
    assert device.name == "Happiness"
    assert device.entry_type is dr.DeviceEntryType.SERVICE

    for entity_id in ENTITY_IDS.values():
        entity = entity_registry.async_get(entity_id)
        assert entity is not None
        assert entity.device_id == device.id, entity_id
        assert entity.entity_category is None, entity_id

    friendly_names = {
        entity_id: _state(hass, entity_id).attributes[ATTR_FRIENDLY_NAME]
        for entity_id in ENTITY_IDS.values()
    }
    assert friendly_names == {
        "sensor.spook_happiness": "Happiness",
        "sensor.spook_mood": "Happiness Mood",
        "sensor.spook_happiness_configuration": "Happiness Configuration",
        "sensor.spook_happiness_reliable": "Happiness Reliable",
        "sensor.spook_happiness_up_to_date": "Happiness Up to date",
        "sensor.spook_happiness_recoverable": "Happiness Recoverable",
        "sensor.spook_happiness_secure": "Happiness Secure",
        "sensor.spook_happiness_system": "Happiness System",
    }


async def test_the_scores_are_percentages(
    hass: HomeAssistant, spook_entry: MockConfigEntry
) -> None:
    """Test the number and every lens score is a percentage, measured."""
    await _set_up(hass, spook_entry)

    for entity_id in ("sensor.spook_happiness", *LENS_SENSORS.values()):
        attributes = _state(hass, entity_id).attributes
        assert attributes[ATTR_UNIT_OF_MEASUREMENT] == "%", entity_id
        assert (
            attributes[SensorEntityCapabilityAttribute.STATE_CLASS] == "measurement"
        ), entity_id
        assert ATTR_DEVICE_CLASS not in attributes, entity_id


async def test_the_mood_is_one_of_five(
    hass: HomeAssistant, spook_entry: MockConfigEntry
) -> None:
    """Test the mood is an enum of the five moods, in their order.

    An enum, so Home Assistant translates it and a state trigger can use it.
    """
    await _set_up(hass, spook_entry)

    attributes = _state(hass, "sensor.spook_mood").attributes
    assert attributes[ATTR_DEVICE_CLASS] == "enum"
    assert attributes[ATTR_OPTIONS] == [
        "over_the_moon",
        "happy",
        "okay",
        "uneasy",
        "spooked",
    ]
    assert ATTR_UNIT_OF_MEASUREMENT not in attributes
    assert SensorEntityCapabilityAttribute.STATE_CLASS not in attributes


async def test_unknown_until_there_is_a_word(
    hass: HomeAssistant, spook_entry: MockConfigEntry
) -> None:
    """Test every sensor is unknown before the home settled, not unavailable.

    Spook is there, it only has nothing to say yet. And without a score
    there is nothing to say what it is made of either.
    """
    await _set_up(hass, spook_entry)
    assert async_get_happiness(hass) is None

    for entity_id in ENTITY_IDS.values():
        state = _state(hass, entity_id)
        assert state.state == STATE_UNKNOWN, entity_id
        assert not COUNTS & state.attributes.keys(), entity_id
        assert "model_version" not in state.attributes, entity_id
        assert "failed" not in state.attributes, entity_id

    assert _state(hass, "sensor.spook_mood").attributes[ATTR_ICON] == (
        "mdi:emoticon-outline"
    )


async def test_the_sensors_follow_the_happiness(
    hass: HomeAssistant, spook_entry: MockConfigEntry
) -> None:
    """Test a new happiness shows on every sensor, with what it is made of."""
    await _set_up(hass, spook_entry)

    # Low disk space caps the number at 74. An integration missing is
    # ignored, with two findings, so it leaves the reliable lens: a retrying
    # integration costs it 1 point of 15.
    await _send(
        hass,
        _happiness(
            low_disk_space=FAILED,
            integration_retrying=FAILED,
            integration_missing=Reading(CheckState.IGNORED, findings_ignored=2),
        ),
    )

    overall = _state(hass, "sensor.spook_happiness")
    assert overall.state == "74"
    assert {
        key: value
        for key, value in overall.attributes.items()
        if key in COUNTS or key == "model_version"
    } == {
        "model_version": MODEL_VERSION,
        "checks_passed": len([check for check in CHECKS if not check.noticed]) - 3,
        "checks_failed": 2,
        "checks_off": 0,
        "checks_ignored": 1,
        "checks_could_not_look": 0,
        "checks_nothing_to_look_at": 0,
        "findings_ignored": 2,
    }
    assert "failed" not in overall.attributes

    mood = _state(hass, "sensor.spook_mood")
    assert mood.state == "uneasy"
    assert mood.attributes[ATTR_ICON] == "mdi:emoticon-confused"
    assert not COUNTS & mood.attributes.keys()
    assert "model_version" not in mood.attributes

    reliable = _state(hass, "sensor.spook_happiness_reliable")
    assert reliable.state == "93"
    assert {
        key: value
        for key, value in reliable.attributes.items()
        if key in COUNTS or key in {"model_version", "failed"}
    } == {
        "model_version": MODEL_VERSION,
        "checks_passed": 6,
        "checks_failed": 1,
        "checks_off": 0,
        "checks_ignored": 1,
        "checks_could_not_look": 0,
        "checks_nothing_to_look_at": 0,
        "findings_ignored": 2,
        "failed": ["integration_retrying"],
    }

    system = _state(hass, "sensor.spook_happiness_system")
    assert system.state == "81"
    assert system.attributes["failed"] == ["low_disk_space"]

    up_to_date = _state(hass, "sensor.spook_happiness_up_to_date")
    assert up_to_date.state == "100"
    assert up_to_date.attributes["failed"] == []

    # Fixed again: the sensors follow the next one too.
    await _send(hass, _happiness())
    assert _state(hass, "sensor.spook_happiness").state == "100"
    assert _state(hass, "sensor.spook_mood").state == "over_the_moon"
    assert _state(hass, "sensor.spook_mood").attributes[ATTR_ICON] == (
        "mdi:emoticon-excited"
    )
    assert _state(hass, "sensor.spook_happiness_system").attributes["failed"] == []


async def test_a_lens_with_nothing_that_counts_is_unknown(
    hass: HomeAssistant, spook_entry: MockConfigEntry
) -> None:
    """Test a lens that could not look at all has no score, and says why.

    Unknown, not 0 and not unavailable: nothing in it counts. The counts
    are still there, as they are what tells it apart from a lens at 0.
    """
    await _set_up(hass, spook_entry)

    secure = [check.key for check in CHECKS if check.lens is Lens.SECURE]
    await _send(hass, _happiness(**dict.fromkeys(secure, NOT_LOOKED)))

    state = _state(hass, "sensor.spook_happiness_secure")
    assert state.state == STATE_UNKNOWN
    assert state.attributes["checks_could_not_look"] == len(secure)
    assert state.attributes["checks_passed"] == 0
    assert state.attributes["failed"] == []

    assert _state(hass, "sensor.spook_happiness").state == "100"


async def test_no_number_and_no_mood_when_nothing_counts(
    hass: HomeAssistant, spook_entry: MockConfigEntry
) -> None:
    """Test a home where nothing could look has no number, and no mood."""
    await _set_up(hass, spook_entry)

    await _send(hass, measure_happiness({}))

    overall = _state(hass, "sensor.spook_happiness")
    assert overall.state == STATE_UNKNOWN
    assert overall.attributes["checks_could_not_look"] == len(
        [check for check in CHECKS if not check.noticed]
    )

    mood = _state(hass, "sensor.spook_mood")
    assert mood.state == STATE_UNKNOWN
    assert mood.attributes[ATTR_ICON] == "mdi:emoticon-outline"

    for entity_id in LENS_SENSORS.values():
        assert _state(hass, entity_id).state == STATE_UNKNOWN, entity_id


async def test_a_sensor_added_later_starts_from_the_happiness_there_is(
    hass: HomeAssistant,
    spook_entry: MockConfigEntry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a sensor added after the happiness was worked out shows it at once.

    The signal only comes when the happiness moves, which can be hours.
    """
    happiness = _happiness(low_disk_space=FAILED)
    monkeypatch.setattr(
        happiness_sensor, "async_get_happiness", lambda _hass: happiness
    )

    await _set_up(hass, spook_entry)

    assert _state(hass, "sensor.spook_happiness").state == "74"
    assert _state(hass, "sensor.spook_mood").state == "uneasy"
    assert _state(hass, "sensor.spook_happiness_system").attributes["failed"] == [
        "low_disk_space"
    ]


async def test_the_sensors_show_the_happiness_spook_gathered(
    hass: HomeAssistant,
    spook_entry: MockConfigEntry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the sensors pick up what the real gathering works out, once settled."""
    await _set_up(hass, spook_entry)

    for _ in range(10):
        await pass_time(hass, freezer, timedelta(seconds=15))

    happiness = async_get_happiness(hass)
    assert happiness is not None, "the home never settled"
    assert happiness.number is not None

    assert _state(hass, "sensor.spook_happiness").state == str(happiness.number)
    assert _state(hass, "sensor.spook_mood").state == str(happiness.mood)
    for lens, entity_id in LENS_SENSORS.items():
        score = happiness.lenses[lens].score
        expected = STATE_UNKNOWN if score is None else str(score)
        assert _state(hass, entity_id).state == expected, entity_id


async def test_a_reload_keeps_the_sensors(
    hass: HomeAssistant, spook_entry: MockConfigEntry
) -> None:
    """Test a reload of Spook brings the same sensors back, not new ones.

    A reload removes every entity of the entry and adds it again. One that
    did not come back would stay behind unavailable and restored, and one
    that came back under a new unique ID would get `_2` on its entity ID.
    """
    await _set_up(hass, spook_entry)
    await _send(hass, _happiness(low_disk_space=FAILED))
    assert _state(hass, "sensor.spook_happiness").state == "74"

    assert await hass.config_entries.async_reload(spook_entry.entry_id)
    await hass.async_block_till_done()

    assert _happiness_entities(hass, spook_entry) == ENTITY_IDS
    for entity_id in ENTITY_IDS.values():
        state = _state(hass, entity_id)
        assert state.state != STATE_UNAVAILABLE, entity_id
        assert not state.attributes.get("restored"), entity_id

        # Gathering starts over with Spook, so it has no word yet.
        assert state.state == STATE_UNKNOWN, entity_id

    # And the sensors that came back follow it again.
    await _send(hass, _happiness(low_disk_space=FAILED))
    assert _state(hass, "sensor.spook_happiness").state == "74"
    assert _state(hass, "sensor.spook_mood").state == "uneasy"
