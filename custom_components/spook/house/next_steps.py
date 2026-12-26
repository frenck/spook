"""Spook - Your homie. The short queue of what to do next in this house.

Three groups: fix (something is broken), maintain (something needs upkeep)
and grow (something the house could do). This finds nothing of its own. Each
step comes from what another tool already reads, in the same way, and names
that tool to call for the details or to act. So it is only as good as what
is under it.

A source that cannot be read is said, not left out: an empty group would
otherwise claim something nobody looked at. So is a source that has nothing
to read here, as what it is about is not set up: skipped, not failed.

Every source imports what it reads from inside its own function. The
engines under it lean on parts of Home Assistant that move, like the
Marketplace and the energy dashboard's checks. When one of those moves, that
one source fails, and is said to have failed, instead of the whole queue
failing to load.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import timedelta
from typing import TYPE_CHECKING, Any, Final

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import llm

from ..const import DOMAIN, LOGGER
from ..llm_tools.base import DATA_TOOLS, async_get_spook_tools, async_why_switched_off

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Mapping

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ..ideas.tools import IdeaCandidate

FIX: Final = "fix"
MAINTAIN: Final = "maintain"
GROW: Final = "grow"
GROUPS: Final = (FIX, MAINTAIN, GROW)

# The scale the steps of a group are put in order by, worst first. Each
# source says how bad something is in its own way, and is put on this scale
# as it says it: a repair has its own severity, the Marketplace calls a
# repository critical, a rule of the linter has a family that says how bad
# it is. "error" is for what does not work at all by the source's own
# words: an integration that did not set up, an assistant that fails every
# request, a backup that failed. Anything else a source reports is a
# "warning". Growing is never urgent, so those steps have no severity.
SEVERITIES: Final = ("critical", "error", "warning")

# Home Assistant's administrator API, where its own tools are handed out.
# Written out, like `llm_tools/api_selection.py` does: the constant is only there
# from 2026.11.
_HOME_ASSISTANT_API: Final = "homeassistant"

# Home Assistant's own tool for its repair issues, from 2026.12, on its
# administrator API (`components/repairs/llm.py`).
HOME_ASSISTANT_REPAIRS_TOOL: Final = "repairs__get_issues"

# How long an entity has to be unavailable to be a step. The default of
# spook__health, so the two never disagree.
_UNAVAILABLE_FOR: Final = timedelta(hours=24)

# Enough to say what a step is about. The tool it names has the rest.
_EXAMPLES: Final = 3

# The families of the linter's rules: what fails or is gone is fixed, an
# old way of writing that still works is upkeep.
_RULE_GROUPS: Final = {
    "mistake": (FIX, "error"),
    "removed": (FIX, "error"),
    "deprecated": (MAINTAIN, "warning"),
    "renamed": (MAINTAIN, "warning"),
}


def severity_rank(severity: str | None) -> int:
    """Return where a severity goes on the scale, none at all last."""
    return SEVERITIES.index(severity) if severity in SEVERITIES else len(SEVERITIES)


class CouldNotReadError(Exception):
    """Raised by a source that could not be read, with why, in plain words."""


class NotSetUpError(Exception):
    """Raised by a source whose integration is there, but not set up."""


@dataclass(slots=True)
class Step:  # pylint: disable=too-many-instance-attributes
    """One thing to do next: what it is, how much it covers, what to call."""

    group: str
    fact: str
    count: int
    unit: str
    tool: str
    arguments: dict[str, Any] = field(default_factory=dict)
    severity: str | None = None
    extra: dict[str, Any] = field(default_factory=dict)

    def rank(self) -> tuple[int, int]:
        """Return where this step goes in its group: worst first, then biggest.

        Severity first, as the source gave it: a critical repository before
        a missing statistic, however many statistics. Within the same
        severity, the step that covers the most goes first: seven of the
        same repair before one. Steps that rank the same keep the order of
        the sources, which is stable, so the same house gives the same
        queue every time.
        """
        return severity_rank(self.severity), -self.count

    def as_dict(self) -> JsonObjectType:
        """Return the step the way the tool hands it out."""
        row: JsonObjectType = {
            "group": self.group,
            "fact": self.fact,
            "count": self.count,
            "unit": self.unit,
        }
        if self.severity is not None:
            row["severity"] = self.severity
        row.update(self.extra)
        row["next"] = {"tool": self.tool, "arguments": self.arguments}
        return row


def _names(names: list[str]) -> str:
    """Return a few names in a sentence, and how many more there are."""
    shown = ", ".join(names[:_EXAMPLES])
    if (more := len(names) - _EXAMPLES) > 0:
        return f"{shown} and {more} more"
    return shown


# Fix.


async def _async_spook_repairs(
    hass: HomeAssistant, llm_context: LLMContext
) -> list[Step]:
    """Return Spook's open repairs, one step per kind.

    Ignored ones are left out, like spook__list_ghosts leaves them out:
    somebody decided on those.
    """
    # pylint: disable-next=import-outside-toplevel
    from ..issues.tools import IssueStrings, async_ghosts, kind  # noqa: PLC0415

    strings = await IssueStrings.async_load(hass, llm_context)

    per_kind: dict[str, list[Any]] = {}
    for issue in async_ghosts(hass):
        if issue.dismissed_version is None:
            per_kind.setdefault(kind(issue), []).append(issue)

    steps = []
    for issue_kind, issues in per_kind.items():
        # Newest first, so the last one is the one waiting the longest.
        oldest = issues[-1]
        steps.append(
            Step(
                group=FIX,
                fact=(
                    f"Open Spook repairs of kind {issue_kind}, the oldest: "
                    f"{strings.title(oldest)}"
                ),
                count=len(issues),
                unit="repairs",
                tool="spook__list_ghosts",
                arguments={"kind": issue_kind},
                severity=min(
                    (str(issue.severity) for issue in issues), key=severity_rank
                ),
            )
        )
    return steps


async def _async_home_assistant_repairs(
    hass: HomeAssistant, _llm_context: LLMContext
) -> list[Step]:
    """Return Home Assistant's own open repairs, one step per severity.

    Not Spook's, which are steps of their own already. Not the ignored ones,
    and not those Home Assistant hides, like the issues of a disabled
    entry: the same ones its own tool and the repairs dashboard leave out.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.helpers import issue_registry as ir  # noqa: PLC0415

    # pylint: disable-next=import-outside-toplevel
    from ..base.core_compat import async_is_issue_hidden  # noqa: PLC0415

    issue_registry = ir.async_get(hass)
    per_severity: dict[str, list[str]] = {}
    for (domain, _), issue in issue_registry.issues.items():
        if (
            domain == DOMAIN
            or not issue.active
            or issue.dismissed_version is not None
            or async_is_issue_hidden(issue_registry, issue)
        ):
            continue
        per_severity.setdefault(str(issue.severity), []).append(domain)

    return [
        Step(
            group=FIX,
            fact=(
                f"Open Home Assistant repairs of severity {severity}, from: "
                f"{_names(sorted(set(domains)))}"
            ),
            count=len(domains),
            unit="repairs",
            tool=HOME_ASSISTANT_REPAIRS_TOOL,
            arguments={"severity": severity, "include_ignored": False},
            severity=severity,
        )
        for severity, domains in sorted(per_severity.items())
    ]


