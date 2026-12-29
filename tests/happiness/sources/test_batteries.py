"""Tests for how Spook's happiness reads the batteries of the home.

Each pins what Home Assistant does, not only what the reader does with it:
the device classes its own battery conditions read, the one low number in
Core, and what a battery entity looks like while its integration reloads.
"""

from __future__ import annotations

from datetime import timedelta
from fractions import Fraction
from pathlib import Path
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    MockPlatform,
    mock_config_flow,
    mock_integration,
    mock_platform,
)

from homeassistant import const as ha_const
from homeassistant.components.battery.condition import (
    BATTERY_CHARGING_DOMAIN_SPECS,
    BATTERY_LOW_DOMAIN_SPECS,
    BATTERY_PERCENTAGE_DOMAIN_SPECS,
)
from homeassistant.components.sensor import (
    DEVICE_CLASS_UNITS,
    SensorDeviceClass,
    SensorEntity,
)
from homeassistant.config_entries import ConfigEntryState, ConfigFlow
from homeassistant.const import (
    ATTR_RESTORED,
    EVENT_HOMEASSISTANT_FINAL_WRITE,
    PERCENTAGE,
    STATE_OFF,
    STATE_ON,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
    EntityCategory,
    Platform,
)
from homeassistant.helpers import (
    device_registry as dr,
    entity_registry as er,
    label_registry as lr,
)
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.util import dt as dt_util

from custom_components.spook.happiness.catalogue import (
    CHECKS_BY_KEY,
    WEIGHT_AMISS,
    Lens,
)
from custom_components.spook.happiness.lasts import (
    DATA_HAPPINESS_LASTS,
    STORAGE_KEY,
    Lasts,
    async_load_lasts,
)
from custom_components.spook.happiness.readings import CheckState, Reading
from custom_components.spook.happiness.sources.batteries import (
    LOW_BATTERIES,
    async_battery_devices,
    async_devices_on_battery,
    async_read_batteries,
)
from custom_components.spook.base.settings import (
    DEFAULT_LOW_BATTERY_LEVEL,
    HAPPINESS_COUNTS_AFTER_HOURS,
    LOW_BATTERY_LEVEL,
    async_get_settings,
)

from custom_components.spook.energy_dashboard.home_batteries import (
    async_setup_home_batteries,
)
from custom_components.spook.issues.exclusions import async_label_id

from tests.battery_device_helpers import (
    HELIOS,
    SOLIS,
    SOLIS_LEVELS,
    BatteryDeviceParts,
    add_battery_device,
    async_follow_exclusions,
)
from tests.home_battery_helpers import async_make_home_battery

if TYPE_CHECKING:
    from collections.abc import Iterator

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

FAILED = Reading(CheckState.FAILED)
PASSED = Reading(CheckState.PASSED)
NOTHING_TO_LOOK_AT = Reading(CheckState.NOTHING_TO_LOOK_AT)

A_DAY = timedelta(hours=24)

# Where the devices of these tests come from.
THINGS = "things"

# An integration with battery sensors, set up and reloaded for real.
PILE = "pile"
REMOTES = ("living-room", "bedroom")

_COMPONENTS = Path(ha_const.__file__).parent / "components"


@pytest.fixture(name="entry")
def fixture_entry(hass: HomeAssistant) -> MockConfigEntry:
    """Provide the config entry the devices of a test belong to."""
    entry = MockConfigEntry(domain=THINGS)
    entry.add_to_hass(hass)
    return entry


def _device(hass: HomeAssistant, entry: MockConfigEntry, name: str) -> str:
    """Add a device, and return its ID."""
    return (
        dr.async_get(hass)
        .async_get_or_create(
            config_entry_id=entry.entry_id, identifiers={(THINGS, name)}
        )
        .id
    )


def _entity(  # noqa: PLR0913  # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    device_id: str | None,
    domain: str,
    key: str,
    state: str | None,
    *,
    device_class: str | None = None,
    platform: str = THINGS,
    **kwargs: Any,
) -> str:
    """Add an entity of a device with a state, and return its entity ID."""
    entity_id = (
        er.async_get(hass)
        .async_get_or_create(
            domain,
            platform,
            key,
            device_id=device_id,
            original_device_class=device_class,
            **kwargs,
        )
        .entity_id
    )
    if state is not None:
        hass.states.async_set(entity_id, state)
    return entity_id


