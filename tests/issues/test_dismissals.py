"""Tests for remembering what somebody said to leave alone."""

# A repair cleans up after itself in a private method, and that is exactly
# where an ignore used to get lost.
# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import async_fire_time_changed

from homeassistant.const import EVENT_HOMEASSISTANT_FINAL_WRITE
from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er, issue_registry as ir
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.const import DOMAIN
from custom_components.spook.issues.dismissals import (
    DATA_DISMISSALS,
    Dismissals,
    STORAGE_KEY,
    async_setup_dismissals,
)
from custom_components.spook.ectoplasms.automation.repairs import (
    unknown_entity_references,
)
from custom_components.spook.repairs import AbstractSpookRepair, _RemoveOrIgnoreFixFlow
from tests.repair_helpers import wire_fix_flow

if TYPE_CHECKING:
    from collections.abc import Callable

    from freezegun.api import FrozenDateTimeFactory
    from homeassistant.core import Event, HomeAssistant


class HauntedScriptRepair(AbstractSpookRepair):
    """Report whatever is currently broken in the one script there is."""

    domain = "mock"
    repair = "mock_repair"
    automatically_clean_up_issues = True

    findings: set[str]
    name: str

    def __init__(self, hass: HomeAssistant) -> None:
        """Start with nothing broken."""
        super().__init__(hass)
        self.findings = set()
        self.name = "Haunted"

    async def async_inspect(self) -> None:
        """Report the findings, if there are any."""
        if self.findings:
            self.async_create_issue(
                issue_id="script.haunted",
                references=self.findings,
                translation_placeholders={
                    "entities": ", ".join(sorted(self.findings)),
                    "name": self.name,
                },
            )


def _issues(issue_registry: ir.IssueRegistry) -> list[ir.IssueEntry]:
    """Return every issue Spook has up."""
    return [
        entry
        for (domain, _issue_id), entry in issue_registry.issues.items()
        if domain == DOMAIN
    ]


def _the_one_issue(issue_registry: ir.IssueRegistry) -> ir.IssueEntry:
    """Return the single issue there is, and insist there is one."""
    issues = _issues(issue_registry)
    assert len(issues) == 1, f"expected one issue, found {len(issues)}"
    return issues[0]


async def _look(repair: HauntedScriptRepair, findings: set[str]) -> None:
    """Have the repair look, finding these."""
    repair.findings = findings
    await repair._async_inspect_with_cleanup()


async def _ignore_what_is_up(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Press ignore on the one issue there is."""
    ir.async_ignore_issue(
        hass, DOMAIN, _the_one_issue(issue_registry).issue_id, ignore=True
    )


async def _set_up(hass: HomeAssistant) -> Callable[[], None]:
    """Set dismissals up the way Spook does on start."""
    return await async_setup_dismissals(hass)


async def test_a_shorter_list_stays_ignored(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test one finding going away does not bring back the rest.

    Ignore two missing lights, get one of them back, and the other one used to
    come up again as if nobody had ever seen it.
    """
    await _set_up(hass)
    repair = HauntedScriptRepair(hass)
    await _look(repair, {"light.a", "light.b"})
    await _ignore_what_is_up(hass, issue_registry)

    await _look(repair, {"light.a"})

    issue = _the_one_issue(issue_registry)
    assert issue.translation_placeholders == {"entities": "light.a", "name": "Haunted"}
    assert issue.dismissed_version is not None, "light.a came back up"


async def test_gone_for_a_moment_stays_ignored(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a round that finds nothing does not cost the ignore.

    Reloading an automation takes it away before it puts it back, and a look
    in between finds nothing at all. Clearing up after that look took the
    ignored issue, and its ignore with it.
    """
    await _set_up(hass)
    repair = HauntedScriptRepair(hass)
    await _look(repair, {"light.a"})
    await _ignore_what_is_up(hass, issue_registry)

    await _look(repair, set())
    assert not _issues(issue_registry)

    await _look(repair, {"light.a"})

    assert _the_one_issue(issue_registry).dismissed_version is not None


async def test_something_new_is_news(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an ignore covers what was ignored, and nothing after it. #1395."""
    await _set_up(hass)
    repair = HauntedScriptRepair(hass)
    await _look(repair, {"light.a"})
    await _ignore_what_is_up(hass, issue_registry)

    await _look(repair, {"light.a", "light.new"})

    assert _the_one_issue(issue_registry).dismissed_version is None


async def test_ignoring_survives_a_restart(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    hass_storage: dict[str, Any],
) -> None:
    """Test the decision is on disk, not only in memory."""
    unload = await _set_up(hass)
    repair = HauntedScriptRepair(hass)
    await _look(repair, {"light.a", "light.b"})
    await _ignore_what_is_up(hass, issue_registry)

    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=1))
    await hass.async_block_till_done()
    assert hass_storage[STORAGE_KEY]["data"] == {
        "mock_repair": {"script.haunted": ["light.a", "light.b"]}
    }

    # A restart: nothing in memory, and nothing left on the issues either.
    unload()
    hass.data.pop(DATA_DISMISSALS)
    for issue in _issues(issue_registry):
        ir.async_delete_issue(hass, DOMAIN, issue.issue_id)
    await _set_up(hass)

    await _look(HauntedScriptRepair(hass), {"light.b"})

    assert _the_one_issue(issue_registry).dismissed_version is not None


