"""Tests for keeping Spook's happiness up to date with the home.

No word until the home has settled after a start, worked out again when the
home changes, and a signal only when the result moved.
"""
# ruff: noqa: SLF001
# pylint: disable=protected-access

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING

import pytest
from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    mock_config_flow,
    mock_integration,
    mock_platform,
)

from homeassistant.config_entries import ConfigEntryState, ConfigFlow
from homeassistant.const import EVENT_HOMEASSISTANT_STARTED
from homeassistant.core import CoreState
from homeassistant.exceptions import ConfigEntryError
from homeassistant.helpers import issue_registry as ir

from custom_components import spook
from custom_components.spook.base.settings import async_get_settings
from custom_components.spook.const import DOMAIN
from custom_components.spook.happiness import gathering as gathering_module
from custom_components.spook.happiness.catalogue import Lens
from custom_components.spook.happiness.gathering import (
    DATA_HAPPINESS,
    QUIET_FOR,
    SETTLED_AT_THE_LATEST,
    SIGNAL_HAPPINESS_CHANGED,
    WORKED_OUT_EVERY,
    async_get_happiness,
    async_setup_happiness,
)
from custom_components.spook.happiness.lasts import DATA_HAPPINESS_LASTS
from custom_components.spook.happiness.readings import (
    CheckState,
    Found,
    FoundKind,
    Reading,
)
from custom_components.spook.happiness.sources.batteries import LOW_BATTERIES
from custom_components.spook.happiness.sources.mesh import MESH_DEVICES_OFFLINE
from custom_components.spook.happiness.timeline import DATA_HAPPINESS_TIMELINE
from tests.battery_device_helpers import (
    BatteryDeviceParts,
    add_battery_device,
    async_follow_exclusions,
)
from tests.dispatcher_helpers import listen

from .happiness_helpers import (
    StandInRepairManager,
    pass_time,
    raise_issue,
    set_up_rules,
    stand_in_rule,
)

if TYPE_CHECKING:
    from collections.abc import Iterator

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from custom_components.spook.happiness.model import Happiness

RULE = "unknown_icons"
RULE_DOMAIN = "homeassistant"


# An integration that sets up fine and cannot unload, or fails to set up.
STUCK = "stuck"


@dataclass
class _Stuck:
    """How the stuck integration sets up: fine, until told otherwise."""

    fails_with: Exception | None = None

    async def async_setup_entry(self, _: HomeAssistant, __: ConfigEntry) -> None:
        """Set up, or fail when told to."""
        if self.fails_with is not None:
            raise self.fails_with


@pytest.fixture(name="stuck")
def fixture_stuck(hass: HomeAssistant) -> Iterator[_Stuck]:
    """Provide an integration that cannot unload, and fails when told to."""
    behaviour = _Stuck()

    class _Flow(ConfigFlow, domain=STUCK):
        """A config flow, for the version of its entries."""

    mock_integration(
        hass, MockModule(STUCK, async_setup_entry=behaviour.async_setup_entry)
    )
    mock_platform(hass, f"{STUCK}.config_flow", None)
    with mock_config_flow(STUCK, _Flow):
        yield behaviour


def _follow(hass: HomeAssistant) -> list[Happiness]:
    """Return a list that collects every happiness that is sent."""
    sent: list[Happiness] = []
    listen(hass, SIGNAL_HAPPINESS_CHANGED, sent.append)
    return sent


async def test_no_word_while_the_repairs_are_not_set_up(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a home whose repairs did not start yet has no number.

    Spook sets them up once Home Assistant has started, which can take a
    while after Spook itself is set up.
    """
    sent = _follow(hass)
    manager = StandInRepairManager(hass)
    manager.stand_ins = (stand_in_rule(RULE, RULE_DOMAIN),)
    stop = await async_setup_happiness(hass, manager)

    # Not even once the latest has passed: it counts from the repairs.
    await pass_time(hass, freezer, SETTLED_AT_THE_LATEST + QUIET_FOR)

    assert async_get_happiness(hass) is None
    assert not sent

    # Once they are and the rules looked, it comes on the next ask: no
    # entity appeared all that time.
    await manager.async_setup()
    await pass_time(hass, freezer, timedelta(seconds=5))
    await pass_time(hass, freezer, timedelta(seconds=10))
    happiness = async_get_happiness(hass)
    assert happiness is not None
    assert happiness.checks[RULE].state is CheckState.PASSED

    stop()
    await manager.async_on_unload()


async def test_settled_once_every_rule_looked_and_it_was_quiet(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the number comes once the rules looked and no entity came for a minute."""
    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))
    sent = _follow(hass)
    stop = await async_setup_happiness(hass, manager)

    await pass_time(hass, freezer, QUIET_FOR / 2)
    assert async_get_happiness(hass) is None

    await pass_time(hass, freezer, QUIET_FOR / 2 + timedelta(seconds=10))
    happiness = async_get_happiness(hass)
    assert happiness is not None
    assert happiness.checks[RULE].state is CheckState.PASSED
    assert sent == [happiness]

    stop()
    await manager.async_on_unload()