def _level(
    hass: HomeAssistant, device_id: str | None, level: str, **kwargs: Any
) -> str:
    """Add a battery level sensor to a device."""
    return _entity(
        hass,
        device_id,
        Platform.SENSOR,
        f"{device_id}-level",
        level,
        device_class=SensorDeviceClass.BATTERY,
        unit_of_measurement=PERCENTAGE,
        **kwargs,
    )


def _low(hass: HomeAssistant, device_id: str, state: str, **kwargs: Any) -> str:
    """Add a battery low binary sensor to a device."""
    return _entity(
        hass,
        device_id,
        Platform.BINARY_SENSOR,
        f"{device_id}-low",
        state,
        device_class="battery",
        **kwargs,
    )


def _batteries_at(
    hass: HomeAssistant, entry: MockConfigEntry, *levels: str
) -> list[str]:
    """Add a device with a battery at each level, and return the batteries."""
    return [
        _level(hass, _device(hass, entry, f"device-{number}"), level)
        for number, level in enumerate(levels)
    ]


def _read(hass: HomeAssistant, lasts: Lasts) -> Reading:
    """Return what the battery check found."""
    return async_read_batteries(hass, lasts)[LOW_BATTERIES]


def test_the_check_is_a_reliable_one_of_the_catalogue() -> None:
    """Test the reader is for a check the catalogue has, in its lens."""
    check = CHECKS_BY_KEY[LOW_BATTERIES]

    assert check.lens is Lens.RELIABLE
    assert check.weight == WEIGHT_AMISS


def test_home_assistant_reads_batteries_the_same_way() -> None:
    """Test the device classes are the ones Home Assistant's conditions read.

    A low battery is a binary sensor, a level a sensor in percent, and
    charging a binary sensor of its own.
    """
    assert BATTERY_LOW_DOMAIN_SPECS[Platform.BINARY_SENSOR].device_class == "battery"
    assert (
        BATTERY_CHARGING_DOMAIN_SPECS[Platform.BINARY_SENSOR].device_class
        == "battery_charging"
    )
    assert BATTERY_PERCENTAGE_DOMAIN_SPECS[Platform.SENSOR].device_class == "battery"
    assert DEVICE_CLASS_UNITS[SensorDeviceClass.BATTERY] == {PERCENTAGE}


def test_twenty_percent_is_the_number_in_core() -> None:
    """Test 20 percent is HomeKit's low battery threshold.

    Read off the file: HomeKit needs a library the tests do not install.
    """
    homekit_const = (_COMPONENTS / "homekit" / "const.py").read_text()

    assert (
        f"DEFAULT_LOW_BATTERY_THRESHOLD = {DEFAULT_LOW_BATTERY_LEVEL}\n"
        in homekit_const
    )