async def _async_failed_integrations(
    hass: HomeAssistant, _llm_context: LLMContext
) -> list[Step]:
    """Return the integrations that did not set up, as one step."""
    # pylint: disable-next=import-outside-toplevel
    from .tools import async_failed_entries  # noqa: PLC0415

    if not (failed := async_failed_entries(hass)):
        return []

    return [
        Step(
            group=FIX,
            fact=(
                "Integrations that did not set up, are retrying, or would not "
                f"unload: {_names([entry.title for entry in failed])}"
            ),
            count=len(failed),
            unit="integrations",
            tool="spook__health",
            arguments={"section": "integrations"},
            severity="error",
        )
    ]


async def _async_unavailable(
    hass: HomeAssistant, _llm_context: LLMContext
) -> list[Step]:
    """Return the entities unavailable for a day or longer, as one step.

    Leaving out those of an integration that failed, like spook__health
    does: that is one step, at the integration. When every state changed
    within the day, as after a restart, the step says it can be short, and
    so does an empty list while something is unavailable right now: the
    assistant should not call it complete. With nothing unavailable at all,
    a restart is no reason for a step.
    """
    # pylint: disable-next=import-outside-toplevel
    from .tools import async_failed_entries, async_unavailable, async_unavailable_note  # noqa: PLC0415

    failed = {entry.entry_id for entry in async_failed_entries(hass)}
    unavailable = async_unavailable(hass, _UNAVAILABLE_FOR, failed)
    note = async_unavailable_note(hass, _UNAVAILABLE_FOR)
    if not unavailable.rows and note is None:
        return []

    # Unavailable right now, for any time at all, by the same rules: not
    # disabled, not of an integration that failed. Without one, a restart is
    # no reason for a step.
    if not unavailable.rows and not async_unavailable(hass, timedelta(0), failed).rows:
        return []

    integrations = [name for name, _ in unavailable.per_integration.most_common()]
    return [
        Step(
            group=FIX,
            fact=(
                "Entities unavailable for 24 hours or longer, most of them "
                f"of: {_names(integrations)}"
                if integrations
                else "No entity has been unavailable for 24 hours, as far as "
                "can be told"
            ),
            count=len(unavailable.rows),
            unit="entities",
            tool="spook__health",
            arguments={"section": "unavailable"},
            severity="warning",
            extra={} if note is None else {"note": note},
        )
    ]


