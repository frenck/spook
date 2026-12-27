"""Spook - Your homie."""

from __future__ import annotations

from abc import ABC, abstractmethod
import asyncio
from collections import defaultdict
from collections.abc import Coroutine
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass, field
from datetime import timedelta
from enum import StrEnum
import hashlib
import importlib
import json
import os
from pathlib import Path
import time
from types import MappingProxyType
from typing import TYPE_CHECKING, Any, final, override
from urllib.parse import quote

from homeassistant import loader
from homeassistant.components import blueprint, lovelace as lovelace_const
from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.energy.data import (
    async_get_manager as async_get_energy_manager,
)
from homeassistant.components.homeassistant import HomeAssistantService
from homeassistant.components.repairs import ConfirmRepairFlow, RepairsFlow
from homeassistant.components.script import DOMAIN as SCRIPT_DOMAIN
from homeassistant.config_entries import (
    SIGNAL_CONFIG_ENTRY_CHANGED,
    ConfigEntry,
    ConfigEntryChange,
    ConfigEntryState,
)
from homeassistant.const import (
    CONF_ENTITIES,
    EVENT_LOVELACE_UPDATED,
    EVENT_STATE_CHANGED,
)
from homeassistant.core import CoreState, Event, HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import (
    area_registry as ar,
    collection,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    issue_registry as ir,
    label_registry as lr,
)
from homeassistant.helpers.debounce import Debouncer
from homeassistant.helpers.dispatcher import (
    async_dispatcher_connect,
    async_dispatcher_send,
)
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.event import async_call_later, async_track_time_interval
from homeassistant.helpers.recorder import get_instance
from homeassistant.util import dt as dt_util
from homeassistant.util.async_ import create_eager_task
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.signal_type import SignalType

from .base.configuration_cache import reading_for
from .base.settings import (
    SIGNAL_RULES_CHANGED,
    SIGNAL_SETTINGS_CHANGED,
    async_get_settings,
)
from .const import (
    DOMAIN,
    LOGGER,
    SCREENSHOT_HOME,
    SPOOK_PACKAGE,
    SPOOK_ROOT,
    YIELD_AFTER,
)
from .dashboards.resources import find_duplicates, is_yaml_managed, redundant_item_ids
from .ectoplasms.lovelace.dashboards import async_forget_changed_dashboard
from .ectoplasms.spook.triggers.state_changed import (
    WATCHED_ENTITY_REGISTRY_FIELDS,
    async_watched_entity_ids,
)
from .energy_dashboard.core_format import (
    async_save as async_save_energy,
    preferences_of as energy_preferences_of,
)
from .energy_dashboard.preferences import (
    async_unknown_energy_entities,
    async_unknown_solar_forecasts,
    energy_preferences_without,
    energy_preferences_without_solar_forecasts,
)
from .issues.dismissals import async_get_dismissals
from .issues.documentation import repair_documentation_url
from .issues.exclusions import (
    FINDINGS_KIND_BY_REFERENCE_LABEL,
    IssueOwner,
    async_get_exclusions,
    async_get_issue_owners,
)
from .issues.state_change_wakes import async_listen_entity_added_or_removed
from .recorder_database.questions import RecorderDidNotAnswer
from .recorder_database.statistics_sources import async_settled_orphaned_statistic_ids
from .references.action_extraction import async_renamed_since_load
from .references.attribute_checking import (
    NAMES_THE_STATE_HINT,
    async_note_attributes,
    async_unknown_attributes,
    did_you_mean,
    names_the_state,
)
from .references.attribute_value_checking import as_yaml, async_unknown_attribute_values
from .references.custom_integration_usage import (
    MARKETPLACE,
    FolderRemoval,
    async_used_custom_integrations,
    marketplace_installs,
    remove_custom_integration_folder,
)
from .references.entity_filtering import (
    SETTING_UP_STATES,
    async_filter_known_entity_ids,
    async_get_all_entity_ids,
    async_name_helper_in_the_registry,
    is_not_an_entity_id,
)
from .references.entity_renames import async_get_entity_renames
from .references.entity_suggestions import (
    async_describe_warmed_unknown_entities,
    async_is_said_to_be_no_entity_id,
    async_warm_rename_suggestions,
)
from .references.extraction import (
    AttributeValue,
    NamedReferences,
    async_referencing,
    config_to_judge,
    extract_attribute_references_from_config,
    extract_state_references_from_config,
    names_given_to_templates,
)
from .references.registry_usage import (
    async_empty_floors,
    async_unused_areas,
    async_unused_labels,
)
from .references.removal_evidence import async_removed_on_purpose
from .references.state_checking import (
    ALWAYS_A_NUMBER_HINT,
    async_listen_for_awaited_states,
    async_unknown_states,
)
from .templates.reading import ComparedState, ProbedAttribute
from .ui_helpers.sources import (
    MIN_MAX_ENTITY_IDS,
    async_helper_sources,
    async_unknown_helper_sources,
    async_unknown_min_max_members,
)

if TYPE_CHECKING:
    from collections.abc import (
        AsyncIterator,
        Awaitable,
        Callable,
        Iterable,
        Mapping,
        Sized,
    )
    from datetime import datetime
    from types import ModuleType

    from homeassistant.data_entry_flow import FlowResult
    from homeassistant.util.event_type import EventType

    from .base.settings import ExclusionKind
    from .issues.exclusions import ExcludedKind, FindingsKind


# Yield to the event loop after every batch of this many inspected
# entities; inspections are CPU-bound and must not stall the loop on
# large installations.
INSPECTION_YIELD_INTERVAL = 50

# Where a config entry comes to rest: set up, or not set up at all. Every
# other state is one it is passing through, or stuck in.
_SETTLED_STATES = frozenset({ConfigEntryState.LOADED, ConfigEntryState.NOT_LOADED})

# How long to give the recorder to say it has cleared what it was asked to.
# The same as Home Assistant allows its own Statistics page, which asks the
# recorder the same question the same way.
_CLEARING_TAKES_AT_MOST = 10

# Enough of a digest to tell two sets of findings apart. A collision would
# mean one dismissal covering a different finding in the same place, which is
# the thing this exists to prevent, and eight hex characters make that four
# billion to one.
_FINGERPRINT_LENGTH = 8


# A min/max helper needs at least this many members to function; Spook must
# not prune it below this.
_MIN_MAX_MINIMUM_MEMBERS = 2

#: Sent with the ID of a rule when something about it changed that the
#: settings do not say: a look of it started or ended, or switching it on or
#: off is done. Whoever shows the rules reads that one again. Sent on every
#: such moment, also when it changed nothing anybody sees, so a listener
#: compares with what it had.
SIGNAL_RULE_STATUS_CHANGED: SignalType[str] = SignalType(
    f"{DOMAIN}_rule_status_changed"
)

# How long the first round of inspections after a start is spread over. All
# of them looking at once, on an instance that has only just started and
# often still has integrations adding devices, is a solid block of work at
# the worst moment for it. #1898.
FIRST_INSPECTIONS_SPREAD_OVER = timedelta(minutes=2)

# The screenshot home does not wait longer than that either, see
# `SCREENSHOT_HOME`: Spook has no word on a home until every repair has looked.
_SCREENSHOT_HOME_LOOKS_WITHIN = FIRST_INSPECTIONS_SPREAD_OVER

# How long a repair whose look failed waits before it looks once more. Long
# enough for whatever it tripped over to settle, short enough that what it
# reported before does not stay up wrong for long.
LOOK_ONCE_MORE_AFTER = timedelta(minutes=1)

# How often a repair looks that wakes for only some of what the entity
# registry writes, when nothing else brings a look. A field it reads and does
# not say it reads leaves a finding stale for this long at worst, and no
# longer. A look of these is cheap: what it asks is warm from the round
# before, and none of them asks the recorder.
LOOK_AT_LEAST_DAILY = timedelta(days=1)

# Whose turn it is to inspect: one repair at a time, for all of them. Each
# round hands the loop back every few milliseconds, but the loop runs every
# task that is ready before it gets back to Home Assistant's own I/O. With
# a few dozen rounds started by the same reload, all of them are ready, so
# those few milliseconds added up to the better part of a second. Taking
# turns keeps each stretch to what one round holds. The total work stays
# the same, it is only spread out.
#
# This one is for repairs made on their own. The repairs Spook sets up get
# one of their own from the repair manager, see `inspection_turn`.
_INSPECTION_TURN: HassKey[asyncio.Lock] = HassKey("spook_inspection_turn")


def _config_entry_fingerprint(entry: ConfigEntry) -> str:
    """Return a digest of the parts of a config entry the repairs read.

    UPDATED rides along on more than options: renames, disables and subentry
    changes leave those untouched, so they go into the fingerprint as well.

    So does having loaded or unloaded, and only that much of the state: a
    repair reading what a loaded entry holds, or naming the entities it
    brings, has to look again when it gets there. A failing setup goes from
    one try to the next without ever being either.

    And whether Home Assistant is still trying to set it up. An action of an
    integration that is retrying is not reported, one that gave up is, and
    giving up brings no other event that would have a repair look. Waiting
    for the next attempt and the attempt itself are the same here, so an
    entry that keeps retrying still changes nothing from one to the next.

    The entry's data stays out. No repair reads it, and it is where an
    integration keeps its tokens: every token refresh fires UPDATED, and used
    to send every repair listening through a full look.
    """
    return hashlib.sha256(
        json.dumps(
            {
                "settled": (
                    entry.state.value if entry.state in _SETTLED_STATES else None
                ),
                "setting_up": entry.state in SETTING_UP_STATES,
                "options": dict(entry.options),
                "title": entry.title,
                "disabled_by": entry.disabled_by,
                "subentries": {
                    subentry_id: dict(subentry.data)
                    for subentry_id, subentry in sorted(entry.subentries.items())
                },
            },
            sort_keys=True,
            default=str,
        ).encode()
    ).hexdigest()


def _plural(items: Sized) -> str:
    """Return the plural suffix for a sized collection."""
    return "" if len(items) == 1 else "s"


def _bulleted(items: Iterable[str]) -> str:
    """Return the markdown list a repair puts its findings in."""
    return "\n".join(f"- `{item}`" for item in items)


def format_config_entry_references(
    hass: HomeAssistant, entry_ids: Iterable[str]
) -> str:
    """Return the markdown list of config entries an action cannot use.

    One that exists was reported for being of another integration than the
    action asks for, so it says whose it is. That is usually the clue: the ID
    was copied over from an action of that other integration.
    """
    lines = []
    for entry_id in entry_ids:
        if (entry := hass.config_entries.async_get_entry(entry_id)) is None:
            lines.append(f"- `{entry_id}`")
        else:
            lines.append(
                f"- `{entry_id}` (belongs to {entry.title}, of `{entry.domain}`)"
            )
    return "\n".join(lines)


def _fingerprint(references: Iterable[str]) -> str:
    r"""Return a short digest of what a finding is about.

    Sorted first, because the same findings in a different order are the same
    findings, and an ID that moved would resurface an issue somebody had
    already dealt with.

    Each one is written down with its length in front of it, so that the
    digest reads two different sets two different ways. Joining them with a
    separator does not: a reference holding that separator borrows the one
    next to it, and `{"a\nb", "c"}` and `{"a", "b\nc"}` come out identical.
    Entity IDs cannot do that, but resource URLs, notifier names and
    customize keys are whatever somebody typed.
    """
    digest = hashlib.sha256()
    for reference in sorted(references):
        encoded = reference.encode()
        digest.update(f"{len(encoded)}:".encode())
        digest.update(encoded)

    return digest.hexdigest()[:_FINGERPRINT_LENGTH]


def is_issue_about(issue_id: str, repair: str, owner: str) -> bool:
    """Return whether an issue is one a repair filed about this one thing.

    Under the thing alone, or under it and a fingerprint of what was found
    in it, which changes whenever the findings do.
    """
    prefix = f"{repair}_{owner}"
    if issue_id == prefix:
        return True

    fingerprint = issue_id.removeprefix(f"{prefix}_")
    return (
        fingerprint != issue_id
        and len(fingerprint) == _FINGERPRINT_LENGTH
        and all(character in "0123456789abcdef" for character in fingerprint)
    )


