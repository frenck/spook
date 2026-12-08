"""Tests for the repairs.snooze action, and ignoring a ghost until a time."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import dataclasses
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.const import EVENT_HOMEASSISTANT_FINAL_WRITE
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import entity_registry as er, issue_registry as ir
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
from pytest_homeassistant.common import async_fire_time_changed
import pytest
import voluptuous as vol

from custom_components.spook.const import DOMAIN
from custom_components.spook.issues.dismissals import (
    DATA_DISMISSALS,
    async_get_dismissals,
    async_setup_dismissals,
)
from custom_components.spook.ectoplasms.repairs.services import (
    ignore_all,
    snooze,
    unignore_all,
)
from custom_components.spook.issues.ignoring import (
    async_catch_up_repair_snoozes,
    async_setup_repair_snoozes,
)
from custom_components.spook.repairs import AbstractSpookRepair
from tests.bare_spook_helpers import bare_spook
from tests.tool_helpers import async_call_tool, async_set_up_spook_tools

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Callable

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

HUE = ("hue", "bridge_outdated")
TWO_WEEKS = timedelta(weeks=2)
A_MINUTE = timedelta(minutes=1)


class GraveyardRepair(AbstractSpookRepair):
    """Report the graves in the one graveyard there is, like a real repair."""

    domain = "mock"
    repair = "graveyard"
    automatically_clean_up_issues = True

    def __init__(self, hass: HomeAssistant, graveyard: str = "graveyard") -> None:
        """Start with an empty graveyard, under this name or entity ID."""
        super().__init__(hass)
        self.graveyard = graveyard
        self.graves: set[str] = set()

    async def async_inspect(self) -> None:
        """File what is in the graveyard, if anything is."""
        if self.graves:
            self.async_create_issue(issue_id=self.graveyard, references=self.graves)

    async def async_look(self, graves: set[str]) -> None:
        """Look, finding these, and take down what is no longer found."""
        self.graves = graves
        await self._async_inspect_with_cleanup()


def _raise(hass: HomeAssistant, domain: str, issue_id: str, **kwargs: Any) -> None:
    """Raise an issue of another integration."""
    ir.async_create_issue(
        hass,
        domain,
        issue_id,
        is_fixable=kwargs.pop("is_fixable", False),
        severity=ir.IssueSeverity.WARNING,
        translation_key=kwargs.pop("translation_key", issue_id),
        **kwargs,
    )


def _ignored(hass: HomeAssistant, domain: str, issue_id: str) -> bool:
    """Return whether the issue is there, and ignored."""
    issue = ir.async_get(hass).async_get_issue(domain, issue_id)
    assert issue is not None, f"{domain} {issue_id} is gone"
    return issue.dismissed_version is not None


def _spook_issue_id(hass: HomeAssistant) -> str:
    """Return the ID of the one issue Spook has up."""
    [issue_id] = [
        issue_id for domain, issue_id in ir.async_get(hass).issues if domain == DOMAIN
    ]
    return issue_id


async def _snooze(hass: HomeAssistant, domain: str, issue_id: str, **end: Any) -> None:
    """Call the action, the way an automation does."""
    await hass.services.async_call(
        "repairs",
        "snooze",
        {"domain": domain, "issue_id": issue_id, **end},
        blocking=True,
    )


async def _pass(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, time: timedelta
) -> None:
    """Let time pass, and whatever was waiting for it happen."""
    freezer.tick(time)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


class _Running:
    """What the snoozes run with, and the way to restart it."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Hold nothing running yet."""
        self.hass = hass
        self.stops: list[Callable[[], None]] = []

    async def async_start(self) -> None:
        """Start the dismissals and the snoozes, in the order Spook does."""
        self.stops = [
            await async_setup_dismissals(self.hass),
            await async_setup_repair_snoozes(self.hass),
        ]

    def stop(self) -> None:
        """Stop both, as Spook unloading does."""
        for stop in self.stops:
            stop()
        self.stops = []

    async def async_restart(self) -> None:
        """Stop, write everything down, and start from what is on disk only.

        Not caught up yet: that is the test's to do.
        """
        self.stop()
        self.hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
        await self.hass.async_block_till_done()
        self.hass.data.pop("spook_repair_snoozes_store")
        self.hass.data.pop(DATA_DISMISSALS)
        await self.async_start()


