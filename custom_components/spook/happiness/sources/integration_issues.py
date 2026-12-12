"""Spook - Your homie. What integrations say is wrong, in Repairs."""

from __future__ import annotations

from dataclasses import replace
from typing import TYPE_CHECKING, Final

from homeassistant.core import callback
from homeassistant.helpers import issue_registry as ir

from ...const import DOMAIN
from ..readings import Found, FoundKind
from .claims import CLAIMS, is_claimed

if TYPE_CHECKING:
    from ..readings import Reading
    from .issues import Issues

# The severities that are nearly all faults. Below that, more than half of
# Home Assistant's own issues are deprecation notices.
_FAULTS: Final = frozenset({ir.IssueSeverity.ERROR, ir.IssueSeverity.CRITICAL})

# Spook's own are its rules, counted under configuration. The demo raises
# errors on purpose.
_NOT_FROM: Final = frozenset({DOMAIN, "kitchen_sink"})


def _is_repair_from_an_integration(issue: ir.IssueEntry) -> bool:
    """Return whether an issue is an error no check with a name reads.

    One that says in which version it breaks is a deprecation in error's
    clothing: it works today.
    """
    return (
        issue.severity in _FAULTS
        and issue.domain not in _NOT_FROM
        and issue.breaks_in_ha_version is None
        and not is_claimed(issue)
    )


def _read_needs_reauth(issues: Issues) -> Reading:
    """Return whether an integration asks to log in again, and which do."""
    is_reauth = CLAIMS["integration_needs_reauth"]
    return replace(
        issues.reading(is_reauth),
        found=tuple(
            Found(
                FoundKind.CONFIG_ENTRY,
                issue.config_entry_id,
                first_seen=issue.created,
            )
            for issue in issues.open
            if is_reauth(issue) and issue.config_entry_id is not None
        ),
    )


@callback
def async_read_integration_issues(issues: Issues) -> dict[str, Reading]:
    """Return what the integrations raised, by the key of the check.

    None of these has a lasts: Home Assistant only raises them for something
    a start or a reload does not produce, and takes them down itself.
    """
    return {
        "integration_needs_reauth": _read_needs_reauth(issues),
        "integration_missing": issues.reading(CLAIMS["integration_missing"]),
        "repairs_from_integrations": issues.reading(_is_repair_from_an_integration),
    }