class AbstractSpookRepairBase(ABC):  # pylint: disable=too-many-instance-attributes
    """Abstract base class to hold a Spook repairs."""

    domain: str
    repair: str

    #: What the issues of this repair are about, for Spook's exclusions:
    #: "entity" when every issue is filed under an entity ID, "area" under
    #: an area ID, "dashboard" under a URL path, "config_entry" under a
    #: config entry ID, and so on for every kind but a device, by the ID
    #: the issue is filed under. A thing on Spook's own list or carrying its
    #: label, or in a device, area or floor that is, gets no issue. `None`
    #: for a repair about nothing the list holds, like one that files a
    #: single issue under its own name: ignoring works per finding there.
    #: Named after the label, which came first.
    excluded_by_label: ExcludedKind | None = None

    #: The other kinds this repair files some of its issues under, saying so
    #: with `excluded_as` on each of those. A change to them has it look
    #: again too. For a repair that files under more than one kind, like a
    #: template from the UI under its config entry and one from YAML under
    #: its entity.
    excluded_as_well: frozenset[ExcludedKind] = frozenset()

    #: What the `references` of its issues are, when they are things in the
    #: house: an entity ID, a device ID, or the ID of an area, floor or
    #: label. X-ray says it of one that is gone. `None` when they are no
    #: thing, like actions or templates.
    references_kind: FindingsKind | None = None

    hass: HomeAssistant
    issue_registry: ir.IssueRegistry
    area_registry: ar.AreaRegistry
    device_registry: dr.DeviceRegistry
    entity_registry: er.EntityRegistry

    #: The kinds on Spook's list that reach this repair, for one that is
    #: reached by less than what its issues are filed under and what that
    #: is in. Like an alert, an entity without a registry entry: no device,
    #: area or floor gets to it. `None` works it out from the kinds above.
    excluded_by: tuple[ExclusionKind, ...] | None = None

    issue_ids: set[str]

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the service."""
        self.hass = hass
        self.issue_registry = ir.async_get(hass)
        self.area_registry = ar.async_get(hass)
        self.device_registry = dr.async_get(hass)
        self.entity_registry = er.async_get(hass)
        self.issue_ids = set()
        self._left_out: set[str] = set()
        self._deactivated = False

    def _references_kind(self) -> FindingsKind | None:
        """Return what the references of its issues are, see `references_kind`."""
        return self.references_kind

    @final
    @callback
    # pylint: disable-next=too-many-arguments,too-many-locals
    def async_create_issue(  # noqa: PLR0913
        self,
        *,
        breaks_in_ha_version: str | None = None,
        data: dict[str, str | int | float | None] | None = None,
        excluded_as: ExcludedKind | None = None,
        is_fixable: bool = False,
        is_persistent: bool = False,
        issue_domain: str | None = None,
        issue_id: str,
        learn_more_url: str | None = None,
        references: Iterable[str] | None = None,
        severity: ir.IssueSeverity = ir.IssueSeverity.WARNING,
        translation_key: str | None = None,
        translation_placeholders: dict[str, str] | None = None,
    ) -> None:
        """Create an issue.

        `translation_key` defaults to the repair's own name, which is what
        nearly every repair wants. Pass one when the same finding needs to be
        worded differently depending on what the house looks like, so that the
        alternative is a translated string of its own rather than a sentence
        smuggled in through a placeholder.

        `references` is what the issue is reporting, when that is a list of
        things rather than the one place they were found in. Pass it and the
        ID follows the findings, so that pressing "ignore" means "not these"
        rather than "nothing here, ever". Without it an issue keyed to a
        script keeps its dismissal while its text is quietly rewritten
        underneath, and the next genuinely broken thing in that script is
        hidden by a decision somebody made about something else. #1395.

        Without it the issue is about the one thing it is filed under, like
        an empty area or a folder in `www`, and that thing is its finding.
        The ID stays as it always was, so an ignore made before Spook wrote
        these down is still on the issue, and gets written down from there.

        `excluded_as` is the kind of thing this one issue is filed under, for
        a repair whose issues are not all of one kind. Without it, it is the
        kind of the repair.
        """
        if self._deactivated:
            return

        owner = issue_id
        if references is None:
            findings = [owner]
        else:
            findings = list(references)
            issue_id = f"{issue_id}_{_fingerprint(findings)}"

        # Not filed and not remembered, so the look takes down what it filed
        # before. What was ignored stays written down with the dismissals,
        # for the exclusion coming off again.
        kind = excluded_as or self.excluded_by_label
        if kind is not None and async_get_exclusions(self.hass).is_excluded(
            kind, owner
        ):
            # By owner, not by issue: the score asks how many things were
            # kept out, and one owner can file more than one issue.
            self._left_out.add(owner)
            self._async_keep_the_dismissal(f"{self.repair}_{issue_id}", owner, findings)
            return

        self.issue_ids.add(issue_id)
        if kind is not None:
            async_get_issue_owners(self.hass)[f"{self.repair}_{issue_id}"] = IssueOwner(
                kind,
                owner,
                () if references is None else tuple(findings),
                None if references is None else self._references_kind(),
            )

        ir.async_create_issue(
            self.hass,
            breaks_in_ha_version=breaks_in_ha_version,
            data=data,
            domain=DOMAIN,
            is_fixable=is_fixable,
            is_persistent=is_persistent,
            issue_domain=issue_domain or self.domain,
            issue_id=f"{self.repair}_{issue_id}",
            learn_more_url=learn_more_url or repair_documentation_url(self.repair),
            severity=severity,
            translation_key=translation_key or self.repair,
            translation_placeholders=translation_placeholders,
        )

        self._async_carry_over_dismissal(f"{self.repair}_{issue_id}", owner, findings)

    @final
    @callback
    def _async_carry_over_dismissal(
        self,
        issue_id: str,
        owner: str,
        findings: list[str],
    ) -> None:
        """Keep an issue ignored when what it reports was ignored already.

        Home Assistant only remembers an ignore on the issue it was pressed
        on, and only while that issue exists. An issue filed under its
        findings is a new issue whenever they change, and any issue is gone
        once its finding is, if only for a moment. So a list that got
        shorter, an automation that reloaded, or an empty area that briefly
        held a lamp, came back as something nobody had ever seen. Spook
        writes the decision down itself, and anything it reports that was all
        ignored before is ignored again from the start. Anything new on the
        list makes it news, and it comes up as usual.
        """
        dismissals = async_get_dismissals(self.hass)
        dismissals.async_offer(issue_id, self.repair, owner, findings)

        issue = self.issue_registry.async_get_issue(DOMAIN, issue_id)
        if issue is not None and issue.dismissed_version is not None:
            # Ignored, but perhaps from before Spook wrote these down, or by a
            # route it did not see. Either way it is a decision to keep.
            dismissals.async_dismiss_offered(issue_id)
            return

        if set(findings) <= dismissals.async_dismissed(self.repair, owner):
            ir.async_ignore_issue(self.hass, DOMAIN, issue_id, ignore=True)

    @final
    @callback
    def _async_keep_the_dismissal(
        self,
        issue_id: str,
        owner: str,
        findings: list[str],
    ) -> None:
        """Write down an ignore that is on the issue alone, before it goes.

        For an issue Spook no longer files, because its owner is excluded.
        An ignore made before Spook wrote these down is on the issue and
        nowhere else, and the look about to take the issue down would take
        the ignore with it. Ending the exclusion would then bring the
        finding back as news.
        """
        issue = self.issue_registry.async_get_issue(DOMAIN, issue_id)
        if issue is None or issue.dismissed_version is None:
            return

        dismissals = async_get_dismissals(self.hass)
        dismissals.async_offer(issue_id, self.repair, owner, findings)
        dismissals.async_dismiss_offered(issue_id)

    @final
    @callback
    def async_delete_issue(
        self,
        issue_id: str,
    ) -> None:
        """Remove an issue."""
        if self._deactivated:
            return

        self.issue_ids.discard(issue_id)
        async_get_issue_owners(self.hass).pop(f"{self.repair}_{issue_id}", None)
        ir.async_delete_issue(
            self.hass,
            domain=DOMAIN,
            issue_id=f"{self.repair}_{issue_id}",
        )

    @abstractmethod
    async def async_activate(self) -> None:
        """Handle the activating a repair."""
        raise NotImplementedError

    @abstractmethod
    async def async_inspect(self) -> None:
        """Trigger a repair check."""
        raise NotImplementedError

    async def async_deactivate(self) -> None:
        """Unregister the repair, and leave what it reported where it is.

        Deliberately takes nothing down, and that is the point of it. Somebody
        pressing "ignore" has that written on the issue itself, so deleting
        the issue takes the mark with it and the next inspection puts the same
        thing back as something nobody has ever seen. Home Assistant keeps an
        issue over a restart for exactly that reason, as an empty record
        holding only the mark, and reporting the same thing again finds it and
        leaves it alone.

        Which makes this a matter of not getting in the way. Every repair
        already compares what it left in the registry against what it finds
        when it next looks, and deletes what is no longer there, so the tidying
        this used to do happens anyway and happens later, when there is
        something to compare against. #1572.

        What it does stop is a look already under way. Shutting the debouncer
        down cancels the next one, not one waiting halfway through, and that
        one carried on afterwards: filing what it found for a Spook that was
        disabled, or after a reload clearing the fresh issues of the repair
        that replaced it. From here on it changes nothing.
        """
        self._deactivated = True


class CouldNotLook(Exception):  # noqa: N818
    """Raised by a repair that cannot judge anything this round.

    Something it needs to tell right from wrong is not there or cannot be
    read, while what it reported before may well still be true. A round that
    ends early without it counts as a clean one, and the cleanup then takes
    down every issue the repair had, as if all was well. So this keeps them,
    the way a round that failed does.

    Not a `HomeAssistantError`: nothing failed, and it must not end up in a
    handler meant for one. The reason is Spook's own words, and ends up in
    the diagnostics download, so it never names anything a person chose.
    """


class LookOutcome(StrEnum):
    """How a look of a repair went.

    Nothing to look at is a look that went fine, on a home that has none of
    what the repair reads, like no dashboard at all. The repair says so
    itself, see `async_found_nothing_to_look_at`.
    """

    FINE = "fine"
    FAILED = "failed"
    COULD_NOT_LOOK = "could_not_look"
    NOTHING_TO_LOOK_AT = "nothing_to_look_at"


@dataclass(frozen=True, slots=True)
class LastLook:
    """How the last look of a repair went, for the diagnostics and the panel.

    Nothing decides anything on it. `detail` is the type of the error for a
    look that failed, never its message, which can name an entity or a path.
    For a look that could not be done it is the reason the repair gave.

    `left_out` is how many owners were excluded and got no issue in this
    look. Without it, a rule whose every finding is excluded reads as
    a clean pass. A look that failed or could not look keeps what it
    counted until it stopped, which can be halfway: a floor, not a total.
    The outcome says how far to trust it, and zero would claim nothing was
    kept out, which is no more true.
    """

    finished: datetime
    outcome: LookOutcome
    detail: str | None = None
    left_out: int = 0


class _InspectionDebouncer(Debouncer[Coroutine[Any, Any, None]]):
    """A debouncer that tells its repair every time it is asked for a look.

    Home Assistant's debouncer drops a call that comes in while the function
    runs, once the cooldown runs out before the run does: any call is as good
    as another, it says. For an inspection it is not. Whatever changed after
    the round read it went unseen until something else asked for a look,
    which for some repairs is a day away. The repair uses this to look once
    more after such a round, see `_async_inspect_with_cleanup`.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        *,
        function: Callable[[], Coroutine[Any, Any, None]],
        asked: Callable[[], None],
    ) -> None:
        """Initialize the debouncer."""
        super().__init__(hass, LOGGER, cooldown=3, immediate=False, function=function)
        self._asked = asked

    async def async_call(self) -> None:
        """Ask for a look."""
        self._asked()
        await super().async_call()

    @callback
    def async_schedule_call(self) -> None:
        """Ask for a look."""
        self._asked()
        super().async_schedule_call()


