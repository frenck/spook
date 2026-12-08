"""Spook - Your homie. Remembering what somebody said to leave alone."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Protocol

from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er, issue_registry as ir
from homeassistant.helpers.storage import Store
from homeassistant.util.hass_dict import HassKey

from ..const import DOMAIN, LOGGER

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant

STORAGE_KEY = f"{DOMAIN}.dismissals"
STORAGE_VERSION = 1

# Not much rides on writing this the instant it changes, and pressing ignore
# on a handful of issues in a row is one write rather than a handful.
_SAVE_DELAY = 5

DATA_DISMISSALS: HassKey[Dismissals] = HassKey("spook_dismissals")

# Where the orphaned statistics repair kept these before there was one place
# for all of them. Its single issue is filed under its own name.
_LEGACY_KEPT_STATISTICS_KEY = f"{DOMAIN}.kept_statistics"
_LEGACY_KEPT_STATISTICS_VERSION = 1
_ORPHANED_STATISTICS = "orphaned_statistics"


@dataclass(frozen=True)
class _Offered:
    """What an issue Spook raised was about."""

    repair: str
    owner: str
    references: frozenset[str]


def _read_dismissed(stored: object) -> dict[str, dict[str, set[str]]]:
    """Return what was ignored, read back from disk, minus what makes no sense.

    The file can be edited by hand, or come back from an old backup. Whatever
    is in it, Spook sets up.
    """
    if not isinstance(stored, Mapping):
        if stored is not None:
            LOGGER.debug("Spook could not read its dismissals, starting over")
        return {}

    dismissed: dict[str, dict[str, set[str]]] = {}
    dropped = 0
    for repair, owners in stored.items():
        if not isinstance(repair, str) or not isinstance(owners, Mapping):
            dropped += 1
            continue

        dismissed[repair] = {}
        for owner, references in owners.items():
            # A string would pass for a list of its letters.
            if not isinstance(owner, str) or not isinstance(references, list):
                dropped += 1
                continue

            dismissed[repair][owner] = {
                reference for reference in references if isinstance(reference, str)
            }

    if dropped:
        LOGGER.debug("Spook dropped %s dismissals it could not read", dropped)

    return dismissed


class DismissalsFollower(Protocol):
    """Somebody keeping findings of their own, next to the dismissals."""

    def async_offered(
        self, issue_id: str, repair: str, owner: str, references: frozenset[str]
    ) -> None:
        """Hear what an issue is about."""

    def async_owner_moved(
        self, repairs: frozenset[str], old_owner: str, new_owner: str
    ) -> None:
        """Hear that what these repairs found in one thing moved to another."""


class Dismissals:  # pylint: disable=too-many-instance-attributes
    """The findings somebody ignored, per repair and per thing they were in.

    Home Assistant remembers that an issue was ignored, but it remembers it on
    the issue, and only for as long as that issue exists. Spook files an issue
    under its findings, so one finding more or less is a different issue, and
    an issue that goes for a moment is gone with its mark: an automation being
    reloaded, a dashboard that would not load, a restart before everything has
    arrived. Every one of those put an ignored finding back up as new. #1699,
    #1702.

    So the decision is written down here instead, where it outlasts the issue
    it was made on.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        store: Store[dict[str, dict[str, list[str]]]] | None = None,
        dismissed: dict[str, dict[str, list[str]]] | None = None,
    ) -> None:
        """Hold what was loaded."""
        self._hass = hass
        self._store = store
        self._dismissed = _read_dismissed(dismissed)
        self._offered: dict[str, _Offered] = {}

        # The issue that went last, per repair and per thing. What it was
        # about is kept until the next one goes, see where one is removed.
        self._went_last: dict[tuple[str, str], str] = {}

        # Which issues are ignored right now, so that a change can be told
        # from an update. Home Assistant says "update" for both somebody
        # ignoring an issue and a dashboard being renamed in its text.
        self._ignored = {
            issue_id
            for (domain, issue_id), issue in ir.async_get(hass).issues.items()
            if domain == DOMAIN and issue.dismissed_version is not None
        }

        # Issues somebody stopped ignoring before Spook had said again what
        # they were about, as happens in the minutes after a start. Taken
        # back for real once it does.
        self._taken_back: set[str] = set()

        # The repairs that file their issues under an entity, by its entity
        # ID. Not known until the repairs are loaded, and renames heard
        # before then wait for it.
        self._owned_by_entities: frozenset[str] | None = None
        self._renames_waiting: list[tuple[str, str]] = []

        # Whoever keeps findings of their own, like a snoozed issue: told
        # what an issue is about once Spook says so, and when what was
        # ignored moves along with a rename.
        self._followers: list[DismissalsFollower] = []

    @callback
    def async_follow(self, follower: DismissalsFollower) -> CALLBACK_TYPE:
        """Tell this follower what issues are about, and about renames."""
        self._followers.append(follower)

        @callback
        def _async_stop_following() -> None:
            if follower in self._followers:
                self._followers.remove(follower)

        return _async_stop_following

    @property
    def is_written_down(self) -> bool:
        """Return whether this is the copy that goes to disk."""
        return self._store is not None

    @callback
    def async_dismissed(self, repair: str, owner: str) -> set[str]:
        """Return what somebody ignored in this one, for this repair."""
        return set(self._dismissed.get(repair, {}).get(owner, ()))

    @callback
    def async_offer(
        self,
        issue_id: str,
        repair: str,
        owner: str,
        references: Iterable[str],
    ) -> None:
        """Remember what an issue is about, so ignoring it can be written down."""
        self._offered[issue_id] = _Offered(repair, owner, frozenset(references))
        for follower in list(self._followers):
            follower.async_offered(issue_id, repair, owner, frozenset(references))

        if issue_id in self._taken_back:
            self._taken_back.discard(issue_id)
            self.async_undismiss_offered(issue_id)

    @callback
    def async_was_offered(self, issue_id: str) -> bool:
        """Return whether Spook said what this issue is about, this run."""
        return issue_id in self._offered

    @callback
    def async_offered(self, issue_id: str) -> tuple[str, str, frozenset[str]] | None:
        """Return what Spook said this issue is about, this run, if it did.

        As the repair, the thing it was found in, and the findings.
        """
        if (offered := self._offered.get(issue_id)) is None:
            return None

        return offered.repair, offered.owner, offered.references

    @callback
    def async_dismiss_offered(self, issue_id: str) -> None:
        """Write down that the findings of this issue are to be left alone."""
        if (offered := self._offered.get(issue_id)) is None:
            return

        self.async_dismiss(offered.repair, offered.owner, offered.references)

    @callback
    def async_dismiss(
        self,
        repair: str,
        owner: str,
        references: Iterable[str],
    ) -> None:
        """Write down that these findings are to be left alone."""
        references = set(references)
        dismissed = self._dismissed.setdefault(repair, {}).setdefault(owner, set())
        if references <= dismissed:
            return

        dismissed |= references
        self._async_schedule_save()

    @callback
    def async_undismiss_offered(self, issue_id: str) -> None:
        """Take back ignoring the findings of this issue."""
        if (offered := self._offered.get(issue_id)) is None:
            return

        self.async_undismiss(offered.repair, offered.owner, offered.references)

    @callback
    def async_undismiss(
        self,
        repair: str,
        owner: str,
        references: Iterable[str],
    ) -> None:
        """Take back ignoring these findings."""
        references = set(references)
        owners = self._dismissed.get(repair, {})
        if not (dismissed := owners.get(owner)) or not (references & dismissed):
            return

        dismissed -= references
        if not dismissed:
            del owners[owner]
        self._async_schedule_save()

    @callback
    def async_issue_registry_updated(
        self,
        event: Event[ir.EventIssueRegistryUpdatedData],
    ) -> None:
        """Follow somebody ignoring an issue, or taking that back.

        Only a change in whether it is ignored counts. Any other update is
        Spook rewriting the text, and reading that as somebody's choice would
        throw away what they ignored the first time a name in it changed.
        """
        if event.data["domain"] != DOMAIN:
            return

        issue_id = event.data["issue_id"]
        if event.data["action"] == "remove":
            self._ignored.discard(issue_id)
            self._async_forget_what_went_before(issue_id)
            return

        if (
            issue := ir.async_get(self._hass).async_get_issue(DOMAIN, issue_id)
        ) is None:
            return

        ignored = issue.dismissed_version is not None
        if ignored == (issue_id in self._ignored):
            return

        if ignored:
            self._ignored.add(issue_id)
            self.async_dismiss_offered(issue_id)
            return

        self._ignored.discard(issue_id)
        if issue_id in self._offered:
            self.async_undismiss_offered(issue_id)
        else:
            self._taken_back.add(issue_id)

    @callback
    def async_owned_by_entities(self, repairs: Iterable[str]) -> None:
        """Say which repairs file their issues under an entity, by its entity ID.

        Only what these ignored moves along with a rename. Other repairs file
        under names that can look just like an entity ID, like a folder in
        `www` called `camera.front`, and that is not the camera.

        Renames heard before this are moved now, for an entity renamed while
        Home Assistant was still starting.
        """
        self._owned_by_entities = frozenset(repairs)

        waiting, self._renames_waiting = self._renames_waiting, []
        for old_entity_id, new_entity_id in waiting:
            self._async_move_owner(old_entity_id, new_entity_id)

    @callback
    def async_entity_registry_updated(
        self,
        event: Event[er.EventEntityRegistryUpdatedData],
    ) -> None:
        """Move what was ignored in an entity along with its new entity ID.

        Most repairs file their issues under the automation, script or group
        they found something in, by its entity ID. Without this, giving one a
        new entity ID brought back everything ignored in it, as new.
        """
        data = event.data
        if data["action"] != "update" or "old_entity_id" not in data:
            return

        if self._owned_by_entities is None:
            self._renames_waiting.append((data["old_entity_id"], data["entity_id"]))
            return

        self._async_move_owner(data["old_entity_id"], data["entity_id"])

    @callback
    def _async_move_owner(self, old_owner: str, new_owner: str) -> None:
        """Move what was ignored from one entity ID to another.

        Added to what the new one has already, as both were said by somebody.
        Moving what is no longer there does nothing, so hearing a rename
        twice moves it once.
        """
        repairs = self._owned_by_entities or frozenset()
        for follower in list(self._followers):
            follower.async_owner_moved(repairs, old_owner, new_owner)

        moved = False
        for repair in repairs:
            owners = self._dismissed.get(repair, {})
            if (dismissed := owners.pop(old_owner, None)) is None:
                continue

            owners.setdefault(new_owner, set()).update(dismissed)
            moved = True

        # An issue up under the old ID can still have its fix flow open, and
        # choosing ignore there writes down what it was about. Under the old
        # ID, nothing would ever read that again.
        for issue_id, offered in self._offered.items():
            if offered.repair in repairs and offered.owner == old_owner:
                self._offered[issue_id] = replace(offered, owner=new_owner)

        # And what went last goes along, or it is never forgotten: the next
        # one to go is about the new ID. The one coming along is the one
        # that went last, as the new ID was free to take: what went under it
        # before is older, and is forgotten unless it is up again.
        issue_registry = ir.async_get(self._hass)
        for repair in repairs:
            if (went := self._went_last.pop((repair, old_owner), None)) is None:
                continue

            went_before = self._went_last.get((repair, new_owner))
            self._went_last[(repair, new_owner)] = went
            if (
                went_before is not None
                and went_before != went
                and issue_registry.async_get_issue(DOMAIN, went_before) is None
            ):
                self._offered.pop(went_before, None)

        if moved:
            self._async_schedule_save()

    @callback
    def _async_forget_what_went_before(self, issue_id: str) -> None:
        """Forget the issue that went before this one, now that this one went.

        Every change in what a repair finds is an issue of its own, and
        remembering each of them for the whole run adds up. But not the one
        that went last: a fix flow can still be open on it, and choosing
        ignore there writes down what it was about. So one that goes is kept
        until the next one of the same repair about the same thing goes.

        Home Assistant hands out an event fired while it is busy handing out
        another one later, so an issue can be back by the time Spook hears it
        went. One that is there right now did not go, and is not forgotten.
        """
        if (offered := self._offered.get(issue_id)) is None:
            return

        issue_registry = ir.async_get(self._hass)
        if issue_registry.async_get_issue(DOMAIN, issue_id) is not None:
            return

        about = (offered.repair, offered.owner)
        went_before = self._went_last.get(about)
        self._went_last[about] = issue_id

        if (
            went_before is not None
            and went_before != issue_id
            and issue_registry.async_get_issue(DOMAIN, went_before) is None
        ):
            self._offered.pop(went_before, None)

    async def async_remove(self) -> None:
        """Remove what is on disk, and never write it again.

        A save still waiting would put the file back, a few seconds later or
        on the way down. Removing through the same store calls that off.
        """
        store, self._store = self._store, None
        if store is None:
            return

        # Saving waits for a write that is under way, and leaves none behind.
        # Not every Home Assistant that Spook runs on waits for one before it
        # removes the file, and a write landing after would put the file back.
        await store.async_save(self._data_to_save())
        await store.async_remove()

    async def async_write_now(self) -> None:
        """Write it down without waiting."""
        if self._store is not None:
            await self._store.async_save(self._data_to_save())

    @callback
    def _async_schedule_save(self) -> None:
        """Write it down, soon."""
        if self._store is not None:
            self._store.async_delay_save(self._data_to_save, _SAVE_DELAY)

    @callback
    def _data_to_save(self) -> dict[str, dict[str, list[str]]]:
        """Return what goes on disk."""
        return {
            repair: {owner: sorted(references) for owner, references in owners.items()}
            for repair, owners in self._dismissed.items()
            if owners
        }