async def test_no_battery_devices_is_nothing_to_look_at(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    """Test a home without batteries has none to judge."""
    _entity(hass, _device(hass, entry, "lamp"), Platform.LIGHT, "lamp", STATE_ON)

    assert _read(hass, Lasts(hass)) == NOTHING_TO_LOOK_AT


async def test_low_counts_after_a_day(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, entry: MockConfigEntry
) -> None:
    """Test a battery at 20 percent or lower counts once low for a day."""
    _batteries_at(hass, entry, "20", "5", "21", "80", "100")
    lasts = Lasts(hass)

    assert _read(hass, lasts) == PASSED

    freezer.tick(A_DAY - timedelta(minutes=1))
    assert _read(hass, lasts) == PASSED

    freezer.tick(timedelta(minutes=1))
    assert _read(hass, lasts) == Reading(CheckState.FAILED, credit=Fraction(3, 5))


async def test_low_shows_when_it_counts_before_it_does(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, entry: MockConfigEntry
) -> None:
    """Test a low battery says when it counts, from the moment it is low."""
    _batteries_at(hass, entry, "20", "5", "21", "80", "100")
    lasts = Lasts(hass)
    counts_at = dt_util.utcnow() + A_DAY

    assert _read(hass, lasts).waiting == (counts_at, counts_at)

    freezer.tick(A_DAY)
    reading = _read(hass, lasts)
    assert reading == Reading(CheckState.FAILED, credit=Fraction(3, 5))
    assert not reading.waiting


async def test_one_low_of_a_few_never_says_when_it_counts(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, entry: MockConfigEntry
) -> None:
    """Test the one low battery of fewer than five is shown, without a time.

    Alone it never counts, so it never gets a time, and it stays shown
    once its hours are up. A second one makes both count, once it lasted.
    """
    _batteries_at(hass, entry, "5", "80", "100")
    lasts = Lasts(hass)

    assert _read(hass, lasts).waiting == (None,)

    freezer.tick(A_DAY)
    reading = _read(hass, lasts)
    assert reading == PASSED
    assert reading.waiting == (None,)

    _batteries_at(hass, entry, "5", "3", "100")
    fails_at = dt_util.utcnow() + A_DAY
    assert _read(hass, lasts).waiting == (fails_at, fails_at)


async def test_two_low_of_a_few_count_when_the_second_does(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, entry: MockConfigEntry
) -> None:
    """Test two low batteries of fewer than five both wait for the second.

    Of a few, the check fails once two have lasted, not one: the first
    keeps waiting, shown, until the second's hours are up.
    """
    _batteries_at(hass, entry, "5", "80", "100")
    lasts = Lasts(hass)
    _read(hass, lasts)

    freezer.tick(timedelta(hours=12))
    _batteries_at(hass, entry, "5", "3", "100")
    fails_at = dt_util.utcnow() + A_DAY
    assert _read(hass, lasts).waiting == (fails_at, fails_at)

    freezer.tick(timedelta(hours=12))
    reading = _read(hass, lasts)
    assert reading == PASSED
    assert reading.waiting == (fails_at, fails_at)
    # The first has lasted, and still does not count: neither does.
    assert [thing.counts for thing in reading.found] == [False, False]

    freezer.tick(timedelta(hours=12))
    reading = _read(hass, lasts)
    assert reading == Reading(CheckState.FAILED)
    assert not reading.waiting
    assert [thing.counts for thing in reading.found] == [True, True]

    # A third, low since now, is one of the few that fail it together.
    _batteries_at(hass, entry, "5", "3", "4")
    reading = _read(hass, lasts)
    assert [thing.counts for thing in reading.found] == [True, True, True]


async def test_low_is_the_level_somebody_set(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, entry: MockConfigEntry
) -> None:
    """Test a battery is low at or below the level set for Spook, not at 20."""
    async_get_settings(hass).async_set_numbers({LOW_BATTERY_LEVEL: 30})
    _batteries_at(hass, entry, "30", "25", "31", "80", "100")
    lasts = Lasts(hass)

    assert _read(hass, lasts) == PASSED

    freezer.tick(A_DAY)
    assert _read(hass, lasts) == Reading(CheckState.FAILED, credit=Fraction(3, 5))


async def test_low_counts_after_the_hours_somebody_set(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, entry: MockConfigEntry
) -> None:
    """Test a low battery counts after the hours set, and a change counts at once."""
    async_get_settings(hass).async_set_numbers({HAPPINESS_COUNTS_AFTER_HOURS: 48})
    _batteries_at(hass, entry, "5", "5", "90", "90", "90")
    lasts = Lasts(hass)
    _read(hass, lasts)

    # A day is not enough any more.
    freezer.tick(A_DAY)
    assert _read(hass, lasts) == PASSED

    freezer.tick(timedelta(hours=23, minutes=59))
    assert _read(hass, lasts) == PASSED

    freezer.tick(timedelta(minutes=1))
    assert _read(hass, lasts) == Reading(CheckState.FAILED, credit=Fraction(3, 5))

    # The timers count from when the batteries were first seen low, not from
    # the change: longer passes again, shorter fails at once.
    async_get_settings(hass).async_set_numbers({HAPPINESS_COUNTS_AFTER_HOURS: 72})
    assert _read(hass, lasts) == PASSED

    async_get_settings(hass).async_set_numbers({HAPPINESS_COUNTS_AFTER_HOURS: 1})
    assert _read(hass, lasts) == Reading(CheckState.FAILED, credit=Fraction(3, 5))


async def test_low_counts_at_once_with_no_hours(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    """Test at 0 hours a low battery counts at the first look."""
    async_get_settings(hass).async_set_numbers({HAPPINESS_COUNTS_AFTER_HOURS: 0})
    _batteries_at(hass, entry, "5", "90", "90", "90", "90")

    assert _read(hass, Lasts(hass)) == Reading(CheckState.FAILED, credit=Fraction(4, 5))


async def test_fewer_than_five_fail_on_more_than_one(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, entry: MockConfigEntry
) -> None:
    """Test one low battery of three is no third of a home, and two fail it."""
    _, second, _ = _batteries_at(hass, entry, "10", "90", "90")
    lasts = Lasts(hass)
    _read(hass, lasts)
    freezer.tick(A_DAY)

    assert _read(hass, lasts) == PASSED

    hass.states.async_set(second, "10")
    _read(hass, lasts)
    freezer.tick(A_DAY)

    assert _read(hass, lasts) == FAILED


async def test_the_binary_sensor_decides(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, entry: MockConfigEntry
) -> None:
    """Test a device's own word on its battery goes over its level."""
    says_fine = _device(hass, entry, "says-fine")
    _level(hass, says_fine, "5")
    _low(hass, says_fine, STATE_OFF)
    says_low = _device(hass, entry, "says-low")
    _level(hass, says_low, "90")
    says_low_sensor = _low(hass, says_low, STATE_ON)
    only_says_low = _device(hass, entry, "only-says-low")
    _low(hass, only_says_low, STATE_ON)
    lasts = Lasts(hass)
    _read(hass, lasts)
    freezer.tick(A_DAY)

    # Two of three low is more than one.
    assert _read(hass, lasts) == FAILED

    hass.states.async_set(says_low_sensor, STATE_OFF)
    assert _read(hass, lasts) == PASSED


@pytest.mark.parametrize(
    "rechargeable",
    [
        pytest.param(
            lambda hass, device_id: _level(hass, device_id, "5", platform="mobile_app"),
            id="a phone",
        ),
        pytest.param(
            lambda hass, device_id: (
                _level(hass, device_id, "5"),
                _entity(
                    hass,
                    device_id,
                    Platform.BINARY_SENSOR,
                    f"{device_id}-charging",
                    STATE_OFF,
                    device_class="battery_charging",
                ),
            ),
            id="a charging sensor",
        ),
        pytest.param(
            lambda hass, device_id: (
                _level(hass, device_id, "5"),
                _entity(
                    hass, device_id, Platform.VACUUM, f"{device_id}-robot", "docked"
                ),
            ),
            id="a vacuum",
        ),
        pytest.param(
            lambda hass, device_id: (
                _level(hass, device_id, "5"),
                _entity(
                    hass,
                    device_id,
                    Platform.LAWN_MOWER,
                    f"{device_id}-mower",
                    "docked",
                    disabled_by=er.RegistryEntryDisabler.USER,
                ),
            ),
            id="a disabled mower",
        ),
    ],
)
async def test_a_rechargeable_is_left_out(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    entry: MockConfigEntry,
    rechargeable: Any,
) -> None:
    """Test a device that charges is not judged at all.

    A phone is low every day. Counted, two low of two would fail; left out,
    one low of one does not.
    """
    _batteries_at(hass, entry, "5")
    rechargeable(hass, _device(hass, entry, "rechargeable"))
    lasts = Lasts(hass)
    _read(hass, lasts)
    freezer.tick(A_DAY)

    assert _read(hass, lasts) == PASSED


async def test_only_a_rechargeable_is_nothing_to_look_at(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    """Test a home whose only battery is a phone has no battery to judge."""
    _level(hass, _device(hass, entry, "phone"), "5", platform="mobile_app")

    assert _read(hass, Lasts(hass)) == NOTHING_TO_LOOK_AT


async def test_a_home_battery_is_never_low(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, entry: MockConfigEntry
) -> None:
    """Test the battery of the energy dashboard is left out, at 5 percent too.

    It is run down on purpose. A battery at 5 percent next to it is still
    low: one of five fails, where one of six would have been counted.
    """
    _batteries_at(hass, entry, "5", "90", "90", "90", "90")
    home_battery = _device(hass, entry, "home-battery")
    _level(hass, home_battery, "5")
    await async_make_home_battery(hass, home_battery)
    lasts = Lasts(hass)
    _read(hass, lasts)
    freezer.tick(A_DAY)

    assert _read(hass, lasts) == Reading(CheckState.FAILED, credit=Fraction(4, 5))


async def test_only_a_home_battery_is_nothing_to_look_at(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    """Test a home whose only battery is the energy dashboard's has none to judge."""
    home_battery = _device(hass, entry, "home-battery")
    _level(hass, home_battery, "5")
    await async_make_home_battery(hass, home_battery)

    assert _read(hass, Lasts(hass)) == NOTHING_TO_LOOK_AT


@pytest.mark.parametrize("parts", [SOLIS, HELIOS], ids=["solis", "helios"])
async def test_an_energy_system_is_never_low(
    hass: HomeAssistant, parts: BatteryDeviceParts
) -> None:
    """Test the devices of #3179 and #3181 are not judged, without a dashboard."""
    add_battery_device(hass, parts)
    await async_setup_home_batteries(hass)

    assert _read(hass, Lasts(hass)) == NOTHING_TO_LOOK_AT


async def test_levels_that_may_be_limits_say_nothing(hass: HomeAssistant) -> None:
    """Test a device with several main levels is not judged: nobody can tell.

    The sensors of #3179, without anything that says it is an inverter.
    """
    add_battery_device(
        hass,
        BatteryDeviceParts("somebody", SOLIS_LEVELS),
    )
    await async_setup_home_batteries(hass)

    assert _read(hass, Lasts(hass)) == NOTHING_TO_LOOK_AT


async def test_one_empty_pack_of_two_is_low(hass: HomeAssistant) -> None:
    """Test a lock with two packs is low when one is: both are its own.

    Home Assistant has an integration put the battery a device runs on
    under its diagnostics. That holds for every pack of it.
    """
    lock = add_battery_device(
        hass,
        BatteryDeviceParts(
            "matter",
            {"node-1-battery": "90", "node-2-battery": "5"},
            category=EntityCategory.DIAGNOSTIC,
        ),
    )
    await async_setup_home_batteries(hass)

    (found,) = _read(hass, Lasts(hass)).found
    assert found.thing_id == lock


async def test_a_meter_on_batteries_still_runs_low(hass: HomeAssistant) -> None:
    """Test an energy meter that runs on a battery is low when that is."""
    meter = add_battery_device(
        hass,
        BatteryDeviceParts(
            "iometer",
            {"1234_battery_level": "5"},
            {"1234_power": "power", "1234_total_consumption": "energy"},
        ),
    )
    await async_setup_home_batteries(hass)

    (found,) = _read(hass, Lasts(hass)).found
    assert found.thing_id == meter


async def test_a_skipped_battery_is_not_read(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    """Test what is skipped or labelled is no battery, at once and until it is back.

    The entity, its device, or the device that one is part of.
    """
    await async_follow_exclusions(hass)
    label_id = async_label_id(hass)
    assert label_id is not None
    devices, entities = dr.async_get(hass), er.async_get(hass)
    settings = async_get_settings(hass)
    remote = _device(hass, entry, "remote")
    level = _level(hass, remote, "5")
    part = devices.async_get_or_create_child(
        config_entry_id=entry.entry_id,
        identifiers={(THINGS, "keypad")},
        parent_device_id=remote,
    ).id
    _entity(
        hass,
        part,
        Platform.SENSOR,
        "keypad-level",
        "5",
        device_class="battery",
        unit_of_measurement=PERCENTAGE,
    )

    async def judged() -> set[str]:
        await hass.async_block_till_done()
        return set(async_battery_devices(hass))

    assert await judged() == {remote, part}

    settings.async_add_exclusion("entity", level)
    assert await judged() == {part}
    settings.async_remove_exclusion("entity", level)
    assert await judged() == {remote, part}

    settings.async_add_exclusion("device", remote)
    assert await judged() == set()
    settings.async_remove_exclusion("device", remote)
    assert await judged() == {remote, part}

    entities.async_update_entity(level, labels={label_id})
    assert await judged() == {part}
    entities.async_update_entity(level, labels=set())

    devices.async_update_device(remote, labels={label_id})
    assert await judged() == set()

    # Deleting the label takes it off everything.
    lr.async_get(hass).async_delete(label_id)
    assert await judged() == {remote, part}


async def test_a_phone_with_its_battery_skipped_is_still_a_phone(
    hass: HomeAssistant,
) -> None:
    """Test skipping the battery of a phone leaves no other one of it judged.

    Only the companion app tells it is a phone. Battery Notes adds a sensor
    that does not.
    """
    await async_follow_exclusions(hass)
    phone = add_battery_device(hass, BatteryDeviceParts("mobile_app", {"level": "5"}))
    _level(hass, phone, "5", platform="battery_notes")
    level = er.async_get(hass).async_get_entity_id(
        "sensor", "mobile_app", "device-level"
    )
    assert level is not None

    async_get_settings(hass).async_add_exclusion("entity", level)
    await hass.async_block_till_done()

    assert phone not in async_battery_devices(hass)


async def test_a_skipped_limit_leaves_the_level(hass: HomeAssistant) -> None:
    """Test skipping what is no level tells which one is: the last one left."""
    await async_follow_exclusions(hass)
    device_id = add_battery_device(
        hass, BatteryDeviceParts("car", {"level": "5", "charge_to": "80"})
    )
    assert device_id not in async_battery_devices(hass)

    registry = er.async_get(hass)
    level = registry.async_get_entity_id("sensor", "car", "device-level")
    limit = registry.async_get_entity_id("sensor", "car", "device-charge_to")
    assert limit is not None
    async_get_settings(hass).async_add_exclusion("entity", limit)
    await hass.async_block_till_done()

    assert async_battery_devices(hass)[device_id].level_sensors == [level]


async def test_a_second_integration_on_a_device_hides_no_low_battery(
    hass: HomeAssistant,
) -> None:
    """Test a battery sensor another integration adds leaves the device judged.

    Battery Notes adds one to every device with a battery, in the category
    of the one it copies. That is the same battery twice, not a limit.
    """
    remote = add_battery_device(hass, BatteryDeviceParts("hue", {"battery": "5"}))
    _level(hass, remote, "5", platform="battery_notes")

    assert len(async_battery_devices(hass)[remote].level_sensors) == 2  # noqa: PLR2004


async def test_on_battery_counts_what_charges_too(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    """Test which devices run on a battery, for X-ray's Problems.

    A phone too, though it is never judged. Like the low check, a disabled
    battery sensor says nothing, and a disabled charging sensor still says
    what the device is.
    """
    phone = _device(hass, entry, "phone")
    _level(hass, phone, "5", platform="mobile_app")
    charges = _device(hass, entry, "charges")
    _entity(
        hass,
        charges,
        Platform.BINARY_SENSOR,
        "charges-charging",
        None,
        device_class="battery_charging",
        disabled_by=er.RegistryEntryDisabler.USER,
    )
    sensor_off = _device(hass, entry, "sensor-off")
    _level(hass, sensor_off, "5", disabled_by=er.RegistryEntryDisabler.USER)
    _device(hass, entry, "plug")

    assert async_devices_on_battery(hass) == {phone, charges}


@pytest.mark.parametrize("state", [STATE_UNAVAILABLE, STATE_UNKNOWN, "empty"])
async def test_a_battery_that_cannot_say_is_not_judged(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    entry: MockConfigEntry,
    state: str,
) -> None:
    """Test a level that is no number is left out of the total, timer kept."""
    level, *_ = _batteries_at(hass, entry, "5", "5", "90", "90", "90")
    lasts = Lasts(hass)
    _read(hass, lasts)
    freezer.tick(A_DAY - timedelta(hours=1))

    hass.states.async_set(level, state)

    # Four judged, one of them low but not for a day yet.
    assert _read(hass, lasts) == PASSED

    freezer.tick(timedelta(hours=1))
    # Still four: one low for a day is not more than one.
    assert _read(hass, lasts) == PASSED

    hass.states.async_set(level, "5")
    # Back, and its timer kept running: two of five, at once.
    assert _read(hass, lasts) == Reading(CheckState.FAILED, credit=Fraction(3, 5))


@pytest.mark.parametrize("sensor", [_level, _low], ids=["level", "binary"])
async def test_an_unavailable_sibling_does_not_hide_a_low_battery(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    entry: MockConfigEntry,
    sensor: Any,
) -> None:
    """Test a device with two batteries is low when the one that says so is.

    The other one being unavailable leaves nothing open: one is low.
    """
    _batteries_at(hass, entry, "90", "90", "90", "90")
    device_id = _device(hass, entry, "two-batteries")
    low = "5" if sensor is _level else STATE_ON
    sensor(hass, device_id, low, entity_category=EntityCategory.DIAGNOSTIC)
    _entity(
        hass,
        device_id,
        Platform.SENSOR if sensor is _level else Platform.BINARY_SENSOR,
        f"{device_id}-second",
        STATE_UNAVAILABLE,
        device_class="battery",
        unit_of_measurement=PERCENTAGE if sensor is _level else None,
        entity_category=EntityCategory.DIAGNOSTIC,
    )
    lasts = Lasts(hass)
    assert _read(hass, lasts) == PASSED

    freezer.tick(A_DAY)
    assert _read(hass, lasts) == Reading(CheckState.FAILED, credit=Fraction(4, 5))


async def test_an_entity_without_a_device_is_left_out(hass: HomeAssistant) -> None:
    """Test a battery is a device's battery, not an entity on its own."""
    _level(hass, None, "5")

    assert _read(hass, Lasts(hass)) == NOTHING_TO_LOOK_AT


async def test_disabled_is_skipped(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, entry: MockConfigEntry
) -> None:
    """Test a disabled entity, or one of a disabled device, is not judged."""
    disabled_entity = _device(hass, entry, "disabled-entity")
    _level(hass, disabled_entity, "5", disabled_by=er.RegistryEntryDisabler.USER)
    disabled_device = _device(hass, entry, "disabled-device")
    _level(hass, disabled_device, "5")
    dr.async_get(hass).async_update_device(
        disabled_device, disabled_by=dr.DeviceEntryDisabler.USER
    )
    lasts = Lasts(hass)
    _read(hass, lasts)
    freezer.tick(A_DAY)

    assert _read(hass, lasts) == NOTHING_TO_LOOK_AT


async def test_recovered_starts_over(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, entry: MockConfigEntry
) -> None:
    """Test a battery that is not low any more forgets how long it was."""
    levels = _batteries_at(hass, entry, "5", "5")
    lasts = Lasts(hass)
    _read(hass, lasts)
    freezer.tick(A_DAY - timedelta(hours=1))

    hass.states.async_set(levels[0], "100")
    assert _read(hass, lasts) == PASSED

    hass.states.async_set(levels[0], "5")
    freezer.tick(timedelta(hours=1))
    assert _read(hass, lasts) == PASSED

    freezer.tick(A_DAY)
    assert _read(hass, lasts) == FAILED


async def test_a_device_that_is_gone_is_forgotten(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    entry: MockConfigEntry,
    hass_storage: dict[str, Any],
) -> None:
    """Test the timer goes with the device."""
    lasts = await async_load_lasts(hass)
    (level,) = _batteries_at(hass, entry, "5")
    _read(hass, lasts)
    freezer.tick(timedelta(minutes=1))

    device_id = er.async_get(hass).async_get(level).device_id
    dr.async_get(hass).async_remove_device(device_id)
    _read(hass, lasts)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()

    assert hass_storage[STORAGE_KEY]["data"] == {}


async def test_a_restart_keeps_how_long_it_was_low(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    entry: MockConfigEntry,
    hass_storage: dict[str, Any],
) -> None:
    """Test the first sighting is written down, and read back at a start."""
    levels = _batteries_at(hass, entry, "5", "5")
    devices = {er.async_get(hass).async_get(level).device_id for level in levels}
    lasts = await async_load_lasts(hass)
    _read(hass, lasts)
    freezer.tick(timedelta(hours=12))
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()

    assert set(hass_storage[STORAGE_KEY]["data"][LOW_BATTERIES]) == devices

    # A new run: what is in memory is gone.
    del hass.data[DATA_HAPPINESS_LASTS]
    restarted = await async_load_lasts(hass)
    assert restarted is not lasts

    assert _read(hass, restarted) == PASSED
    freezer.tick(timedelta(hours=12))
    assert _read(hass, restarted) == FAILED


class _Battery(SensorEntity):
    """The battery of a remote, at whatever level the test says."""

    _attr_device_class = SensorDeviceClass.BATTERY
    _attr_native_unit_of_measurement = PERCENTAGE
    _attr_native_value = 5

    def __init__(self, name: str) -> None:
        """Be the battery of a device of its own."""
        self._attr_unique_id = name
        self._attr_device_info = DeviceInfo(identifiers={(PILE, name)})


class _Pile:
    """An integration of two remotes, which reads the home while setting up."""

    def __init__(self) -> None:
        """Read nothing yet."""
        self.lasts: Lasts | None = None
        self.read_while_setting_up: list[Reading] = []
        self.states_while_setting_up: list[Any] = []

    async def async_setup_entry(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        """Read the home, then add the batteries."""
        if self.lasts is not None:
            self.read_while_setting_up.append(_read(hass, self.lasts))
            self.states_while_setting_up = [
                hass.states.get(entity_id) for entity_id in er.async_get(hass).entities
            ]

        await hass.config_entries.async_forward_entry_setups(entry, [Platform.SENSOR])

    async def async_unload_entry(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        """Remove the batteries."""
        await hass.config_entries.async_unload_platforms_or_raise(
            entry, [Platform.SENSOR]
        )


@pytest.fixture(name="pile")
def fixture_pile(hass: HomeAssistant) -> Iterator[_Pile]:
    """Provide an integration with two battery sensors."""
    behaviour = _Pile()
    mock_integration(
        hass,
        MockModule(
            PILE,
            async_setup_entry=behaviour.async_setup_entry,
            async_unload_entry=behaviour.async_unload_entry,
        ),
    )

    async def _add_batteries(
        _: HomeAssistant,
        __: ConfigEntry,
        add_entities: AddConfigEntryEntitiesCallback,
    ) -> None:
        """Add one battery for each remote."""
        add_entities([_Battery(remote) for remote in REMOTES])

    mock_platform(
        hass,
        f"{PILE}.{Platform.SENSOR}",
        MockPlatform(async_setup_entry=_add_batteries),
    )
    mock_platform(hass, f"{PILE}.config_flow", None)

    class _Flow(ConfigFlow, domain=PILE):
        """A config flow, for the version of its entries."""

        VERSION = 1

    with mock_config_flow(PILE, _Flow):
        yield behaviour


async def test_a_reload_does_not_start_over(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, pile: _Pile
) -> None:
    """Test a reload of the battery's integration keeps the timers.

    Home Assistant leaves the entities in the registry, unavailable and
    restored, while the integration sets up again. They are not gone, and
    cannot say what their level is.
    """
    entry = MockConfigEntry(domain=PILE)
    entry.add_to_hass(hass)
    await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED
    lasts = Lasts(hass)
    assert _read(hass, lasts) == PASSED

    freezer.tick(timedelta(hours=12))
    pile.lasts = lasts
    await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED

    # The premise: unavailable and restored while it set up, not gone.
    states = pile.states_while_setting_up
    assert len(states) == len(REMOTES)
    assert all(state is not None for state in states)
    assert {state.state for state in states} == {STATE_UNAVAILABLE}
    assert all(state.attributes.get(ATTR_RESTORED) for state in states)
    # Not judged: no battery could say.
    assert pile.read_while_setting_up == [NOTHING_TO_LOOK_AT]

    # Back, and the day counts from before the reload.
    assert _read(hass, lasts) == PASSED
    freezer.tick(timedelta(hours=12))
    assert _read(hass, lasts) == FAILED
