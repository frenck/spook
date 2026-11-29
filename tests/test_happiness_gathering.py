"""Tests for keeping Spook's happiness up to date with the home.

No word until the home has settled after a start, worked out again when the
home changes, and a signal only when the result moved.
"""
# ruff: noqa: SLF001
# pylint: disable=protected-access

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.helpers.dispatcher import async_dispatcher_connect

from custom_components import spook
from custom_components.spook.const import DOMAIN
from custom_components.spook.happiness.gathering import (
    DATA_HAPPINESS,
    QUIET_FOR,
    SETTLED_AT_THE_LATEST,
    SIGNAL_HAPPINESS_CHANGED,
    WORKED_OUT_EVERY,
    async_get_happiness,
    async_setup_happiness,
)
from custom_components.spook.happiness.readings import CheckState

from .happiness_helpers import (
    StandInRepairManager,
    pass_time,
    raise_issue,
    set_up_rules,
    stand_in_rule,
)

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from custom_components.spook.happiness.model import Happiness

RULE = "unknown_icons"
RULE_DOMAIN = "homeassistant"


def _follow(hass: HomeAssistant) -> list[Happiness]:
    """Return a list that collects every happiness that is sent."""
    sent: list[Happiness] = []
    async_dispatcher_connect(hass, SIGNAL_HAPPINESS_CHANGED, sent.append)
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
    stop = async_setup_happiness(hass, manager)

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
    stop = async_setup_happiness(hass, manager)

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
    stop = async_setup_happiness(hass, manager)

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
    stop = async_setup_happiness(hass, manager)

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
    stop = async_setup_happiness(hass, manager)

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
    stop = async_setup_happiness(hass, manager)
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
    stop = async_setup_happiness(hass, manager)
    await pass_time(hass, freezer, QUIET_FOR + timedelta(seconds=10))
    before = async_get_happiness(hass)
    sent = _follow(hass)

    # An issue of something no check is about.
    raise_issue(hass, "test", "nothing_to_do_with_it")
    await pass_time(hass, freezer, timedelta(seconds=6))
    await pass_time(hass, freezer, WORKED_OUT_EVERY)

    assert not sent
    assert async_get_happiness(hass) is before

    stop()
    await manager.async_on_unload()


async def test_stopped_it_follows_nothing(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test stopping forgets the happiness and stops working it out."""
    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))
    stop = async_setup_happiness(hass, manager)
    await pass_time(hass, freezer, QUIET_FOR + timedelta(seconds=10))
    gathering = hass.data[DATA_HAPPINESS]
    sent = _follow(hass)

    stop()
    raise_issue(hass, DOMAIN, f"{RULE}_after")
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
