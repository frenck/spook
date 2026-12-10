"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.lovelace import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....dashboards.tools import (
    DASHBOARD_DESCRIPTION,
    file_values_shown,
    lookup,
    url_path_of,
)
from ....issues.exclusions import async_get_issue_owners
from ....issues.tools import IssueStrings, async_ghosts, summary
from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# The kind of thing an issue about one dashboard is filed under.
_DASHBOARD: Final = "dashboard"

# Enough of what an issue found for a model to go on. The rest is in
# spook__explain_ghost.
_MAX_FINDINGS: Final = 20


def _view_of(issue: ir.IssueEntry, url_path: str) -> str | None:
    """Return the view the repair links to: the first one holding a finding.

    The repair works that out itself as it files the issue, and puts it in
    the link that opens the dashboard editor there.
    """
    edit = (issue.translation_placeholders or {}).get("edit", "")
    prefix = f"/{url_path}/"
    if not edit.startswith(prefix):
        return None
    return edit.removeprefix(prefix).partition("?")[0] or None


def _problem(
    issue: ir.IssueEntry, strings: IssueStrings, findings: tuple[str, ...]
) -> JsonObjectType:
    """Return one issue, with what it found."""
    problem = summary(issue, strings)
    if findings:
        # Sorted: a repair hands them over in whatever order it found them.
        problem["findings"] = sorted(findings)[:_MAX_FINDINGS]
        if len(findings) > _MAX_FINDINGS:
            problem["more_findings"] = len(findings) - _MAX_FINDINGS
    return problem


def _open_issues(
    hass: HomeAssistant, only: str | None
) -> tuple[list[tuple[ir.IssueEntry, str | None, tuple[str, ...]]], int]:
    """Return Spook's open issues about dashboards, and how many are ignored.

    Each with the dashboard it is about, None for one about the resources
    or the files next to them, and what it found. Ignored ones are only
    counted, like spook__list_ghosts leaves them out: somebody decided on
    those.
    """
    owners = async_get_issue_owners(hass)
    found: list[tuple[ir.IssueEntry, str | None, tuple[str, ...]]] = []
    ignored = 0

    for issue in async_ghosts(hass):
        if issue.issue_domain != DOMAIN:
            continue

        owner = owners.get(issue.issue_id)
        url_path = owner.thing_id if owner and owner.kind == _DASHBOARD else None
        if only is not None and url_path != only:
            continue

        if issue.dismissed_version is not None:
            ignored += 1
            continue

        found.append((issue, url_path, owner.findings if owner else ()))

    return found, ignored


def _grouped(
    hass: HomeAssistant,
    found: list[tuple[ir.IssueEntry, str | None, tuple[str, ...]]],
    strings: IssueStrings,
    llm_context: LLMContext,
) -> dict[str, Any]:
    """Return the issues by the dashboard they are about, and the others apart."""
    by_dashboard: dict[str, list[JsonObjectType]] = {}
    elsewhere: list[JsonObjectType] = []
    for issue, url_path, findings in found:
        problem = _problem(issue, strings, findings)
        if url_path is None:
            elsewhere.append(problem)
            continue

        # A view path of a YAML dashboard can hold a secret filled in, so it
        # goes where the other dashboard reads let it go, and no further.
        dashboard = lookup(hass, url_path)
        if (
            not isinstance(dashboard, ToolResult)
            and file_values_shown(dashboard, llm_context)
            and (view := _view_of(issue, url_path)) is not None
        ):
            problem["view"] = view
        by_dashboard.setdefault(url_path, []).append(problem)

    data: dict[str, Any] = {
        "dashboards": [
            {"dashboard": url_path, "problems": problems}
            for url_path, problems in sorted(by_dashboard.items())
        ]
    }
    if elsewhere:
        data["resources_and_files"] = elsewhere
    return data


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List what Spook's repairs found wrong in the dashboards."""

    domain = DOMAIN
    name = "spook__dashboard_problems"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:card-bulleted-off-outline"
    title = "List dashboard problems"
    description = (
        "List what Spook's dashboard repairs found, by dashboard: cards "
        "pointing at entities, areas, actions, views and more that do not "
        "exist, unknown icons and themes. Use it when someone asks what is "
        "wrong or broken on their dashboards, why a card shows an error or "
        "'Entity not available', or wants their Lovelace UI cleaned up. Each "
        "with the view the repair opens the editor at, the first one holding "
        "what it found. Problems with the resources, like a custom card file "
        "that is missing or loaded twice, come apart. These are the same open "
        "issues as spook__list_ghosts lists, only the ones about dashboards; "
        "spook__explain_ghost tells more about one."
    )
    prompt_hint = "Use spook__dashboard_problems for what is wrong in the dashboards."
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "dashboard",
                description=f"Only this dashboard. {DASHBOARD_DESCRIPTION}",
            ): str,
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of problems to return "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read Spook's open issues about dashboards, by what they are about."""
        only: str | None = None
        if (wanted := args.get("dashboard")) is not None:
            if isinstance(dashboard := lookup(hass, wanted), ToolResult):
                return dashboard
            only = url_path_of(dashboard)

        strings = await IssueStrings.async_load(hass, llm_context)
        found, ignored = _open_issues(hass, only)

        shown = len(found)
        if not shown:
            return ToolResult(
                data={
                    "total": 0,
                    "dashboards": [],
                    "hint": (
                        "Spook has no open issues about "
                        + (f"the dashboard {only}" if only else "the dashboards")
                        + ". Its dashboard repairs look again each time a "
                        "dashboard is saved. A repair switched off in Spook's "
                        "settings does not look at all."
                    ),
                    "ignored": ignored,
                }
            )

        data = _grouped(hass, found[: args["limit"]], strings, llm_context)
        data["total"] = shown
        if ignored:
            data["ignored"] = ignored
        data["next"] = (
            f"{shown - args['limit']} more. Ask again with a dashboard, or a "
            f"higher limit (max {MAX_LIMIT})."
            if shown > args["limit"]
            else "spook__explain_ghost with an issue_id tells more, "
            "spook__get_dashboard shows the view."
        )
        return ToolResult(data=data)