class AbstractSpookRepair(AbstractSpookRepairBase):  # pylint: disable=too-many-instance-attributes
    """Abstract base class to hold a Spook repairs."""

    #: Re-run the inspection when one of these is fired. Entity registry
    #: updates only when they change what the repair reads, see
    #: `inspect_entity_registry_fields`.
    inspect_events: set[EventType[Any] | str] | None = None

    #: The fields of an entity registry entry a look reads, apart from its
    #: entity ID. With the entity registry in `inspect_events`, an entity
    #: registered, removed or given another entity ID always brings a look.
    #: An update of anything else only when it changes one of these.
    #: Integrations write their entries all day long, and a name, an icon or
    #: an area picked in the UI was a look of the whole house for every
    #: repair listening. A field read and left out here makes a finding stale
    #: until the next look, so a repair narrowed this way looks at least once
    #: a day as well: `inspect_interval`. Field names as Home Assistant has
    #: them on `RegistryEntry`.
    inspect_entity_registry_fields: frozenset[str] = frozenset()

    inspect_debouncer: Debouncer[Coroutine[Any, Any, None]]
    #: Look again when a config entry changes: True for any, or the domain,
    #: or the domains, whose entries decide what this finds.
    inspect_config_entry_changed: bool | str | frozenset[str] = False
    inspect_on_reload: bool | str = False

    #: Look again once this one of Spook's own settings is set to another
    #: value, by its key in `NUMBER_SETTINGS`, like how long the repair
    #: waits. At once: whoever changed it wants to see what it does. Not for
    #: another setting changing: that leaves what this finds as it was.
    inspect_on_setting: str | None = None

    #: Re-run the inspection on this fixed interval, on top of any event
    #: triggers. Needed by repairs whose findings change with the passage of
    #: time alone (e.g. something going stale), not in response to an event.
    inspect_interval: timedelta | None = None

    #: Wait this long after activating before looking at all, and ignore
    #: everything that would trigger a look until then. For repairs that ask
    #: the recorder, which has its hands full right after a start. After a
    #: start the repair manager hands every repair without one its own turn
    #: instead, so they do not all look at the same moment.
    first_inspection_delay: timedelta | None = None

    #: Whose turn it is to look, handed over by the repair manager: one for
    #: all the repairs of one setup of Spook. A look that never ends then
    #: holds up the repairs set up alongside it and no others, so reloading
    #: Spook is a way out. A repair made on its own, without a manager,
    #: shares the one in `hass.data`.
    inspection_turn: asyncio.Lock | None = None

    #: Re-run the inspection when an entity appears or goes. Needed by repairs
    #: about entity references, as plenty of entities never touch the entity
    #: registry: one set by a script or a template without a unique ID arrives
    #: as a state and nothing else, often well after Home Assistant started.
    #:
    #: A domain instead of `True` narrows it to that domain's own entities.
    #: A reload removes what changed and adds it back once it is done, so that
    #: is when there is something new to look at, where the reload being
    #: called, `inspect_on_reload`, comes before anything was reloaded.
    inspect_on_entity_added_or_removed: bool | str = False

    #: Re-run the inspection when an entity gains an attribute it was reported
    #: without, handed over with `_await_attributes`. A sensor that lost its
    #: attributes for a while gets them back without anything else that would
    #: bring a look: no reload, no registry change, and the daily look can be
    #: a day away. #1995.
    inspect_when_attributes_appear: bool = False

    automatically_clean_up_issues: bool = False
    possible_issue_ids: set[str]

    _event_subs: set[Callable[[], None]]
    _attributes_awaited: dict[str, frozenset[str]]
    _config_entry_fingerprints: dict[str, str]

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the repair."""
        super().__init__(hass)
        self._event_subs = set()
        self.possible_issue_ids = set()
        self._waiting_for_first_inspection = False
        self._attributes_awaited = {}
        self._config_entry_fingerprints = {}
        self._asked_for_a_look = False
        self._looked_once_more = False
        self._cancel_look_once_more: Callable[[], None] | None = None
        self._round_waiting_for_its_turn: asyncio.Task[Any] | None = None
        self._looks_under_way = 0
        self._found_nothing_to_look_at = False
        self.last_look: LastLook | None = None

    @property
    def is_looking(self) -> bool:
        """Return whether a look runs, or waits for its turn.

        Never for a repair that was deactivated. A look it still finishes
        changes nothing, and is no look of the rule any more: switched back
        on, the rule is a fresh repair.
        """
        return self._looks_under_way > 0 and not self._deactivated

    @callback
    def _await_attributes(self, pairs: Iterable[tuple[str, str]]) -> None:
        """Remember the (entity ID, attribute) pairs this round reported.

        Replaced every round, so what is fixed or gone is no longer waited on.
        """
        awaited: dict[str, set[str]] = {}
        for entity_id, attribute in pairs:
            awaited.setdefault(entity_id, set()).add(attribute)
        self._attributes_awaited = {
            entity_id: frozenset(attributes)
            for entity_id, attributes in awaited.items()
        }

    @callback
    def _nothing_to_look_for(self) -> bool:
        """Return whether a round that came due should not look after all."""
        return (
            self.hass.is_stopping
            or self.hass.state is CoreState.stopped
            or self._waiting_for_first_inspection
            or self._deactivated
        )

    @asynccontextmanager
    async def _async_turn(self) -> AsyncIterator[None]:
        """Wait for the turn to look, and hand it on afterwards.

        Deactivating the repair calls the wait off. Behind a look that never
        ends, the round would otherwise wait for as long as Home Assistant
        runs, holding on to a repair that is long gone, one more with every
        reload of Spook.
        """
        turn = self.inspection_turn
        if turn is None:
            turn = self.hass.data.setdefault(_INSPECTION_TURN, asyncio.Lock())

        self._round_waiting_for_its_turn = asyncio.current_task()
        try:
            await turn.acquire()
        finally:
            self._round_waiting_for_its_turn = None

        try:
            yield
        finally:
            turn.release()

    async def _async_inspect_with_cleanup(self) -> None:
        """Run an inspection in turn, and clean up issues no longer valid.

        Whoever shows the rules is told when the look starts and when it
        ends. The end in a `finally`, so it is told however the look ends:
        given up on at once, failed, or called off while it waited for its
        turn, which is what deactivating does.
        """
        self._looks_under_way += 1
        async_dispatcher_send(self.hass, SIGNAL_RULE_STATUS_CHANGED, self.repair)
        try:
            await self._async_inspect_in_turn()
        finally:
            self._looks_under_way -= 1
            async_dispatcher_send(self.hass, SIGNAL_RULE_STATUS_CHANGED, self.repair)

    async def _async_inspect_in_turn(self) -> None:
        """Wait for the turn to look, look, and note how it went."""
        # Checked before waiting for the turn. A round that comes due while
        # Home Assistant stops is one it waits for, and behind a look that
        # never ends, it waited until its stop gave up on it.
        if self._nothing_to_look_for():
            return

        async with self._async_turn():
            # Checked again once the turn comes: waiting for it can take a
            # while, and Home Assistant may be stopping, or Spook unloaded,
            # by then.
            if self._nothing_to_look_for():
                return

            # Whatever was asked for until now, this round reads after it.
            self._asked_for_a_look = False

            # Counted afresh by every look that runs, so the count belongs to
            # this one look and a look given up on above leaves it alone.
            self._left_out.clear()

            # Whatever asked for this round, it is the look once more a
            # failed one was waiting for. Also when it turns out it could not
            # look: no failure, but no look that landed either, so the one
            # look once more of that failure stays used up.
            self._async_call_off_the_look_once_more()

            # What the previous look found to look at says nothing about
            # this one.
            self._found_nothing_to_look_at = False

            try:
                await self._async_inspect_and_clean_up()
            except CouldNotLook as reason:
                # Debug, not a warning: some of these last as long as the
                # installation does, like a frontend built for development
                # that never has the icon list, and would warn every look.
                # No look once more either: it would find the same, and
                # whatever asks for a look next gets one as usual.
                LOGGER.debug(
                    "Spook repair %s.%s could not look, and keeps what it "
                    "reported before: %s",
                    self.domain,
                    self.repair,
                    reason,
                )
                self._async_note_the_look(LookOutcome.COULD_NOT_LOOK, str(reason))
            # pylint: disable-next=broad-exception-caught
            except Exception as err:  # noqa: BLE001
                # Logged here, and not left to the debouncer, which logs it
                # without saying which repair it was.
                self._async_look_once_more_after_failing(err)
                self._async_note_the_look(LookOutcome.FAILED, type(err).__name__)
            else:
                self._looked_once_more = False
                self._async_note_the_look(
                    LookOutcome.NOTHING_TO_LOOK_AT
                    if self._found_nothing_to_look_at
                    else LookOutcome.FINE
                )
            finally:
                # Asked for a look while this one ran: what it was asked about
                # may have changed after this round read it.
                if self._asked_for_a_look:
                    self.inspect_debouncer.async_schedule_call()

    @callback
    def _async_look_once_more_after_failing(self, error: Exception) -> None:
        """Log a round that failed, and look once more if it was the first.

        Until the next look, what the repair reported before the failure stays
        up, right or wrong, and for a repair that looks daily that is a day.
        One look once more, not a loop: a repair that keeps failing would
        otherwise keep failing every minute, for good.
        """
        # A repair on its way out has nothing to look once more for.
        looks_once_more = not (
            self._looked_once_more
            or self._deactivated
            or self.hass.is_stopping
            or self.hass.state is CoreState.stopped
        )
        what_comes_next = (
            f"looks once more in {LOOK_ONCE_MORE_AFTER.total_seconds():.0f} seconds"
            if looks_once_more
            else "does not try again until something asks for a look"
        )

        if isinstance(error, HomeAssistantError):
            # Home Assistant's way of saying what it was asked could not be
            # done, like YAML that does not read. Some repairs give up a round
            # on it on purpose, to keep what they reported. Nothing of Spook
            # broke, so no traceback and nobody is asked to report it.
            LOGGER.warning(
                "Spook repair %s.%s could not look and %s: %s",
                self.domain,
                self.repair,
                what_comes_next,
                error,
            )
        else:
            LOGGER.exception(
                "Spook repair %s.%s failed to inspect and %s; "
                "please report this issue at "
                "https://github.com/frenck/spook/issues",
                self.domain,
                self.repair,
                what_comes_next,
            )

        if not looks_once_more:
            return

        self._looked_once_more = True
        self._cancel_look_once_more = async_call_later(
            self.hass, LOOK_ONCE_MORE_AFTER, self._async_look_once_more
        )

    @callback
    def async_found_nothing_to_look_at(self) -> None:
        """Say this look had nothing at all to inspect.

        Called by a rule from its `async_inspect`, when the home has none of
        what it reads. Not an exception like `CouldNotLook`: the look ends as
        usual, and the cleanup after it takes down what an earlier look
        reported, the same as for any look that went fine. Only how the look
        is noted differs, so Spook's happiness does not count a rule that
        never had anything to look at as one that passed. A look that fails
        after this is noted as failed all the same.
        """
        self._found_nothing_to_look_at = True

    @callback
    def _async_note_the_look(
        self, outcome: LookOutcome, detail: str | None = None
    ) -> None:
        """Write down how the look that just finished went."""
        self.last_look = LastLook(
            dt_util.utcnow(), outcome, detail, left_out=len(self._left_out)
        )

    @callback
    def _async_look_once_more(self, _: datetime) -> None:
        """Ask for the look once more, through the debouncer like any other.

        The round checks for Home Assistant stopping once its turn comes, the
        same as for any look, and deactivating calls this off altogether.
        """
        self._cancel_look_once_more = None
        self.inspect_debouncer.async_schedule_call()

    @callback
    def _async_call_off_the_look_once_more(self) -> None:
        """Cancel a look once more that has not come yet."""
        if self._cancel_look_once_more is not None:
            self._cancel_look_once_more()
            self._cancel_look_once_more = None

    @callback
    def _async_remember_a_look_was_asked_for(self) -> None:
        """Remember a look was asked for, for a round that is reading."""
        self._asked_for_a_look = True

    async def _async_inspect_and_clean_up(self) -> None:
        """Run an inspection and clean up issues that are no longer valid."""
        if not self.automatically_clean_up_issues:
            try:
                await self.async_inspect()
            except Exception:
                # A look that failed keeps the next identical UPDATED a
                # reason to look again, so drop the fingerprints.
                self._config_entry_fingerprints.clear()
                raise
            return

        # Issues registered by earlier inspections. Anything not re-registered
        # during this inspection is no longer valid, including issues for
        # items that were removed entirely since the previous inspection.
        previous_issue_ids = self.issue_ids.copy()

        # Issues persisted in the issue registry for this repair. Covers
        # leftovers from before a restart, including those for items that
        # were removed while Home Assistant was down.
        prefix = f"{self.repair}_"
        registry_issue_ids = {
            issue_id.removeprefix(prefix)
            for domain, issue_id in self.issue_registry.issues
            if domain == DOMAIN and issue_id.startswith(prefix)
        }

        # Reset registered issues. If they are still valid, they will be
        # re-registered during the inspection.
        self.issue_ids.clear()

        try:
            await self.async_inspect()
        except Exception:
            # Restore the bookkeeping so the next successful inspection can
            # still clean up issues from before the failure. A round that
            # could not look comes through here too: it judged nothing, so
            # it keeps everything, and what it did find stays up as well.
            self.issue_ids.update(previous_issue_ids)
            # A look that failed keeps the next identical UPDATED a reason
            # to look again, so drop the fingerprints too.
            self._config_entry_fingerprints.clear()
            raise

        # Remove issues that are no longer valid after the inspection:
        # - previous_issue_ids covers issues whose item was resolved or
        #   removed since the previous inspection.
        # - registry_issue_ids covers stale issues persisted from an earlier
        #   runtime.
        # - possible_issue_ids covers inspected items, as a safety net.
        stale_issue_ids = (
            previous_issue_ids | registry_issue_ids | self.possible_issue_ids
        ) - self.issue_ids
        for issue_id in stale_issue_ids:
            self.async_delete_issue(issue_id)

    async def async_activate(self) -> None:  # noqa: C901
        """Handle the activating a repair."""
        # Debouncer to prevent multiple inspections / inspections fired quickly
        # after each other.
        self.inspect_debouncer = _InspectionDebouncer(
            self.hass,
            function=self._async_inspect_with_cleanup,
            asked=self._async_remember_a_look_was_asked_for,
        )

        if self.first_inspection_delay is None:
            # Spook says: Bounce!
            await self.inspect_debouncer.async_call()
        else:
            self._waiting_for_first_inspection = True

            @callback
            def _async_first_inspection(_: datetime) -> None:
                self._waiting_for_first_inspection = False
                self.inspect_debouncer.async_schedule_call()

            self._event_subs.add(
                async_call_later(
                    self.hass, self.first_inspection_delay, _async_first_inspection
                )
            )

        async def _async_call_inspect_debouncer(event: Event) -> None:
            # Trigger an inspection when an event is received from the event bus.
            if event.event_type == EVENT_LOVELACE_UPDATED:
                # What was read from the dashboard may say something else now.
                async_forget_changed_dashboard(self.hass, event)
            await self.inspect_debouncer.async_call()

        if self.inspect_events is not None:
            for event in self.inspect_events:
                self._event_subs.add(
                    self.hass.bus.async_listen(
                        event,
                        _async_call_inspect_debouncer,
                        event_filter=(
                            self._entity_registry_event_worth_a_look
                            if event == er.EVENT_ENTITY_REGISTRY_UPDATED
                            else self._device_registry_event_worth_a_look
                            if event == dr.EVENT_DEVICE_REGISTRY_UPDATED
                            else None
                        ),
                    ),
                )

        if self.inspect_interval is not None:
            self._look_on_the_clock(self.inspect_interval)

        if self.inspect_on_entity_added_or_removed:

            @callback
            def _async_entity_added_or_removed(_: Event) -> None:
                self.inspect_debouncer.async_schedule_call()

            self._event_subs.add(
                async_listen_entity_added_or_removed(
                    self.hass,
                    domain=self.inspect_on_entity_added_or_removed,
                    action=_async_entity_added_or_removed,
                ),
            )

        if self.inspect_when_attributes_appear:
            self._listen_for_awaited_attributes()

        if self.inspect_on_reload:

            @callback
            def _filter_event(data: Mapping[str, Any] | Event) -> bool:
                """Filter for reload events."""
                event_data = data.data if isinstance(data, Event) else data
                service = event_data.get("service")
                if service is None:
                    return False
                if service == "reload_all":
                    return True
                if service != "reload":
                    return False
                if self.inspect_on_reload is True:
                    return True
                return self.inspect_on_reload == event_data.get("domain")

            self._event_subs.add(
                self.hass.bus.async_listen(
                    "call_service",
                    _async_call_inspect_debouncer,
                    event_filter=_filter_event,
                ),
            )

        self._listen_for_its_setting()

        if self.inspect_config_entry_changed:
            # What an entry holds decides whether a change is a reason to
            # look again. UPDATED also fires on bare state transitions: an
            # entry stuck retrying its setup re-fires it on every attempt,
            # minutes apart for days on end, and each one used to send
            # every repair listening here through a full inspection. #2034.
            async def _async_config_entry_changed(
                change: ConfigEntryChange,
                entry: ConfigEntry,
            ) -> None:
                """Handle a changed config entry."""
                if not self._watches_config_entries_of(entry.domain):
                    return
                if change == ConfigEntryChange.UPDATED:
                    fingerprint = _config_entry_fingerprint(entry)
                    if (
                        self._config_entry_fingerprints.get(entry.entry_id)
                        == fingerprint
                    ):
                        return
                    self._config_entry_fingerprints[entry.entry_id] = fingerprint
                elif change == ConfigEntryChange.REMOVED:
                    self._config_entry_fingerprints.pop(entry.entry_id, None)
                await self.inspect_debouncer.async_call()

            # Every entry there is now, so the first UPDATED of each is held
            # against something. Left empty, that first one was a change
            # whatever it was about: after a start, the first token refresh
            # of every entry sent every repair listening through a full look.
            # Taken together with connecting, with nothing in between, and
            # before the first look reads anything: a change from here on is
            # either seen by the first look, or brings a look of its own.
            self._config_entry_fingerprints = {
                entry.entry_id: _config_entry_fingerprint(entry)
                for entry in self.hass.config_entries.async_entries()
                if self._watches_config_entries_of(entry.domain)
            }
            self._event_subs.add(
                async_dispatcher_connect(
                    self.hass,
                    SIGNAL_CONFIG_ENTRY_CHANGED,
                    _async_config_entry_changed,
                ),
            )

    @callback
    def _watches_config_entries_of(self, domain: str) -> bool:
        """Return whether a change to an entry of this domain brings a look."""
        watched = self.inspect_config_entry_changed
        if watched is True:
            return True
        if isinstance(watched, str):
            return domain == watched
        return bool(watched) and domain in watched

    @callback
    def _look_on_the_clock(self, interval: timedelta) -> None:
        """Look again every interval, counted from the first look.

        Not from now. Every repair is activated at the same moment, and a
        clock started then has every daily look of the house come due at
        once, a day later. The first looks are spread already, see
        `_first_inspection_delays`.
        """

        async def _async_call_inspect_debouncer_interval(_: datetime) -> None:
            # Trigger an inspection when the interval timer fires.
            await self.inspect_debouncer.async_call()

        @callback
        def _async_start_the_clock(_: datetime | None = None) -> None:
            self._event_subs.add(
                async_track_time_interval(
                    self.hass, _async_call_inspect_debouncer_interval, interval
                ),
            )

        if self.first_inspection_delay is None:
            _async_start_the_clock()
            return

        self._event_subs.add(
            async_call_later(
                self.hass, self.first_inspection_delay, _async_start_the_clock
            )
        )

    @callback
    def _listen_for_its_setting(self) -> None:
        """Look again once the setting in `inspect_on_setting` changes."""
        if (key := self.inspect_on_setting) is None:
            return

        setting = async_get_settings(self.hass).number(key)

        async def _async_settings_changed() -> None:
            """Look again, if the setting of this repair is what changed."""
            nonlocal setting
            if (current := async_get_settings(self.hass).number(key)) == setting:
                return

            setting = current
            await self.inspect_debouncer.async_call()

        self._event_subs.add(
            async_dispatcher_connect(
                self.hass, SIGNAL_SETTINGS_CHANGED, _async_settings_changed
            ),
        )

    @callback
    def _listen_for_awaited_attributes(self) -> None:
        """Look again once an entity gets an attribute this repair waits on."""

        @callback
        def _an_awaited_attribute_appeared(event_data: Mapping[str, Any]) -> bool:
            """Return whether an entity just got an attribute it was missing.

            Only the update it shows up in: a sensor that updates every second
            must not bring a look, and the recorder question that comes with
            it, each time.
            """
            awaited = self._attributes_awaited.get(event_data["entity_id"])
            if awaited is None or (new_state := event_data.get("new_state")) is None:
                return False

            old_state = event_data.get("old_state")
            had = old_state.attributes if old_state is not None else {}
            return any(
                attribute in new_state.attributes and attribute not in had
                for attribute in awaited
            )

        @callback
        def _async_attribute_appeared(event: Event) -> None:
            # Noted right away: it may be gone again by the time the look
            # comes, before the recorder has written it down.
            async_note_attributes(
                self.hass,
                event.data["entity_id"],
                event.data["new_state"].attributes,
            )
            self.inspect_debouncer.async_schedule_call()

        self._event_subs.add(
            self.hass.bus.async_listen(
                EVENT_STATE_CHANGED,
                _async_attribute_appeared,
                event_filter=_an_awaited_attribute_appeared,
            ),
        )

    @callback
    def _entity_registry_event_worth_a_look(
        self,
        event_data: er.EventEntityRegistryUpdatedData,
    ) -> bool:
        """Return whether an entity registry event is worth another look.

        An entity registered or removed always is, and so is one that got
        another entity ID: every repair names entities by it. Anything else
        only when it changed a field this repair reads.
        """
        if event_data["action"] != "update":
            return True

        changes = event_data["changes"]
        return (
            "entity_id" in changes
            or not self.inspect_entity_registry_fields.isdisjoint(changes)
        )

    @callback
    def _device_registry_event_worth_a_look(
        self,
        event_data: dr.EventDeviceRegistryUpdatedData,  # noqa: ARG002 # pylint: disable=unused-argument
    ) -> bool:
        """Return whether a device registry event is worth another look.

        Every one is, unless a repair knows better and says so.
        """
        return True

    async def async_deactivate(self) -> None:
        """Unregister the repair.

        Also for a repair that failed to activate, which may have failed
        before its debouncer was made.
        """
        for sub in self._event_subs.copy():
            sub()
            self._event_subs.discard(sub)
        self._async_call_off_the_look_once_more()
        if (debouncer := getattr(self, "inspect_debouncer", None)) is not None:
            debouncer.async_shutdown()

        # Shutting the debouncer down leaves a round that already started
        # waiting for its turn, see `_async_turn`.
        if self._round_waiting_for_its_turn is not None:
            self._round_waiting_for_its_turn.cancel()

        await super().async_deactivate()


class AbstractSpookEntityComponentUnknownReferencesRepair(AbstractSpookRepair, ABC):
    """Base class for repairs that find unknown references in component entities.

    Handles the shared boilerplate for inspecting entities loaded via
    `EntityComponent` (e.g. automations, scripts): iterating the component's
    entities, skipping unavailable ones, computing per-entity unknown references
    via a subclass hook, and creating an issue with the standard translation
    placeholders (``<reference_label>``, ``<entity_label>``, ``edit``,
    ``entity_id``).
    """

    automatically_clean_up_issues = True
    excluded_by_label = "entity"

    #: Entity class representing an unavailable/broken instance. Entities of
    #: this type are skipped during issue creation. ``None`` inspects every
    #: entity, including unavailable ones; repairs that diagnose *why* an
    #: entity is broken need exactly those.
    unavailable_entity_class: type | None = None

    #: Translation placeholder key holding the entity's display name (e.g.
    #: ``"automation"`` or ``"script"``).
    entity_label: str

    #: Translation placeholder key holding the bulleted list of unknown
    #: references (e.g. ``"areas"``, ``"floors"``, ``"entities"``).
    reference_label: str

    #: Format string used to build the ``edit`` placeholder. Must contain a
    #: ``{unique_id}`` field (e.g. ``"/config/automation/edit/{unique_id}"``).
    edit_url_pattern: str

    #: When the references are entities, enrich each with why it is unknown
    #: (deleted on/by, or a likely rename). Only set on entity repairs.
    references_are_entities: bool = False

    #: Whether the entities can be ones a device step names by registry ID,
    #: renamed since Home Assistant loaded it. Those need another load, not
    #: another entity, and an issue about nothing else is worded that way, in
    #: the repair's own translation key with ``_renamed`` behind it.
    tells_renamed_since_load: bool = False

    #: Reads which entities a configuration names. For `tells_renamed_since_load`.
    _async_named_in: Callable[[dict[str, Any], frozenset[str]], Awaitable[set[str]]]

    #: The Home Assistant version in which what is reported stops working,
    #: for references that still work today. Home Assistant shows it with
    #: the issue.
    breaks_in_ha_version: str | None = None

    def _format_references(self, references: list[str]) -> str:
        """Return the bulleted reference list for the issue message."""
        if not self.references_are_entities:
            return "\n".join(f"- `{reference}`" for reference in references)

        # Something that is no entity ID at all comes after the entities that
        # do not exist, said to be what it is. No guess at what was meant:
        # `cover.blind.position` may have meant the cover, its position or
        # something else entirely, and a wrong suggestion is worse than none.
        said_apart = {
            value
            for value in references
            if async_is_said_to_be_no_entity_id(self.hass, value)
        }
        lines = [
            # Warmed for the whole round in `async_inspect` already.
            async_describe_warmed_unknown_entities(
                self.hass,
                [entity for entity in references if entity not in said_apart],
            ),
            *(
                f"- `{value}` (not an entity ID)"
                for value in references
                if value in said_apart
            ),
        ]
        return "\n".join(line for line in lines if line)

    # pylint: disable-next=unused-argument
    def _format_references_in(self, entity: Any, references: list[str]) -> str:  # noqa: ARG002
        """Return the reference list for the issue about ``entity``.

        The same for every entity, unless a repair says more about a
        reference than its ID, and that depends on where it was found.
        """
        return self._format_references(references)

    @override
    def _references_kind(self) -> FindingsKind | None:
        """Return the kind its placeholder says it lists, none for no thing."""
        return FINDINGS_KIND_BY_REFERENCE_LABEL.get(self.reference_label)

    async def _async_setup_inspection(self) -> None:
        """Prepare per-inspection state (called once per inspection cycle).

        Override to cache lookups (e.g. known IDs from a registry) on ``self``
        for use during per-entity inspection.
        """

    # pylint: disable-next=unused-argument
    def _should_inspect_entity(self, entity: Any) -> bool:  # noqa: ARG002
        """Decide whether the given entity should be inspected.

        Defaults to inspecting every entity. Override (e.g. to skip disabled
        entities) when needed.
        """
        return True

    @abstractmethod
    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return the set of unknown referenced IDs for a single entity."""

    async def _async_only_renamed_since_load(
        self, entity: Any, unknown: set[str]
    ) -> bool:
        """Return if loading the entity again is all its unknown references need."""
        raw_config = getattr(entity, "raw_config", None)
        if not self.tells_renamed_since_load or not isinstance(raw_config, dict):
            return False
        named = await self._async_named_in(
            raw_config, names_given_to_templates(raw_config)
        )
        return unknown == async_renamed_since_load(
            self.hass, unknown, raw_config, named
        )

    def _edit_url(self, entity: Any) -> str:
        """Return the URL to edit the given entity.

        Items created in YAML can lack a unique ID, in which case there is no
        editor to deep-link to; fall back to the domain's overview page.
        """
        if entity.unique_id is None:
            return f"/config/{self.domain}/dashboard"
        return self.edit_url_pattern.format(unique_id=entity.unique_id)

    async def async_inspect(self) -> None:
        """Trigger an inspection.

        Nothing goes into ``possible_issue_ids`` here. An issue raised by this
        repair is keyed to its findings rather than to the entity they were
        found in, so a list of inspected entities no longer names anything
        that could be in the registry. What this repair left behind is read
        back out of the registry instead, which finds all of it.
        """
        if self.domain not in (instances := self.hass.data.get(DATA_INSTANCES, {})):
            return

        entity_component = instances[self.domain]

        LOGGER.debug("Spook is inspecting: %s", self.repair)

        await self._async_setup_inspection()

        # Taken as a snapshot, because this loop gives the event loop a turn
        # every so often and an automation being added or removed during one of
        # those turns changes the collection underneath it. Home Assistant says
        # so itself: "callers that iterate over this asynchronously should make
        # a copy". Without it the whole inspection dies on a `RuntimeError` and
        # takes the round with it, since nothing above catches that. #1558.
        #
        # An entity that arrives while a round is running is missed until the
        # next one, which is minutes away and no worse than arriving a moment
        # after the round finished.
        entities = list(entity_component.entities)

        # Collected first and reported afterwards, rather than an issue raised
        # the moment one is found. Describing a broken entity reference means
        # working out what it was probably meant to say, which is the most
        # expensive thing in the whole inspection, and gathering the round's
        # findings first lets all of that happen in one go. #1667.
        findings: list[tuple[Any, list[str], bool]] = []

        slice_started = time.monotonic()
        for index, entity in enumerate(entities):
            # Inspections are CPU-bound; periodically yield to the event loop
            # so large installations do not stall it. By count, and by the
            # clock as well: a count does not know how long an entity takes,
            # and a script with hundreds of templates takes a tenth of a
            # second or more to read, so fifty of them held the loop for
            # many seconds. #2005.
            if (
                index and index % INSPECTION_YIELD_INTERVAL == 0
            ) or time.monotonic() - slice_started > YIELD_AFTER:
                await asyncio.sleep(0)
                slice_started = time.monotonic()

            unavailable_class = self.unavailable_entity_class
            # pylint: disable-next=isinstance-second-argument-not-valid-type
            if unavailable_class is not None and isinstance(entity, unavailable_class):
                continue

            if not self._should_inspect_entity(entity):
                continue

            with reading_for(entity):
                unknown = await self._async_compute_unknown_references(entity)
                if not unknown:
                    continue
                only_renamed = await self._async_only_renamed_since_load(
                    entity, unknown
                )

            findings.append((entity, sorted(unknown), only_renamed))

        if self.references_are_entities and findings:
            await async_warm_rename_suggestions(
                self.hass,
                {
                    reference
                    for _, references, _ in findings
                    for reference in references
                    if not is_not_an_entity_id(reference)
                },
            )

        for entity, sorted_unknown, only_renamed in findings:
            self._async_create_issues_for(
                entity, sorted_unknown, only_renamed=only_renamed
            )
            LOGGER.debug(
                "Spook found unknown %s in %s and created an issue for it; %s: %s",
                self.reference_label,
                entity.entity_id,
                self.reference_label.capitalize(),
                ", ".join(sorted_unknown),
            )

    @callback
    def _async_create_issues_for(
        self, entity: Any, references: list[str], *, only_renamed: bool = False
    ) -> None:
        """Create the issue about what was found in ``entity``.

        One issue per entity. A repair that tells its findings apart, like
        the ones that are a blueprint's and the ones that are not, can file
        more than one.
        """
        self.async_create_issue(
            breaks_in_ha_version=self.breaks_in_ha_version,
            issue_id=entity.entity_id,
            references=references,
            translation_key=f"{self.repair}_renamed" if only_renamed else None,
            translation_placeholders={
                self.reference_label: self._format_references_in(entity, references),
                self.entity_label: entity.name,
                "edit": self._edit_url(entity),
                "entity_id": entity.entity_id,
            },
        )


