"""Spook - Your homie. What the tools about repair issues share.

The tools that list, explain, ignore and fix a ghost, and the overview that
counts them, all read the same issues in the same words. Kept here rather
than in one of those tools, so none of them imports another. Ignoring works
for the issues of any integration, Spook's own included.
"""

from __future__ import annotations

from contextlib import asynccontextmanager, suppress
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.repairs import repairs_flow_manager
from homeassistant.core import HomeAssistant, callback
from homeassistant.data_entry_flow import UnknownFlow, UnknownStep
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.llm import ToolAnnotations, ToolResult
from homeassistant.helpers.translation import async_get_translations
from homeassistant.loader import IntegrationNotFound, async_get_integration
from homeassistant.util import dt as dt_util

from .const import DOMAIN
from .core_compat import async_is_issue_hidden
from .issue_ignoring import (
    IgnoreError,
    async_get_repair_snoozes,
    async_visible_issue,
    snooze_end,
    why_it_cannot_be_ignored,
)
from .llm_tools import AbstractSpookTool, conversation_language, error, render

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Mapping
    from datetime import datetime

    from homeassistant.components.repairs import (
        RepairsFlowManager,
        RepairsFlowResult,
    )
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


class IssueStrings:
    """Spook's issue translations, in one language, for one tool call.

    Home Assistant fills in English for anything a language lacks, so a
    missing translation reads in English rather than as a key.
    """

    def __init__(self, strings: dict[str, str]) -> None:
        """Hold the flattened translations."""
        self._strings = strings

    @classmethod
    async def async_load(
        cls, hass: HomeAssistant, llm_context: LLMContext
    ) -> IssueStrings:
        """Load the issue translations for the language of the conversation."""
        language = conversation_language(hass, llm_context)
        return cls(await async_get_translations(hass, language, "issues", {DOMAIN}))

    def _key(self, issue: ir.IssueEntry, path: str) -> str:
        """Return the translation key of a part of the issue."""
        return f"component.{DOMAIN}.issues.{kind(issue)}.{path}"

    def render(
        self,
        issue: ir.IssueEntry,
        path: str,
        extra_placeholders: Mapping[str, str] | None = None,
    ) -> str | None:
        """Return a part of the issue, filled in, or None if it has no such part."""
        if (template := self._strings.get(self._key(issue, path))) is None:
            return None
        return render(template, {**_placeholders(issue), **(extra_placeholders or {})})

    def title(self, issue: ir.IssueEntry) -> str:
        """Return the title, falling back to the ID for one with no translation."""
        return self.render(issue, "title") or issue.issue_id

    def description(self, issue: ir.IssueEntry) -> str | None:
        """Return the description, wherever the issue keeps it.

        A plain issue has one of its own. A fixable one keeps it in the first
        step of its fix flow, because that is where the dialog shows it.
        """
        return self.render(issue, "description") or self.render(
            issue, "fix_flow.step.init.description"
        )

    def abort_reason(self, issue: ir.IssueEntry, result: RepairsFlowResult) -> str:
        """Return why a fix flow stopped, in the words the dialog would use."""
        reason: str = result["reason"]
        return (
            self.render(
                issue,
                f"fix_flow.abort.{reason}",
                result.get("description_placeholders"),
            )
            or reason
        )


def kind(issue: ir.IssueEntry) -> str:
    """Return the kind of ghost: the repair that raised it."""
    return issue.translation_key or issue.issue_id


def _placeholders(issue: ir.IssueEntry) -> dict[str, str]:
    """Return everything a string of the issue can be filled in with.

    The fix flow dialogs take their placeholders from the issue's data, the
    issue itself from its placeholders. Both, so each string finds its own.
    """
    data = {key: str(value) for key, value in (issue.data or {}).items()}
    return {**data, **(issue.translation_placeholders or {})}


@callback
def async_ghosts(hass: HomeAssistant) -> list[ir.IssueEntry]:
    """Return Spook's issues that are actually up, newest first.

    An issue that is not active is the empty record Home Assistant keeps to
    remember an ignore over a restart. One of a disabled config entry is
    hidden by Home Assistant until the entry is enabled again. Nobody can see
    either, so neither can this.
    """
    issue_registry = ir.async_get(hass)
    ghosts = [
        issue
        for (domain, _), issue in issue_registry.issues.items()
        if domain == DOMAIN
        and issue.active
        and not async_is_issue_hidden(issue_registry, issue)
    ]
    return sorted(ghosts, key=lambda issue: issue.created, reverse=True)


@callback
def async_ghost(hass: HomeAssistant, issue_id: str) -> ir.IssueEntry | None:
    """Return one of Spook's issues that is up, by ID."""
    return async_visible_issue(hass, DOMAIN, issue_id)