async def _async_statistics(
    hass: HomeAssistant, _llm_context: LLMContext
) -> list[Step]:
    """Return the broken long-term statistics, one step per kind of problem."""
    # pylint: disable-next=import-outside-toplevel
    from sqlalchemy.exc import SQLAlchemyError  # noqa: PLC0415

    # pylint: disable-next=import-outside-toplevel
    from ..recorder_database.database import async_statistics_problems, problem_words  # noqa: PLC0415

    # pylint: disable-next=import-outside-toplevel
    from ..recorder_database.questions import RecorderDidNotAnswer, recorder_can_answer  # noqa: PLC0415

    if not recorder_can_answer(hass):
        msg = "the recorder is not ready, or is migrating its database"
        raise CouldNotReadError(msg)

    try:
        problems = await async_statistics_problems(hass)
    except RecorderDidNotAnswer as reason:
        raise CouldNotReadError(str(reason)) from reason
    except SQLAlchemyError as failure:
        msg = f"the database refused the question ({type(failure).__name__})"
        raise CouldNotReadError(msg) from failure

    return [
        Step(
            group=FIX,
            fact=(
                f"Long-term statistics with the problem {problem_kind}: "
                f"{problem_words(problem_kind)['problem'] or problem_kind}"
            ),
            count=len(rows),
            unit="statistics",
            tool="spook__statistics_problems",
            arguments={"kind": problem_kind},
            severity="warning",
        )
        for problem_kind, rows in sorted(problems.items())
    ]


def _energy_item_name(
    part: str, item: Mapping[str, Any], parts: Mapping[str, str]
) -> str:
    """Return what a source or device of the energy dashboard is called.

    A device can have a name of its own. A source has a type, like grid or
    solar. Anything else goes by the statistic it reads.
    """
    if name := item.get("name") or item.get("type"):
        return str(name)
    return next(
        (
            value
            for key, value in item.items()
            if key.startswith("stat_") and isinstance(value, str)
        ),
        parts[part],
    )