class DeviceReferencesRepairMixin:  # pylint: disable=too-few-public-methods
    """Look again on a device registry event only if it is about a device in use.

    For a repair that reports device IDs nothing knows. Whether an ID is known
    only changes when a device by that ID, or split from one by that ID, comes
    or goes, and only matters for an ID an automation, script or template
    names. Any other device registry event cannot change what the repair
    reports.

    Without this, every device that appears or disappears anywhere costs a
    full round over every automation or script. An integration that
    discovers devices by the thousand, and removes them again, keeps that
    going until the event loop misses the Supervisor's watchdog and Home
    Assistant Core gets restarted.

    What a round names only counts once the round is done. Until a first one
    is, every event is worth a look; while one runs, the last one done still
    decides, together with what the running one found so far. A device that
    comes or goes while a round runs, and that the round only gets to later,
    is not in the known devices the round started with or without; so the
    round looks again once it is done, if it turns out to name one.
    """

    domain: str
    hass: HomeAssistant
    inspect_debouncer: Debouncer[Coroutine[Any, Any, None]]
    _referenced_device_ids: set[str] | None = None
    _collecting_device_ids: set[str] | None = None
    _passed_over_device_ids: set[str] | None = None

    def _round_sees_everything(self) -> bool:
        """Return whether a round now gets to see all that can name a device.

        The automations or scripts are entities of their component, and
        until that is set up there are none to look at.
        """
        return self.domain in self.hass.data.get(DATA_INSTANCES, {})

    async def async_inspect(self) -> None:
        """Inspect, and keep the device IDs the round found named."""
        if not self._round_sees_everything():
            # Not all gets looked at, so not all that is named is found. That
            # is no account of what is named, and must not be kept as one.
            await super().async_inspect()  # type: ignore[misc]
            return

        self._collecting_device_ids = set()
        self._passed_over_device_ids = set()
        try:
            await super().async_inspect()  # type: ignore[misc]
        except BaseException:
            self._collecting_device_ids = None
            self._passed_over_device_ids = None
            raise
        self._referenced_device_ids = self._collecting_device_ids
        passed_over = self._passed_over_device_ids
        self._collecting_device_ids = None
        self._passed_over_device_ids = None

        if not self._referenced_device_ids.isdisjoint(passed_over):
            self.inspect_debouncer.async_schedule_call()

    def _remember_referenced_device_ids(self, device_ids: Iterable[str]) -> None:
        """Note device IDs an automation, script or template names, known or not."""
        if self._collecting_device_ids is not None:
            self._collecting_device_ids.update(
                device_id for device_id in device_ids if isinstance(device_id, str)
            )

    @callback
    def _device_registry_event_worth_a_look(
        self,
        event_data: dr.EventDeviceRegistryUpdatedData,
    ) -> bool:
        """Return whether the event is about a device that is named."""
        if self._referenced_device_ids is None:
            return True

        if event_data["action"] == "update":
            # The ID of a device never changes. The ID it was split from is
            # the only other one known through it, and only a migration sets
            # that.
            return "composite_device_id" in event_data["changes"]

        touched = {event_data["device_id"]}
        if event_data["action"] == "remove":
            device: Mapping[str, Any] = event_data.get("device") or {}
            touched.add(device.get("composite_device_id"))
        elif device_entry := dr.async_get(self.hass).async_get(event_data["device_id"]):
            touched.add(getattr(device_entry, "composite_device_id", None))

        if not (
            self._referenced_device_ids.isdisjoint(touched)
            and (self._collecting_device_ids or set()).isdisjoint(touched)
        ):
            return True

        if self._passed_over_device_ids is not None:
            self._passed_over_device_ids.update(
                device_id for device_id in touched if isinstance(device_id, str)
            )
        return False


def _as_written(name: str | ComparedState | ProbedAttribute | AttributeValue) -> Any:
    """Return the attribute, state or attribute value somebody wrote."""
    if isinstance(name, AttributeValue):
        return name.value
    if isinstance(name, ComparedState):
        return name.state
    if isinstance(name, ProbedAttribute):
        return name.attribute
    return name


def finding_reference(
    entity_id: str, name: str | ComparedState | ProbedAttribute | AttributeValue
) -> str:
    """Return how an unknown attribute or state is written down in an issue.

    A value of an attribute keeps its type: `2` and `"2"` are not the same
    thing to an attribute. One compared as text, like Spook's own trigger
    does, is kept apart too: it can have another best guess than the same
    value compared the way core does, and both belong in the issue.

    A state is the state, however it was compared: the same state named in
    a list and on its own is one finding, with one best guess. So is an
    attribute, however it was read.
    """
    if isinstance(name, AttributeValue):
        reference = f"{entity_id}[{name.attribute}]:{json.dumps(name.value)}"
        return f"{reference}:as-text" if name.as_text else reference
    return f"{entity_id}:{_as_written(name)}"


@dataclass(frozen=True, slots=True)
class UnknownName:
    """Something an entity never has, named in a configuration."""

    entity_id: str
    name: str | ComparedState | ProbedAttribute | AttributeValue
    suggestion: str | None
    # Whether it is a state, of an entity that is always a number.
    always_a_number: bool = False


#: How a state an entity is never in reads in an issue.
STATE_FINDING_LINE = "- `{name}` for `{entity_id}`"


def format_finding(
    finding: UnknownName, finding_line: str, *, names_attributes: bool = False
) -> str:
    """Return how one finding reads in an issue, with its best guess.

    ``finding_line`` has ``{name}`` and ``{entity_id}``. A value of an
    attribute reads the same whatever the repair, and so does a best guess.
    """
    if isinstance(name := finding.name, AttributeValue):
        line = f"- `{name.attribute}` of `{finding.entity_id}`: `{as_yaml(name.value)}`"
    else:
        line = finding_line.format(name=_as_written(name), entity_id=finding.entity_id)
    if finding.suggestion is not None:
        line += did_you_mean(_as_written(name), finding.suggestion)
    elif finding.always_a_number:
        line += f" ({ALWAYS_A_NUMBER_HINT})"
    elif (
        names_attributes
        and isinstance(name, (str, ProbedAttribute))
        and names_the_state(finding.entity_id, _as_written(name))
    ):
        line += f" ({NAMES_THE_STATE_HINT})"
    return line


def awaited_states(unknown: Iterable[UnknownName]) -> dict[str, frozenset[str]]:
    """Return the states found unknown, by entity, to look again once possible.

    Only the states: an attribute value is not waited on.
    """
    awaited: dict[str, set[str]] = defaultdict(set)
    for finding in unknown:
        if not isinstance(finding.name, AttributeValue):
            awaited[finding.entity_id].add(_as_written(finding.name))
    return {entity_id: frozenset(states) for entity_id, states in awaited.items()}


async def async_unknown_states_and_values(
    hass: HomeAssistant,
    pairs: Iterable[tuple[str, str | ComparedState | ProbedAttribute | AttributeValue]],
    *,
    found_states: Callable[[set[UnknownName]], None] | None = None,
) -> set[UnknownName]:
    """Return the (entity ID, state or attribute value) pairs never there.

    ``found_states`` hears the states first, before the attribute values
    are asked about: one that becomes possible meanwhile is heard then.
    """
    states: set[tuple[str, str | ComparedState]] = set()
    values: set[tuple[str, AttributeValue]] = set()
    for entity_id, name in pairs:
        if isinstance(name, AttributeValue):
            values.add((entity_id, name))
        else:
            states.add((entity_id, name))

    unknown = {
        UnknownName(
            finding.entity_id,
            finding.state,
            finding.suggestion,
            always_a_number=finding.always_a_number,
        )
        for finding in await async_unknown_states(hass, states)
    }
    if found_states is not None:
        found_states(unknown)

    unknown.update(
        UnknownName(
            finding.entity_id,
            AttributeValue(finding.attribute, finding.value, as_text=finding.as_text),
            finding.suggestion,
        )
        for finding in await async_unknown_attribute_values(hass, values)
    )
    return unknown


class AbstractSpookUnknownEntityNamesRepair(
    AbstractSpookEntityComponentUnknownReferencesRepair, ABC
):
    """Base for repairs about what an entity never has: an attribute, a state.

    A trigger or condition waiting on one loads fine and never fires, and
    says nothing about it. What an entity has is only known at runtime, and
    the last place to look is the recorder, so this does not look right at
    the start, when the recorder has its hands full. After that it looks
    whenever one of its own entities is added or removed, which is how a
    reload that changed something ends, on the usual events, and once a day
    for what changes with time alone: history being written.

    The whole round's references are worked out up front, so the recorder is
    asked once per round rather than once per automation.
    """

    first_inspection_delay = timedelta(minutes=10)
    inspect_interval = timedelta(days=1)

    # What Spook's own trigger reads to know what it watches, and whether an
    # entity is disabled: that takes its state away, and an entity without
    # one is passed over.
    inspect_entity_registry_fields = WATCHED_ENTITY_REGISTRY_FIELDS | {"disabled_by"}

    #: How one finding reads in the issue, with ``{name}`` and ``{entity_id}``.
    finding_line: str

    #: Whether the names are attributes, which can be the state by another name.
    names_attributes: bool = False

    _unknown_by_owner: dict[str, set[str]]
    _unknown_by_reference: dict[str, UnknownName]
    _inspected_configs: dict[str, Any]
    _named: dict[str, tuple[Any, NamedReferences]]

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the repair."""
        super().__init__(hass)
        self._named = {}
        self._inspected_configs = {}
        self._unknown_by_owner = {}
        self._unknown_by_reference = {}

    @abstractmethod
    def _references_in(self, config: dict[str, Any]) -> NamedReferences:
        """Return what a configuration names, and of which entities."""

    @abstractmethod
    async def _async_unknown(
        self,
        pairs: set[tuple[str, str | ComparedState | ProbedAttribute | AttributeValue]],
    ) -> set[UnknownName]:
        """Return the (entity ID, name) pairs the entity never has."""

    async def _async_unknown_this_round(
        self,
        pairs: set[tuple[str, str | ComparedState | ProbedAttribute | AttributeValue]],
    ) -> set[UnknownName]:
        """Return the pairs never there, for the round itself.

        The round's own, where what it finds may be remembered for later. A
        draft is asked about with `_async_unknown`, and changes nothing.
        """
        return await self._async_unknown(pairs)

    async def async_activate(self) -> None:
        """Look again once one of its own entities was added or removed.

        A reload removes what changed and adds it back once it is done, so
        that is when there is something new to look at. The reload service
        being called is too early: nothing has been reloaded yet.
        """
        await super().async_activate()

        @callback
        def _look_again(_: Event) -> None:
            self.inspect_debouncer.async_schedule_call()

        self._event_subs.add(
            async_listen_entity_added_or_removed(
                self.hass, domain=self.domain, action=_look_again
            )
        )

    def _named_in(
        self, entity: Any, config: dict[str, Any]
    ) -> set[tuple[str, str | ComparedState | ProbedAttribute | AttributeValue]]:
        """Return the (entity ID, name) pairs a configuration names.

        Read once per configuration, remembered against the configuration
        itself: a reload hands over a new one.
        """
        named = self._named.get(entity.entity_id)
        if named is None or named[0] is not config:
            named = (config, self._references_in(config_to_judge(entity, config)))
        self._named[entity.entity_id] = named
        references = named[1]

        # Resolved every round rather than remembered: what a registry ID
        # stands for moves when the entity is renamed, and what Spook's own
        # trigger watches moves with the registry. That one is asked of the
        # trigger itself, so it is exactly what the trigger would watch.
        pairs = {
            (entity_id, name)
            for reference, name in references.pairs
            if (
                entity_id := er.async_resolve_entity_id(self.entity_registry, reference)
            )
        }
        for trigger_config, name in references.followed:
            pairs.update(
                (entity_id, name)
                for entity_id in async_watched_entity_ids(self.hass, trigger_config)
            )
        return pairs

    def _is_inspected(self, entity: Any) -> bool:
        """Return whether the round looks at this entity, the way the base does."""
        unavailable_class = self.unavailable_entity_class
        # pylint: disable-next=isinstance-second-argument-not-valid-type
        if unavailable_class is not None and isinstance(entity, unavailable_class):
            return False
        return self._should_inspect_entity(entity)

    async def _async_setup_inspection(self) -> None:
        """Work out everything unknown of the round, in one go."""
        entities = list(self.hass.data[DATA_INSTANCES][self.domain].entities)

        configs: dict[str, Any] = {}
        named: dict[
            str, set[tuple[str, str | ComparedState | ProbedAttribute | AttributeValue]]
        ] = {}
        for entity in entities:
            # Reading a configuration is CPU-bound, and one can be big: the
            # event loop gets a turn after each.
            await asyncio.sleep(0)

            config = getattr(entity, "raw_config", None)
            if not isinstance(config, dict) or not self._is_inspected(entity):
                continue

            configs[entity.entity_id] = config
            with reading_for(entity):
                named[entity.entity_id] = self._named_in(entity, config)

        # Whatever is gone or not looked at this round is forgotten.
        self._named = {
            entity_id: remembered
            for entity_id, remembered in self._named.items()
            if entity_id in named
        }

        unknown = await self._async_unknown_this_round(
            {pair for pairs in named.values() for pair in pairs}
        )
        by_pair = {(finding.entity_id, finding.name): finding for finding in unknown}
        if self.inspect_when_attributes_appear:
            self._await_attributes(
                (finding.entity_id, _as_written(finding.name))
                for finding in unknown
                if isinstance(finding.name, (str, ProbedAttribute))
            )

        self._inspected_configs = configs
        self._unknown_by_reference = {
            finding_reference(*pair): finding for pair, finding in by_pair.items()
        }
        self._unknown_by_owner = {
            owner: {finding_reference(*pair) for pair in pairs & by_pair.keys()}
            for owner, pairs in named.items()
        }

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return what this entity names that its entities never have.

        Only for the very configuration it was worked out from, on the
        entity that is there now. One that was reloaded while the recorder
        was being asked, or while this round went by, may say something else
        entirely, and the next round looks at that.
        """
        current = self.hass.data[DATA_INSTANCES][self.domain].get_entity(
            entity.entity_id
        )
        if (
            current is not entity
            or self._inspected_configs.get(entity.entity_id) is None
            or getattr(entity, "raw_config", None)
            is not self._inspected_configs[entity.entity_id]
        ):
            return set()
        return self._unknown_by_owner.get(entity.entity_id, set())

    async def async_check_draft(self, draft: Any) -> list[str]:
        """Return what a draft names that is unknown, each with its best guess.

        A draft is in no round: it is not among the entities a round goes by,
        so it is asked about on its own, with the same readers.
        """
        unknown = await self._async_unknown(self._named_in(draft, draft.raw_config))

        # A set: the same state, compared in two ways, is two findings that
        # read the same.
        found = set()
        for finding in unknown:
            if isinstance(name := finding.name, AttributeValue):
                line = f"{name.attribute} of {finding.entity_id}: {as_yaml(name.value)}"
            else:
                line = finding_reference(finding.entity_id, name)
            if finding.suggestion is not None:
                line += did_you_mean(
                    _as_written(name), finding.suggestion, as_code=False
                )
            elif finding.always_a_number:
                line += f" ({ALWAYS_A_NUMBER_HINT})"
            found.add(line)
        return sorted(found)

    def _format_references(self, references: list[str]) -> str:
        """Return the list of findings, each with its entity and best guess."""
        return "\n".join(
            format_finding(
                self._unknown_by_reference[reference],
                self.finding_line,
                names_attributes=self.names_attributes,
            )
            for reference in references
        )