def unknown_ghost(issue_id: str) -> ToolResult:
    """Return the answer for an issue ID that is not one of Spook's."""
    return error(
        f"There is no open Spook issue with the ID {issue_id!r}. "
        "Use spook__list_ghosts to see which ones there are."
    )


def summary(issue: ir.IssueEntry, strings: IssueStrings) -> JsonObjectType:
    """Return what every tool says about an issue, at the least."""
    return {
        "issue_id": issue.issue_id,
        "kind": kind(issue),
        "title": strings.title(issue),
        "severity": str(issue.severity),
        "ignored": issue.dismissed_version is not None,
        "is_fixable": issue.is_fixable,
        "learn_more_url": issue.learn_more_url,
        "created": issue.created.isoformat(),
    }


class FixFlowUnavailableError(Exception):
    """A fix flow that could not even be started."""


@asynccontextmanager
async def async_fix_flow(
    hass: HomeAssistant, issue: ir.IssueEntry
) -> AsyncIterator[tuple[RepairsFlowManager, RepairsFlowResult]]:
    """Start an issue's fix flow, and make sure it is gone afterwards.

    Through Home Assistant's own flow manager, so the flow runs exactly as it
    would from the dashboard, the checks it does before it deletes anything
    included.
    """
    if (manager := repairs_flow_manager(hass)) is None:
        msg = "Home Assistant's repairs are not set up."
        raise FixFlowUnavailableError(msg)

    # The issue ID goes in both. Up to Core 2026.9 the flow manager only reads
    # it from the data, and asserts it is there. From 2026.10 it reads it from
    # the context, and copies it into the data by itself. Once Spook requires
    # Core 2026.10 or later, the data can go.
    try:
        result = await manager.async_init(
            DOMAIN,
            context={"issue_id": issue.issue_id},
            data={"issue_id": issue.issue_id},
        )
    except UnknownStep as err:
        raise FixFlowUnavailableError(str(err)) from err

    try:
        yield manager, result
    finally:
        # A flow that ended is gone already. One that did not would hang
        # around waiting for an answer that is never coming.
        with suppress(UnknownFlow):
            manager.async_abort(result["flow_id"])


# Why the Repairs dashboard offers no ignore, in words for a model, with
# what to do instead.
_CANNOT_BE_IGNORED: Final[dict[str, str]] = {
    "is_fixable": (
        "The Repairs dashboard has no ignore for an issue that comes with "
        "a fix. Run the fix with repairs__start_fix_flow instead."
    ),
    "own_dialog": (
        "The Repairs dashboard handles this issue in a dialog of its own, "
        "which has no ignore. Open it in the Repairs dashboard instead."
    ),
}

# What is wrong with a time to bring an issue back, in words for a model.
_CANNOT_SNOOZE_UNTIL: Final[dict[str, str]] = {
    "in_the_past": (
        "That time is not ahead. Give one that is, or leave until out to "
        "ignore it for good."
    ),
    "nonexistent_time": "That time is past the end of the calendar.",
}


async def _async_issue_title(
    hass: HomeAssistant, llm_context: LLMContext, issue: ir.IssueEntry
) -> str | None:
    """Return the title of any integration's issue, in the conversation's language.

    Spook's own come in the words every other ghost tool uses. Another
    integration's are filled in the way the dashboard fills them in.
    """
    if issue.domain == DOMAIN:
        strings = await IssueStrings.async_load(hass, llm_context)
        return strings.title(issue)

    language = conversation_language(hass, llm_context)
    translations = await async_get_translations(
        hass, language, "issues", {issue.domain}
    )
    key = (
        f"component.{issue.domain}.issues."
        f"{issue.translation_key or issue.issue_id}.title"
    )
    if (template := translations.get(key)) is None:
        return None
    return render(template, issue.translation_placeholders or {})


async def _async_integration_name(hass: HomeAssistant, domain: str) -> str:
    """Return the name of an integration, or its domain if it is gone.

    An issue can outlive its integration: a persistent one stays after the
    integration is removed, and can still be ignored.
    """
    try:
        integration = await async_get_integration(hass, domain)
    except IntegrationNotFound:
        return domain
    return integration.name


