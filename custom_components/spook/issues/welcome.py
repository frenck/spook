"""Spook - Your homie. One note on top of the first findings.

Right after somebody sets Spook up, Repairs fills up with what it finds.
That was all there before Spook came, but a list going from nothing to
twenty while you watch does not say so. This puts one issue above them that
does: what this is, how many there are, and where to start.

Only for somebody who just set Spook up, through its config flow. An
update never walks through that flow, so people who have run Spook for
years never see it. It stays until it is put away, ignored, or a week old.
"""

from __future__ import annotations

from datetime import timedelta
from functools import partial
from typing import TYPE_CHECKING, Final

from homeassistant.core import callback
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.debounce import Debouncer
from homeassistant.helpers.event import async_track_point_in_utc_time
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ..const import DOMAIN, LOGGER

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant

WELCOME_ISSUE_ID: Final = "welcome"

#: Long enough to come back to after a weekend. After that it is no longer
#: a welcome, it is a sticker nobody took off.
WELCOME_FOR: Final = timedelta(days=7)

#: Spook's issues that are not something it found in the house.
_NOT_FINDINGS: Final = frozenset(
    {WELCOME_ISSUE_ID, "user_issue", "user_issue_not_fixable"}
)

# Set by the config flow, read once by the setup that follows it.
_DATA_WELCOME_ASKED: Final[HassKey[bool]] = HassKey(f"{DOMAIN}_welcome_asked")


@callback
def async_welcome_on_setup(hass: HomeAssistant) -> None:
    """Have the setup that comes next put the note up.

    Called by the config flow, the one place that knows a person set Spook
    up just now. Not in the entry: it is about this one moment, and a
    restart before the setup ran is no moment for a welcome anymore.
    """
    hass.data[_DATA_WELCOME_ASKED] = True


def _open_findings(registry: ir.IssueRegistry) -> int:
    """Return how many of Spook's findings are open, ignored ones left out."""
    return sum(
        1
        for (domain, _), issue in registry.issues.items()
        if domain == DOMAIN
        and issue.active
        and issue.dismissed_version is None
        and issue.translation_key not in _NOT_FINDINGS
    )


@callback
def _async_put_up(
    hass: HomeAssistant, entry: ConfigEntry, registry: ir.IssueRegistry
) -> None:
    """Create the note, or update its count."""
    ir.async_create_issue(
        hass,
        DOMAIN,
        WELCOME_ISSUE_ID,
        # Hidden while Spook is disabled, and its clock with it. Gone with
        # Spook when it is removed.
        config_entry_id=entry.entry_id,
        is_fixable=True,
        # Kept over a restart as it is. Without it, Home Assistant keeps
        # an empty record only, and the note is gone until Spook is up.
        is_persistent=True,
        severity=ir.IssueSeverity.WARNING,
        translation_key=WELCOME_ISSUE_ID,
        translation_placeholders={"count": str(_open_findings(registry))},
    )


@callback
def _async_update_count(
    hass: HomeAssistant, entry: ConfigEntry, registry: ir.IssueRegistry
) -> None:
    """Update the count, on a note that is still up."""
    # Got it, or a week on, deletes the note. Creating it to update the count
    # would put it back, for good this time: without a clock.
    if registry.async_get_issue(DOMAIN, WELCOME_ISSUE_ID) is None:
        return

    _async_put_up(hass, entry, registry)


async def async_setup_welcome(hass: HomeAssistant, entry: ConfigEntry) -> CALLBACK_TYPE:
    """Put the note up, or keep the one that is up current."""
    registry = ir.async_get(hass)
    asked = hass.data.pop(_DATA_WELCOME_ASKED, False)
    issue = registry.async_get_issue(DOMAIN, WELCOME_ISSUE_ID)

    if not asked and (issue is None or not issue.active):
        return lambda: None

    # Set up again after removing it: a new welcome, with a week of its own.
    if asked and issue is not None:
        ir.async_delete_issue(hass, DOMAIN, WELCOME_ISSUE_ID)
        issue = None

    created = dt_util.utcnow() if issue is None else issue.created
    if dt_util.utcnow() - created >= WELCOME_FOR:
        ir.async_delete_issue(hass, DOMAIN, WELCOME_ISSUE_ID)
        return lambda: None

    # Every finding filed on the first look is an update. A moment between
    # them, so the count moves in a few steps instead of twenty.
    debouncer = Debouncer(
        hass,
        LOGGER,
        cooldown=2,
        immediate=False,
        function=partial(_async_update_count, hass, entry, registry),
    )

    @callback
    def _is_a_finding(event_data: ir.EventIssueRegistryUpdatedData) -> bool:
        return (
            event_data["domain"] == DOMAIN
            and event_data["issue_id"] != WELCOME_ISSUE_ID
        )

    @callback
    def _async_findings_changed(_: Event[ir.EventIssueRegistryUpdatedData]) -> None:
        debouncer.async_schedule_call()

    @callback
    def _async_take_down(_: datetime) -> None:
        ir.async_delete_issue(hass, DOMAIN, WELCOME_ISSUE_ID)

    _async_put_up(hass, entry, registry)
    stop_listening = hass.bus.async_listen(
        ir.EVENT_REPAIRS_ISSUE_REGISTRY_UPDATED,
        _async_findings_changed,
        event_filter=_is_a_finding,
    )
    stop_the_clock = async_track_point_in_utc_time(
        hass, _async_take_down, created + WELCOME_FOR
    )

    @callback
    def _async_stop() -> None:
        stop_listening()
        stop_the_clock()
        debouncer.async_shutdown()

    return _async_stop