async def _async_energy_dashboard(
    hass: HomeAssistant, _llm_context: LLMContext
) -> list[Step]:
    """Return what the energy dashboard reports about its own settings.

    Only issues that do not go away by themselves: those of a sensor made
    minutes ago are not a step, they are a matter of waiting.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.helpers.recorder import (  # noqa: PLC0415
        async_migration_in_progress,
    )

    # pylint: disable-next=import-outside-toplevel
    from ..energy_dashboard.findings import PARTS, async_validate_in_time, with_issues  # noqa: PLC0415

    # pylint: disable-next=import-outside-toplevel
    from ..energy_dashboard.tools import PASSING_ISSUES  # noqa: PLC0415

    if async_migration_in_progress(hass):
        msg = "the recorder is upgrading its database"
        raise CouldNotReadError(msg)

    if (answer := await async_validate_in_time(hass)) is None:
        msg = (
            "the recorder did not answer in time, or the energy settings "
            "kept changing while they were checked"
        )
        raise CouldNotReadError(msg)

    _, found = with_issues(*answer)
    lasting = [
        _energy_item_name(part, item, PARTS)
        for part, item, issues in found
        if set(issues.issues) - PASSING_ISSUES
    ]
    if not lasting:
        return []

    return [
        Step(
            group=FIX,
            fact=(
                "Sources and devices on the energy dashboard with an issue "
                f"that does not go away by itself: {_names(lasting)}"
            ),
            count=len(lasting),
            unit="sources and devices",
            tool="spook__energy_validate",
            severity="warning",
        )
    ]


async def _async_marketplace(
    hass: HomeAssistant, _llm_context: LLMContext
) -> list[Step]:
    """Return what the Marketplace warns about, critical and removed apart.

    A Marketplace whose entry is not running has nothing installed to warn
    about: there is no Marketplace in this house to speak of.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.marketplace.base import (  # noqa: PLC0415
        async_get_marketplace,
    )

    # pylint: disable-next=import-outside-toplevel
    from ..llm_tools.marketplace import async_critical_warnings, removed_warnings  # noqa: PLC0415

    try:
        marketplace = async_get_marketplace(hass)
    except HomeAssistantError as err:
        msg = "the Marketplace is not set up"
        raise NotSetUpError(msg) from err

    critical = await async_critical_warnings(hass, marketplace)
    removed = removed_warnings(marketplace)

    steps = []
    if critical:
        steps.append(
            Step(
                group=FIX,
                fact=(
                    "Repositories the Marketplace marks critical: "
                    f"{_names([str(row['repository']) for row in critical])}"
                ),
                count=len(critical),
                unit="repositories",
                tool="spook__marketplace_warnings",
                severity="critical",
            )
        )
    if removed:
        steps.append(
            Step(
                group=FIX,
                fact=(
                    "Installed repositories removed from the Marketplace's "
                    f"catalog: {_names([str(row['repository']) for row in removed])}"
                ),
                count=len(removed),
                unit="repositories",
                tool="spook__marketplace_warnings",
                severity="warning",
            )
        )
    return steps


async def _async_saved_configuration(
    hass: HomeAssistant, _llm_context: LLMContext
) -> list[Step] | PartlyRead:
    """Return what the linter finds in everything saved, one step per rule.

    A rule about what fails or is gone is a fix, one about an old way of
    writing that still works is upkeep. A rule a repair carries is left out:
    what it finds is an open repair already, and a step of its own there.
    """
    # pylint: disable-next=import-outside-toplevel
    from collections import Counter  # noqa: PLC0415

    # pylint: disable-next=import-outside-toplevel
    from ..writing.lint_repairs import CARRIED_BY_REPAIRS  # noqa: PLC0415

    # pylint: disable-next=import-outside-toplevel
    from ..writing.lint_rules import RULES, RULES_BY_ID  # noqa: PLC0415

    # pylint: disable-next=import-outside-toplevel
    from ..writing.migration_checking import async_migration_check  # noqa: PLC0415

    result = await async_migration_check(hass)
    per_rule = Counter(
        row["rule"] for row in result.findings if row["rule"] not in CARRIED_BY_REPAIRS
    )

    # In the order of the rules, worst first, for steps that rank the same.
    order = {rule.id: index for index, rule in enumerate(RULES)}
    steps = []
    for rule_id, found in sorted(per_rule.items(), key=lambda item: order[item[0]]):
        rule = RULES_BY_ID[rule_id]
        group, severity = _RULE_GROUPS[str(rule.family)]
        steps.append(
            Step(
                group=group,
                fact=f"Saved configuration breaking rule {rule_id}: {rule.says}",
                count=found,
                unit="findings",
                tool="spook__migration_check",
                arguments={"rule": rule_id},
                severity=severity,
            )
        )

    # What could not be read is said, next to what was found in the rest.
    if result.unreadable:
        return PartlyRead(
            steps,
            "these dashboards could not be read, so they were not checked: "
            f"{_names(result.unreadable)}",
        )
    return steps


