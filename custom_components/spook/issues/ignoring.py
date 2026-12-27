"""Spook - Your homie. Ignoring a repair issue, for good or for a while.

What the Repairs dashboard lets somebody ignore, and the snoozes: issues
ignored until a set time, and brought back then. Shared by the actions and
the tools for assistants, so both refuse the same issues for the same
reasons.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Any, Final, Literal

from homeassistant.core import callback
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.event import async_track_point_in_utc_time
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ..base.core_compat import async_is_issue_hidden
from ..const import DOMAIN, LOGGER
from ..controls.timed_states import read_stored_time
from ..repairs import is_issue_about
from .dismissals import async_dismissals_loaded, async_get_dismissals

if TYPE_CHECKING:
    from datetime import datetime, timedelta

    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant


STORAGE_KEY = f"{DOMAIN}.repair_snoozes"
STORAGE_VERSION = 1

# Little rides on writing this the instant it changes, and Home Assistant
# writes what is waiting when it stops all the same.
_SAVE_DELAY = 1

DATA_REPAIR_SNOOZES: HassKey[RepairSnoozes] = HassKey("spook_repair_snoozes")

# The store outlives a reload of Spook. A write still waiting is then read
# back by the next setup, rather than the file from before it.
_DATA_STORE: HassKey[Store[dict[str, dict[str, Any]]]] = HassKey(
    "spook_repair_snoozes_store"
)

# A snooze whose time cannot be read is one whose time is up. Forgotten
# instead, the issue would stay ignored for good, with nothing left to say
# it was meant to come back.
_TIME_UP = dt_util.utc_from_timestamp(0)

# The Repairs dashboard hands these to a dialog of their own, rather than to
# its plain issue dialog, and only the plain one has an ignore button. Read
# from `_openShowMoreDialog` in the frontend's `ha-config-repairs.ts`.
_ISSUES_WITH_A_DIALOG_OF_THEIR_OWN: Final = frozenset(
    {
        ("homeassistant", "config_entry_reauth"),
        ("vacuum", "segments_changed"),
        ("sensor", "entity_not_recorded"),
        ("sensor", "entity_no_longer_recorded"),
        ("sensor", "state_class_removed"),
        ("sensor", "units_changed"),
        ("sensor", "mean_type_changed"),
        ("sensor", "no_state"),
    }
)

#: Why an issue cannot be ignored, or not until then.
#:
#: - `unknown_issue`: no issue of that integration with that ID is up.
#: - `is_fixable`: it comes with a fix, and the dashboard has no ignore for it.
#: - `own_dialog`: the dashboard handles it in a dialog without an ignore.
#: - `in_the_past`: the time to bring it back is not ahead.
#: - `nonexistent_time`: the time to bring it back is past the calendar.
#: - `no_end`: neither how long, nor until when.
type IgnoreProblem = Literal[
    "unknown_issue",
    "is_fixable",
    "own_dialog",
    "in_the_past",
    "nonexistent_time",
    "no_end",
]

UNKNOWN_ISSUE: Final = "unknown_issue"
IN_THE_PAST: Final = "in_the_past"
NONEXISTENT_TIME: Final = "nonexistent_time"
NO_END: Final = "no_end"


class IgnoreError(ValueError):
    """An issue that cannot be ignored like that, with why."""

    def __init__(self, code: IgnoreProblem) -> None:
        """Hold the reason."""
        super().__init__(code)
        self.code: IgnoreProblem = code


@callback
def async_visible_issue(
    hass: HomeAssistant, domain: str, issue_id: str
) -> ir.IssueEntry | None:
    """Return the issue of any integration, by ID, if the dashboard shows it.

    The same issues as Spook's ghost tools and Home Assistant's own
    `repairs__get_issues`: up, and not hidden with a disabled config entry.
    """
    issue_registry = ir.async_get(hass)
    issue = issue_registry.async_get_issue(domain, issue_id)
    if (
        issue is None
        or not issue.active
        or async_is_issue_hidden(issue_registry, issue)
    ):
        return None
    return issue


def why_it_cannot_be_ignored(issue: ir.IssueEntry) -> IgnoreProblem | None:
    """Return why the Repairs dashboard offers no ignore, or None if it does.

    Home Assistant itself would ignore any issue it is asked to. The
    dashboard is pickier, and an action or an assistant gets no more than a
    person selecting buttons does. Spook's own issues could always be
    ignored by Spook, fix or no fix, and that stays.
    """
    if issue.domain == DOMAIN:
        return None

    if issue.is_fixable:
        return "is_fixable"

    if (issue.domain, issue.translation_key) in _ISSUES_WITH_A_DIALOG_OF_THEIR_OWN:
        return "own_dialog"

    return None


@callback
def async_issue_to_ignore(
    hass: HomeAssistant, domain: str, issue_id: str
) -> ir.IssueEntry:
    """Return an issue that can be ignored, or raise `IgnoreError` with why."""
    if (issue := async_visible_issue(hass, domain, issue_id)) is None:
        raise IgnoreError(UNKNOWN_ISSUE)

    if (problem := why_it_cannot_be_ignored(issue)) is not None:
        raise IgnoreError(problem)

    return issue


@callback
def async_change_ignored(
    hass: HomeAssistant, issue: ir.IssueEntry, *, ignore: bool
) -> bool:
    """Ignore an issue for good, or take that back.

    Returns whether that changed anything. Either way somebody decided, and
    a snooze still running for the issue lets go of it.
    """
    snoozes = async_get_repair_snoozes(hass)
    changed = snoozes is not None and snoozes.async_let_go(issue.domain, issue.issue_id)

    # Only when it changes: ignoring again would move the version it was
    # ignored in to this one, and that version is what Home Assistant keeps
    # of the person's first decision.
    if (issue.dismissed_version is not None) != ignore:
        ir.async_ignore_issue(hass, issue.domain, issue.issue_id, ignore=ignore)
        changed = True

    return changed


def snooze_end(
    *, duration: timedelta | None = None, until: datetime | None = None
) -> datetime:
    """Return when a snooze ends, in UTC, or raise `IgnoreError` with why.

    A time without a zone is local time, the way Home Assistant reads one
    everywhere else, and the way the date and time picker hands it over.
    """
    try:
        if duration is not None:
            return dt_util.utcnow() + duration
        if until is None:
            raise IgnoreError(NO_END)
        until_utc = dt_util.as_utc(until)
    except OverflowError as err:
        raise IgnoreError(NONEXISTENT_TIME) from err

    # Bringing it back right away would be not ignoring it at all. A time
    # already gone is far more often a mistake, like last year's date in a
    # template, than a wish for that.
    if until_utc <= dt_util.utcnow():
        raise IgnoreError(IN_THE_PAST)

    return until_utc


type _IssueKey = tuple[str, str]

#: What one of Spook's own issues was about: the repair that filed it, the
#: thing it was found in, and what was found.
type _About = tuple[str, str, frozenset[str]]


@dataclass(frozen=True, slots=True)
class _Snooze:
    """One issue ignored until a time."""

    until: datetime

    #: The ignore the snooze left on another integration's issue, and when
    #: that issue was raised. Either one different later means somebody
    #: ignored it again, or it was raised again, while Spook was not
    #: following: their call, not the snooze's. Spook's own issues are
    #: raised again on every reload, and ignored again by Spook itself.
    dismissed_version: str | None = None
    created: str | None = None

    #: What one of Spook's own issues was about. Spook writes down what was
    #: ignored by finding, so that is what the snooze has to take back.
    about: _About | None = None


def _read_about(record: Mapping[str, Any]) -> _About | None:
    """Return what a snoozed Spook issue was about, None if not written down."""
    repair, owner = record.get("repair"), record.get("owner")
    findings = record.get("findings")
    if (
        not isinstance(repair, str)
        or not isinstance(owner, str)
        or not isinstance(findings, list)
    ):
        return None

    return (
        repair,
        owner,
        frozenset(finding for finding in findings if isinstance(finding, str)),
    )


def _read_snooze(record: object) -> _Snooze:
    """Return one snooze read back from disk.

    A record that cannot be read is a snooze whose time is up: the issue
    comes back a bit early, rather than staying ignored for good.
    """
    if not isinstance(record, Mapping):
        return _Snooze(until=_TIME_UP)

    dismissed_version = record.get("dismissed_version")
    created = record.get("created")
    return _Snooze(
        until=read_stored_time(record.get("until")) or _TIME_UP,
        dismissed_version=(
            dismissed_version if isinstance(dismissed_version, str) else None
        ),
        created=created if isinstance(created, str) else None,
        about=_read_about(record),
    )


def _read_snoozes(stored: object) -> dict[_IssueKey, _Snooze]:
    """Return the snoozes read back from disk, minus what makes no sense.

    The file can be edited by hand, or come back from an old backup.
    Whatever is in it, Spook sets up.
    """
    if not isinstance(stored, Mapping):
        if stored is not None:
            LOGGER.warning("Spook could not read the repair issues it snoozed")
        return {}

    snoozes: dict[_IssueKey, _Snooze] = {}
    for domain, issues in stored.items():
        if not isinstance(domain, str) or not isinstance(issues, Mapping):
            continue

        for issue_id, record in issues.items():
            if isinstance(issue_id, str):
                snoozes[(domain, issue_id)] = _read_snooze(record)

    return snoozes


def _write_snooze(snooze: _Snooze) -> dict[str, Any]:
    """Return one snooze, the way it goes on disk."""
    record: dict[str, Any] = {
        "until": snooze.until.isoformat(),
        "dismissed_version": snooze.dismissed_version,
        "created": snooze.created,
    }
    if snooze.about is not None:
        repair, owner, findings = snooze.about
        record |= {"repair": repair, "owner": owner, "findings": sorted(findings)}

    return record


class RepairSnoozes:  # pylint: disable=too-many-instance-attributes
    """Repair issues ignored until a time, and brought back then.

    Home Assistant keeps an ignore on the issue, until somebody takes it
    back. A snooze is an ignore with a time on it, written down here, so it
    is taken back at that time, also when Home Assistant was off then.

    The ignore itself is Home Assistant's, put on and taken off the way the
    Repairs dashboard does it. Spook follows the issue registry for its own
    issues, so they are ignored and brought back the way the dashboard's
    ignore button does it for them, too.
    """

    def __init__(
        self, hass: HomeAssistant, store: Store[dict[str, dict[str, Any]]]
    ) -> None:
        """Initialize the register."""
        self._hass = hass
        self._store = store
        self._snoozes: dict[_IssueKey, _Snooze] = {}
        self._timers: dict[_IssueKey, CALLBACK_TYPE] = {}
        self._unsub_registry: CALLBACK_TYPE | None = None
        self._unsub_dismissals: CALLBACK_TYPE | None = None
        self._stopped = False

        # The snoozed issues that were ignored the last time Spook looked.
        # Home Assistant says "update" for an issue being ignored, taken back,
        # or only reworded, so the change is told from this.
        self._ignored: set[_IssueKey] = set()

    async def async_load(self) -> None:
        """Read back the snoozes, and follow the issues from now on."""
        stored = await self._store.async_load()
        if self._stopped:
            return

        self._snoozes = _read_snoozes(stored)
        self._unsub_registry = self._hass.bus.async_listen(
            ir.EVENT_REPAIRS_ISSUE_REGISTRY_UPDATED, self._async_registry_updated
        )

    @callback
    def async_catch_up(self) -> None:
        """Sort out the snoozes, the ones whose time passed while off included.

        After Spook follows the ignores of its own issues: bringing one of
        those back before that would go unnoticed, and Spook would ignore it
        again the moment it reports it.
        """
        if self._stopped:
            return

        # Only now: before this, the dismissals Spook keeps can still be
        # swapped for the ones read back from disk.
        self._unsub_dismissals = async_get_dismissals(self._hass).async_follow(self)

        issue_registry = ir.async_get(self._hass)
        now = dt_util.utcnow()
        for key, snooze in list(self._snoozes.items()):
            issue = issue_registry.async_get_issue(*key)

            if issue is None and key[0] != DOMAIN:
                # Gone while Home Assistant was off, and its ignore with it.
                # If it comes back, it comes back as new.
                self._async_forget(key)
            elif issue is not None and (
                issue.dismissed_version is None or _overruled(snooze, issue)
            ):
                # Taken back by somebody, or ignored again, which says more
                # than the snooze.
                self._async_forget(key)
            elif snooze.until <= now:
                self._async_wake(key, snooze)
            else:
                if issue is not None:
                    self._ignored.add(key)
                self._async_arm(key)

        # An issue that took the place of a snoozed one of Spook's, ignored
        # by that snooze: taken back later, that is somebody deciding too.
        for (domain, issue_id), issue in issue_registry.issues.items():
            if (
                domain == DOMAIN
                and issue.dismissed_version is not None
                and self._async_snoozes_of(domain, issue_id)
            ):
                self._ignored.add((domain, issue_id))

        self._async_schedule_save()

    @callback
    def async_stop(self) -> None:
        """Stop waiting, without bringing anything back.

        What is snoozed stays written down, so it is picked up again next
        time rather than left ignored for good.
        """
        self._stopped = True

        for key in list(self._timers):
            self._async_cancel_timer(key)

        if self._unsub_dismissals is not None:
            self._unsub_dismissals()
            self._unsub_dismissals = None

        if self._unsub_registry is not None:
            self._unsub_registry()
            self._unsub_registry = None

    @callback
    def async_until(self, domain: str, issue_id: str) -> datetime | None:
        """Return when a snoozed issue comes back, or None if it is not snoozed."""
        if (snooze := self._snoozes.get((domain, issue_id))) is None:
            return None

        return snooze.until

    @callback
    def async_ignored_until(self, domain: str, issue_id: str) -> datetime | None:
        """Return when an ignored issue comes back, None if it does not by itself.

        Also for an issue that took the place of a snoozed one of Spook's,
        with a finding fewer: it is ignored by that snooze, and comes back
        with it. Under more than one, the last to end brings it back.
        """
        return max(
            (
                self._snoozes[key].until
                for key in self._async_snoozes_of(domain, issue_id)
            ),
            default=None,
        )

    @callback
    def async_snooze(self, domain: str, issue_id: str, until: datetime) -> None:
        """Ignore an issue until a time, replacing an earlier snooze of it.

        Checked by the caller: the issue is up, and can be ignored.
        """
        key = (domain, issue_id)
        issue_registry = ir.async_get(self._hass)
        issue = issue_registry.async_get_issue(*key)
        if issue is not None and issue.dismissed_version is None:
            ir.async_ignore_issue(self._hass, domain, issue_id, ignore=True)
            issue = issue_registry.async_get_issue(*key)

        if domain == DOMAIN:
            # Asked after the ignore, which is what has Spook write down
            # what was ignored in the first place.
            snooze = _Snooze(
                until=until,
                about=async_get_dismissals(self._hass).async_offered(issue_id),
            )
        else:
            snooze = _Snooze(
                until=until,
                dismissed_version=None if issue is None else issue.dismissed_version,
                created=None if issue is None else issue.created.isoformat(),
            )

        self._snoozes[key] = snooze
        self._ignored.add(key)
        self._async_arm(key)
        self._async_schedule_save()

    @callback
    def async_let_go(self, domain: str, issue_id: str) -> bool:
        """Stop the snoozes of an issue and leave it ignored, for good.

        Returns whether there was a snooze to stop.
        """
        if not (keys := self._async_snoozes_of(domain, issue_id)):
            return False

        for key in keys:
            self._async_forget(key)
        self._async_schedule_save()
        return True

    @callback
    def async_offered(
        self, issue_id: str, repair: str, owner: str, references: frozenset[str]
    ) -> None:
        """Keep what a snoozed Spook issue is about, once Spook says so.

        A Spook issue snoozed before its repair looked this run, like in the
        minutes after a start, is snoozed without its findings. The repair
        writes them down as ignored when it looks, and the snooze has to know
        them to take that back when it ends.
        """
        key = (DOMAIN, issue_id)
        if (snooze := self._snoozes.get(key)) is None or snooze.about is not None:
            return

        self._async_replace(key, replace(snooze, about=(repair, owner, references)))

    @callback
    def async_owner_moved(
        self, repairs: frozenset[str], old_owner: str, new_owner: str
    ) -> None:
        """Move the snoozes along with what was ignored, for a renamed entity.

        Spook moves what was ignored in an entity to its new entity ID. A
        snooze left on the old one would take back nothing when it ends, and
        end as an ignore for good.
        """
        for key, snooze in list(self._snoozes.items()):
            if snooze.about is None:
                continue

            repair, owner, findings = snooze.about
            if repair in repairs and owner == old_owner:
                self._async_replace(
                    key, replace(snooze, about=(repair, new_owner, findings))
                )

    @callback
    def _async_replace(self, key: _IssueKey, snooze: _Snooze) -> None:
        """Keep a snooze changed, its end the same."""
        self._snoozes[key] = snooze
        self._async_arm(key)
        self._async_schedule_save()

    @callback
    def _async_snoozes_of(self, domain: str, issue_id: str) -> list[_IssueKey]:
        """Return the snoozes an issue falls under.

        Its own, and for one of Spook's issues, the snooze of the issue it
        took the place of: one finding fewer is a new issue, which ends up
        ignored by that snooze, and taken back when it ends. Somebody
        deciding about the new one decides about that snooze as well.
        """
        known = self._async_findings_of(issue_id) if domain == DOMAIN else None
        return [
            key
            for key, snooze in self._snoozes.items()
            if key == (domain, issue_id)
            or (
                domain == DOMAIN
                and snooze.about is not None
                and _covers(snooze.about, issue_id, known)
            )
        ]

    @callback
    def _async_findings_of(self, issue_id: str) -> frozenset[str] | None:
        """Return what one of Spook's issues holds, None if that is not known.

        As Spook said this run, or else as kept with the issue's own snooze:
        right after a start, Spook has said nothing yet when the snoozes
        catch up.
        """
        dismissals = async_get_dismissals(self._hass)
        if (offered := dismissals.async_offered(issue_id)) is not None:
            return offered[2]

        own = self._snoozes.get((DOMAIN, issue_id))
        return None if own is None or own.about is None else own.about[2]

    @callback
    def _async_registry_updated(
        self, event: Event[ir.EventIssueRegistryUpdatedData]
    ) -> None:
        """Let go of a snooze somebody overruled, or whose issue went."""
        key = (event.data["domain"], event.data["issue_id"])

        if event.data["action"] == "remove":
            self._ignored.discard(key)

            # Another integration's ignore goes with its issue, and the issue
            # comes back as new, if it does. Spook writes down what was
            # ignored in its own, and ignores it again when it is back, as
            # happens on every reload of an automation. That ignore is still
            # the snooze's, and still to be taken back.
            if key in self._snoozes and key[0] != DOMAIN:
                self._async_forget(key)
                self._async_schedule_save()
            return

        if not (snoozed := self._async_snoozes_of(*key)):
            return

        issue = ir.async_get(self._hass).async_get_issue(*key)
        if issue is None:
            return

        if issue.dismissed_version is not None:
            self._ignored.add(key)
            return

        # Ignored a moment ago and not now: somebody took it back, in the
        # Repairs dashboard or otherwise. Their call, the snooze lets go.
        # Ignored again for good after this, it stays that way.
        if key in self._ignored:
            self._ignored.discard(key)
            for snoozed_key in snoozed:
                self._async_forget(snoozed_key)
            self._async_schedule_save()

    @callback
    def _async_arm(self, key: _IssueKey) -> None:
        """Wait until this snooze is up.

        In UTC: the end is a fixed moment, and a local time is an hour out
        twice a year.
        """
        self._async_cancel_timer(key)
        if self._stopped:
            return

        snooze = self._snoozes[key]

        @callback
        def _async_due(_now: datetime) -> None:
            """Bring the issue back, unless the snooze changed since."""
            if self._stopped or self._snoozes.get(key) != snooze:
                return

            self._timers.pop(key, None)
            self._async_wake(key, snooze)
            self._async_schedule_save()

        self._timers[key] = async_track_point_in_utc_time(
            self._hass, _async_due, snooze.until
        )

    @callback
    def _async_wake(self, key: _IssueKey, snooze: _Snooze) -> None:
        """Take the ignore back, the snooze being up.

        Not before Spook read back what was ignored of its own issues: what
        this took back would be put back by that. The snooze stays, and the
        catch-up after reading it back brings it back.
        """
        if not async_dismissals_loaded(self._hass):
            return

        self._async_forget(key)

        domain, issue_id = key
        if snooze.about is not None:
            self._async_wake_findings(issue_id, snooze.about)
            return

        # Gone, there is nothing to bring back: another integration's issue
        # comes back as new, and so does one of Spook's that it never said
        # what it was about, like one made with `repairs.create`.
        issue = ir.async_get(self._hass).async_get_issue(domain, issue_id)
        if issue is not None and issue.dismissed_version is not None:
            ir.async_ignore_issue(self._hass, domain, issue_id, ignore=False)

    @callback
    def _async_wake_findings(self, issue_id: str, about: _About) -> None:
        """Take back the ignore of one of Spook's own issues, by its findings.

        The issue itself can be gone by now, or be another one: Spook files
        an issue under what it found, so one finding fewer is a new issue,
        which Spook ignored again because all of it was. Taken back here
        too, and what Spook wrote down along with it, or the snooze ends as
        an ignore for good. An issue of the same thing with something new
        in it was not snoozed, and is left as it is.
        """
        repair, owner, findings = about
        dismissals = async_get_dismissals(self._hass)

        # What another snooze of the same thing still holds stays ignored,
        # until that one ends.
        held = frozenset().union(
            *(
                snooze.about[2]
                for snooze in self._snoozes.values()
                if snooze.about is not None and snooze.about[:2] == (repair, owner)
            )
        )
        dismissals.async_undismiss(repair, owner, findings)

        issue_registry = ir.async_get(self._hass)
        for (domain, other_id), issue in list(issue_registry.issues.items()):
            if domain != DOMAIN or issue.dismissed_version is None:
                continue

            known = self._async_findings_of(other_id)
            if other_id != issue_id and not _covers(about, other_id, known):
                continue

            if known is not None and known <= held:
                continue

            ir.async_ignore_issue(self._hass, DOMAIN, other_id, ignore=False)

        # Taken back above, and by Spook for every issue whose ignore was
        # taken back, what another snooze holds included. That is written
        # down again, for that snooze to take back when it ends.
        dismissals.async_dismiss(repair, owner, findings & held)

    @callback
    def _async_forget(self, key: _IssueKey) -> None:
        """Drop a snooze, without touching its issue."""
        self._async_cancel_timer(key)
        self._snoozes.pop(key, None)
        self._ignored.discard(key)

    @callback
    def _async_cancel_timer(self, key: _IssueKey) -> None:
        """Drop the wait for one snooze, if there is one."""
        if (timer := self._timers.pop(key, None)) is not None:
            timer()

    @callback
    def _async_schedule_save(self) -> None:
        """Write the snoozes down, soon."""
        self._store.async_delay_save(self._data_to_save, _SAVE_DELAY)

    @callback
    def _data_to_save(self) -> dict[str, dict[str, Any]]:
        """Return what goes on disk."""
        data: dict[str, dict[str, Any]] = {}
        for (domain, issue_id), snooze in self._snoozes.items():
            data.setdefault(domain, {})[issue_id] = _write_snooze(snooze)
        return data


def _covers(about: _About, issue_id: str, known: frozenset[str] | None) -> bool:
    """Return whether one of Spook's issues is within what a snooze was about.

    Filed by the same repair about the same thing, and with nothing in it
    the snooze did not have. One whose findings are not known, as in the
    minutes after a start, counts: Spook takes back its note of it once it
    says what it is about.
    """
    repair, owner, findings = about
    if not is_issue_about(issue_id, repair, owner):
        return False

    return known is None or known <= findings


def _overruled(snooze: _Snooze, issue: ir.IssueEntry) -> bool:
    """Return whether another integration's issue was ignored again since.

    Somebody taking the ignore back and putting it on again, while Spook was
    not following, in another version of Home Assistant. Or the issue went,
    came back, and was ignored again. Both are an ignore for good.
    """
    if issue.domain == DOMAIN or snooze.created is None:
        return False

    return (
        snooze.dismissed_version != issue.dismissed_version
        or snooze.created != issue.created.isoformat()
    )


@callback
def async_get_repair_snoozes(hass: HomeAssistant) -> RepairSnoozes | None:
    """Return the snoozes, or None while Spook is not set up."""
    return hass.data.get(DATA_REPAIR_SNOOZES)


async def async_setup_repair_snoozes(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Read back the snoozes, and return the way to stop.

    Bringing back the ones that are due waits for `async_catch_up_repair_snoozes`.
    """
    if (store := hass.data.get(_DATA_STORE)) is None:
        store = hass.data[_DATA_STORE] = Store(hass, STORAGE_VERSION, STORAGE_KEY)

    snoozes = hass.data[DATA_REPAIR_SNOOZES] = RepairSnoozes(hass, store)
    await snoozes.async_load()

    @callback
    def _unload() -> None:
        """Stop, and take the register with it."""
        snoozes.async_stop()
        hass.data.pop(DATA_REPAIR_SNOOZES, None)

    return _unload


@callback
def async_catch_up_repair_snoozes(hass: HomeAssistant) -> None:
    """Bring back what is due, and wait for the rest."""
    if (snoozes := async_get_repair_snoozes(hass)) is not None:
        snoozes.async_catch_up()