class AbstractSpookUnknownAttributesRepair(AbstractSpookUnknownEntityNamesRepair, ABC):
    """Base for repairs about attributes an entity never had."""

    reference_label = "attributes"
    finding_line = "- `{name}` of `{entity_id}`"
    names_attributes = True
    inspect_when_attributes_appear = True

    def _references_in(self, config: dict[str, Any]) -> NamedReferences:
        """Return the attributes a configuration names, and of which entities."""
        return extract_attribute_references_from_config(config)

    async def _async_unknown(
        self,
        pairs: set[tuple[str, str | ComparedState | ProbedAttribute | AttributeValue]],
    ) -> set[UnknownName]:
        """Return the (entity ID, attribute) pairs the entity never had."""
        attributes = {
            (entity_id, name)
            for entity_id, name in pairs
            if isinstance(name, (str, ProbedAttribute))
        }
        return {
            UnknownName(finding.entity_id, finding.attribute, finding.suggestion)
            for finding in await async_unknown_attributes(self.hass, attributes)
        }


class AbstractSpookUnknownStatesRepair(AbstractSpookUnknownEntityNamesRepair, ABC):
    """Base for repairs about states an entity is never in.

    Only for entities whose states are a fixed set, or always a number;
    `state_checking` says which those are. The values of an attribute a trigger or condition waits
    for are in here too: the same mistake, made one level down, and fixed in
    the same place. `attribute_value_checking` says which attributes.
    """

    reference_label = "states"
    finding_line = STATE_FINDING_LINE

    _states_awaited: dict[str, frozenset[str]]

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the repair, waiting on nothing yet."""
        super().__init__(hass)
        self._states_awaited = {}

    async def async_activate(self) -> None:
        """Look again once an entity can be in a state it was reported for."""
        await super().async_activate()
        self._event_subs.add(
            async_listen_for_awaited_states(
                self.hass, lambda: self._states_awaited, self._async_look_again
            )
        )

    @callback
    def _async_look_again(self) -> None:
        """Ask for another look."""
        self.inspect_debouncer.async_schedule_call()

    def _references_in(self, config: dict[str, Any]) -> NamedReferences:
        """Return the states a configuration names, and of which entities."""
        return extract_state_references_from_config(config)

    async def _async_unknown(
        self,
        pairs: set[tuple[str, str | ComparedState | ProbedAttribute | AttributeValue]],
    ) -> set[UnknownName]:
        """Return the (entity ID, state or attribute value) pairs never there."""
        return await async_unknown_states_and_values(self.hass, pairs)

    async def _async_unknown_this_round(
        self,
        pairs: set[tuple[str, str | ComparedState | ProbedAttribute | AttributeValue]],
    ) -> set[UnknownName]:
        """Return the pairs never there, and wait on the states among them."""
        return await async_unknown_states_and_values(
            self.hass, pairs, found_states=self._await_states
        )

    @callback
    def _await_states(self, unknown: set[UnknownName]) -> None:
        """Wait on the states this round reported, and on nothing else.

        Replaced every round, so what is fixed or gone is no longer waited on.
        """
        self._states_awaited = awaited_states(unknown)


class AbstractSpookSingleShotRepairs(AbstractSpookRepairBase, ABC):
    """Abstract class to hold repairs that are single a shot."""

    @final
    async def async_activate(self) -> None:
        """Actives the repairs."""
        await self.async_inspect()

    @final
    async def async_deactivate(self) -> None:
        """Unregister the repair."""
        await super().async_deactivate()


class RepairModuleState(StrEnum):
    """How setting up a repair module went."""

    SET_UP = "set_up"
    FAILED_TO_LOAD = "failed_to_load"
    FAILED_TO_SET_UP = "failed_to_set_up"
    SWITCHED_OFF = "switched_off"


class RepairSetupState(StrEnum):
    """How far setting up the repairs is."""

    WAITING_FOR_HOME_ASSISTANT_TO_START = "waiting_for_home_assistant_to_start"
    SETTING_UP = "setting_up"
    SET_UP = "set_up"


@dataclass
class SpookRepairManager:  # pylint: disable=too-many-instance-attributes
    """Class to manage Spook repairs."""

    hass: HomeAssistant

    _repairs: set[AbstractSpookRepair] = field(default_factory=set)

    #: How setting up each repair module went, by module name. For the
    #: diagnostics download and the panel, nothing decides anything on it.
    module_states: dict[str, RepairModuleState] = field(default_factory=dict)

    #: How far setting up the repairs is. It does not begin until Home
    #: Assistant has started, and takes a moment once it does.
    setup_state: RepairSetupState = RepairSetupState.WAITING_FOR_HOME_ASSISTANT_TO_START

    #: Whose turn it is to look, for the repairs of this setup and no
    #: others. Kept for the whole process, a look that never ended held up
    #: every repair of every setup after it, and reloading Spook, the first
    #: thing anybody tries, changed nothing until Home Assistant restarted.
    inspection_turn: asyncio.Lock = field(default_factory=asyncio.Lock)

    #: Every repair module that loaded, by the rule it is: the name of its
    #: repair. A rule switched on later is set up from here.
    _modules: dict[str, ModuleType] = field(default_factory=dict)

    #: The rules that are switched off, and so not set up. Kept apart from
    #: which repairs run: a repair that failed to set up does not run either,
    #: and is not tried again for the settings being read once more.
    _switched_off: set[str] = field(default_factory=set)

    #: Rules are switched one at a time. Switching on waits for the repair to
    #: set up, and a rule switched off while it does would otherwise find
    #: nothing to take down yet, and be left running.
    _switching: asyncio.Lock = field(default_factory=asyncio.Lock)

    #: Whether Spook went. A rule switched after that changes nothing.
    _unloaded: bool = False

    _stop_following_settings: Callable[[], None] | None = None

    def __post_init__(self) -> None:
        """Post initialization."""
        self.issue_registry = ir.async_get(self.hass)
        LOGGER.debug("Spook repair manager initialized")

    @property
    def repairs(self) -> frozenset[AbstractSpookRepair]:
        """Return the repairs that are set up."""
        return frozenset(self._repairs)

    @property
    def rules(self) -> Mapping[str, type[AbstractSpookRepair]]:
        """Return the repair of every rule there is, by rule ID, on or off.

        A rule is there once its module loaded, which is once the repairs
        are set up. Read only: a rule comes and goes with its module.
        """
        return MappingProxyType(
            {rule_id: module.SpookRepair for rule_id, module in self._modules.items()}
        )

    async def async_setup(self, *, spread_first_inspections: bool = False) -> None:
        """Set up the Spook repairs.

        Right after a start, the first inspections are spread out rather than
        all run at once. Anything that happens before a repair's turn comes
        is not looked at separately, as that first look sees how things ended
        up anyway. On a reload or a first setup on a running instance, the
        house is quiet and everything looks straight away, like it always did.

        A rule that is switched off is not set up at all: no repair, nothing
        it listens to, nothing it looks at.
        """
        LOGGER.debug("Setting up Spook repairs")
        self.setup_state = RepairSetupState.SETTING_UP

        # Following before anything is set up, and switching only once all of
        # it is. A rule switched in between waits for the lock this holds, and
        # then finds it set up the way the settings were when it was read. So
        # the change is neither lost nor made halfway through its own setup.
        self._stop_following_settings = async_dispatcher_connect(
            self.hass, SIGNAL_RULES_CHANGED, self._async_rules_changed
        )

        async with self._switching:
            settings = async_get_settings(self.hass)
            switched_on: list[ModuleType] = []
            for module in await self._async_load_repair_modules():
                # A module without a repair to name is set up as always, and
                # fails doing so like it always did.
                if (rule_id := _rule_of(module)) is None:
                    switched_on.append(module)
                    continue

                self._modules[rule_id] = module
                if settings.is_enabled(rule_id):
                    switched_on.append(module)
                else:
                    self._async_switched_off(rule_id)

            # Switched off ones included: what somebody ignored while a rule
            # was on still has to follow a rename while it is off.
            async_get_dismissals(self.hass).async_owned_by_entities(
                rule_id
                for rule_id, module in self._modules.items()
                if _owned_by_entities(module.SpookRepair)
            )

            first_inspection_delays = (
                _first_inspection_delays(switched_on)
                if spread_first_inspections
                else {}
            )

            await asyncio.gather(
                *(
                    create_eager_task(
                        self._async_setup_repair_module(
                            module, first_inspection_delays.get(module.__name__)
                        )
                    )
                    for module in switched_on
                )
            )

        self.setup_state = RepairSetupState.SET_UP

    async def _async_load_repair_modules(self) -> list[ModuleType]:
        """Return every repair module that loads, and note the ones that do not."""
        modules: list[ModuleType] = []
        failed_to_load: list[str] = []

        def _load_all_repair_modules() -> None:
            """Load all repair modules, isolating failures.

            A repair that fails to import, most likely because Home Assistant
            moved or renamed something it uses, must not take the others
            down with it.
            """
            for module_file in SPOOK_ROOT.rglob("ectoplasms/*/repairs/*.py"):
                if module_file.name == "__init__.py":
                    continue
                module_path = str(module_file.relative_to(SPOOK_ROOT))[:-3].replace(
                    "/", "."
                )

                try:
                    modules.append(
                        importlib.import_module(f".{module_path}", SPOOK_PACKAGE)
                    )
                # pylint: disable-next=broad-exception-caught
                except Exception:  # noqa: BLE001
                    LOGGER.exception(
                        "Spook repair %s.%s failed to load and has been skipped; "
                        "please report this issue at "
                        "https://github.com/frenck/spook/issues",
                        SPOOK_PACKAGE,
                        module_path,
                    )
                    failed_to_load.append(f"{SPOOK_PACKAGE}.{module_path}")

        await self.hass.async_add_import_executor_job(_load_all_repair_modules)

        # Written down here, back on the event loop, not from the executor.
        for module_name in failed_to_load:
            self.module_states[module_name] = RepairModuleState.FAILED_TO_LOAD

        return modules

    async def _async_setup_repair_module(
        self, module: ModuleType, first_inspection_delay: timedelta | None = None
    ) -> None:
        """Set up a single repair module, isolating failures.

        A repair that fails to set up must not prevent the rest of Spook
        from loading.

        Nor may it leave anything behind. A repair subscribes as it goes, and
        one failing halfway was already listening by then. Skipped, it is
        never handed back to be deactivated when Spook unloads, so what it
        had subscribed to kept calling into it, reload after reload.
        """
        repair: AbstractSpookRepair | None = None
        try:
            repair = module.SpookRepair(self.hass)

            if first_inspection_delay is not None:
                repair.first_inspection_delay = first_inspection_delay

            if SCREENSHOT_HOME and repair.first_inspection_delay is not None:
                repair.first_inspection_delay = min(
                    repair.first_inspection_delay, _SCREENSHOT_HOME_LOOKS_WITHIN
                )

            await self.async_activate(repair)
        # pylint: disable-next=broad-exception-caught
        except Exception:  # noqa: BLE001
            LOGGER.exception(
                "Spook repair %s failed to set up and has been skipped; "
                "please report this issue at "
                "https://github.com/frenck/spook/issues",
                module.__name__,
            )
            self.module_states[module.__name__] = RepairModuleState.FAILED_TO_SET_UP

            if repair is not None:
                await self._async_take_down_skipped_repair(module, repair)
        else:
            self.module_states[module.__name__] = RepairModuleState.SET_UP

    async def _async_take_down_skipped_repair(
        self, module: ModuleType, repair: AbstractSpookRepair
    ) -> None:
        """Deactivate whatever a repair that failed to set up got to start.

        Logged on its own when that fails too: the error above is the one that
        says what went wrong, and the rest of Spook sets up regardless.
        """
        try:
            await repair.async_deactivate()
        # pylint: disable-next=broad-exception-caught
        except Exception:  # noqa: BLE001
            LOGGER.exception(
                "Spook repair %s failed to clean up after failing to set up; "
                "please report this issue at "
                "https://github.com/frenck/spook/issues",
                module.__name__,
            )

    @callback
    def _async_rules_changed(self, rule_ids: frozenset[str]) -> None:
        """Switch the rules somebody switched, one change after the other."""
        if self._unloaded:
            return

        self.hass.async_create_task(self._async_switch(rule_ids))

    @callback
    def rule_state(self, rule_id: str) -> RepairModuleState:
        """Return how setting up the module of a rule went.

        For a rule there is, once the repairs are set up. A rule is named by
        its repair, the state is kept by the name of its module.
        """
        return self.module_states[self._modules[rule_id].__name__]

    async def _async_switch(self, rule_ids: Iterable[str]) -> None:
        """Make what runs of these rules match the settings.

        Whoever shows the rules is told once each is done. The settings said
        it was switched before any of this happened, and what runs of it, or
        failed to set up, is only known now.
        """
        async with self._switching:
            for rule_id in sorted(rule_ids):
                await self._async_match_the_settings(rule_id)
                async_dispatcher_send(self.hass, SIGNAL_RULE_STATUS_CHANGED, rule_id)

    async def _async_match_the_settings(self, rule_id: str) -> None:
        """Set a rule up, or take it down, to be what the settings say it is.

        Read from the settings once it is this rule's turn, and not taken from
        the signal that asked for it. Switched off and on again quickly, the
        change that waited ends up where the settings are now, not where they
        were in between, and the rule runs once.
        """
        if self._unloaded or (module := self._modules.get(rule_id)) is None:
            return

        enabled = async_get_settings(self.hass).is_enabled(rule_id)
        if enabled == (rule_id not in self._switched_off):
            return

        if not enabled:
            await self._async_take_down(rule_id)
            self._async_switched_off(rule_id)
            return

        # A fresh repair: one that was deactivated stays that way for good.
        # No delay, it looks straight away, which is what anybody switching
        # it on expects.
        LOGGER.debug("Switching on Spook repair %s", rule_id)
        self._switched_off.discard(rule_id)
        await self._async_setup_repair_module(module)

        # Spook went while it was setting up.
        if self._unloaded:
            await self._async_take_down(rule_id)

    async def _async_take_down(self, rule_id: str) -> None:
        """Deactivate the repair of a rule, if it runs.

        Out of the running ones first, so nothing else hands it a look or
        takes it down a second time while it goes.
        """
        for repair in [repair for repair in self._repairs if repair.repair == rule_id]:
            self._repairs.discard(repair)
            await repair.async_deactivate()

    @callback
    def _async_switched_off(self, rule_id: str) -> None:
        """Note a rule is off, and take down what it reported.

        Nothing of it looks again until it is switched on, so what it reported
        would stay up for good otherwise.

        Except an issue that is ignored, and that no repair said this run what
        it is about. That is the case for a rule that was off since before the
        start: the ignore is then on the issue and nowhere else, and its ID
        cannot be turned back into what was found. It is hidden anyway, and
        the first look of the rule once it is back on tidies it. What a repair
        did say this run, Spook wrote down when it was ignored, and puts the
        ignore back on once the rule comes back with the same finding.
        """
        LOGGER.debug("Spook repair %s is switched off", rule_id)
        self._switched_off.add(rule_id)
        if (module := self._modules.get(rule_id)) is not None:
            self.module_states[module.__name__] = RepairModuleState.SWITCHED_OFF

        dismissals = async_get_dismissals(self.hass)
        prefix = f"{rule_id}_"
        for (domain, issue_id), issue in list(self.issue_registry.issues.items()):
            if domain != DOMAIN or not issue_id.startswith(prefix):
                continue

            if issue.dismissed_version is not None and not (
                dismissals.async_was_offered(issue_id)
            ):
                continue

            ir.async_delete_issue(self.hass, DOMAIN, issue_id)

        # Gone with its issues, or kept up only for an ignore: either way
        # nothing to keep out while the rule is off. Its first look once it
        # is back on says again what each issue is about.
        owners = async_get_issue_owners(self.hass)
        for issue_id in [
            issue_id for issue_id in owners if issue_id.startswith(prefix)
        ]:
            del owners[issue_id]

    async def async_activate(self, repair: AbstractSpookRepair) -> None:
        """Register a Spook repair."""
        LOGGER.debug(
            "Registering Spook repairs: %s.%s",
            repair.domain,
            repair.repair,
        )
        repair.inspection_turn = self.inspection_turn
        await repair.async_activate()
        self._repairs.add(repair)

    @callback
    def async_note_the_unload(self) -> None:
        """Stop switching rules, for Spook going.

        Also before the repairs are set up: Spook can go while they are on
        their way, and switching rules for a Spook that is gone would set up
        repairs nobody takes down.
        """
        self._unloaded = True
        if self._stop_following_settings is not None:
            self._stop_following_settings()
            self._stop_following_settings = None

    async def async_on_unload(self) -> None:
        """Tear down the Spook repairs.

        Nothing is removed from the issue registry on the way out, on purpose.

        Somebody pressing "ignore" on a repair has that written down on the
        issue itself, and deleting the issue throws it away with everything
        else. Home Assistant is built for it to survive: an issue that is not
        marked persistent is still kept over a restart as an empty record
        holding only that, and creating the same issue again finds that record
        and leaves the mark alone. Which means the way to keep an ignored
        repair ignored is to not touch it.

        Spook used to clear them all out here, so every reload, every
        integration reload and every update through HACS quietly undid every
        ignore anybody had ever pressed.

        Leaving them behind costs nothing. Every repair already looks at what
        it left in the registry when it next inspects, and deletes whatever it
        does not find again, which covers the very things this was for: an
        issue about something that was resolved or removed while Spook was not
        running.
        """
        LOGGER.debug("Tearing down Spook repairs")
        self.async_note_the_unload()

        # A copy: a rule switched on just before can still be setting up, and
        # joins the running ones while these go. It is taken down once it is
        # done, see `_async_match_the_settings`.
        for repair in list(self._repairs):
            LOGGER.debug(
                "Unregistering Spook repair: %s.%s",
                repair.domain,
                repair.repair,
            )
            await repair.async_deactivate()


def _rule_of(module: ModuleType) -> str | None:
    """Return the rule a repair module is, which is the name of its repair."""
    rule_id = getattr(getattr(module, "SpookRepair", None), "repair", None)
    return rule_id if isinstance(rule_id, str) else None


def _owned_by_entities(repair_class: type | None) -> bool:
    """Return whether a repair files issues under an entity, by its entity ID.

    Some file under an entity and under something else, like a template
    helper set up in YAML or in the UI. The something else is a config entry
    ID, which is never an entity ID, so a rename never takes it along.
    """
    return getattr(repair_class, "excluded_by_label", None) == "entity" or (
        "entity" in getattr(repair_class, "excluded_as_well", ())
    )


def _takes_a_turn(repair_class: type | None) -> bool:
    """Return whether a repair waits for a turn at its first look."""
    return (
        isinstance(repair_class, type)
        and issubclass(repair_class, AbstractSpookRepair)
        and repair_class.first_inspection_delay is None
    )


def _first_inspection_delays(modules: Iterable[ModuleType]) -> dict[str, timedelta]:
    """Give every repair module its turn for a first look, evenly spread.

    In order of module name, so the same repair always looks at the same
    moment after a start, which keeps it predictable for people and tests.
    Repairs that set their own delay keep it: they wait for the recorder,
    which is a later moment than any of these turns.
    """
    taking_turns = sorted(
        module.__name__
        for module in modules
        if _takes_a_turn(getattr(module, "SpookRepair", None))
    )
    if not taking_turns:
        return {}

    turn = FIRST_INSPECTIONS_SPREAD_OVER / len(taking_turns)
    return {name: turn * index for index, name in enumerate(taking_turns)}


class RestartRequiredFixFlow(RepairsFlow):
    """Handler for a repairs issue flow that restarts Home Assistant."""

    issue_id = "restart_required"

    async def async_step_init(
        self,
        _: dict[str, str] | None = None,
    ) -> FlowResult:
        """Handle asking confirmation of restart."""
        return await self.async_step_confirm_restart()

    async def async_step_confirm_restart(
        self,
        user_input: dict[str, str] | None = None,
    ) -> FlowResult:
        """Handle the confirm of restart."""
        if user_input is not None:
            await self.hass.services.async_call(
                "homeassistant",
                HomeAssistantService.RESTART,
            )
            return self.async_create_entry(data={})

        return self.async_show_form(step_id="confirm_restart")


def _offered(data: Mapping[str, Any] | None, key: str) -> set[str]:
    """Return what an issue put in front of somebody, from its data.

    A fix acts on that and nothing else. What is broken right now can be more,
    and acting on that would change something nobody was shown.
    """
    return {item for item in str((data or {}).get(key, "")).split(",") if item}


class _RemoveOrIgnoreFixFlow(RepairsFlow):
    """Base for a leftover registry thing: remove it, or keep and stop nagging.

    Leftover registry things (empty areas, empty floors, unused labels) are
    tidiness, not breakage, so keeping one is a valid choice. A fixable issue
    cannot be dismissed from the repairs UI, so the flow offers an explicit
    "keep it" option that ignores the issue instead. Subclasses set ``_key``
    (the placeholder key), ``_id_key`` (the data key holding the id), and
    implement ``_remove``, or ``_async_remove`` when finding out whether it
    can go means reading something first.
    """

    #: Placeholder key naming the thing (e.g. "area").
    _key: str
    #: Data key holding the thing's id (e.g. "empty_area_id").
    _id_key: str

    async def async_step_init(
        self,
        _: dict[str, str] | None = None,
    ) -> FlowResult:
        """Offer to remove the thing, fix it yourself, or keep and ignore it.

        Removing is only on offer when there is something it would remove,
        asked the moment the dialog opens. A button that can only say it did
        nothing is no option at all.
        """
        return self.async_show_menu(
            step_id="init",
            menu_options=await self._async_menu_options(),
            description_placeholders=self._menu_placeholders(),
        )

    async def _async_menu_options(self) -> list[str]:
        """Return the options of the menu, the ones that would do something."""
        menu_options = ["manage", "ignore"]
        if await self._async_can_remove():
            menu_options.insert(0, "remove")

        return menu_options

    async def _async_can_remove(self) -> bool:
        """Return whether removing would act on anything right now.

        Every flow can, unless it says otherwise. Those removing a reference
        to an entity say otherwise when nothing they would remove has proof
        of being deleted, see `async_removed_on_purpose`.
        """
        return True

    def _menu_placeholders(self) -> dict[str, str]:
        """Return the placeholders naming the thing in the menu step."""
        return {self._key: str((self.data or {}).get(self._key, ""))}

    async def async_step_manage(
        self,
        _: dict[str, str] | None = None,
    ) -> FlowResult:
        """Point the user at where to fix it themselves.

        Aborts rather than completing, so the issue stays until the user
        actually resolves it. The abort message links to the right page.
        """
        return self.async_abort(reason="manage")

    async def async_step_remove(
        self,
        _: dict[str, str] | None = None,
    ) -> FlowResult:
        """Remove the thing, if it is still what the issue said it was.

        An issue can sit there for days before somebody presses the button,
        and something may have moved in since. Removing it anyway would take
        that with it, so a thing that changed is left alone and the issue
        says so. Spook looks again on its own and updates the issue.

        One that cannot be told unused any more, like when a dashboard that
        may use it will not load, is left alone the same way.
        """
        try:
            removed = await self._async_remove(
                str((self.data or {}).get(self._id_key, ""))
            )
        except CouldNotLook:
            removed = False

        if not removed:
            return self.async_abort(reason="changed")

        return self.async_create_entry(data={})

    async def async_step_ignore(
        self,
        _: dict[str, str] | None = None,
    ) -> FlowResult:
        """Keep the thing and ignore the issue.

        Aborting (rather than creating an entry) keeps the issue so the
        ignore sticks; a completed fix flow would delete it and it would
        just come back on the next inspection.

        The issue can be gone by the time somebody chooses: its findings
        changed while the menu was open, or it was cleared for a moment while
        something reloaded. Home Assistant raises on ignoring an issue that is
        not there, so the decision is written down directly instead, and it
        still holds when the issue comes back.
        """
        if ir.async_get(self.hass).async_get_issue(DOMAIN, self.issue_id) is None:
            async_get_dismissals(self.hass).async_dismiss_offered(self.issue_id)
        else:
            ir.async_ignore_issue(self.hass, DOMAIN, self.issue_id, ignore=True)

        return self.async_abort(reason="issue_ignored")

    async def _async_remove(self, thing_id: str) -> bool:
        """Remove the thing by id, for a flow that has to read before it can.

        The same as `_remove`, which is where most flows do it.
        """
        return self._remove(thing_id)

    @callback
    def _remove(self, thing_id: str) -> bool:
        """Remove the thing by id. Implemented by subclasses.

        Returns `False` when it changed since the issue was raised and was
        left alone. Already gone counts as done.
        """
        raise NotImplementedError


class UnusableIconFileFixFlow(_RemoveOrIgnoreFixFlow):
    """Handler for an icon file Spook cannot use: clean it up, or keep it.

    Cleaning happens in Spook's panel, not here: there the cleaned icon
    shows next to the drawing of the file, light and dark, with what was
    changed or guessed, and nothing is written before somebody saves. A
    dialog of Home Assistant cannot draw that.
    """

    _key = "file"
    _id_key = "unusable_icon_file"

    async def _async_menu_options(self) -> list[str]:
        """Return the options: clean it up, change it myself, keep it."""
        return ["clean_up", "manage", "ignore"]

    def _menu_placeholders(self) -> dict[str, str]:
        """Return the placeholders of the menu: the file, and why."""
        data = self.data or {}
        return {
            key: str(data.get(key, "")) for key in ("file", "folder", "icon", "reason")
        }

    async def async_step_clean_up(
        self,
        _: dict[str, str] | None = None,
    ) -> FlowResult:
        """Point at the clean up in the panel, for this file.

        Aborts rather than completing: the issue goes once the file is
        replaced, when the reader sees it.
        """
        file = str((self.data or {}).get(self._id_key, ""))
        return self.async_abort(
            reason="clean_up",
            description_placeholders={
                "file": file,
                "url": f"/spook/tools/icons?clean={quote(file)}",
            },
        )


class EmptyAreaFixFlow(_RemoveOrIgnoreFixFlow):
    """Handler for an empty area: remove it, or keep it and stop nagging."""

    _key = "area"
    _id_key = "empty_area_id"

    async def _async_remove(self, thing_id: str) -> bool:
        """Remove the area, if it is still empty."""
        registry = ar.async_get(self.hass)
        # The area may already be gone if removed elsewhere meanwhile.
        if (area := registry.async_get_area(thing_id)) is None:
            return True

        # Deleting an area unassigns everything in it, so something assigned
        # since the issue was raised would quietly lose its area. A template
        # or a dashboard that names it since would find nothing any more.
        if not await async_unused_areas(self.hass, [area]):
            return False

        # Reading took a while, and it may have gone meanwhile.
        if registry.async_get_area(thing_id) is not None:
            registry.async_delete(thing_id)
        return True


class AreaUnknownSensorsFixFlow(_RemoveOrIgnoreFixFlow):
    """Handler for an area whose temperature or humidity sensor is gone.

    Clears the settings that point at a sensor Home Assistant deleted, so the
    area can be given a new one. Only the settings the issue showed, and of
    those only the ones still pointing at nothing: a sensor that came back
    since is kept, and a setting that broke after the issue was raised is not
    the one somebody agreed to clear. A sensor that may just not be there yet
    keeps its setting.
    """

    _key = "area"
    _id_key = "area_sensors_area_id"

    def _menu_placeholders(self) -> dict[str, str]:
        """Name the area and its missing sensors in the menu step."""
        data = self.data or {}
        return {key: str(data.get(key, "")) for key in ("area", "entities")}

    async def _async_can_remove(self) -> bool:
        """Return whether a setting the issue showed can be cleared."""
        area_id = str((self.data or {}).get(self._id_key, ""))
        area = ar.async_get(self.hass).async_get_area(area_id)
        return area is not None and bool(self._clearing(area))

    @callback
    def _clearing(self, area: ar.AreaEntry) -> dict[str, None]:
        """Return the sensor settings of the area to clear, cleared.

        A setting is cleared only while it holds the very entity the issue
        named, that entity is still unknown, and Home Assistant deleted it.
        One changed to another sensor since, which then went missing too, is
        not the setting somebody saw.
        """
        offered = dict(
            reference.split(":", 1)
            for reference in str(
                (self.data or {}).get("area_sensors_references", "")
            ).split(",")
            if ":" in reference
        )
        known_entity_ids = async_get_all_entity_ids(self.hass)
        still_gone = {
            field: entity_id
            for field, entity_id in offered.items()
            if field in ("temperature_entity_id", "humidity_entity_id")
            and getattr(area, field) == entity_id
            and async_filter_known_entity_ids(
                self.hass, [entity_id], known_entity_ids=known_entity_ids
            )
        }
        deleted = async_removed_on_purpose(self.hass, still_gone.values())

        return {
            field: None
            for field, entity_id in still_gone.items()
            if entity_id in deleted
        }

    @callback
    def _remove(self, thing_id: str) -> bool:
        """Clear the area's sensor settings that still point at what was shown."""
        area_registry = ar.async_get(self.hass)
        if (area := area_registry.async_get_area(thing_id)) is None:
            return True

        if not (cleared := self._clearing(area)):
            return False

        area_registry.async_update(thing_id, **cleared)
        return True