async def _async_assistants(
    hass: HomeAssistant, _llm_context: LLMContext
) -> list[Step]:
    """Return the assistants that are set up in a way that cannot work.

    One whose API is on its way, as the entry that registers it did not
    load yet, is left out: it may come back by itself.
    """
    # pylint: disable-next=import-outside-toplevel
    from ..assist.assistant_setup import async_check_assistant_setup  # noqa: PLC0415

    if (setup := async_check_assistant_setup(hass)) is None:
        msg = "Home Assistant has not fully started, so APIs can still be on their way"
        raise CouldNotReadError(msg)

    steps = []
    if setup.missing_apis:
        assistants = list(
            dict.fromkeys(str(row["assistant"]) for row in setup.missing_apis)
        )
        steps.append(
            Step(
                group=FIX,
                fact=(
                    "Assistants with a selected LLM API that is not there, so "
                    f"they fail every request: {_names(assistants)}"
                ),
                count=len(assistants),
                unit="assistants",
                tool="spook__assistant_setup_check",
                severity="error",
            )
        )
    if setup.admin_api_on_voice:
        pipelines = [str(row["pipeline"]) for row in setup.admin_api_on_voice]
        steps.append(
            Step(
                group=FIX,
                fact=(
                    "Voice pipelines whose agent has an API for "
                    "administrators only, so it fails without a signed-in "
                    f"administrator: {_names(pipelines)}"
                ),
                count=len(pipelines),
                unit="voice pipelines",
                tool="spook__assistant_setup_check",
                severity="error",
            )
        )
    return steps


# Maintain.


async def _async_updates(hass: HomeAssistant, _llm_context: LLMContext) -> list[Step]:
    """Return the updates waiting, as one step.

    On is an update waiting, as the updates page reads it: a skipped one is
    off. Whether an update fixes something about security, Home Assistant
    does not say, so none goes first for it.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.const import STATE_ON  # noqa: PLC0415

    waiting = sorted(
        (state for state in hass.states.async_all("update") if state.state == STATE_ON),
        key=lambda state: (state.name.casefold(), state.entity_id),
    )
    if not waiting:
        return []

    return [
        Step(
            group=MAINTAIN,
            fact=f"Updates waiting: {_names([state.name for state in waiting])}",
            count=len(waiting),
            unit="updates",
            tool="spook__list_updates",
            severity="warning",
        )
    ]


async def _async_backups(hass: HomeAssistant, _llm_context: LLMContext) -> list[Step]:
    """Return what is wrong with the automatic backups.

    From the settings of the backup manager, as the top of the backup page
    shows them. Not the backups themselves: listing those asks every place
    they are kept, the cloud and the network too.
    """
    # pylint: disable-next=import-outside-toplevel
    from ..system.backup_tools import status  # noqa: PLC0415

    # pylint: disable-next=import-outside-toplevel
    from ..system.backups import async_get_backup_manager  # noqa: PLC0415

    if (manager := async_get_backup_manager(hass)) is None:
        msg = "the backup integration is not available right now"
        raise CouldNotReadError(msg)

    backups = status(manager)
    if not backups["automatic_backups_configured"]:
        return [
            Step(
                group=MAINTAIN,
                fact="Automatic backups are not set up",
                count=1,
                unit="setting",
                tool="spook__list_backups",
                severity="warning",
            )
        ]

    if backups["last_automatic_backup_failed"]:
        return [
            Step(
                group=MAINTAIN,
                fact=(
                    "The last automatic backup failed, attempted at "
                    f"{backups['last_attempted_automatic_backup']}, last "
                    f"completed at {backups['last_completed_automatic_backup']}"
                ),
                count=1,
                unit="automatic backup",
                tool="spook__list_backups",
                severity="error",
            )
        ]
    return []


async def _async_batteries(
    hass: HomeAssistant, _llm_context: LLMContext
) -> list[Step] | PartlyRead:
    """Return the devices with a low battery, at the level in Spook's settings."""
    # pylint: disable-next=import-outside-toplevel
    from ..base.settings import async_get_settings  # noqa: PLC0415

    # pylint: disable-next=import-outside-toplevel
    from .tools import async_low_batteries  # noqa: PLC0415

    level = async_get_settings(hass).low_battery_level
    batteries = async_low_batteries(hass, level)

    # Per device, by its ID: two devices can share a name, and one device
    # can have two batteries. A device either reports a level or says low
    # on its own, never both: what it says decides.
    devices: dict[str, str] = {}
    says_low: set[str] = set()
    for row in batteries.rows:
        devices.setdefault(row["device_id"], str(row["device"] or row["entity_id"]))
        if row["level"] == "low":
            says_low.add(row["device_id"])

    steps = [] if not devices else [_battery_step(devices, says_low, level)]

    # A device whose batteries give no reading at all is neither low nor
    # fine: said, so an empty list is not read as every battery being good.
    if batteries.unreadable:
        return PartlyRead(
            steps,
            f"{batteries.unreadable} devices with a battery gave no reading, "
            "so whether theirs is low is unknown",
        )
    return steps