async def test_a_new_entity_holds_the_number_back(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test an entity that appears starts the quiet minute over."""
    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))
    stop = await async_setup_happiness(hass, manager)

    await pass_time(hass, freezer, timedelta(seconds=50))
    hass.states.async_set("sensor.late_to_the_party", "1")

    await pass_time(hass, freezer, timedelta(seconds=20))
    assert async_get_happiness(hass) is None

    # Changing what it says is not appearing.
    hass.states.async_set("sensor.late_to_the_party", "2")

    await pass_time(hass, freezer, timedelta(seconds=50))
    assert async_get_happiness(hass) is not None

    stop()
    await manager.async_on_unload()


async def test_a_rule_still_to_look_holds_the_number_back(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the number waits for a rule that looks late, like the recorder ones."""
    manager = await set_up_rules(
        hass,
        freezer,
        stand_in_rule(RULE, RULE_DOMAIN, first_look_after=timedelta(minutes=3)),
    )
    stop = await async_setup_happiness(hass, manager)

    await pass_time(hass, freezer, timedelta(minutes=2))
    assert async_get_happiness(hass) is None

    # It looks at 3 minutes, and the number comes on the next ask.
    await pass_time(hass, freezer, timedelta(minutes=1, seconds=5))
    await pass_time(hass, freezer, timedelta(seconds=10))
    happiness = async_get_happiness(hass)
    assert happiness is not None
    assert happiness.checks[RULE].state is CheckState.PASSED

    stop()
    await manager.async_on_unload()


async def test_settled_at_the_latest_after_a_quarter_of_an_hour(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a rule that has not looked by then could not look."""
    manager = await set_up_rules(
        hass,
        freezer,
        stand_in_rule(RULE, RULE_DOMAIN, first_look_after=timedelta(hours=1)),
    )
    stop = await async_setup_happiness(hass, manager)

    # Counted from the first ask that found the repairs set up.
    await pass_time(hass, freezer, timedelta(seconds=10))
    await pass_time(hass, freezer, SETTLED_AT_THE_LATEST - timedelta(seconds=10))
    assert async_get_happiness(hass) is None

    await pass_time(hass, freezer, timedelta(seconds=10))
    happiness = async_get_happiness(hass)
    assert happiness is not None
    assert happiness.checks[RULE].state is CheckState.COULD_NOT_LOOK

    stop()
    await manager.async_on_unload()


async def test_a_finding_moves_it_once_things_are_quiet(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a new issue is worked out after the cooldown, and told once."""
    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))
    stop = await async_setup_happiness(hass, manager)
    await pass_time(hass, freezer, QUIET_FOR + timedelta(seconds=10))
    sent = _follow(hass)

    raise_issue(hass, DOMAIN, f"{RULE}_one")
    raise_issue(hass, DOMAIN, f"{RULE}_two")
    await pass_time(hass, freezer, timedelta(seconds=2))
    assert not sent

    await pass_time(hass, freezer, timedelta(seconds=5))
    assert len(sent) == 1
    happiness = async_get_happiness(hass)
    assert happiness is sent[0]
    assert happiness.checks[RULE].state is CheckState.FAILED

    stop()
    await manager.async_on_unload()


async def test_working_out_the_same_tells_nobody(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a working out that changed nothing sends nothing."""
    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))
    stop = await async_setup_happiness(hass, manager)
    await pass_time(hass, freezer, QUIET_FOR + timedelta(seconds=10))
    before = async_get_happiness(hass)
    sent = _follow(hass)

    # An issue of something no check is about: a warning, so not even the
    # repairs from integrations.
    raise_issue(
        hass, "test", "nothing_to_do_with_it", severity=ir.IssueSeverity.WARNING
    )
    await pass_time(hass, freezer, timedelta(seconds=6))
    await pass_time(hass, freezer, WORKED_OUT_EVERY)

    assert not sent
    assert async_get_happiness(hass) is before

    stop()
    await manager.async_on_unload()


async def test_another_thing_behind_a_check_is_told_and_is_no_move(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test one device that takes the place of another reaches who follows it.

    The number stays where it is, so the timeline says nothing. The names
    next to the number changed, so a panel has to hear.
    """
    offline = Found(FoundKind.DEVICE, "hallway")
    monkeypatch.setattr(
        gathering_module,
        "async_read_mesh_devices",
        lambda *_: {MESH_DEVICES_OFFLINE: Reading(CheckState.FAILED, found=(offline,))},
    )
    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))
    stop = await async_setup_happiness(hass, manager)
    await pass_time(hass, freezer, QUIET_FOR + timedelta(seconds=10))
    before = async_get_happiness(hass)
    assert before is not None
    moves = hass.data[DATA_HAPPINESS_TIMELINE].async_moves()
    moves_before = len(moves)
    sent = _follow(hass)

    offline = Found(FoundKind.DEVICE, "kitchen")
    await pass_time(hass, freezer, WORKED_OUT_EVERY)

    assert len(sent) == 1
    assert sent[0].number == before.number
    assert sent[0].checks[MESH_DEVICES_OFFLINE].found == (offline,)
    assert len(hass.data[DATA_HAPPINESS_TIMELINE].async_moves()) == moves_before

    stop()
    await manager.async_on_unload()


