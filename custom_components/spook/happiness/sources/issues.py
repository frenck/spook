"""Spook - Your homie. The issues of the home, the way Repairs shows them."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from homeassistant.core import callback
from homeassistant.helpers import issue_registry as ir

from ...base.core_compat import async_is_issue_hidden
from ..readings import CheckState, Reading

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant


@dataclass(frozen=True, slots=True)
class Issues:
    """The issues that are up, split in open and ignored.

    Up is what Home Assistant's Repairs dashboard shows. An issue that is
    not active is left out: one that is not persistent comes back from a
    restart as an empty record that only holds its ignore, until its
    integration raises it again. So reading early finds fewer, never more.
    The issues of a disabled config entry are hidden, and left out too.
    """

    open: tuple[ir.IssueEntry, ...]
    ignored: tuple[ir.IssueEntry, ...]

    def reading(self, belongs: Callable[[ir.IssueEntry], bool]) -> Reading:
        """Return the reading of a check made of the issues that belong to it.

        Failed while one is open. Ignored when every one of them is. Passed
        when there are none, so the caller decides first whether the check
        has anything to look at.
        """
        open_issues = sum(1 for issue in self.open if belongs(issue))
        ignored_issues = sum(1 for issue in self.ignored if belongs(issue))

        if open_issues:
            return Reading(CheckState.FAILED, findings_ignored=ignored_issues)

        if ignored_issues:
            return Reading(CheckState.IGNORED, findings_ignored=ignored_issues)

        return Reading(CheckState.PASSED)


@callback
def async_read_issues(hass: HomeAssistant) -> Issues:
    """Return the issues that are up right now."""
    issue_registry = ir.async_get(hass)

    open_issues: list[ir.IssueEntry] = []
    ignored_issues: list[ir.IssueEntry] = []
    for issue in issue_registry.issues.values():
        if not issue.active or async_is_issue_hidden(issue_registry, issue):
            continue

        # Ignoring stamps the version it was ignored in, nothing else.
        if issue.dismissed_version is None:
            open_issues.append(issue)
        else:
            ignored_issues.append(issue)

    return Issues(open=tuple(open_issues), ignored=tuple(ignored_issues))