def _battery_step(devices: dict[str, str], says_low: set[str], level: int) -> Step:
    """Return the step for the devices with a low battery."""
    if not says_low:
        which = f"Devices with a battery at or below {level}%"
    elif len(says_low) == len(devices):
        which = "Devices that say their battery is low"
    else:
        which = (
            f"Devices with a battery at or below {level}%, or that say their "
            "battery is low"
        )

    return Step(
        group=MAINTAIN,
        fact=f"{which}: {_names(list(devices.values()))}",
        count=len(devices),
        unit="devices",
        tool="spook__health",
        arguments={"section": "batteries"},
        severity="warning",
    )


# Grow.


async def _async_ideas(
    hass: HomeAssistant, _llm_context: LLMContext
) -> list[Step] | LeftOut:
    """Return the ideas that fit this house fully, as one step.

    In the order spook__list_ideas shows them without a query: best score
    first, so one the house seems to have already comes after the fresh
    ones. Not the ones the person said they do not want, but how many
    those are is said: also when they are every idea that fits, so grow
    without ideas is not read as a house nothing fits.
    """
    # pylint: disable-next=import-outside-toplevel
    from ..ideas.tools import async_idea_candidates  # noqa: PLC0415

    found = await async_idea_candidates(hass, [], fits=("full",))
    fitting = found.ideas
    steps = [_ideas_step(fitting)] if fitting else []

    if found.not_wanted:
        ideas, fit, them = (
            ("idea", "fits", "it")
            if found.not_wanted == 1
            else ("ideas", "fit", "them")
        )
        return LeftOut(
            steps,
            f"{found.not_wanted} {ideas} that {fit} this house fully left "
            f"out: the person said they do not want {them}. spook__list_ideas "
            "with not_wanted true shows them.",
        )
    return steps


def _ideas_step(fitting: list[IdeaCandidate]) -> Step:
    """Return the step for the ideas that fit this house fully."""
    fact = "Ideas that fit this house fully"
    if there := sum(bool(candidate.covered) for candidate in fitting):
        fact += f", {there} of them maybe there already"
    return Step(
        group=GROW,
        fact=fact,
        count=len(fitting),
        unit="ideas",
        tool="spook__list_ideas",
        arguments={"fit": "full"},
        extra={
            "ideas": [
                {
                    "id": candidate.idea.id,
                    "title": candidate.idea.title,
                    "score": candidate.score.value,
                }
                | ({"maybe_there_already": True} if candidate.covered else {})
                for candidate in fitting[:_EXAMPLES]
            ]
        },
    )