def _unknown_issue(hass: HomeAssistant, domain: str, issue_id: str) -> ToolResult:
    """Return the answer for an issue that is not there to ignore."""
    if domain == DOMAIN:
        return error(
            f"There is no open Spook issue with the ID {issue_id!r}. Use "
            "spook__list_ghosts to see which ones there are. For another "
            "integration's issue, pass its domain as well, from "
            "repairs__get_issues."
        )

    if not any(issue_domain == domain for issue_domain, _ in ir.async_get(hass).issues):
        return error(
            f"The integration {domain!r} has no repair issues. Use "
            "repairs__get_issues to see which issues there are, and the "
            "domain of each."
        )

    return error(
        f"There is no open repair issue of {domain!r} with the ID "
        f"{issue_id!r}. Use repairs__get_issues to see which ones there are."
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class AbstractSpookIgnoreTool(AbstractSpookTool):
    """Ignore or stop ignoring one issue, like the Repairs dashboard does.

    Any integration's issue, not only Spook's: Home Assistant can list them
    and fix them, but has no tool to ignore one.
    """

    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "issue_id",
                description=(
                    "The ID of the issue, from spook__list_ghosts, or from "
                    "repairs__get_issues for another integration's issue."
                ),
            ): str,
            probatio.Optional(
                "domain",
                description=(
                    "The integration the issue belongs to: its 'domain' in "
                    "repairs__get_issues, like 'hue' or 'homeassistant'. "
                    f"Leave it out for one of Spook's own (default: '{DOMAIN}')."
                ),
                default=DOMAIN,
            ): str,
        }
    )

    #: Whether this tool ignores the issue, or takes that back.
    ignore: bool

    #: The tool that undoes what this one did.
    undo_tool: str

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Ignore the issue, or take that back.

        Done through Home Assistant, as the dashboard does it. For one of
        Spook's own issues, Spook follows the issue registry and writes the
        decision down itself, so it holds even when the issue changes or
        comes back later.
        """
        # Tidied up here rather than in the schema: validators that do it there
        # come out as a JSON Schema some models cannot read.
        domain: str = args["domain"].strip().lower()
        issue_id: str = args["issue_id"]

        if (issue := async_visible_issue(hass, domain, issue_id)) is None:
            return _unknown_issue(hass, domain, issue_id)

        problem = why_it_cannot_be_ignored(issue)
        reason = None if problem is None else _CANNOT_BE_IGNORED[problem]
        if self.ignore and reason is not None:
            return error(f"Not ignored. {reason}")

        until: datetime | None = None
        if "until" in args:
            if isinstance(snooze := _snooze_until(hass, args["until"]), ToolResult):
                return snooze
            until = snooze

        changed = self._async_ignore(hass, issue, until)

        # Worked out after the change, so nothing waits between the last look
        # at the issue and acting on it.
        answer: JsonObjectType = {
            "domain": domain,
            "integration": await _async_integration_name(hass, domain),
            "issue_id": issue_id,
            "severity": str(issue.severity),
            "ignored": self.ignore,
            "changed": changed,
            "undo": (
                f"{self.undo_tool} with domain {domain!r} and issue_id {issue_id!r}"
            ),
        }

        # Taking an ignore back is always allowed, ignoring it again is not:
        # the undo would only be refused, so say why instead.
        if reason is not None:
            answer["undo"] = f"Not possible: it cannot be ignored again. {reason}"
        if until is not None:
            answer["until"] = dt_util.as_local(until).isoformat()
        if (title := await _async_issue_title(hass, llm_context, issue)) is not None:
            answer["title"] = title
        return ToolResult(data=answer)

    @callback
    def _async_ignore(
        self, hass: HomeAssistant, issue: ir.IssueEntry, until: datetime | None
    ) -> bool:
        """Ignore the issue, for good or until then, or take that back.

        Returns whether that changed anything.
        """
        domain, issue_id = issue.domain, issue.issue_id
        snoozes = async_get_repair_snoozes(hass)

        # Only when it changes: ignoring again would move the version it was
        # ignored in to this one, and that version is what Home Assistant
        # keeps of the person's first decision.
        changed = (issue.dismissed_version is not None) != self.ignore

        if until is not None and snoozes is not None:
            changed = changed or snoozes.async_until(domain, issue_id) != until
            snoozes.async_snooze(domain, issue_id, until)
            return changed

        # Ignored for good, or taken back: either way somebody decided, and a
        # snooze still running for the issue lets go of it.
        if snoozes is not None and snoozes.async_let_go(domain, issue_id):
            changed = True

        if (issue.dismissed_version is not None) != self.ignore:
            ir.async_ignore_issue(hass, domain, issue_id, ignore=self.ignore)

        return changed


def _snooze_until(hass: HomeAssistant, text: str) -> datetime | ToolResult:
    """Return when to bring an issue back, in UTC, or why that cannot be."""
    try:
        until = dt_util.parse_datetime(text.strip())
    except ValueError:
        until = None
    if until is None:
        return error(
            f"Not ignored. {text!r} is not a date and time: give one like "
            "'2027-01-15T09:00:00', in the time zone of Home Assistant "
            "unless it says otherwise."
        )

    try:
        end = snooze_end(until=until)
    except IgnoreError as err:
        return error(f"Not ignored. {_CANNOT_SNOOZE_UNTIL[err.code]}")

    # Set up with Spook, so only missing in a Home Assistant without it.
    if async_get_repair_snoozes(hass) is None:
        return error(
            "Not ignored. Spook is not set up, so nothing would bring it back."
        )

    return end