class EmptyFloorFixFlow(_RemoveOrIgnoreFixFlow):
    """Handler for an empty floor: remove it, or keep it and stop nagging."""

    _key = "floor"
    _id_key = "empty_floor_id"

    async def _async_remove(self, thing_id: str) -> bool:
        """Remove the floor, if it is still empty."""
        registry = fr.async_get(self.hass)
        # The floor may already be gone if removed elsewhere meanwhile.
        if (floor := registry.async_get_floor(thing_id)) is None:
            return True

        # Deleting a floor takes it off every area on it.
        if not await async_empty_floors(self.hass, [floor]):
            return False

        # Reading took a while, and it may have gone meanwhile.
        if registry.async_get_floor(thing_id) is not None:
            registry.async_delete(thing_id)
        return True


class UnusedLabelFixFlow(_RemoveOrIgnoreFixFlow):
    """Handler for an unused label: remove it, or keep it and stop nagging."""

    _key = "label"
    _id_key = "unused_label_id"

    async def _async_remove(self, thing_id: str) -> bool:
        """Remove the label, if it is still unused."""
        registry = lr.async_get(self.hass)
        # The label may already be gone if removed elsewhere meanwhile.
        if (label := registry.async_get_label(thing_id)) is None:
            return True

        # Deleting a label strips it from everything carrying it.
        if not await async_unused_labels(self.hass, [label]):
            return False

        # Reading took a while, and it may have gone meanwhile.
        if registry.async_get_label(thing_id) is not None:
            registry.async_delete(thing_id)
        return True