async def test_stopped_it_follows_nothing(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test stopping forgets the happiness and stops working it out."""
    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))
    stop = await async_setup_happiness(hass, manager)
    await pass_time(hass, freezer, QUIET_FOR + timedelta(seconds=10))
    gathering = hass.data[DATA_HAPPINESS]
    sent = _follow(hass)

    stop()
    raise_issue(hass, DOMAIN, f"{RULE}_after")
    MockConfigEntry(domain="test").add_to_hass(hass)
    await pass_time(hass, freezer, WORKED_OUT_EVERY)

    assert DATA_HAPPINESS not in hass.data
    assert async_get_happiness(hass) is None
    assert not sent
    assert gathering._stop_following == []

    await manager.async_on_unload()


@pytest.mark.usefixtures("skip_dependency_setup")
async def test_spook_gathers_while_it_is_loaded(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test setting Spook up starts it, with the repairs it set up."""

    async def async_forward_no_platforms(_: HomeAssistant, __: ConfigEntry) -> None:
        """Forward no ectoplasm setup."""

    class _OneRule(StandInRepairManager):
        stand_ins = (stand_in_rule(RULE, RULE_DOMAIN),)

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", lambda _: set())
    monkeypatch.setattr(spook, "async_forward_setup_entry", async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookRepairManager", _OneRule)

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    assert hass.data[DATA_HAPPINESS]._repairs is entry.runtime_data

    await pass_time(hass, freezer, timedelta(seconds=5))
    await pass_time(hass, freezer, QUIET_FOR + timedelta(seconds=10))
    happiness = async_get_happiness(hass)
    assert happiness is not None
    assert happiness.checks[RULE].state is CheckState.PASSED

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()

    assert DATA_HAPPINESS not in hass.data


async def test_a_battery_skipped_goes_once_things_are_quiet(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a low battery somebody skips is gone at once, not on the next tick."""
    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))
    await async_follow_exclusions(hass)
    remote = add_battery_device(hass, BatteryDeviceParts("hue", {"battery": "5"}))
    stop = await async_setup_happiness(hass, manager)
    await pass_time(hass, freezer, QUIET_FOR + timedelta(seconds=10))
    happiness = async_get_happiness(hass)
    assert happiness is not None
    assert [found.thing_id for found in happiness.checks[LOW_BATTERIES].found] == [
        remote
    ]

    async_get_settings(hass).async_add_exclusion("device", remote)
    await pass_time(hass, freezer, timedelta(seconds=7))

    happiness = async_get_happiness(hass)
    assert happiness is not None
    assert happiness.checks[LOW_BATTERIES].state is CheckState.NOTHING_TO_LOOK_AT

    stop()
    await manager.async_on_unload()


@pytest.mark.usefixtures("stuck")
async def test_a_config_entry_change_moves_it_once_things_are_quiet(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test an entry that changes state is worked out after the cooldown."""
    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))
    entry = MockConfigEntry(domain=STUCK)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    stop = await async_setup_happiness(hass, manager)
    await pass_time(hass, freezer, QUIET_FOR + timedelta(seconds=10))
    happiness = async_get_happiness(hass)
    assert happiness is not None
    assert happiness.checks["integration_failed_unload"].state is CheckState.PASSED
    sent = _follow(hass)

    assert not await hass.config_entries.async_unload(entry.entry_id)
    assert entry.state is ConfigEntryState.FAILED_UNLOAD
    await pass_time(hass, freezer, timedelta(seconds=2))
    assert not sent

    await pass_time(hass, freezer, timedelta(seconds=5))
    assert len(sent) == 1
    assert sent[0].checks["integration_failed_unload"].state is CheckState.FAILED

    stop()
    await manager.async_on_unload()


async def test_a_finding_that_comes_due_is_counted_on_the_tick(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    stuck: _Stuck,
) -> None:
    """Test a setup error counts after its quarter of an hour, with no change.

    Nothing happens in the home when a lasts comes due. The tick finds it.
    """
    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))
    stop = await async_setup_happiness(hass, manager)
    await pass_time(hass, freezer, QUIET_FOR + timedelta(seconds=10))

    stuck.fails_with = ConfigEntryError("Broken")
    entry = MockConfigEntry(domain=STUCK)
    entry.add_to_hass(hass)
    await hass.config_entries.async_setup(entry.entry_id)
    assert entry.state is ConfigEntryState.SETUP_ERROR
    await pass_time(hass, freezer, timedelta(seconds=6))
    happiness = async_get_happiness(hass)
    assert happiness is not None
    assert happiness.checks["integration_setup_failed"].state is CheckState.PASSED

    sent = _follow(hass)
    await pass_time(hass, freezer, timedelta(minutes=14))
    assert not sent

    await pass_time(hass, freezer, WORKED_OUT_EVERY)
    assert len(sent) == 1
    assert sent[0].checks["integration_setup_failed"].state is CheckState.FAILED

    stop()
    await manager.async_on_unload()