@callback
def async_get_dismissals(hass: HomeAssistant) -> Dismissals:
    """Return the dismissals, or an empty set that is never written down.

    The empty set is for a repair asked to look without Spook having been set
    up around it, which is a test and not a house.
    """
    if (dismissals := hass.data.get(DATA_DISMISSALS)) is None:
        dismissals = hass.data[DATA_DISMISSALS] = Dismissals(hass)

    return dismissals


@callback
def async_dismissals_loaded(hass: HomeAssistant) -> bool:
    """Return whether what was ignored before has been read back."""
    dismissals = hass.data.get(DATA_DISMISSALS)
    return dismissals is not None and dismissals.is_written_down


async def _async_take_over_kept_statistics(
    hass: HomeAssistant,
    dismissals: Dismissals,
) -> None:
    """Carry over the statistics kept the way the orphaned statistics repair used to.

    It wrote them down in a store of its own, and then let the issue go, so
    nothing but that file still knows somebody said to keep them.
    """
    legacy: Store[dict[str, list[str]]] = Store(
        hass, _LEGACY_KEPT_STATISTICS_VERSION, _LEGACY_KEPT_STATISTICS_KEY
    )
    if (stored := await legacy.async_load()) is None:
        return

    # Damaged, it holds nothing to carry over, and goes like an empty one.
    listed = stored.get("statistic_ids") if isinstance(stored, Mapping) else None
    if not isinstance(listed, list):
        listed = []

    statistic_ids = {
        statistic_id for statistic_id in listed if isinstance(statistic_id, str)
    }
    if statistic_ids:
        dismissals.async_dismiss(
            _ORPHANED_STATISTICS, _ORPHANED_STATISTICS, statistic_ids
        )

        # On disk before the old file goes, so there is no moment where
        # neither holds it. Home Assistant logs a failed write rather than
        # raising it, so what landed is read back rather than assumed, and
        # the old file stays for another try if it is not all there.
        await dismissals.async_write_now()
        written = await Store[dict[str, dict[str, list[str]]]](
            hass, STORAGE_VERSION, STORAGE_KEY
        ).async_load()
        landed = _read_dismissed(written).get(_ORPHANED_STATISTICS, {})
        if not statistic_ids <= landed.get(_ORPHANED_STATISTICS, set()):
            return

    await legacy.async_remove()