async def test_a_reload_before_it_is_written_loses_nothing(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    hass_storage: dict[str, Any],
) -> None:
    """Test reloading Spook inside the save delay keeps the latest ignore.

    Writing waits a few seconds. Reading the disk again on reload would start
    from before the ignore, and the old copy writing late would race the new.
    """
    unload = await _set_up(hass)
    repair = HauntedScriptRepair(hass)
    await _look(repair, {"light.a", "light.b"})
    await _ignore_what_is_up(hass, issue_registry)

    unload()
    for issue in _issues(issue_registry):
        ir.async_delete_issue(hass, DOMAIN, issue.issue_id)
    await _set_up(hass)
    await _look(HauntedScriptRepair(hass), {"light.a"})

    assert _the_one_issue(issue_registry).dismissed_version is not None

    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=1))
    await hass.async_block_till_done()
    assert hass_storage[STORAGE_KEY]["data"] == {
        "mock_repair": {"script.haunted": ["light.a", "light.b"]}
    }


async def test_a_change_in_the_text_is_not_taking_it_back(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test rewriting an issue's text leaves what was ignored alone.

    Home Assistant calls a renamed dashboard in an issue's text an "update",
    the same word it uses for somebody taking their ignore back.
    """
    await _set_up(hass)
    repair = HauntedScriptRepair(hass)
    await _look(repair, {"light.a"})
    await _ignore_what_is_up(hass, issue_registry)
    await _look(repair, {"light.a", "light.b"})

    repair.name = "Renamed"
    await _look(repair, {"light.a", "light.b"})
    await _look(repair, {"light.a"})

    assert _the_one_issue(issue_registry).dismissed_version is not None


async def test_taking_it_back_right_after_a_start_counts(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test un-ignoring before Spook has looked again is not undone.

    In the minutes after a start an issue can be up from before, with Spook
    not yet having said what it is about. Taking the ignore back then is
    still somebody's choice, and the next look should not overrule it.
    """
    unload = await _set_up(hass)
    repair = HauntedScriptRepair(hass)
    await _look(repair, {"light.a"})
    await _ignore_what_is_up(hass, issue_registry)

    unload()
    hass.data.pop(DATA_DISMISSALS)
    await _set_up(hass)
    ir.async_ignore_issue(
        hass, DOMAIN, _the_one_issue(issue_registry).issue_id, ignore=False
    )

    await _look(HauntedScriptRepair(hass), {"light.a"})

    assert _the_one_issue(issue_registry).dismissed_version is None


async def test_taking_the_ignore_back_is_heard(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test un-ignoring an issue makes its findings news again.

    An issue Spook ignores on its own stays where Home Assistant lists the
    ignored ones, so there is still a way back from that decision.
    """
    await _set_up(hass)
    repair = HauntedScriptRepair(hass)
    await _look(repair, {"light.a", "light.b"})
    await _ignore_what_is_up(hass, issue_registry)
    await _look(repair, {"light.a"})

    ir.async_ignore_issue(
        hass, DOMAIN, _the_one_issue(issue_registry).issue_id, ignore=False
    )
    await _look(repair, {"light.a"})

    assert _the_one_issue(issue_registry).dismissed_version is None


async def test_an_ignore_from_before_is_kept(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an issue ignored before Spook wrote these down is not forgotten.

    Somebody who pressed ignore on an earlier version has that only on the
    issue itself, and should not have to press it again.
    """
    repair = HauntedScriptRepair(hass)
    await _look(repair, {"light.a", "light.b"})
    await _ignore_what_is_up(hass, issue_registry)

    # Spook updated: dismissals arrive, and know nothing yet.
    await _set_up(hass)
    await _look(repair, {"light.a", "light.b"})
    await _look(repair, {"light.a"})

    assert _the_one_issue(issue_registry).dismissed_version is not None


async def test_ignoring_an_issue_that_just_went_still_counts(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test choosing ignore after the issue was cleared does not crash.

    The menu stays open while the findings move underneath it, and Home
    Assistant raises on ignoring an issue that is not there. The choice was
    still made, and holds when the issue comes back.
    """
    await _set_up(hass)
    repair = HauntedScriptRepair(hass)
    await _look(repair, {"light.a"})

    flow = wire_fix_flow(
        hass, _RemoveOrIgnoreFixFlow(), _the_one_issue(issue_registry).issue_id
    )

    await _look(repair, set())
    result = await flow.async_step_ignore()
    assert result["type"] == "abort"

    await _look(repair, {"light.a"})

    assert _the_one_issue(issue_registry).dismissed_version is not None


async def test_an_issue_replaced_is_forgotten_once_gone(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test what an issue was about is let go once the one after it went too.

    The one that just went is kept a little longer, for a menu still open on
    it. The one before that has nobody left asking.
    """
    await _set_up(hass)
    dismissals = hass.data[DATA_DISMISSALS]
    repair = HauntedScriptRepair(hass)
    await _look(repair, {"light.a"})
    first = _the_one_issue(issue_registry).issue_id

    await _look(repair, {"light.b"})
    assert dismissals.async_was_offered(first), "let go with a menu open on it"

    await _look(repair, {"light.c"})

    assert not dismissals.async_was_offered(first)


async def test_changing_findings_keep_no_more_than_is_up(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a repair whose findings change every look does not add up.

    Every change is an issue of its own, and each of them was remembered for
    as long as Home Assistant ran.
    """
    await _set_up(hass)
    repair = HauntedScriptRepair(hass)
    for look in range(50):
        just_gone = next(iter(_issues(issue_registry)), None)
        await _look(repair, {f"light.ghost_{look}"})

    up = _the_one_issue(issue_registry)
    assert just_gone is not None
    assert set(hass.data[DATA_DISMISSALS]._offered) == {
        up.issue_id,
        just_gone.issue_id,
    }


async def test_an_issue_back_before_the_news_it_went_is_kept(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an issue back by the time a removal is heard is not forgotten.

    Home Assistant hands out an event fired while it is busy with another one
    after that one is done. A repair looking from inside an event can bring
    an issue back before Spook hears that it went, or that the one replacing
    it went.
    """
    await _set_up(hass)
    repair = HauntedScriptRepair(hass)
    await _look(repair, {"light.a"})
    back = _the_one_issue(issue_registry).issue_id

    @callback
    def _look_from_inside_an_event(_event: Event) -> None:
        repair.async_create_issue(issue_id="script.haunted", references={"light.b"})
        replacing = next(
            issue.issue_id
            for issue in _issues(issue_registry)
            if issue.issue_id != back
        )
        ir.async_delete_issue(hass, DOMAIN, replacing)
        ir.async_delete_issue(hass, DOMAIN, back)
        repair.async_create_issue(issue_id="script.haunted", references={"light.a"})

    hass.bus.async_listen("haunting", _look_from_inside_an_event)
    hass.bus.async_fire("haunting")
    await hass.async_block_till_done()

    assert hass.data[DATA_DISMISSALS].async_was_offered(back)

    await _ignore_what_is_up(hass, issue_registry)

    assert hass.data[DATA_DISMISSALS].async_dismissed(
        "mock_repair", "script.haunted"
    ) == {"light.a"}


async def test_two_issues_gone_before_the_news_keep_the_one_that_went_last(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test of two issues gone by the time Spook hears, the last one is kept.

    A repair looking from inside an event can replace an issue and lose the
    one replacing it before Spook hears that either went. A menu can still
    be open on the one that went last, not on the one before it.
    """
    await _set_up(hass)
    dismissals = hass.data[DATA_DISMISSALS]
    repair = HauntedScriptRepair(hass)
    await _look(repair, {"light.a"})
    went_first = _the_one_issue(issue_registry).issue_id
    went_last: list[str] = []

    @callback
    def _look_from_inside_an_event(_event: Event) -> None:
        repair.async_create_issue(issue_id="script.haunted", references={"light.b"})
        went_last.append(
            next(
                issue.issue_id
                for issue in _issues(issue_registry)
                if issue.issue_id != went_first
            )
        )
        ir.async_delete_issue(hass, DOMAIN, went_first)
        ir.async_delete_issue(hass, DOMAIN, went_last[0])

    hass.bus.async_listen("haunting", _look_from_inside_an_event)
    hass.bus.async_fire("haunting")
    await hass.async_block_till_done()

    assert dismissals.async_was_offered(went_last[0])
    assert not dismissals.async_was_offered(went_first)


async def test_two_issues_gone_the_other_way_round_keep_the_one_that_went_last(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the one that went last is kept, also when it is the older one.

    Which one went last is the order they went in, not the order Spook
    raised them in.
    """
    await _set_up(hass)
    dismissals = hass.data[DATA_DISMISSALS]
    repair = HauntedScriptRepair(hass)
    await _look(repair, {"light.a"})
    went_last = _the_one_issue(issue_registry).issue_id
    went_first: list[str] = []

    @callback
    def _look_from_inside_an_event(_event: Event) -> None:
        repair.async_create_issue(issue_id="script.haunted", references={"light.b"})
        went_first.append(
            next(
                issue.issue_id
                for issue in _issues(issue_registry)
                if issue.issue_id != went_last
            )
        )
        ir.async_delete_issue(hass, DOMAIN, went_first[0])
        ir.async_delete_issue(hass, DOMAIN, went_last)

    hass.bus.async_listen("haunting", _look_from_inside_an_event)
    hass.bus.async_fire("haunting")
    await hass.async_block_till_done()

    assert dismissals.async_was_offered(went_last)
    assert not dismissals.async_was_offered(went_first[0])


async def test_statistics_kept_the_old_way_are_carried_over(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Test statistics kept in the old store of their own are still kept.

    That store held them after the issue was gone, so nothing else knows.
    """
    hass_storage["spook.kept_statistics"] = {
        "version": 1,
        "minor_version": 1,
        "key": "spook.kept_statistics",
        "data": {"statistic_ids": ["sensor.ghost", "sensor.gone"]},
    }

    await _set_up(hass)

    assert hass.data[DATA_DISMISSALS].async_dismissed(
        "orphaned_statistics", "orphaned_statistics"
    ) == {"sensor.ghost", "sensor.gone"}
    assert hass_storage[STORAGE_KEY]["data"] == {
        "orphaned_statistics": {"orphaned_statistics": ["sensor.ghost", "sensor.gone"]}
    }
    assert "spook.kept_statistics" not in hass_storage


async def test_the_old_store_stays_until_the_new_one_is_written(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a write that did not land leaves the old store for another try.

    Home Assistant logs a failed write rather than raising it, so removing
    the old file on the strength of having asked would leave no copy at all.
    """
    hass_storage["spook.kept_statistics"] = {
        "version": 1,
        "minor_version": 1,
        "key": "spook.kept_statistics",
        "data": {"statistic_ids": ["sensor.ghost"]},
    }

    async def _write_that_went_nowhere(_self: Dismissals) -> None:
        """Fail the way Home Assistant does: quietly."""

    monkeypatch.setattr(Dismissals, "async_write_now", _write_that_went_nowhere)

    await _set_up(hass)

    assert "spook.kept_statistics" in hass_storage


@pytest.mark.parametrize(
    "stored",
    [
        ["mock_repair"],
        "mock_repair",
        {"mock_repair": "script.haunted"},
        {"mock_repair": None},
        {"mock_repair": {"script.haunted": 5}},
        {"mock_repair": {"script.haunted": None}},
        {"mock_repair": {"script.haunted": [["light.a"]]}},
        {"mock_repair": {"script.haunted": "light.a"}},
    ],
)
async def test_a_damaged_store_does_not_stop_setting_up(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    stored: Any,
) -> None:
    """Test dismissals set up from a damaged file, keeping what is sound.

    The file can be edited by hand or come back from an old backup. Whatever
    is in it, Spook has to set up.
    """
    sound = {"other_repair": {"script.other": ["light.kept"]}}
    if isinstance(stored, dict):
        stored = stored | sound
    hass_storage[STORAGE_KEY] = {"version": 1, "key": STORAGE_KEY, "data": stored}

    await _set_up(hass)
    dismissals = hass.data[DATA_DISMISSALS]

    # A string is a list of letters to Python, not a list of entity IDs.
    assert dismissals.async_dismissed("mock_repair", "script.haunted") == set()
    if isinstance(stored, dict):
        assert dismissals.async_dismissed("other_repair", "script.other") == {
            "light.kept"
        }


@pytest.mark.parametrize(
    "stored",
    [["sensor.ghost"], "sensor.ghost", {"statistic_ids": 5}, {"statistic_ids": "x"}],
)
async def test_a_damaged_old_store_does_not_stop_setting_up(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    stored: Any,
) -> None:
    """Test the old store of kept statistics, damaged, is let go."""
    hass_storage["spook.kept_statistics"] = {
        "version": 1,
        "minor_version": 1,
        "key": "spook.kept_statistics",
        "data": stored,
    }

    await _set_up(hass)

    assert (
        hass.data[DATA_DISMISSALS].async_dismissed(
            "orphaned_statistics", "orphaned_statistics"
        )
        == set()
    )
    # Nothing in it to carry over, so it goes like an empty one.
    assert "spook.kept_statistics" not in hass_storage


def _register(entity_registry: er.EntityRegistry, object_id: str) -> str:
    """Register a light and return its entity ID."""
    return entity_registry.async_get_or_create(
        "light", "hue", object_id, suggested_object_id=object_id
    ).entity_id


def _rename(entity_registry: er.EntityRegistry, entity_id: str, new: str) -> None:
    """Give an entity another entity ID, the way its settings dialog does."""
    entity_registry.async_update_entity(entity_id, new_entity_id=new)


async def _written_down(hass: HomeAssistant, hass_storage: dict[str, Any]) -> Any:
    """Have the pending save go out and return what is on disk."""
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()
    return hass_storage[STORAGE_KEY]["data"]


async def _set_up_for_renames(hass: HomeAssistant) -> Dismissals:
    """Set dismissals up, with the mock repairs filing under entities."""
    await _set_up(hass)
    dismissals = hass.data[DATA_DISMISSALS]
    dismissals.async_owned_by_entities({"mock_repair", "other_repair"})
    return dismissals


async def test_a_rename_takes_what_was_ignored_along(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    hass_storage: dict[str, Any],
) -> None:
    """Test a new entity ID does not bring back what was ignored in it.

    Most repairs file their issues under the entity ID of the automation or
    script they found something in.
    """
    dismissals = await _set_up_for_renames(hass)
    entity_id = _register(entity_registry, "old")
    dismissals.async_dismiss("mock_repair", entity_id, {"light.a"})
    dismissals.async_dismiss("other_repair", entity_id, {"light.b"})

    _rename(entity_registry, entity_id, "light.new")

    assert dismissals.async_dismissed("mock_repair", "light.new") == {"light.a"}
    assert dismissals.async_dismissed("other_repair", "light.new") == {"light.b"}
    assert dismissals.async_dismissed("mock_repair", entity_id) == set()
    assert await _written_down(hass, hass_storage) == {
        "mock_repair": {"light.new": ["light.a"]},
        "other_repair": {"light.new": ["light.b"]},
    }


async def test_a_rename_adds_to_what_the_new_id_had(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test what was ignored under the new ID before is kept too."""
    dismissals = await _set_up_for_renames(hass)
    entity_id = _register(entity_registry, "old")
    dismissals.async_dismiss("mock_repair", entity_id, {"light.a"})
    dismissals.async_dismiss("mock_repair", "light.new", {"light.b"})

    _rename(entity_registry, entity_id, "light.new")

    assert dismissals.async_dismissed("mock_repair", "light.new") == {
        "light.a",
        "light.b",
    }


async def test_renamed_back_and_forth_it_follows(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a rename undone takes it back to where it was."""
    dismissals = await _set_up_for_renames(hass)
    entity_id = _register(entity_registry, "old")
    dismissals.async_dismiss("mock_repair", entity_id, {"light.a"})

    _rename(entity_registry, entity_id, "light.new")
    _rename(entity_registry, "light.new", entity_id)

    assert dismissals.async_dismissed("mock_repair", entity_id) == {"light.a"}
    assert dismissals.async_dismissed("mock_repair", "light.new") == set()


async def test_a_rename_leaves_other_owners_alone(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test only the owner that is the old entity ID moves.

    Not an entity ID that starts with it, and not an area or a repair's own
    name that happens to share a part of it.
    """
    dismissals = await _set_up_for_renames(hass)
    entity_id = _register(entity_registry, "old")
    for owner in ("light.old_lamp", "old", "mock_repair"):
        dismissals.async_dismiss("mock_repair", owner, {"light.a"})

    _rename(entity_registry, entity_id, "light.new")

    for owner in ("light.old_lamp", "old", "mock_repair"):
        assert dismissals.async_dismissed("mock_repair", owner) == {"light.a"}
    assert dismissals.async_dismissed("mock_repair", "light.new") == set()


async def test_a_name_like_an_entity_id_of_another_repair_stays(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test only repairs that file under an entity have their ignores moved.

    A folder in `www` can be called `camera.front` just as well. Renaming
    the camera has nothing to do with the folder.
    """
    dismissals = await _set_up_for_renames(hass)
    entity_id = _register(entity_registry, "old")
    dismissals.async_dismiss("www_repair", entity_id, {"www/light.old/a.png"})
    dismissals.async_dismiss("mock_repair", entity_id, {"light.a"})

    _rename(entity_registry, entity_id, "light.new")

    assert dismissals.async_dismissed("www_repair", entity_id) == {
        "www/light.old/a.png"
    }
    assert dismissals.async_dismissed("www_repair", "light.new") == set()
    assert dismissals.async_dismissed("mock_repair", "light.new") == {"light.a"}


async def test_a_rename_before_the_repairs_are_known_is_moved_later(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a rename heard while Home Assistant starts is not lost.

    Which repairs file under entities is known once they are loaded, which
    is after Home Assistant started.
    """
    await _set_up(hass)
    dismissals = hass.data[DATA_DISMISSALS]
    entity_id = _register(entity_registry, "old")
    dismissals.async_dismiss("mock_repair", entity_id, {"light.a"})

    _rename(entity_registry, entity_id, "light.new")
    assert dismissals.async_dismissed("mock_repair", entity_id) == {"light.a"}

    dismissals.async_owned_by_entities({"mock_repair"})

    assert dismissals.async_dismissed("mock_repair", "light.new") == {"light.a"}
    assert dismissals.async_dismissed("mock_repair", entity_id) == set()


async def test_what_went_last_is_forgotten_after_a_rename(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test an issue that went before a rename is still forgotten later.

    One that went is kept until the next one about the same thing goes.
    After a rename, the next one is about the new ID.
    """
    dismissals = await _set_up_for_renames(hass)
    entity_id = _register(entity_registry, "old")

    def _offer_and_go(issue_id: str, owner: str) -> None:
        """Offer an issue, put it up and take it down again."""
        dismissals.async_offer(issue_id, "mock_repair", owner, {"light.a"})
        ir.async_create_issue(
            hass,
            DOMAIN,
            issue_id,
            is_fixable=False,
            severity=ir.IssueSeverity.WARNING,
            translation_key="mock_repair",
        )
        ir.async_delete_issue(hass, DOMAIN, issue_id)

    _offer_and_go("mock_repair_before", entity_id)
    await hass.async_block_till_done()
    assert dismissals.async_was_offered("mock_repair_before")

    _rename(entity_registry, entity_id, "light.new")
    _offer_and_go("mock_repair_after", "light.new")
    await hass.async_block_till_done()

    assert not dismissals.async_was_offered("mock_repair_before")
    assert dismissals.async_was_offered("mock_repair_after")


async def test_what_went_last_under_the_new_id_makes_way(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test the issue coming along with a rename is the one kept.

    Something went under the new ID before, and something under the old ID
    went later. The later one can still have its fix flow open, so ignoring
    there is still written down, under the new ID.
    """
    dismissals = await _set_up_for_renames(hass)
    entity_id = _register(entity_registry, "old")

    def _offer_and_go(issue_id: str, owner: str) -> None:
        """Offer an issue, put it up and take it down again."""
        dismissals.async_offer(issue_id, "mock_repair", owner, {"light.a"})
        ir.async_create_issue(
            hass,
            DOMAIN,
            issue_id,
            is_fixable=False,
            severity=ir.IssueSeverity.WARNING,
            translation_key="mock_repair",
        )
        ir.async_delete_issue(hass, DOMAIN, issue_id)

    _offer_and_go("mock_repair_older", "light.new")
    _offer_and_go("mock_repair_later", entity_id)
    await hass.async_block_till_done()

    _rename(entity_registry, entity_id, "light.new")

    assert dismissals.async_was_offered("mock_repair_later")
    assert not dismissals.async_was_offered("mock_repair_older")

    dismissals.async_dismiss_offered("mock_repair_later")
    assert dismissals.async_dismissed("mock_repair", "light.new") == {"light.a"}


async def test_other_updates_move_nothing(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    hass_storage: dict[str, Any],
) -> None:
    """Test a name, an area or an icon picked leaves what was ignored as is."""
    stored = {"mock_repair": {"light.old": ["light.a"]}}
    hass_storage[STORAGE_KEY] = {"version": 1, "key": STORAGE_KEY, "data": stored}
    dismissals = await _set_up_for_renames(hass)
    entity_id = _register(entity_registry, "old")

    entity_registry.async_update_entity(entity_id, name="Lamp", icon="mdi:lamp")

    assert dismissals.async_dismissed("mock_repair", entity_id) == {"light.a"}
    # Nothing changed, so nothing was written either.
    assert hass_storage[STORAGE_KEY]["data"] is stored
    await _written_down(hass, hass_storage)
    assert hass_storage[STORAGE_KEY]["data"] is stored


async def test_ignoring_after_a_rename_lands_under_the_new_id(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test ignoring an issue raised before the rename counts for the new ID.

    Its fix flow can still be open when the entity gets its new ID. What is
    ignored there is written down under the ID that is read from now on.
    """
    dismissals = await _set_up_for_renames(hass)
    entity_id = _register(entity_registry, "old")
    dismissals.async_offer("mock_repair_issue", "mock_repair", entity_id, {"light.a"})

    _rename(entity_registry, entity_id, "light.new")
    dismissals.async_dismiss_offered("mock_repair_issue")

    assert dismissals.async_dismissed("mock_repair", "light.new") == {"light.a"}
    assert dismissals.async_dismissed("mock_repair", entity_id) == set()


async def test_a_renamed_automation_keeps_its_ignored_findings(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a real repair files the issue under the new ID as ignored.

    The repair hears of the rename too, and looks again. That look has to
    find what was ignored under the new ID already.
    """

    async def _settle() -> None:
        """Let the repair's debounced look run."""
        await hass.async_block_till_done()
        freezer.tick(timedelta(seconds=5))
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    await _set_up(hass)
    hass.data[DATA_DISMISSALS].async_owned_by_entities(
        {unknown_entity_references.SpookRepair.repair}
    )
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "haunted",
                "alias": "Old",
                "triggers": [{"trigger": "event", "event_type": "boo"}],
                "actions": [
                    {"action": "light.turn_on", "target": {"entity_id": "light.ghost"}}
                ],
            }
        },
    )
    await hass.async_block_till_done()

    repair = unknown_entity_references.SpookRepair(hass)
    await repair.async_activate()
    await _settle()
    await _ignore_what_is_up(hass, issue_registry)

    _rename(entity_registry, "automation.old", "automation.new")
    await _settle()

    assert hass.states.get("automation.new") is not None
    issue = _the_one_issue(issue_registry)
    assert issue.translation_placeholders is not None
    assert issue.translation_placeholders["entity_id"] == "automation.new"
    assert issue.dismissed_version is not None, "light.ghost came back up"

    await repair.async_deactivate()