class UnusedBlueprintFixFlow(_RemoveOrIgnoreFixFlow):
    """Handler for an unused blueprint: remove it, or keep it and stop nagging.

    Blueprint removal deletes a file, so it overrides ``async_step_remove``
    with the async removal instead of the synchronous ``_remove`` hook.
    """

    _key = "blueprint"
    _id_key = "unused_blueprint_path"

    def _menu_placeholders(self) -> dict[str, str]:
        """Name the blueprint and its domain in the menu step."""
        data = self.data or {}
        return {
            "blueprint": str(data.get("blueprint", "")),
            "domain": str(data.get("unused_blueprint_domain", "")),
        }

    async def async_step_remove(
        self,
        _: dict[str, str] | None = None,
    ) -> FlowResult:
        """Remove the blueprint file, if it still exists and is not in use."""
        data = self.data or {}
        domain = str(data.get("unused_blueprint_domain", ""))
        path = str(data.get("unused_blueprint_path", ""))
        domain_blueprints: dict[str, blueprint.DomainBlueprints] = self.hass.data.get(
            blueprint.DOMAIN, {}
        )
        if domain_blueprint := domain_blueprints.get(domain):
            # It may already be gone, or have gained a consumer meanwhile.
            with suppress(FileNotFoundError, blueprint.BlueprintInUse):
                await domain_blueprint.async_remove_blueprint(path)
        return self.async_create_entry(data={})


class _LeftAlone(StrEnum):
    """Why removing a custom integration left it alone, its abort reason."""

    GONE = "gone"
    CHANGED = "changed"
    MARKETPLACE = "marketplace"
    IGNORED_ENTRY = "ignored_entry"
    NOT_REMOVABLE = "not_removable"
    FAILED = "failed"


class _LeftAloneError(Exception):
    """Raised by a fix that leaves things alone, with the reason it shows."""

    def __init__(self, reason: _LeftAlone) -> None:
        """Hold the abort reason, the key of its text in the fix flow."""
        super().__init__(reason)
        self.reason = reason


class UnusedCustomIntegrationFixFlow(_RemoveOrIgnoreFixFlow):
    """Handler for an unused custom integration: remove it, or keep it.

    Removing deletes code from disk, so nothing the issue says is taken for
    granted. At the press of the button, Spook looks again whether anything
    uses it, the same way the repair does, and how it was installed. One
    installed from the Marketplace is uninstalled by the Marketplace, so it
    knows. Spook never deletes a folder the Marketplace keeps behind its back.
    """

    _key = "integration"
    _id_key = "unused_custom_integration_domain"

    def _menu_placeholders(self) -> dict[str, str]:
        """Name the integration, and where it came from, in the menu step."""
        data = self.data or {}
        return {
            key: str(data.get(key, ""))
            for key in ("integration", "domain", "since", "folder", "repository_id")
        }

    async def async_step_remove(
        self,
        _: dict[str, str] | None = None,
    ) -> FlowResult:
        """Remove the integration, if nothing uses it right now.

        The issue can be days old. Set up since, needed by another
        integration, or installed some other way: then it is left alone, and
        the dialog says why. Spook looks again on its own and updates the
        issue.
        """
        data = self.data or {}
        domain = str(data.get(self._id_key, ""))
        try:
            folder = await self._async_unused_folder(domain)
            repository = self._marketplace_repository(
                domain, str(data.get("repository_id", ""))
            )
            if repository is None:
                await self._async_remove_folder(folder)
            else:
                await self._async_uninstall(domain, repository)
        except _LeftAloneError as left_alone:
            return self.async_abort(reason=left_alone.reason)

        # Unlike the other steps, the dialog fills in the text that closes
        # the flow from the flow alone, not from the issue.
        return self.async_create_entry(
            data={},
            description="removed",
            description_placeholders=self._menu_placeholders(),
        )

    async def _async_unused_folder(self, domain: str) -> Path:
        """Return the folder of the integration, if nothing uses it right now."""
        hass = self.hass

        # The loader only looks again at a restart, so a folder it lists can
        # be gone. The folder itself is asked too.
        custom_integrations = await loader.async_get_custom_components(hass)
        if (integration := custom_integrations.get(domain)) is None:
            raise _LeftAloneError(_LeftAlone.GONE)
        folder = Path(integration.file_path)
        if not await hass.async_add_executor_job(os.path.lexists, folder):
            raise _LeftAloneError(_LeftAlone.GONE)

        used = await async_used_custom_integrations(hass, custom_integrations)
        if used is None or domain in used:
            raise _LeftAloneError(_LeftAlone.CHANGED)

        return folder

    def _marketplace_repository(self, domain: str, repository_id: str) -> Any | None:
        """Return the Marketplace repository to uninstall, or None for a folder.

        Installed the way the issue said, or left alone: installed from the
        Marketplace since, removing it is not what somebody agreed to.
        """
        # A Marketplace Spook cannot read may well own this folder.
        if (installs := marketplace_installs(self.hass)) is None:
            raise _LeftAloneError(_LeftAlone.MARKETPLACE)
        repository = installs.get(domain)

        if not repository_id:
            if repository is not None:
                raise _LeftAloneError(_LeftAlone.CHANGED)
            return None

        if not self.hass.config_entries.async_loaded_entries(MARKETPLACE):
            raise _LeftAloneError(_LeftAlone.MARKETPLACE)
        if repository is None or str(repository.data.id) != repository_id:
            raise _LeftAloneError(_LeftAlone.CHANGED)
        return repository

    async def _async_remove_folder(self, folder: Path) -> None:
        """Remove a folder copied in by hand."""
        removal = await self.hass.async_add_executor_job(
            remove_custom_integration_folder, self.hass.config.config_dir, folder
        )
        if removal is FolderRemoval.GONE:
            raise _LeftAloneError(_LeftAlone.GONE)
        if removal is FolderRemoval.REFUSED:
            raise _LeftAloneError(_LeftAlone.NOT_REMOVABLE)
        if removal is FolderRemoval.FAILED:
            raise _LeftAloneError(_LeftAlone.FAILED)

        LOGGER.info("Spook removed the unused custom integration in %s", folder)

    async def _async_uninstall(self, domain: str, repository: Any) -> None:
        """Uninstall it the way the Marketplace's own uninstall button does.

        The steps of its `marketplace/repository/uninstall` command. The
        Marketplace removes the folder, forgets the install, and asks for a
        restart under Repairs when one is needed.
        """
        hass = self.hass
        try:
            entry = hass.config_entries.async_loaded_entries(MARKETPLACE)[0]
            marketplace = entry.runtime_data
            installing = repository.installing
            github_connected = marketplace.github_connected
            refresh = repository.update_repository
            uninstall = repository.uninstall
            write = marketplace.data.async_write
        except AttributeError, IndexError:
            LOGGER.debug("Spook could not find how the Marketplace uninstalls")
            raise _LeftAloneError(_LeftAlone.MARKETPLACE) from None

        if installing:
            raise _LeftAloneError(_LeftAlone.MARKETPLACE)

        # The Marketplace keeps an integration that has an entry, an ignored
        # one too. Spook does not count an ignored one as use.
        if hass.config_entries.async_entries(domain):
            raise _LeftAloneError(_LeftAlone.IGNORED_ENTRY)

        repository.data.new = False
        # The Marketplace freshens up what it knows first, when it can.
        if github_connected:
            try:
                await refresh(ignore_issues=True, force=True)
            except HomeAssistantError as err:
                LOGGER.debug("The Marketplace could not refresh: %s", err)

        try:
            await uninstall()
        except HomeAssistantError as err:
            LOGGER.debug("The Marketplace did not uninstall: %s", err)
            raise _LeftAloneError(_LeftAlone.MARKETPLACE) from err

        await write()


class DuplicateResourceFixFlow(_RemoveOrIgnoreFixFlow):
    """Handler for a dashboard resource listed more than once.

    Clearing the copies is async and needs the resource collection, so this
    overrides ``async_step_remove`` rather than the synchronous ``_remove``
    hook. One copy is kept: the most recently added, which for a card updated
    by adding a resource instead of editing one is the version wanted.
    """

    _key = "resource"
    _id_key = "duplicate_resource_url"

    def _menu_placeholders(self) -> dict[str, str]:
        """Name the resource, how many copies, and which URLs.

        The inherited version supplies only the name, and this dialog's text
        interpolates all three.
        """
        data = self.data or {}
        return {
            "resource": str(data.get("resource", "")),
            "resources": str(data.get("resources", "")),
            "count": str(data.get("count", "")),
        }

    async def async_step_init(
        self,
        _: dict[str, str] | None = None,
    ) -> FlowResult:
        """Offer the usual menu, unless there is nothing here that can fix it.

        Resources listed in YAML are static: nothing in Home Assistant can
        delete one, so offering to would be a button that quietly does
        nothing. Those get told where the file is instead.
        """
        lovelace = self.hass.data.get(lovelace_const.DOMAIN)
        resources = lovelace.resources if lovelace is not None else None

        if resources is not None and is_yaml_managed(resources):
            return self.async_abort(
                reason="yaml",
                description_placeholders=self._menu_placeholders(),
            )

        return await super().async_step_init()

    async def async_step_remove(
        self,
        _: dict[str, str] | None = None,
    ) -> FlowResult:
        """Clear the redundant copies, keeping the most recent."""
        key = str((self.data or {}).get(self._id_key, ""))

        if (lovelace := self.hass.data.get(lovelace_const.DOMAIN)) is None or (
            resources := lovelace.resources
        ) is None:
            return self.async_create_entry(data={})

        # A storage collection hands out nothing until it has been loaded, and
        # this flow cannot assume the inspection that raised the issue is what
        # loaded it. Reading it cold would clear nothing and still say it did.
        await resources.async_get_info()

        # The list may have changed since the issue was raised. When what is
        # left no longer loads anything twice, like one URL listed twice, the
        # repair would not report it, so this clears nothing.
        if key not in find_duplicates(resources.async_items() or []):
            return self.async_create_entry(data={})

        # Worked out again after every deletion rather than once up front.
        # Each delete awaits, and somebody editing the same resource in that
        # window can take away the copy this was going to keep. Against a
        # stale list that ends with every copy gone, which is not what anybody
        # asked for.
        tried: set[str] = set()
        while True:
            redundant = [
                item_id
                for item_id in redundant_item_ids(resources.async_items() or [], key)
                if item_id not in tried
            ]
            if not redundant:
                break

            item_id = redundant[0]
            # Remembered whatever happens, so a copy that cannot be deleted
            # cannot spin this loop forever either.
            tried.add(item_id)

            # Somebody clearing it themselves first is a fine ending too.
            with suppress(collection.ItemNotFound):
                await resources.async_delete_item(item_id)

        return self.async_create_entry(data={})


class PersonUnknownDeviceTrackerFixFlow(_RemoveOrIgnoreFixFlow):
    """Handler for a person's unknown device trackers.

    Offers to strip the device trackers Home Assistant deleted from the
    person, or to keep them and ignore the issue. Removal reuses Spook's own
    ``person.remove_device_tracker`` action, which only edits storage-backed
    persons; a YAML person cannot be edited, so that is reported instead.
    """

    _key = "person"
    _id_key = "person_entity_id"

    def _menu_placeholders(self) -> dict[str, str]:
        """Name the person and the offending device trackers in the menu."""
        data = self.data or {}
        return {
            "person": str(data.get("person", "")),
            "device_trackers": str(data.get("device_trackers", "")),
        }

    async def _async_can_remove(self) -> bool:
        """Return whether a device tracker the issue showed can be removed."""
        return bool(self._removing())

    @callback
    def _removing(self) -> list[str]:
        """Return the device trackers to take off the person.

        Only the ones the issue named, still unknown the way the repair asks
        it, and deleted from Home Assistant.
        """
        candidates = _offered(self.data, "unknown_trackers")

        entity_registry = er.async_get(self.hass)
        unknown = [
            tracker
            for tracker in candidates
            if entity_registry.async_get(tracker) is None
            and self.hass.states.get(tracker) is None
        ]
        return sorted(async_removed_on_purpose(self.hass, unknown))

    async def async_step_remove(
        self,
        _: dict[str, str] | None = None,
    ) -> FlowResult:
        """Remove the deleted device trackers from the person."""
        entity_id = str((self.data or {}).get("person_entity_id", ""))
        if not (removing := self._removing()):
            return self.async_abort(reason="changed")

        try:
            await self.hass.services.async_call(
                "person",
                "remove_device_tracker",
                {"entity_id": entity_id, "device_tracker": removing},
                blocking=True,
            )
        except HomeAssistantError:
            # YAML persons are not editable; nothing Spook can remove.
            return self.async_abort(reason="not_editable")

        return self.async_create_entry(data={})


class GroupUnknownMembersFixFlow(_RemoveOrIgnoreFixFlow):
    """Handler for a group's unknown members.

    Prunes the members Home Assistant deleted from a UI-managed group's
    config entry, and replaces the ones Spook saw being renamed with their
    new entity ID. Only config-entry groups can be edited; a YAML group
    cannot, so that is reported instead.
    """

    _key = "group"
    _id_key = "group_entity_id"

    def _menu_placeholders(self) -> dict[str, str]:
        """Name the group and its missing members in the menu step."""
        data = self.data or {}
        return {
            "group": str(data.get("group", "")),
            "entity_id": str(data.get("group_entity_id", "")),
            "entities": str(data.get("entities", "")),
        }

    async def _async_menu_options(self) -> list[str]:
        """Offer to replace the renamed members first, when there are any."""
        menu_options = await super()._async_menu_options()
        if self._replacing():
            menu_options.insert(0, "replace")

        return menu_options

    async def _async_can_remove(self) -> bool:
        """Return whether a member the issue showed can be dropped."""
        return bool(self._dropping(_offered(self.data, "group_unknown_entity_ids")))

    @callback
    def _replacing(self) -> dict[str, str]:
        """Return the members to replace, by the entity ID they were renamed to.

        Only the pairs the issue showed, and of those only the ones that still
        hold: the old ID still unknown, asked the way the repair asked it, and
        still renamed to the very entity somebody was shown, under the same
        entity ID. One renamed again since, or another entity that ended up
        under that entity ID, is somewhere nobody agreed to.
        """
        offered: dict[str, tuple[str, str]] = {}
        for item in _offered(self.data, "group_renamed_entity_ids"):
            old_entity_id, _, rest = item.partition("=")
            new_entity_id, _, registry_id = rest.partition("=")
            if old_entity_id and new_entity_id and registry_id:
                offered[old_entity_id] = (new_entity_id, registry_id)

        still_gone = async_filter_known_entity_ids(self.hass, list(offered))
        renames = async_get_entity_renames(self.hass)

        # The same entity too, not only the same entity ID: another one can
        # take the old ID and be renamed to the very same new one.
        replacing: dict[str, str] = {}
        for old_entity_id in still_gone:
            rename = renames.async_renamed_to(old_entity_id)
            if (
                rename is not None
                and (rename.entity_id, rename.registry_id) == offered[old_entity_id]
            ):
                replacing[old_entity_id] = rename.entity_id

        return replacing

    @callback
    def _another_group(self, entry_entity: er.RegistryEntry) -> bool:
        """Return whether the group under this entity ID is not the one shown.

        The group can be renamed while the dialog is open, and another one
        made in the UI can take its entity ID, members and all. That one is
        nobody's to change from here. An issue raised before Spook wrote the
        config entry down says nothing, and is taken at its word.
        """
        offered = (self.data or {}).get("group_config_entry_id")
        return bool(offered) and entry_entity.config_entry_id != offered

    async def async_step_replace(
        self,
        _: dict[str, str] | None = None,
    ) -> FlowResult:
        """Replace the renamed members with the entity ID they have now."""
        entity_id = str((self.data or {}).get("group_entity_id", ""))
        entry_entity = er.async_get(self.hass).async_get(entity_id)
        if entry_entity is None or entry_entity.config_entry_id is None:
            # A YAML group; its members live in configuration.yaml.
            return self.async_abort(reason="not_editable")

        if self._another_group(entry_entity):
            return self.async_abort(reason="renamed_changed")

        # Like removing: the group is gone with its config entry, and so is
        # the issue on the next inspection.
        entry = self.hass.config_entries.async_get_entry(entry_entity.config_entry_id)
        if entry is None:
            return self.async_create_entry(data={})

        members = list(entry.options.get(CONF_ENTITIES) or [])
        replacing = {
            old: new for old, new in self._replacing().items() if old in members
        }
        if not replacing:
            return self.async_abort(reason="renamed_changed")

        # In the place the old one had. A member that is in the group under
        # its new ID already is not added twice: the old one just goes. So
        # does the second of two old IDs renamed to the same entity, one
        # after the other.
        updated: list[str] = []
        for member in members:
            if member not in replacing:
                updated.append(member)
                continue

            renamed = replacing[member]
            if renamed not in members and renamed not in updated:
                updated.append(renamed)

        self.hass.config_entries.async_update_entry(
            entry, options={**entry.options, CONF_ENTITIES: updated}
        )
        # The running group carries on with what it was built from until it
        # is reloaded, see `async_step_remove`.
        await self.hass.config_entries.async_reload(entry.entry_id)
        return self.async_create_entry(data={})

    @callback
    def _dropping(self, members: Iterable[str]) -> set[str]:
        """Return which of these members to drop from the group.

        Only the members the issue named, and of those only the ones still
        gone and deleted from Home Assistant. Another member missing for a
        moment right now, an integration reloading say, is not one somebody
        agreed to drop, and neither is one that may just not be there yet.
        Asked the way the repair asked it: Home Assistant knows more entities
        than the registry and the state machine hold between them, like the
        time and date sensors and scenes made on the fly.
        """
        offered = _offered(self.data, "group_unknown_entity_ids")
        still_gone = async_filter_known_entity_ids(
            self.hass, [member for member in members if member in offered]
        )
        return async_removed_on_purpose(self.hass, still_gone)

    async def async_step_remove(
        self,
        _: dict[str, str] | None = None,
    ) -> FlowResult:
        """Remove the members Home Assistant deleted from the group."""
        entity_id = str((self.data or {}).get("group_entity_id", ""))
        entity_registry = er.async_get(self.hass)

        entry_entity = entity_registry.async_get(entity_id)
        if entry_entity is None or entry_entity.config_entry_id is None:
            # A YAML group; its members live in configuration.yaml.
            return self.async_abort(reason="not_editable")

        if self._another_group(entry_entity):
            return self.async_abort(reason="changed")

        # If the config entry itself is already gone, there is nothing left
        # to prune; the group's own entity is gone too, so the issue clears
        # on the next inspection. Completing the flow is the honest outcome.
        entry = self.hass.config_entries.async_get_entry(entry_entity.config_entry_id)
        if entry is not None:
            members = list(entry.options.get(CONF_ENTITIES) or [])
            if not (dropping := self._dropping(members)):
                return self.async_abort(reason="changed")

            remaining = [member for member in members if member not in dropping]
            if remaining != members:
                self.hass.config_entries.async_update_entry(
                    entry, options={**entry.options, CONF_ENTITIES: remaining}
                )
                # Writing the options is not the end of it. Nothing in the
                # group integration listens for its own entry changing, so
                # the group that is running carries on with the list it was
                # built from until something reloads it. Leave that out and
                # the button reports success, the member is still in the
                # group, and the repair goes on reporting it because it reads
                # the group rather than the stored options.
                await self.hass.config_entries.async_reload(entry.entry_id)
        return self.async_create_entry(data={})