async def async_setup_dismissals(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Load what was ignored before, and follow what gets ignored from now on.

    Before any repair looks, because the first thing a repair does with a
    finding is ask whether somebody already said to leave it alone.

    Loaded once and then kept, reloads included. Writing is put off for a few
    seconds, and a reload inside that window that read the disk again would
    start from before the latest ignore. Worse, the old and the new copy
    would each write their own idea of it later, and whichever went last
    would quietly throw away the other's.
    """
    dismissals = hass.data.get(DATA_DISMISSALS)
    if dismissals is None or not dismissals.is_written_down:
        store: Store[dict[str, dict[str, list[str]]]] = Store(
            hass, STORAGE_VERSION, STORAGE_KEY
        )
        dismissals = hass.data[DATA_DISMISSALS] = Dismissals(
            hass, store, await store.async_load()
        )
        await _async_take_over_kept_statistics(hass, dismissals)

    unsubscribes = [
        hass.bus.async_listen(
            ir.EVENT_REPAIRS_ISSUE_REGISTRY_UPDATED,
            dismissals.async_issue_registry_updated,
        ),
        # A callback, so it runs the moment the rename is announced. Repairs
        # hear the same news, but put off their look for a few seconds, so
        # what was ignored is under the new ID before they file anything
        # under it.
        hass.bus.async_listen(
            er.EVENT_ENTITY_REGISTRY_UPDATED,
            dismissals.async_entity_registry_updated,
        ),
    ]

    @callback
    def _async_unsubscribe() -> None:
        """Stop following both."""
        for unsubscribe in unsubscribes:
            unsubscribe()

    return _async_unsubscribe


async def async_remove_dismissals(hass: HomeAssistant) -> None:
    """Remove what was ignored, on disk too, for Spook being removed.

    Out of `hass.data` as well, so Spook added again in the same run starts
    from nothing rather than from what was kept across reloads.
    """
    # Carried over at the next setup otherwise, Spook added again or not.
    await Store(
        hass, _LEGACY_KEPT_STATISTICS_VERSION, _LEGACY_KEPT_STATISTICS_KEY
    ).async_remove()

    dismissals = hass.data.pop(DATA_DISMISSALS, None)
    if dismissals is not None and dismissals.is_written_down:
        await dismissals.async_remove()
        return

    # Not loaded in this run, like Spook disabled before the restart. The
    # file is still there.
    await Store(hass, STORAGE_VERSION, STORAGE_KEY).async_remove()
