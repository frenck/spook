"""Spook - Your homie. Automations and scripts Home Assistant could not load."""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

from homeassistant.core import callback

from ..readings import CheckState, Reading
from .domains import async_has_something_to_look_at

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

    from .issues import Issues

# The check, by the domain whose configuration did not load.
NOT_LOADING: Final = {
    "automation": "automations_not_loading",
    "script": "scripts_not_loading",
}

# Home Assistant raises one per automation or script that fails to validate,
# with the way it failed in the key: `validation_failed_schema` and so on.
# The same domains raise other issues too, like an action that was not
# there, so the key is what tells these apart.
_VALIDATION: Final = "validation_"


@callback
def async_read_not_loading(hass: HomeAssistant, issues: Issues) -> dict[str, Reading]:
    """Return whether every automation and every script loaded.

    Spook's own rules leave these alone on purpose: Home Assistant reports
    them itself.
    """
    readings: dict[str, Reading] = {}
    for domain, key in NOT_LOADING.items():

        def is_finding(issue: ir.IssueEntry, domain: str = domain) -> bool:
            return issue.domain == domain and (issue.translation_key or "").startswith(
                _VALIDATION
            )

        found = issues.reading(is_finding)

        # One that did not load is still there, as an entity that says so,
        # so a finding always has something to look at.
        if found.state is CheckState.PASSED and not async_has_something_to_look_at(
            hass, domain
        ):
            found = Reading(CheckState.NOTHING_TO_LOOK_AT)

        readings[key] = found

    return readings