class MinMaxUnknownSourcesFixFlow(_RemoveOrIgnoreFixFlow):
    """Handler for a min/max helper's missing members.

    Prunes the members Home Assistant deleted from the helper's config entry,
    keeping the ones that remain, so the helper carries on working. A member
    that may just not be there yet stays.
    """

    _key = "helper"
    _id_key = "min_max_config_entry_id"

    def _menu_placeholders(self) -> dict[str, str]:
        """Name the helper and its missing members in the menu step."""
        data = self.data or {}
        return {
            "helper": str(data.get("helper", "")),
            "entity_id": async_name_helper_in_the_registry(
                self.hass, str(data.get(self._id_key, ""))
            ),
            "sources": str(data.get("sources", "")),
        }

    async def _async_can_remove(self) -> bool:
        """Return whether a member the issue showed can be dropped."""
        entry_id = str((self.data or {}).get(self._id_key, ""))
        entry = self.hass.config_entries.async_get_entry(entry_id)
        return entry is not None and bool(self._dropping(entry))

    @callback
    def _dropping(self, entry: ConfigEntry) -> set[str]:
        """Return which members to drop from the helper.

        Only the members the issue named, of those only the ones still gone,
        asked the way the repair asked it, and of those only the ones deleted
        from Home Assistant.
        """
        still_gone = _offered(
            self.data, "min_max_unknown_sources"
        ) & async_unknown_min_max_members(self.hass, entry)
        return async_removed_on_purpose(self.hass, still_gone)

    async def async_step_remove(
        self,
        _: dict[str, str] | None = None,
    ) -> FlowResult:
        """Remove the members Home Assistant deleted from the helper."""
        entry_id = str((self.data or {}).get("min_max_config_entry_id", ""))
        entry = self.hass.config_entries.async_get_entry(entry_id)
        if entry is not None:
            members = list(entry.options.get(MIN_MAX_ENTITY_IDS) or [])
            if not (dropping := self._dropping(entry)):
                return self.async_abort(reason="changed")

            remaining = [value for value in members if value not in dropping]
            if remaining != members:
                if len(remaining) < _MIN_MAX_MINIMUM_MEMBERS:
                    # A min/max helper needs at least two members; pruning
                    # would leave too few and break it. Let the user decide.
                    return self.async_abort(reason="too_few_members")
                self.hass.config_entries.async_update_entry(
                    entry, options={**entry.options, MIN_MAX_ENTITY_IDS: remaining}
                )
                # Same as above, and here it is worse than a stale reference:
                # the helper keeps listening to the source somebody just took
                # out, so if that source comes back it drives the value again
                # while the configuration says it is gone.
                await self.hass.config_entries.async_reload(entry.entry_id)
        return self.async_create_entry(data={})


class HelperUnknownSourcesFixFlow(_RemoveOrIgnoreFixFlow):
    """Handler for a helper whose source entities are gone.

    A single-source helper whose source no longer exists is broken; there is
    nothing to prune, so the fix is to remove the whole helper. Only offered
    once Home Assistant deleted every source it is missing: one that may just
    not be there yet makes it a helper that may work again in a minute.

    Warns, up front, when the helper is still used by automations or scripts,
    and is honest that those become dangling references, which Spook itself
    will then point out.
    """

    _key = "helper"
    _id_key = "helper_config_entry_id"

    def _menu_placeholders(self) -> dict[str, str]:
        """Name the helper, its missing sources, and where it is used."""
        data = self.data or {}
        return {
            "helper": str(data.get("helper", "")),
            "domain": str(data.get("domain", "")),
            "entity_id": async_name_helper_in_the_registry(
                self.hass, str(data.get(self._id_key, ""))
            ),
            "sources": str(data.get("sources", "")),
            "usage": self._usage_text(str(data.get("helper_config_entry_id", ""))),
        }

    def _usage_text(self, entry_id: str) -> str:
        """Describe which automations and scripts still use the helper."""
        entity_registry = er.async_get(self.hass)
        automations: set[str] = set()
        scripts: set[str] = set()
        for entity in er.async_entries_for_config_entry(entity_registry, entry_id):
            automations.update(
                async_referencing(
                    self.hass, AUTOMATION_DOMAIN, "entities", entity.entity_id
                )
            )
            scripts.update(
                async_referencing(
                    self.hass, SCRIPT_DOMAIN, "entities", entity.entity_id
                )
            )

        if not automations and not scripts:
            return "It is not used by any automation or script."

        parts: list[str] = []
        if automations:
            parts.append(f"{len(automations)} automation{_plural(automations)}")
        if scripts:
            parts.append(f"{len(scripts)} script{_plural(scripts)}")
        return (
            f"It is still used by {' and '.join(parts)}. Removing the helper "
            "leaves them referencing a missing entity, which Spook will then "
            "point out for you."
        )

    async def _async_can_remove(self) -> bool:
        """Return whether the helper is still as broken as it was shown."""
        entry_id = str((self.data or {}).get(self._id_key, ""))
        entry = self.hass.config_entries.async_get_entry(entry_id)
        return entry is not None and self._still_as_shown(entry)

    @callback
    def _still_as_shown(self, entry: ConfigEntry) -> bool:
        """Return whether the helper is the broken one the issue showed.

        Looked at again, the way the repair looked. The helper as it was
        shown, sources and all: one given another source since, even a
        working one, is not the helper somebody saw. And every source it is
        missing deleted from Home Assistant, not one of them merely absent.
        """
        offered = _offered(self.data, "helper_unknown_sources")
        configured = _offered(self.data, "helper_configured_sources")
        if not offered or configured != async_helper_sources(entry):
            return False

        missing = async_unknown_helper_sources(self.hass, entry)
        if not offered <= missing:
            return False

        return async_removed_on_purpose(self.hass, missing) == missing

    async def async_step_remove(
        self,
        _: dict[str, str] | None = None,
    ) -> FlowResult:
        """Remove the whole helper, if it is still as broken as it was shown.

        This deletes the helper outright, so it looks again first. A source
        that came back, a helper pointed at something that works since, or a
        source Home Assistant no longer remembers deleting, leaves the helper
        where it is.
        """
        entry_id = str((self.data or {}).get("helper_config_entry_id", ""))
        if (entry := self.hass.config_entries.async_get_entry(entry_id)) is None:
            return self.async_create_entry(data={})

        if not self._still_as_shown(entry):
            return self.async_abort(reason="changed")

        await self.hass.config_entries.async_remove(entry_id)
        return self.async_create_entry(data={})


class OrphanedStatisticsFixFlow(_RemoveOrIgnoreFixFlow):
    """Handler for long-term statistics with no entity left behind them.

    Clearing them is a websocket command the Statistics page calls and no
    action anybody can reach, so without this the only way to act on the
    report is to open that page and work through it by hand, which on a list
    of a couple of hundred is not really an offer at all. #1613.
    """

    _key = "statistics"
    _id_key = "orphaned_statistic_ids"

    def _menu_placeholders(self) -> dict[str, str]:
        """List what the report named, the way the report listed it."""
        return {"statistics": _bulleted(self._offered())}

    def _offered(self) -> list[str]:
        """Return the statistic IDs the report put in front of somebody."""
        written = str((self.data or {}).get(self._id_key, ""))
        return [statistic_id for statistic_id in written.split(",") if statistic_id]

    async def async_step_remove(
        self,
        _: dict[str, str] | None = None,
    ) -> FlowResult:
        """Clear the statistics, after looking again to see if they still go.

        Looked up again rather than taken from the issue, and then kept in
        common with it. An issue sits there until somebody opens it, which
        may be days, and this deletes history: nothing goes that was not on
        the list they read, and nothing goes that has come back since.

        Asked the same way the report asked it, settling time and all. A
        glance would say yes to a sensor that came back long ago and happens
        to be between two brief windows right now, which is the case the
        wait exists for.
        """
        offered = set(self._offered())
        if not offered:
            return self.async_abort(reason="nothing_to_clear")

        try:
            still_gone = await async_settled_orphaned_statistic_ids(self.hass)
        except RecorderDidNotAnswer:
            # Without the look again, clearing would delete history on the
            # strength of what the issue said days ago.
            return self.async_abort(reason="recorder_did_not_answer")

        clearing = sorted(offered & still_gone)
        if not clearing:
            # Nothing on the list still needs clearing. They may have an
            # entity behind them again, or somebody may have cleared them by
            # hand while the issue sat there. Either way there is nothing to
            # do, and which of the two it was is not worth guessing at.
            return self.async_abort(reason="nothing_to_clear")

        # Queued rather than done: the recorder takes the work on its own
        # thread and says when it has landed. Answering before that would
        # close the issue on the strength of having asked, and a recorder
        # that is wedged would look like a job well done. Home Assistant's
        # own Statistics page waits on exactly this, for exactly this long.
        cleared = asyncio.Event()

        def _done() -> None:
            """Say so from the recorder's thread."""
            self.hass.loop.call_soon_threadsafe(cleared.set)

        get_instance(self.hass).async_clear_statistics(clearing, on_done=_done)

        try:
            async with asyncio.timeout(_CLEARING_TAKES_AT_MOST):
                await cleared.wait()
        except TimeoutError:
            # The work is still queued and will most likely land. Saying it
            # is done would be a guess, and leaving the issue up costs
            # nothing: the next round clears it if the statistics went, and
            # reports them again if they did not.
            LOGGER.debug(
                "Spook asked for %s to be cleared and the recorder has not "
                "said it is done",
                ", ".join(clearing),
            )
            return self.async_abort(reason="clearing_took_too_long")

        LOGGER.debug("Spook cleared orphaned statistics: %s", ", ".join(clearing))

        return self.async_create_entry(data={})


class EnergyUnknownReferencesFixFlow(_RemoveOrIgnoreFixFlow):
    """Handler for entities the energy settings name that are gone.

    Takes them out of the energy settings, each in the way its setting allows:
    a meter takes its source along, a price or a cost is only cleared. What
    goes is what the issue showed, is still unknown when the button is
    pressed, and was deleted from Home Assistant. One that came back
    meanwhile stays, and so does one that may just not be there yet.

    Everything on the list is written as an entity ID, so the proof is asked
    of all of it. Home Assistant only looks for a state behind a statistic
    named like an entity, and Spook lets off the ones an integration imported
    under such a name. One named the other way, like `tibber:energy_price`,
    is never reported missing in the first place.
    """

    _key = "entities"
    _id_key = "energy_unknown_entity_ids"

    def _menu_placeholders(self) -> dict[str, str]:
        """List the entities the way the issue listed them."""
        return {"entities": str((self.data or {}).get("entities", ""))}

    async def async_step_init(
        self,
        user_input: dict[str, str] | None = None,
    ) -> FlowResult:
        """Offer the choices, once the recorder said what it holds."""
        try:
            return await super().async_step_init(user_input)
        except RecorderDidNotAnswer:
            return self.async_abort(reason="recorder_did_not_answer")

    async def _async_can_remove(self) -> bool:
        """Return whether an entity the issue showed can be taken out."""
        return bool(await self._async_removing())

    async def _async_removing(self) -> set[str]:
        """Return the entities to take out of the energy settings."""
        still_gone = _offered(
            self.data, self._id_key
        ) & await async_unknown_energy_entities(self.hass)
        return async_removed_on_purpose(self.hass, still_gone)

    async def async_step_remove(
        self,
        _: dict[str, str] | None = None,
    ) -> FlowResult:
        """Take the entities out of the energy settings, after looking again."""
        try:
            removing = await self._async_removing()
        except RecorderDidNotAnswer:
            # Without the statistics, an imported source looks unknown, and
            # taking it out would break a working energy dashboard.
            return self.async_abort(reason="recorder_did_not_answer")

        if not removing:
            return self.async_abort(reason="nothing_to_remove")

        manager = await async_get_energy_manager(self.hass)
        preferences = energy_preferences_of(manager)
        cleaned = energy_preferences_without(preferences, removing)
        if all(value == preferences.get(key) for key, value in cleaned.items()):
            return self.async_abort(reason="nothing_to_remove")

        await async_save_energy(manager, cleaned)
        LOGGER.debug(
            "Spook took unknown entities out of the energy settings: %s",
            ", ".join(sorted(removing)),
        )

        return self.async_create_entry(data={})


class EnergyUnknownSolarForecastsFixFlow(_RemoveOrIgnoreFixFlow):
    """Handler for solar forecasts the energy settings name that are gone.

    Takes them out of every solar source that names them. The energy
    settings only draw a box for an entry that is there, so this is the one
    way to get rid of them short of setting the source up again.

    What goes is what the issue showed and still has no config entry when
    the button is pressed. Not having one is proof enough: Home Assistant
    knows every entry before any integration sets up, and never hands out
    the same ID twice.
    """

    _key = "config_entries"
    _id_key = "energy_unknown_solar_forecast_ids"

    async def _async_can_remove(self) -> bool:
        """Return whether a forecast the issue showed can be taken out."""
        return bool(await self._async_removing())

    async def _async_removing(self) -> set[str]:
        """Return the forecasts to take out of the energy settings."""
        preferences = energy_preferences_of(await async_get_energy_manager(self.hass))
        return _offered(self.data, self._id_key) & async_unknown_solar_forecasts(
            self.hass, preferences
        )

    async def async_step_remove(
        self,
        _: dict[str, str] | None = None,
    ) -> FlowResult:
        """Take the forecasts out of the energy settings, after looking again."""
        if not (removing := await self._async_removing()):
            return self.async_abort(reason="nothing_to_remove")

        manager = await async_get_energy_manager(self.hass)
        await async_save_energy(
            manager,
            energy_preferences_without_solar_forecasts(
                energy_preferences_of(manager), removing
            ),
        )
        LOGGER.debug(
            "Spook took unknown solar forecasts out of the energy settings: %s",
            ", ".join(sorted(removing)),
        )

        return self.async_create_entry(data={})


# Remove-or-ignore fix flows, keyed by the data field that identifies their
# leftover registry thing.
_REMOVE_OR_IGNORE_FLOWS: dict[str, type[_RemoveOrIgnoreFixFlow]] = {
    "empty_area_id": EmptyAreaFixFlow,
    "unusable_icon_file": UnusableIconFileFixFlow,
    "area_sensors_area_id": AreaUnknownSensorsFixFlow,
    "empty_floor_id": EmptyFloorFixFlow,
    "unused_label_id": UnusedLabelFixFlow,
    "unused_blueprint_path": UnusedBlueprintFixFlow,
    "unused_custom_integration_domain": UnusedCustomIntegrationFixFlow,
    "duplicate_resource_url": DuplicateResourceFixFlow,
    "person_entity_id": PersonUnknownDeviceTrackerFixFlow,
    "group_entity_id": GroupUnknownMembersFixFlow,
    "min_max_config_entry_id": MinMaxUnknownSourcesFixFlow,
    "helper_config_entry_id": HelperUnknownSourcesFixFlow,
    "orphaned_statistic_ids": OrphanedStatisticsFixFlow,
    "energy_unknown_entity_ids": EnergyUnknownReferencesFixFlow,
    "energy_unknown_solar_forecast_ids": EnergyUnknownSolarForecastsFixFlow,
}


async def async_create_fix_flow(
    _hass: HomeAssistant,
    issue_id: str,
    data: dict[str, str | int | float | None] | None,
) -> RepairsFlow:
    """Create flow."""
    if issue_id == "restart_required":
        return RestartRequiredFixFlow()
    if data:
        for key, flow in _REMOVE_OR_IGNORE_FLOWS.items():
            if data.get(key):
                return flow()
    return ConfirmRepairFlow()