async def _async_energy_gaps(
    hass: HomeAssistant, _llm_context: LLMContext
) -> list[Step]:
    """Return the devices that could be on the energy dashboard, and are not.

    Counted per device, the way spook__energy_gaps lists them: a smart plug
    with a power and an energy sensor is one device. Not the skipped ones.
    """
    # pylint: disable-next=import-outside-toplevel
    from ..energy_dashboard.device_gaps import SKIP, async_device_gaps  # noqa: PLC0415

    # pylint: disable-next=import-outside-toplevel
    from .matching import device_name_of  # noqa: PLC0415

    devices = [
        gap for gap in await async_device_gaps(hass) if gap.recommendation != SKIP
    ]
    if not devices:
        return []

    names = [device_name_of(hass, gap.entity_id) or gap.state.name for gap in devices]
    return [
        Step(
            group=GROW,
            fact=f"Devices that could be on the energy dashboard: {_names(names)}",
            count=len(devices),
            unit="devices",
            tool="spook__energy_gaps",
        )
    ]


async def _async_helper_candidates(
    hass: HomeAssistant, _llm_context: LLMContext
) -> list[Step]:
    """Return the templates a helper does better, as one step."""
    # pylint: disable-next=import-outside-toplevel
    from ..ui_helpers.tools import async_find_candidates  # noqa: PLC0415

    if not (candidates := await async_find_candidates(hass)):
        return []

    return [
        Step(
            group=GROW,
            fact="Templates doing by hand what a helper does better",
            count=len(candidates),
            unit="templates",
            tool="spook__helper_candidates",
        )
    ]


@dataclass(slots=True)
class PartlyRead:
    """What a source found in what it could read, and why not all of it."""

    steps: list[Step]
    reason: str


@dataclass(slots=True)
class LeftOut:
    """What a source found, and what it left out because the person said no.

    Read in full, so no failure: said next to the steps, so a group with
    less in it, or nothing, is not read as all there is.
    """

    steps: list[Step]
    note: str


@dataclass(frozen=True, slots=True)
class Source:
    """Where steps come from, and the tools they send a model to."""

    name: str
    groups: tuple[str, ...]
    #: The tool its steps send a model to. The source is only read while
    #: that tool is on offer: a step must never name a tool a model lacks.
    tool: str
    read: Callable[
        [HomeAssistant, LLMContext], Awaitable[list[Step] | PartlyRead | LeftOut]
    ]


# In the order steps that rank the same are shown in.
SOURCES: Final = (
    Source("marketplace", (FIX,), "spook__marketplace_warnings", _async_marketplace),
    Source("integrations", (FIX,), "spook__health", _async_failed_integrations),
    Source("assistants", (FIX,), "spook__assistant_setup_check", _async_assistants),
    Source("spook_repairs", (FIX,), "spook__list_ghosts", _async_spook_repairs),
    Source(
        "home_assistant_repairs",
        (FIX,),
        HOME_ASSISTANT_REPAIRS_TOOL,
        _async_home_assistant_repairs,
    ),
    Source(
        "saved_configuration",
        (FIX, MAINTAIN),
        "spook__migration_check",
        _async_saved_configuration,
    ),
    Source("statistics", (FIX,), "spook__statistics_problems", _async_statistics),
    Source(
        "energy_dashboard", (FIX,), "spook__energy_validate", _async_energy_dashboard
    ),
    Source("unavailable", (FIX,), "spook__health", _async_unavailable),
    Source("backups", (MAINTAIN,), "spook__list_backups", _async_backups),
    Source("updates", (MAINTAIN,), "spook__list_updates", _async_updates),
    Source("batteries", (MAINTAIN,), "spook__health", _async_batteries),
    Source("ideas", (GROW,), "spook__list_ideas", _async_ideas),
    Source("energy_gaps", (GROW,), "spook__energy_gaps", _async_energy_gaps),
    Source(
        "helper_candidates",
        (GROW,),
        "spook__helper_candidates",
        _async_helper_candidates,
    ),
)


@dataclass(slots=True)
class NextSteps:
    """The steps of every source read, ranked, and the sources that were not.

    A source that failed could not be read. One that was skipped has
    nothing to read here: what it is about is not set up, or the tool it
    sends a model to is not on offer. Both are said, so an empty group is
    never taken for all clear.
    """

    steps: list[Step]
    could_not_read: list[JsonObjectType]
    skipped: list[JsonObjectType]
    left_out: list[JsonObjectType] = field(default_factory=list)