@pytest.fixture(name="running")
async def fixture_running(hass: HomeAssistant) -> AsyncIterator[_Running]:
    """Set up what the action needs, the way Spook does, and an issue of Hue."""
    assert await async_setup_component(hass, "repairs", {})
    _raise(hass, *HUE)

    running = _Running(hass)
    await running.async_start()
    async_catch_up_repair_snoozes(hass)
    snooze.SpookService(hass).async_register()
    ignore_all.SpookService(hass).async_register()
    unignore_all.SpookService(hass).async_register()

    yield running

    running.stop()


@pytest.mark.usefixtures("running")
async def test_ignored_now_and_back_when_the_time_is_up(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a snooze ignores the issue, and takes that back at the end."""
    await _snooze(hass, *HUE, duration={"days": 14})
    assert _ignored(hass, *HUE)

    await _pass(hass, freezer, TWO_WEEKS - A_MINUTE)
    assert _ignored(hass, *HUE)

    await _pass(hass, freezer, 2 * A_MINUTE)
    assert not _ignored(hass, *HUE)


@pytest.mark.usefixtures("running")
async def test_until_a_time_in_home_assistants_time_zone(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a time without a zone is local time, like the date picker's."""
    await hass.config.async_set_time_zone("America/New_York")
    until = (dt_util.now() + timedelta(days=3)).replace(tzinfo=None, microsecond=0)

    await _snooze(hass, *HUE, until=until.isoformat(sep=" "))

    await _pass(hass, freezer, timedelta(days=3) - A_MINUTE)
    assert _ignored(hass, *HUE)

    await _pass(hass, freezer, 2 * A_MINUTE)
    assert not _ignored(hass, *HUE)


async def test_a_snooze_outlasts_a_restart(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, running: _Running
) -> None:
    """Test a snooze is written down, and picked up again after a restart."""
    await _snooze(hass, *HUE, duration={"hours": 2})

    await running.async_restart()
    async_catch_up_repair_snoozes(hass)
    assert _ignored(hass, *HUE)

    await _pass(hass, freezer, timedelta(hours=2, minutes=1))
    assert not _ignored(hass, *HUE)


async def test_back_right_away_when_the_time_passed_while_off(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, running: _Running
) -> None:
    """Test a snooze that ended while Home Assistant was off ends on start.

    Without any clock firing: the moment it is caught up with.
    """
    await _snooze(hass, *HUE, duration={"hours": 2})

    await running.async_restart()
    freezer.tick(timedelta(hours=3))
    assert _ignored(hass, *HUE)

    async_catch_up_repair_snoozes(hass)
    assert not _ignored(hass, *HUE)


@pytest.mark.usefixtures("running")
async def test_an_issue_gone_meanwhile_is_let_go(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test an issue that went takes the snooze with it.

    Back as new, and ignored by somebody for good, it stays ignored.
    """
    await _snooze(hass, *HUE, duration={"hours": 1})
    ir.async_delete_issue(hass, *HUE)

    _raise(hass, *HUE)
    ir.async_ignore_issue(hass, *HUE, ignore=True)
    await _pass(hass, freezer, timedelta(hours=2))

    assert _ignored(hass, *HUE)


@pytest.mark.usefixtures("running")
async def test_taken_back_by_hand_is_left_alone(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test somebody taking the ignore back ends the snooze.

    And ignoring it again afterwards is for good: the snooze does not
    take that back when its time comes.
    """
    await _snooze(hass, *HUE, duration={"hours": 1})
    ir.async_ignore_issue(hass, *HUE, ignore=False)
    ir.async_ignore_issue(hass, *HUE, ignore=True)

    await _pass(hass, freezer, timedelta(hours=2))

    assert _ignored(hass, *HUE)


@pytest.mark.usefixtures("running")
async def test_ignore_all_ignores_for_good(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test ignoring everything says for good, for a snoozed issue too."""
    await _snooze(hass, *HUE, duration={"hours": 1})
    await hass.services.async_call("repairs", "ignore_all", {}, blocking=True)

    await _pass(hass, freezer, timedelta(hours=2))

    assert _ignored(hass, *HUE)


@pytest.mark.usefixtures("running")
async def test_snoozing_again_replaces_the_snooze(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a second snooze counts from now, the first one does nothing."""
    await _snooze(hass, *HUE, duration={"hours": 1})
    await _snooze(hass, *HUE, duration={"hours": 3})

    await _pass(hass, freezer, timedelta(hours=2))
    assert _ignored(hass, *HUE)

    await _pass(hass, freezer, timedelta(hours=1, minutes=1))
    assert not _ignored(hass, *HUE)


@pytest.mark.usefixtures("running")
async def test_a_spook_issue_comes_back_after_going_for_a_while(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test Spook's own issue, gone and back during the snooze, comes back.

    Spook writes down what was ignored, and ignores it again when the same
    finding comes back, as on every reload of an automation. That ignore is
    still the snooze's to take back, and Spook's note of it with it.
    """
    repair = GraveyardRepair(hass)
    await repair.async_look({"light.ghost"})
    issue_id = _spook_issue_id(hass)

    await _snooze(hass, DOMAIN, issue_id, duration={"hours": 1})
    await repair.async_look(set())
    await repair.async_look({"light.ghost"})
    assert _ignored(hass, DOMAIN, issue_id)

    await _pass(hass, freezer, timedelta(hours=2))

    assert not _ignored(hass, DOMAIN, issue_id)
    assert async_get_dismissals(hass).async_dismissed("graveyard", "graveyard") == set()


@pytest.mark.usefixtures("running")
async def test_a_spook_issue_gone_at_the_end_is_not_ignored_when_back(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a Spook issue that is gone when the snooze ends is news when back."""
    repair = GraveyardRepair(hass)
    await repair.async_look({"light.ghost"})
    await _snooze(hass, DOMAIN, _spook_issue_id(hass), duration={"hours": 1})
    await repair.async_look(set())

    await _pass(hass, freezer, timedelta(hours=2))
    await repair.async_look({"light.ghost"})

    assert not _ignored(hass, DOMAIN, _spook_issue_id(hass))


@pytest.mark.usefixtures("running")
async def test_a_spook_issue_gone_at_a_restart_past_the_end(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, running: _Running
) -> None:
    """Test a Spook issue gone, and the end passed while off, is news when back.

    After a start, Spook has not said yet what any issue is about, so what
    it wrote down is taken back from what the snooze kept of the findings.
    """
    repair = GraveyardRepair(hass)
    await repair.async_look({"light.ghost"})
    await _snooze(hass, DOMAIN, _spook_issue_id(hass), duration={"hours": 1})
    await repair.async_look(set())

    await running.async_restart()
    freezer.tick(timedelta(hours=2))
    async_catch_up_repair_snoozes(hass)
    await repair.async_look({"light.ghost"})

    assert not _ignored(hass, DOMAIN, _spook_issue_id(hass))
    assert async_get_dismissals(hass).async_dismissed("graveyard", "graveyard") == set()


@pytest.mark.usefixtures("running")
async def test_a_spook_issue_with_fewer_findings_comes_back(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the issue that took the snoozed one's place comes back as well.

    One finding fewer is a new issue, which Spook ignores again because
    everything in it was ignored. The snooze ending has to end that too, or
    it ends as an ignore for good.
    """
    repair = GraveyardRepair(hass)
    await repair.async_look({"light.ghost", "light.wraith"})
    await _snooze(hass, DOMAIN, _spook_issue_id(hass), duration={"hours": 1})
    await repair.async_look({"light.ghost"})
    assert _ignored(hass, DOMAIN, _spook_issue_id(hass))

    await _pass(hass, freezer, timedelta(hours=2))

    assert not _ignored(hass, DOMAIN, _spook_issue_id(hass))
    assert async_get_dismissals(hass).async_dismissed("graveyard", "graveyard") == set()


@pytest.mark.usefixtures("running")
@pytest.mark.parametrize("for_good", ["ignore_all", "by_hand", "tool"])
async def test_the_issue_in_its_place_ignored_for_good_stays(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
    for_good: str,
) -> None:
    """Test ignoring the issue that took the snoozed one's place ends the snooze.

    With Ignore all, or taken back and ignored again in the dashboard: a
    decision about the issue now up, which the old snooze ending must not
    take back.
    """
    repair = GraveyardRepair(hass)
    await repair.async_look({"light.ghost", "light.wraith"})
    await _snooze(hass, DOMAIN, _spook_issue_id(hass), duration={"hours": 1})
    await repair.async_look({"light.ghost"})
    issue_id = _spook_issue_id(hass)

    if for_good == "ignore_all":
        await hass.services.async_call("repairs", "ignore_all", {}, blocking=True)
    elif for_good == "tool":
        await async_set_up_spook_tools(hass)
        result = await async_call_tool(
            hass, "spook__ignore_ghost", hass_admin_user, issue_id=issue_id
        )
        assert not result.error
    else:
        ir.async_ignore_issue(hass, DOMAIN, issue_id, ignore=False)
        ir.async_ignore_issue(hass, DOMAIN, issue_id, ignore=True)

    await _pass(hass, freezer, timedelta(hours=2))

    assert _ignored(hass, DOMAIN, issue_id)


async def test_the_issue_in_its_place_taken_back_after_a_restart(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, running: _Running
) -> None:
    """Test the issue that took the snoozed one's place is followed after a start.

    Taken back and ignored again by hand, it is ignored for good, also when
    it was ignored before Spook started following.
    """
    repair = GraveyardRepair(hass)
    await repair.async_look({"light.ghost", "light.wraith"})
    await _snooze(hass, DOMAIN, _spook_issue_id(hass), duration={"hours": 1})
    await repair.async_look({"light.ghost"})
    issue_id = _spook_issue_id(hass)
    await running.async_restart()
    async_catch_up_repair_snoozes(hass)

    ir.async_ignore_issue(hass, DOMAIN, issue_id, ignore=False)
    ir.async_ignore_issue(hass, DOMAIN, issue_id, ignore=True)
    await _pass(hass, freezer, timedelta(hours=2))

    assert _ignored(hass, DOMAIN, issue_id)


@pytest.mark.usefixtures("running")
@pytest.mark.parametrize("snoozed_with", ["action", "tool"])
async def test_snoozing_the_issue_in_its_place_takes_over(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
    snoozed_with: str,
) -> None:
    """Test a longer snooze of the issue in the old one's place counts.

    The old snooze ending after an hour must not bring back what the new
    one keeps away for three.
    """
    repair = GraveyardRepair(hass)
    await repair.async_look({"light.ghost", "light.wraith"})
    await _snooze(hass, DOMAIN, _spook_issue_id(hass), duration={"hours": 1})
    await repair.async_look({"light.ghost"})
    issue_id = _spook_issue_id(hass)

    if snoozed_with == "action":
        await _snooze(hass, DOMAIN, issue_id, duration={"hours": 3})
    else:
        await async_set_up_spook_tools(hass)
        result = await async_call_tool(
            hass,
            "spook__ignore_ghost",
            hass_admin_user,
            issue_id=issue_id,
            until=(dt_util.now() + timedelta(hours=3)).isoformat(),
        )
        assert not result.error

    # What only the old one held comes back at the old end.
    dismissals = async_get_dismissals(hass)
    await _pass(hass, freezer, timedelta(hours=2))
    assert _ignored(hass, DOMAIN, issue_id)
    assert dismissals.async_dismissed("graveyard", "graveyard") == {"light.ghost"}

    await _pass(hass, freezer, timedelta(hours=1, minutes=1))
    assert not _ignored(hass, DOMAIN, issue_id)
    assert dismissals.async_dismissed("graveyard", "graveyard") == set()


@pytest.mark.usefixtures("running")
async def test_an_end_keeps_what_another_snooze_holds(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a snooze ending leaves what an overlapping snooze still holds.

    Ghost and wraith snoozed for an hour, then ghost and specter for three:
    the first end brings back the wraith only, the ghost waits for the
    second.
    """
    repair = GraveyardRepair(hass)
    await repair.async_look({"light.ghost", "light.wraith"})
    await _snooze(hass, DOMAIN, _spook_issue_id(hass), duration={"hours": 1})
    await repair.async_look({"light.ghost", "light.specter"})
    issue_id = _spook_issue_id(hass)
    await _snooze(hass, DOMAIN, issue_id, duration={"hours": 3})
    dismissals = async_get_dismissals(hass)

    await _pass(hass, freezer, timedelta(hours=2))
    assert _ignored(hass, DOMAIN, issue_id)
    assert dismissals.async_dismissed("graveyard", "graveyard") == {
        "light.ghost",
        "light.specter",
    }

    await _pass(hass, freezer, timedelta(hours=1, minutes=1))
    assert not _ignored(hass, DOMAIN, issue_id)
    assert dismissals.async_dismissed("graveyard", "graveyard") == set()


async def test_an_end_after_a_restart_keeps_what_another_snooze_holds(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, running: _Running
) -> None:
    """Test the first end, caught up after a restart, leaves the later snooze.

    Ghost snoozed for an hour, then ghost and specter for three, and a
    restart after two. Nothing is said yet about any issue when the snoozes
    catch up, so the later issue's findings come from its own snooze.
    """
    repair = GraveyardRepair(hass)
    await repair.async_look({"light.ghost"})
    await _snooze(hass, DOMAIN, _spook_issue_id(hass), duration={"hours": 1})
    await repair.async_look({"light.ghost", "light.specter"})
    issue_id = _spook_issue_id(hass)
    await _snooze(hass, DOMAIN, issue_id, duration={"hours": 3})

    await running.async_restart()
    freezer.tick(timedelta(hours=2))
    async_catch_up_repair_snoozes(hass)
    assert _ignored(hass, DOMAIN, issue_id)

    await _pass(hass, freezer, timedelta(hours=1, minutes=1))
    assert not _ignored(hass, DOMAIN, issue_id)


async def test_nothing_ends_before_the_dismissals_are_read_back(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test a snooze ending before Spook read back what was ignored waits.

    Snoozed in the moments after a start, and ended before the dismissals
    are read back: taken back then, the ghost read back from disk would
    have Spook ignore it again the next time it looks. The catch-up after
    reading them back brings it back instead.
    """
    hass_storage["spook.dismissals"] = {
        "version": 1,
        "key": "spook.dismissals",
        "data": {"graveyard": {"graveyard": ["light.ghost"]}},
    }
    assert await async_setup_component(hass, "repairs", {})
    stop_snoozes = await async_setup_repair_snoozes(hass)
    snooze.SpookService(hass).async_register()
    repair = GraveyardRepair(hass)
    await repair.async_look({"light.ghost"})
    issue_id = _spook_issue_id(hass)
    ir.async_ignore_issue(hass, DOMAIN, issue_id, ignore=True)

    await _snooze(hass, DOMAIN, issue_id, duration={"minutes": 1})
    await _pass(hass, freezer, timedelta(minutes=2))
    assert _ignored(hass, DOMAIN, issue_id)

    stop_dismissals = await async_setup_dismissals(hass)
    async_catch_up_repair_snoozes(hass)
    await repair.async_look({"light.ghost"})

    assert not _ignored(hass, DOMAIN, issue_id)
    assert async_get_dismissals(hass).async_dismissed("graveyard", "graveyard") == set()
    stop_snoozes()
    stop_dismissals()


async def test_a_spook_issue_snoozed_before_its_repair_looked(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, running: _Running
) -> None:
    """Test a snooze learns the findings once the repair says what they are.

    Snoozed in the minutes after a start, before the repair looked: when
    it looks, it writes the findings down as ignored. Gone by the end, they
    have to be taken back all the same, or the issue is back ignored.
    """
    repair = GraveyardRepair(hass)
    await repair.async_look({"light.ghost"})
    issue_id = _spook_issue_id(hass)
    await running.async_restart()
    async_catch_up_repair_snoozes(hass)

    await _snooze(hass, DOMAIN, issue_id, duration={"hours": 1})
    await repair.async_look({"light.ghost"})
    await repair.async_look(set())
    await _pass(hass, freezer, timedelta(hours=2))
    await repair.async_look({"light.ghost"})

    assert not _ignored(hass, DOMAIN, _spook_issue_id(hass))
    assert async_get_dismissals(hass).async_dismissed("graveyard", "graveyard") == set()


@pytest.mark.usefixtures("running")
async def test_a_spook_issue_follows_a_rename(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a snooze moves along with what was ignored, to the new entity ID."""
    dismissals = async_get_dismissals(hass)
    dismissals.async_owned_by_entities(["graveyard"])
    await GraveyardRepair(hass, "script.graveyard").async_look({"light.ghost"})
    await _snooze(hass, DOMAIN, _spook_issue_id(hass), duration={"hours": 1})

    hass.bus.async_fire(
        er.EVENT_ENTITY_REGISTRY_UPDATED,
        {
            "action": "update",
            "entity_id": "script.crypt",
            "old_entity_id": "script.graveyard",
            "changes": {"entity_id": "script.graveyard"},
        },
    )
    await hass.async_block_till_done()
    repair = GraveyardRepair(hass, "script.crypt")
    await repair.async_look({"light.ghost"})
    assert _ignored(hass, DOMAIN, _spook_issue_id(hass))

    await _pass(hass, freezer, timedelta(hours=2))

    assert not _ignored(hass, DOMAIN, _spook_issue_id(hass))
    assert dismissals.async_dismissed("graveyard", "script.crypt") == set()


@pytest.mark.usefixtures("running")
async def test_a_spook_issue_with_something_new_ignored_for_good_stays(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test an issue of the same thing with a new finding is not the snooze's.

    It came up as news, and somebody ignored it for good.
    """
    repair = GraveyardRepair(hass)
    await repair.async_look({"light.ghost"})
    await _snooze(hass, DOMAIN, _spook_issue_id(hass), duration={"hours": 1})
    await repair.async_look({"light.ghost", "light.banshee"})
    assert not _ignored(hass, DOMAIN, _spook_issue_id(hass))
    ir.async_ignore_issue(hass, DOMAIN, _spook_issue_id(hass), ignore=True)

    await _pass(hass, freezer, timedelta(hours=2))

    assert _ignored(hass, DOMAIN, _spook_issue_id(hass))


@pytest.mark.parametrize("while_off", ["another_version", "raised_again"])
async def test_ignored_again_while_spook_was_not_following(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    running: _Running,
    while_off: str,
) -> None:
    """Test an ignore put on again while Spook was off is left alone.

    Taken back and put on again in another version of Home Assistant, or
    the issue raised again and ignored again: an ignore for good, either way.
    """
    await _snooze(hass, *HUE, duration={"hours": 1})
    running.stop()

    issue_registry = ir.async_get(hass)
    if while_off == "another_version":
        issue_registry.issues[HUE] = dataclasses.replace(
            issue_registry.issues[HUE], dismissed_version="2099.1.0"
        )
    else:
        ir.async_delete_issue(hass, *HUE)
        freezer.tick(A_MINUTE)
        _raise(hass, *HUE)
        ir.async_ignore_issue(hass, *HUE, ignore=True)

    await running.async_restart()
    freezer.tick(timedelta(hours=2))
    async_catch_up_repair_snoozes(hass)

    assert _ignored(hass, *HUE)


@pytest.mark.usefixtures("running")
async def test_unignore_all_ends_the_snooze(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test taking every ignore back takes the snooze's too, and ends it."""
    await _snooze(hass, *HUE, duration={"hours": 1})
    await hass.services.async_call("repairs", "unignore_all", {}, blocking=True)
    assert not _ignored(hass, *HUE)
    ir.async_ignore_issue(hass, *HUE, ignore=True)

    await _pass(hass, freezer, timedelta(hours=2))

    assert _ignored(hass, *HUE)


async def test_spook_brings_back_what_came_due_after_following_its_ignores(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> None:
    """Test setting Spook up wakes a due snooze only once dismissals follow.

    Woken before, Spook's own note of what was ignored is read back after,
    and the issue is ignored again the next time Spook looks: a snooze that
    ended as an ignore for good.
    """
    _ = skip_dependency_setup
    assert await async_setup_component(hass, "http", {})
    assert await async_setup_component(hass, "repairs", {})
    repair = GraveyardRepair(hass)
    await repair.async_look({"light.ghost"})
    issue_id = _spook_issue_id(hass)
    ir.async_ignore_issue(hass, DOMAIN, issue_id, ignore=True)
    hass.data.pop(DATA_DISMISSALS)

    hass_storage["spook.dismissals"] = {
        "version": 1,
        "key": "spook.dismissals",
        "data": {"graveyard": {"graveyard": ["light.ghost"]}},
    }
    hass_storage["spook.repair_snoozes"] = {
        "version": 1,
        "key": "spook.repair_snoozes",
        "data": {
            DOMAIN: {
                issue_id: {
                    "until": "2020-01-01T00:00:00+00:00",
                    "repair": "graveyard",
                    "owner": "graveyard",
                    "findings": ["light.ghost"],
                }
            }
        },
    }

    await bare_spook(hass, monkeypatch)()
    await GraveyardRepair(hass).async_look({"light.ghost"})

    assert not _ignored(hass, DOMAIN, issue_id)
    assert async_get_dismissals(hass).async_dismissed("graveyard", "graveyard") == set()


@pytest.mark.usefixtures("running")
@pytest.mark.parametrize(
    ("issue", "translation_key"),
    [
        (("hue", "nope"), "repairs_snooze_unknown_issue"),
        (("zha", "needs_a_fix"), "repairs_snooze_is_fixable"),
        (("sensor", "units_changed"), "repairs_snooze_own_dialog"),
    ],
)
async def test_an_issue_the_dashboard_cannot_ignore_is_refused(
    hass: HomeAssistant, issue: tuple[str, str], translation_key: str
) -> None:
    """Test what the Repairs dashboard has no ignore for is not snoozed."""
    _raise(hass, "zha", "needs_a_fix", is_fixable=True)
    _raise(hass, "sensor", "units_changed")

    with pytest.raises(ServiceValidationError) as raised:
        await _snooze(hass, *issue, duration={"hours": 1})

    assert raised.value.translation_key == translation_key
    assert not any(
        entry.dismissed_version for entry in ir.async_get(hass).issues.values()
    )


@pytest.mark.usefixtures("running")
async def test_a_spook_issue_with_a_fix_can_be_snoozed(hass: HomeAssistant) -> None:
    """Test Spook's own issues can always be ignored, fix or no fix."""
    _raise(hass, DOMAIN, "unused_labels_holiday", is_fixable=True)

    await _snooze(hass, DOMAIN, "unused_labels_holiday", duration={"hours": 1})

    assert _ignored(hass, DOMAIN, "unused_labels_holiday")


@pytest.mark.usefixtures("running")
@pytest.mark.parametrize(
    ("end", "error"),
    [
        ({}, "repairs_snooze_no_end"),
        ({"until": "2020-01-01 00:00:00"}, "repairs_snooze_in_the_past"),
        ({"duration": {"days": 999_999_999}}, "repairs_snooze_nonexistent_time"),
        ({"duration": {"hours": 1}, "until": "2099-01-01 00:00:00"}, None),
        ({"duration": {"seconds": 0}}, None),
    ],
)
async def test_an_end_that_is_no_end_is_refused(
    hass: HomeAssistant, end: dict[str, Any], error: str | None
) -> None:
    """Test a snooze needs one end, ahead, and that exists."""
    with pytest.raises((ServiceValidationError, vol.Invalid)) as raised:
        await _snooze(hass, *HUE, **end)

    if error is not None:
        assert isinstance(raised.value, ServiceValidationError)
        assert raised.value.translation_key == error
    assert not _ignored(hass, *HUE)


@pytest.mark.usefixtures("running")
async def test_only_an_admin_snoozes(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test ignoring an issue for everybody takes an administrator."""
    with pytest.raises(Unauthorized):
        await hass.services.async_call(
            "repairs",
            "snooze",
            {"domain": "hue", "issue_id": "bridge_outdated", "duration": "01:00:00"},
            blocking=True,
            context=Context(user_id=hass_read_only_user.id),
        )

    assert not _ignored(hass, *HUE)


@pytest.mark.usefixtures("running")
async def test_the_ignore_tool_snoozes_too(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, hass_admin_user: MockUser
) -> None:
    """Test the assistants' ignore tool takes an until, and keeps it."""
    await async_set_up_spook_tools(hass)
    until = dt_util.now() + timedelta(hours=1)

    result = await async_call_tool(
        hass,
        "spook__ignore_ghost",
        hass_admin_user,
        domain="hue",
        issue_id="bridge_outdated",
        until=until.isoformat(),
    )

    assert not result.error
    assert result.data["changed"] is True
    assert dt_util.parse_datetime(result.data["until"]) == until
    assert _ignored(hass, *HUE)

    await _pass(hass, freezer, timedelta(hours=1, minutes=1))
    assert not _ignored(hass, *HUE)


@pytest.mark.usefixtures("running")
async def test_the_ignore_tool_without_until_is_for_good(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, hass_admin_user: MockUser
) -> None:
    """Test ignoring a snoozed issue again, without until, ends the snooze."""
    await async_set_up_spook_tools(hass)
    await _snooze(hass, *HUE, duration={"hours": 1})

    result = await async_call_tool(
        hass, "spook__ignore_ghost", hass_admin_user, domain="hue", issue_id=HUE[1]
    )
    assert not result.error
    assert result.data["changed"] is True
    assert "until" not in result.data

    await _pass(hass, freezer, timedelta(hours=2))
    assert _ignored(hass, *HUE)


@pytest.mark.usefixtures("running")
@pytest.mark.parametrize(
    ("until", "error"),
    [
        ("next tuesday", "is not a date and time"),
        ("2020-01-01T00:00:00", "not ahead"),
    ],
)
async def test_the_ignore_tool_refuses_an_until_that_is_no_end(
    hass: HomeAssistant, hass_admin_user: MockUser, until: str, error: str
) -> None:
    """Test the tool refuses what the action refuses, in words for a model."""
    await async_set_up_spook_tools(hass)

    result = await async_call_tool(
        hass,
        "spook__ignore_ghost",
        hass_admin_user,
        domain="hue",
        issue_id=HUE[1],
        until=until,
    )

    assert result.error
    assert error in result.data["error"]
    assert not _ignored(hass, *HUE)
