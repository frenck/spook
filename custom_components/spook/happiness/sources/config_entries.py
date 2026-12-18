"""Spook - Your homie. Integrations that did not set up, or would not unload.

An integration entry on Spook's skip list is not looked at by any of these
checks. Like a TV box that is off most of the day, and retries after every
restart. It keeps its timers all the same: Spook still sees it in trouble,
and taking it off the list counts it from when that started.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

from homeassistant.config_entries import (
    SOURCE_IGNORE,
    ConfigEntryChange,
    ConfigEntryState,
)
from homeassistant.core import CoreState, callback
from homeassistant.helpers import issue_registry as ir
from homeassistant.util import dt as dt_util

from ...base.settings import Settings, async_get_settings
from ...issues.exclusions import async_get_exclusions
from ..readings import CheckState, Found, FoundKind, Reading

if TYPE_CHECKING:
    from collections.abc import Callable
    from datetime import datetime, timedelta

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from ..lasts import Lasts


@dataclass(frozen=True, slots=True)
class _EntryCheck:
    """A check that fails on config entries in one of a few states.

    Its lasts is read from the settings at every look, so a change there
    counts at the next one. None for a check that counts at once.
    """

    key: str
    failing: frozenset[ConfigEntryState]
    lasts: Callable[[Settings], timedelta] | None


# Neither heals itself. Home Assistant sets a setup error when the entry
# raised or returned that it failed (`config_entries.py:1062-1066`), and a
# migration error needs a restart (`:1012`). The quarter of an hour, or the
# minutes set on the Settings page, is for a home where somebody is still
# setting the integration up.
_SETUP_FAILED: Final = _EntryCheck(
    "integration_setup_failed",
    frozenset({ConfigEntryState.SETUP_ERROR, ConfigEntryState.MIGRATION_ERROR}),
    lambda settings: settings.failed_integrations_after,
)

# Home Assistant tries again on its own, with a wait that doubles up to ten
# minutes (`config_entries.py:827-847`, `:152`). A device that is off for an
# evening is ordinary, so it takes a day, or the hours set on the Settings
# page.
_RETRYING: Final = _EntryCheck(
    "integration_retrying",
    frozenset({ConfigEntryState.SETUP_RETRY}),
    lambda settings: settings.happiness_counts_after,
)

# Set only when an unload raised or is not supported at all
# (`config_entries.py:1160-1205`), and only a restart clears it.
_FAILED_UNLOAD: Final = _EntryCheck(
    "integration_failed_unload",
    frozenset({ConfigEntryState.FAILED_UNLOAD}),
    None,
)

ENTRY_CHECKS: Final = (_SETUP_FAILED, _RETRYING, _FAILED_UNLOAD)

# What an entry goes through on its way somewhere: every start begins with
# every entry not loaded (`config_entries.py:497`), every setup and every
# retry attempt passes through setting up (`:951`), and a reload passes
# through unloading and not loaded (`:1168`, `:1183`), or of an entry that
# did not load, straight to not loaded (`:1152-1155`). None of these settles
# whether a finding is gone. A timer forgotten in them would start over at
# every retry attempt, and never reach its day.
_PASSING_THROUGH: Final = frozenset(
    {
        ConfigEntryState.NOT_LOADED,
        ConfigEntryState.SETUP_IN_PROGRESS,
        ConfigEntryState.UNLOAD_IN_PROGRESS,
    }
)


def _is_judged(entry: ConfigEntry) -> bool:
    """Return whether an entry is one Spook judges at all.

    Home Assistant never sets up a disabled or ignored entry, it stays not
    loaded (`config_entries.py:752-753`).
    """
    return entry.disabled_by is None and entry.source != SOURCE_IGNORE


@callback
def async_trouble_state(hass: HomeAssistant, entry: ConfigEntry) -> ConfigEntryState:
    """Return the state an entry is judged by.

    Its own state, except for one whose integration did not load at all,
    like a custom integration that raises on import. Home Assistant leaves
    that entry not loaded (`config_entries.py:2610-2617`), the state every
    entry passes through, and raises nothing for it. Once Home Assistant
    runs, an entry still not loaded while its integration is not either
    failed to set up.

    Not one whose code is gone: Home Assistant raises its own issue for that
    (`setup.py:428-441`), and it is the missing integration check's. Only
    while that issue is active: it is not persistent, so one from before a
    restart comes back inactive, and the code may be back by now.

    Not a disabled or ignored one either: Home Assistant never sets those
    up, so not loaded is all they ever are.
    """
    if (
        entry.state is not ConfigEntryState.NOT_LOADED
        or not _is_judged(entry)
        or hass.state is not CoreState.running
        or entry.domain in hass.config.components
    ):
        return entry.state

    gone = ir.async_get(hass).async_get_issue(
        "homeassistant", f"integration_not_found.{entry.domain}"
    )
    if gone is not None and gone.active:
        return entry.state

    return ConfigEntryState.SETUP_ERROR


@callback
def _async_counts(
    settings: Settings,
    lasts: Lasts,
    check: _EntryCheck,
    entry: ConfigEntry,
    state: ConfigEntryState,
) -> bool:
    """Return whether an entry is a finding of this check that counts now.

    Judged by `state`, from `async_trouble_state`. Notes the first sighting
    of one in a failing state, and forgets it in any state that settles it:
    loaded, or failing in another way. In a state it is only passing
    through, the timer is kept and nothing counts.

    Settled by its own state, though: one whose integration did not load is
    still not loaded, and keeps the timers of the other checks. A first
    setup of a new integration looks the same for a moment.
    """
    if state in check.failing:
        if check.lasts is None:
            return True

        return lasts.async_has_lasted(check.key, entry.entry_id, check.lasts(settings))

    if check.lasts is not None and entry.state not in _PASSING_THROUGH:
        lasts.async_forget(check.key, entry.entry_id)

    return False


@callback
def _async_waiting(
    settings: Settings,
    lasts: Lasts,
    check: _EntryCheck,
    entries: list[ConfigEntry],
    states: dict[str, ConfigEntryState],
) -> dict[str, datetime]:
    """Return when each entry of this check that does not count yet will, by its ID.

    Only once the failed integrations card shows it too, after a quarter of
    an hour or the minutes set: one that loads after a slow start is no
    finding at all, and the panel and a dashboard tell the same.

    Read after `_async_counts`, so every one in a failing state was seen.
    One passing through, like a retry in progress, keeps its first sighting
    and stays, as it does on the card. Each goes by the state it is judged
    by: one that did not load is no retry in progress.
    """
    if check.lasts is None:
        return {}

    counts_after = check.lasts(settings)
    shown_after = min(counts_after, settings.failed_integrations_after)
    now = dt_util.utcnow()

    waiting = {}
    for entry in entries:
        state = states[entry.entry_id]
        if state not in check.failing and state not in _PASSING_THROUGH:
            continue

        first_seen = lasts.async_first_seen(check.key, entry.entry_id)
        if first_seen is None or now - first_seen < shown_after:
            continue

        if (counts_at := first_seen + counts_after) > now:
            waiting[entry.entry_id] = counts_at

    return waiting


@callback
def async_config_entry_changed(
    hass: HomeAssistant, lasts: Lasts, change: ConfigEntryChange, entry: ConfigEntry
) -> None:
    """Note or settle the timers of one config entry, the moment it changes.

    Reading the home waits for things to be quiet. An entry that loads and
    fails again inside that wait has still loaded, and starts over.
    """
    settings = async_get_settings(hass)
    state = async_trouble_state(hass, entry)
    for check in ENTRY_CHECKS:
        if check.lasts is None:
            continue

        if change is ConfigEntryChange.REMOVED or not _is_judged(entry):
            lasts.async_forget(check.key, entry.entry_id)
            continue

        _async_counts(settings, lasts, check, entry, state)


@callback
def async_read_config_entries(hass: HomeAssistant, lasts: Lasts) -> dict[str, Reading]:
    """Return whether every integration set up, by the key of the check.

    A check with no entry to judge has nothing to look at. A finding still
    inside its lasts does not count yet, so with only that the check passes.
    An entry state cannot be ignored, so none of these ever is. An entry on
    Spook's skip list is not looked at, and with only those there is
    nothing to look at either.
    """
    entries = [
        entry for entry in hass.config_entries.async_entries() if _is_judged(entry)
    ]
    judged = {entry.entry_id for entry in entries}
    states = {entry.entry_id: async_trouble_state(hass, entry) for entry in entries}
    settings = async_get_settings(hass)

    exclusions = async_get_exclusions(hass)
    looked_at = [
        entry
        for entry in entries
        if not exclusions.is_excluded("config_entry", entry.entry_id)
    ]

    readings: dict[str, Reading] = {}
    for check in ENTRY_CHECKS:
        # Gone, disabled or ignored since: the timer goes with it. Skipped
        # is none of those.
        if check.lasts is not None:
            lasts.async_forget_all_but(check.key, judged)

        # Every entry is asked, a skipped one too. That notes its timer: one
        # whose integration did not load at all changes no state after the
        # start, so nothing but this read ever sees it.
        counting = {
            entry.entry_id
            for entry in entries
            if _async_counts(settings, lasts, check, entry, states[entry.entry_id])
        }

        if not looked_at:
            readings[check.key] = Reading(CheckState.NOTHING_TO_LOOK_AT)
            continue

        failing = [entry for entry in looked_at if entry.entry_id in counting]
        waiting = _async_waiting(settings, lasts, check, looked_at, states)
        readings[check.key] = Reading(
            CheckState.FAILED if failing else CheckState.PASSED,
            waiting=tuple(sorted(waiting.values())),
            found=tuple(
                Found(
                    FoundKind.CONFIG_ENTRY,
                    entry_id,
                    counts=counts,
                    first_seen=lasts.async_first_seen(check.key, entry_id),
                )
                for counts, entry_ids in (
                    (True, [entry.entry_id for entry in failing]),
                    (False, waiting),
                )
                for entry_id in entry_ids
            ),
        )

    return readings
