"""Spook - Your homie. Automations and scripts Home Assistant could not load."""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

from homeassistant.core import callback

from ..readings import CheckState, Reading
from .claims import CLAIMS
from .domains import async_has_something_to_look_at

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .issues import Issues

# The check, by the domain whose configuration did not load.
NOT_LOADING: Final = {
    "automation": "automations_not_loading",
    "script": "scripts_not_loading",
}


@callback
def async_read_not_loading(hass: HomeAssistant, issues: Issues) -> dict[str, Reading]:
    """Return whether every automation and every script loaded.

    Spook's own rules leave these alone on purpose: Home Assistant reports
    them itself.
    """
    readings: dict[str, Reading] = {}
    for domain, key in NOT_LOADING.items():
        found = issues.reading(CLAIMS[key])

        # One that did not load is still there, as an entity that says so,
        # so a finding always has something to look at.
        if found.state is CheckState.PASSED and not async_has_something_to_look_at(
            hass, domain
        ):
            found = Reading(CheckState.NOTHING_TO_LOOK_AT)

        readings[key] = found

    return readings
