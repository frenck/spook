"""Spook - Your homie. A restart or a reboot that has been waiting a while.

Neither needs a listener of its own: a day of waiting is read on the five
minute tick of the gathering just as well.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Final

from homeassistant.core import callback
from homeassistant.helpers import system_state
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ...base.settings import async_get_settings
from ...const import DOMAIN
from ..readings import CheckState, Reading
from .claims import CLAIMS
from .supervisor import Supervisor, async_supervisor, async_supervisor_asks

if TYPE_CHECKING:
    from collections.abc import Callable
    from datetime import datetime, timedelta

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

    from ..lasts import Lasts
    from .issues import Issues

RESTART_WAITING: Final = "restart_waiting"
REBOOT_WAITING: Final = "reboot_waiting"

# Every change that needs a restart sets the flag, so the flag alone is
# ordinary. Only how long it waits is a finding: a day, or the hours set on
# the Settings page.

# The restart flag is one finding, under an ID of its own in the lasts.
RESTART_FLAG: Final = "home_assistant_restart_required"

# What the Supervisor calls an ask for a reboot of the host
# (`components/hassio/const.py`, `ISSUE_KEY_SYSTEM_REBOOT_REQUIRED`).
REBOOT_REQUIRED: Final = "issue_system_reboot_required"

# Set once the restart flag was first read in this run of Home Assistant.
# Gone with a restart, kept over a reload of Spook, just like the flag.
DATA_RESTART_READ: HassKey[bool] = HassKey(f"{DOMAIN}_happiness_restart_read")


@dataclass(slots=True)
class _Waiting:
    """What has waited long enough to count, split in open and ignored."""

    open: int = 0
    ignored: int = 0

    # When each open finding that has not waited long enough yet counts.
    counts_at: list[datetime] = field(default_factory=list)

    def reading(self) -> Reading:
        """Return the reading, the way an issue check reads its issues."""
        waiting = tuple(sorted(self.counts_at))
        if self.open:
            return Reading(
                CheckState.FAILED, findings_ignored=self.ignored, waiting=waiting
            )

        if self.ignored:
            return Reading(
                CheckState.IGNORED, findings_ignored=self.ignored, waiting=waiting
            )

        return Reading(CheckState.PASSED, waiting=waiting)


@callback
def _async_count_issues(
    waiting: _Waiting,
    issues: Issues,
    is_finding: Callable[[ir.IssueEntry], bool],
    counts_after: timedelta,
) -> None:
    """Count the issues of a kind that were raised long enough ago.

    An issue carries the moment it was first raised, kept when it is raised
    again (`helpers/issue_registry.py:292-297`, `:320-330`), and over a
    restart (`:81-87`, `:508-537`). So it needs no timer of Spook's.
    """
    waiting_since = dt_util.utcnow() - counts_after
    for issue in issues.open:
        if not is_finding(issue):
            continue

        if issue.created > waiting_since:
            waiting.counts_at.append(issue.created + counts_after)
        else:
            waiting.open += 1

    waiting.ignored += sum(
        1
        for issue in issues.ignored
        if is_finding(issue) and issue.created <= waiting_since
    )


@callback
def _async_read_restart(hass: HomeAssistant, issues: Issues, lasts: Lasts) -> Reading:
    """Return whether a restart of Home Assistant has waited a day.

    Home Assistant's own flag latches, and only a restart clears it, since
    that is a new instance (`helpers/system_state.py:1-13`, `:44-55`). An
    update entity sets it after an install that needs a restart
    (`components/update/entity.py:383-386`).

    The timer runs while the flag is up, put off or not: putting it off only
    hides it from the interface. A flag that is down is forgotten, so the
    next one starts over.

    The marketplace raises an issue for a download that waits for a restart
    instead, and that issue says how long it waited.
    """
    # A timer on disk is from before the restart, of a flag that restart
    # cleared. A new ask before this first read would inherit it, and fail
    # at once instead of after a day.
    if not hass.data.get(DATA_RESTART_READ):
        lasts.async_forget(RESTART_WAITING, RESTART_FLAG)
        hass.data[DATA_RESTART_READ] = True

    state = system_state.async_get(hass)
    counts_after = async_get_settings(hass).happiness_counts_after
    waiting = _Waiting()
    if not state.home_assistant_restart_required:
        lasts.async_forget(RESTART_WAITING, RESTART_FLAG)
    elif lasts.async_has_lasted(RESTART_WAITING, RESTART_FLAG, counts_after):
        if state.home_assistant_restart_dismissed:
            waiting.ignored += 1
        else:
            waiting.open += 1
    elif not state.home_assistant_restart_dismissed and (
        counts_at := lasts.async_counts_at(RESTART_WAITING, RESTART_FLAG, counts_after)
    ):
        waiting.counts_at.append(counts_at)

    _async_count_issues(waiting, issues, CLAIMS[RESTART_WAITING], counts_after)
    return waiting.reading()


@callback
def _async_read_reboot(hass: HomeAssistant, issues: Issues, lasts: Lasts) -> Reading:
    """Return whether a reboot of the host has waited a day.

    Read from the Supervisor's own issues, the ones Home Assistant mirrors
    its reboot flag from (`components/hassio/__init__.py:521-538`). From Home
    Assistant 2027.1 they are no repair anymore, so they are read from the
    hassio integration, which has them before its entry is loaded
    (`:620-625`).

    Every ask for a reboot is an issue of its own, under a new UUID, and has
    a timer of its own under it. A restart of Home Assistant does not end an
    ask: the Supervisor reports the same one again, and its timer is kept on
    disk. An ask that is gone is forgotten, and one asked for again after the
    last was done waits its own day, even when no read saw the first go.

    Putting it off in Home Assistant is on the flag (`helpers/system_state.py:114-134`).
    Ignoring its repair, where Home Assistant still raises one, is the same.
    """
    supervisor = async_supervisor(hass)
    if supervisor is Supervisor.NOT_THERE:
        return Reading(CheckState.NOTHING_TO_LOOK_AT)

    if supervisor is Supervisor.NOT_LOADED:
        return Reading(CheckState.COULD_NOT_LOOK)

    asks = async_supervisor_asks(hass, REBOOT_REQUIRED)
    lasts.async_forget_all_but(REBOOT_WAITING, asks)

    put_off = system_state.async_get(hass).host_reboot_dismissed
    is_reboot_repair = CLAIMS[REBOOT_WAITING]
    ignored = {issue.issue_id for issue in issues.ignored if is_reboot_repair(issue)}
    counts_after = async_get_settings(hass).happiness_counts_after
    waiting = _Waiting()
    for ask in asks:
        if lasts.async_has_lasted(REBOOT_WAITING, ask, counts_after):
            if put_off or ask in ignored:
                waiting.ignored += 1
            else:
                waiting.open += 1
        elif (
            not put_off
            and ask not in ignored
            and (counts_at := lasts.async_counts_at(REBOOT_WAITING, ask, counts_after))
        ):
            waiting.counts_at.append(counts_at)

    return waiting.reading()


@callback
def async_read_waiting(
    hass: HomeAssistant, issues: Issues, lasts: Lasts
) -> dict[str, Reading]:
    """Return whether a restart or a reboot waits too long, by the key of the check.

    Either has always something to look at: any home can need a restart,
    and a home with a Supervisor a reboot.
    """
    return {
        RESTART_WAITING: _async_read_restart(hass, issues, lasts),
        REBOOT_WAITING: _async_read_reboot(hass, issues, lasts),
    }