async def test_a_check_switched_off_leaves_the_number_at_once(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    stuck: _Stuck,
) -> None:
    """Test a check that is off does not count, and counts again once on.

    What it finds while it is off keeps its time: the setup error gets no new
    quarter of an hour when the check is switched on.
    """
    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))
    stop = await async_setup_happiness(hass, manager)
    await pass_time(hass, freezer, QUIET_FOR + timedelta(seconds=10))
    settings = async_get_settings(hass)
    sent = _follow(hass)

    settings.async_set_happiness_checks_enabled({"integration_setup_failed": False})
    assert len(sent) == 1
    assert sent[0].checks["integration_setup_failed"].state is CheckState.OFF

    stuck.fails_with = ConfigEntryError("Broken")
    entry = MockConfigEntry(domain=STUCK)
    entry.add_to_hass(hass)
    await hass.config_entries.async_setup(entry.entry_id)
    await pass_time(hass, freezer, timedelta(minutes=20))
    happiness = async_get_happiness(hass)
    assert happiness is not None
    assert happiness.checks["integration_setup_failed"].state is CheckState.OFF
    assert "integration_setup_failed" not in happiness.lenses[Lens.RELIABLE].failing

    settings.async_set_happiness_checks_enabled({"integration_setup_failed": True})
    happiness = async_get_happiness(hass)
    assert happiness is not None
    assert happiness.checks["integration_setup_failed"].state is CheckState.FAILED

    stop()
    await manager.async_on_unload()


async def test_only_a_check_that_can_be_switched_off_is(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test what else is on the list on disk switches nothing off.

    A check that lost its switch in a newer Spook counts again, and one this
    Spook does not know is no reading.
    """
    async_get_settings(hass).async_set_happiness_checks_enabled(
        {RULE: False, "integration_needs_reauth": False, "a_check_of_tomorrow": False}
    )
    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))
    stop = await async_setup_happiness(hass, manager)
    await pass_time(hass, freezer, QUIET_FOR + timedelta(seconds=10))

    happiness = async_get_happiness(hass)
    assert happiness is not None
    assert happiness.counts.checks_off == 0
    assert "a_check_of_tomorrow" not in happiness.checks

    stop()
    await manager.async_on_unload()


async def test_an_entry_that_did_not_load_is_seen_once_started(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test an entry whose integration did not load is noted when started.

    It sends nothing, ever. Its quarter of an hour starts there, not at the
    first look after the home settled.
    """

    async def async_setup(_: HomeAssistant, __: object) -> bool:
        """Fail to set up the integration itself."""
        return False

    mock_integration(hass, MockModule("did_not_load", async_setup=async_setup))
    entry = MockConfigEntry(domain="did_not_load")
    entry.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(entry.entry_id)

    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))
    hass.set_state(CoreState.starting)
    stop = await async_setup_happiness(hass, manager)
    lasts = hass.data[DATA_HAPPINESS_LASTS]
    assert lasts.async_first_seen("integration_setup_failed", entry.entry_id) is None

    hass.set_state(CoreState.running)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)
    await hass.async_block_till_done()
    assert lasts.async_first_seen("integration_setup_failed", entry.entry_id)

    stop()
    await manager.async_on_unload()


async def test_how_long_findings_lasted_is_kept_over_a_reload(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the timers are loaded once, and kept when Spook sets up again.

    A reload that read the disk again would start from before the latest
    sighting, still waiting to be written.
    """
    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))
    stop = await async_setup_happiness(hass, manager)
    lasts = hass.data[DATA_HAPPINESS_LASTS]
    stop()

    stop = await async_setup_happiness(hass, manager)
    assert hass.data[DATA_HAPPINESS_LASTS] is lasts
    assert hass.data[DATA_HAPPINESS]._lasts is lasts

    stop()
    await manager.async_on_unload()