def _why_not(source: Source, failure: BaseException) -> str:
    """Return why a source could not be read, in words safe to hand out.

    A source's own reason is written for that. Anything else is a failure
    nobody planned for, and its message could hold anything: only its type
    is said, and the rest goes to the log.
    """
    if isinstance(failure, CouldNotReadError):
        return str(failure)

    LOGGER.error("Spook's next steps could not read %s", source.name, exc_info=failure)
    return f"it failed unexpectedly ({type(failure).__name__}); the log has more"


async def _async_home_assistant_tools(
    hass: HomeAssistant, llm_context: LLMContext
) -> set[str]:
    """Return the names of the tools on Home Assistant's administrator API.

    Asked of the API itself, for the user of this request, as an agent with
    that API selected gets them. Before Home Assistant 2026.12 it has none
    for repairs, and without its LLM integration there is no such API at
    all: then nothing is on offer, which is no failure.
    """
    try:
        instance = await llm.async_get_api(hass, _HOME_ASSISTANT_API, llm_context)
    except HomeAssistantError:
        return set()
    return {tool.name for tool in instance.tools}


def _why_skipped(hass: HomeAssistant, source: Source) -> str:
    """Return why a source is not read: its tool is not on offer here."""
    if not source.tool.startswith("spook__"):
        return (
            "Home Assistant does not offer this tool to this request: its "
            "administrator API has no such tool before 2026.12"
        )

    tool = next(
        (tool for tool in hass.data.get(DATA_TOOLS, ()) if tool.name == source.tool),
        None,
    )
    if tool is None:
        return "not set up"

    if tool.domain not in hass.config.components:
        return f"the {tool.domain} integration is not set up"

    if async_why_switched_off(hass, tool) is not None:
        return "switched off for AI agents in Spook's settings"

    return "not set up"


async def async_next_steps(
    hass: HomeAssistant, llm_context: LLMContext, groups: tuple[str, ...] = GROUPS
) -> NextSteps:
    """Read every source that applies, at once, and rank what they found.

    A source applies when the tool it sends a model to is on offer: Spook's
    only while what it is about is loaded, Home Assistant's own only on
    the version that has it. One that fails does not take the others with
    it, and is said.
    """
    wanted = [source for source in SOURCES if set(source.groups) & set(groups)]
    on_offer = {tool.name: tool.domain for tool in async_get_spook_tools(hass)}
    if any(not source.tool.startswith("spook__") for source in wanted):
        on_offer |= dict.fromkeys(
            await _async_home_assistant_tools(hass, llm_context), _HOME_ASSISTANT_API
        )

    sources = [source for source in wanted if source.tool in on_offer]
    skipped = [
        {"source": source.name, "tool": source.tool, "why": _why_skipped(hass, source)}
        for source in wanted
        if source.tool not in on_offer
    ]

    results = await asyncio.gather(
        *(source.read(hass, llm_context) for source in sources),
        return_exceptions=True,
    )

    steps: list[Step] = []
    could_not_read: list[JsonObjectType] = []
    left_out: list[JsonObjectType] = []
    for source, result in zip(sources, results, strict=True):
        if isinstance(result, NotSetUpError):
            skipped.append(
                {"source": source.name, "tool": source.tool, "why": str(result)}
            )
            continue

        if isinstance(result, BaseException):
            could_not_read.append(
                {
                    "source": source.name,
                    "tool": source.tool,
                    "reason": _why_not(source, result),
                }
            )
            continue

        found = result
        if isinstance(result, PartlyRead):
            could_not_read.append(
                {"source": source.name, "tool": source.tool, "reason": result.reason}
            )
            found = result.steps

        if isinstance(result, LeftOut):
            left_out.append({"source": source.name, "note": result.note})
            found = result.steps

        steps.extend(step for step in found if step.group in groups)

    # Sorted is stable: steps that rank the same keep the order of SOURCES.
    steps.sort(key=lambda step: (GROUPS.index(step.group), step.rank()))
    return NextSteps(steps, could_not_read, skipped, left_out)
