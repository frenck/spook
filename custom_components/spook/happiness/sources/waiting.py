"""Spook - Your homie. A restart or a reboot that has been waiting a while.

Home Assistant says when either flag changes (`helpers/system_state.py:30-32`,
`:76-80`), but neither needs a listener of its own: a day of waiting is read
on the five minute tick of the gathering just as well.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING, Final

from homeassistant.core import callback
from homeassistant.helpers import system_state
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ...const import DOMAIN
from ..readings import CheckState, Reading
from .claims import CLAIMS
from .supervisor import Supervisor, async_supervisor

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from ..lasts import Lasts
    from .issues import Issues

RESTART_WAITING: Final = "restart_waiting"
REBOOT_WAITING: Final = "reboot_waiting"

# Every change that needs a restart sets the flag, so the flag alone is
# ordinary. Only how long it waits is a finding. The day is Spook's.
_LASTS: Final = timedelta(hours=24)

# Each flag is one finding, under an ID of its own in the lasts.
RESTART_FLAG: Final = "home_assistant_restart_required"
REBOOT_FLAG: Final = "host_reboot_required"

# Set once the restart flag was first read in this run of Home Assistant.
# Gone with a restart, kept over a reload of Spook, just like the flag.
DATA_RESTART_READ: HassKey[bool] = HassKey(f"{DOMAIN}_happiness_restart_read")


@dataclass(slots=True)
class _Waiting:
    """What has waited long enough to count, split in open and ignored."""

    open: int = 0
    ignored: int = 0

    def reading(self) -> Reading:
        """Return the reading, the way an issue check reads its issues."""
        if self.open:
            return Reading(CheckState.FAILED, findings_ignored=self.ignored)

        if self.ignored:
            return Reading(CheckState.IGNORED, findings_ignored=self.ignored)

        return Reading(CheckState.PASSED)


@callback
def _async_count_flag(  # noqa: PLR0913  # pylint: disable=too-many-arguments
    lasts: Lasts,
    waiting: _Waiting,
    check: str,
    finding: str,
    *,
    required: bool,
    put_off: bool,
) -> None:
    """Count a flag once it has been up for a day.

    The timer runs while the flag is up, put off or not: putting it off only
    hides it from the interface. A flag that is down is forgotten, so the
    next one starts over.
    """
    if not required:
        lasts.async_forget(check, finding)
        return

    if not lasts.async_has_lasted(check, finding, _LASTS):
        return

    if put_off:
        waiting.ignored += 1
    else:
        waiting.open += 1


@callback
def _async_read_restart(hass: HomeAssistant, issues: Issues, lasts: Lasts) -> Reading:
    """Return whether a restart of Home Assistant has waited a day.

    Home Assistant's own flag latches, and only a restart clears it, since
    that is a new instance (`helpers/system_state.py:1-13`, `:44-55`). An
    update entity sets it after an install that needs a restart
    (`components/update/entity.py:383-386`).

    The marketplace raises an issue for a download that waits for a restart
    instead. Those carry the moment they were first raised, kept when the
    marketplace raises them again (`helpers/issue_registry.py:292-297`,
    `:320-330`), so they need no timer.
    """
    # A timer on disk is from before the restart, of a flag that restart
    # cleared. A new ask before this first read would inherit it, and fail
    # at once instead of after a day.
    if not hass.data.get(DATA_RESTART_READ):
        lasts.async_forget(RESTART_WAITING, RESTART_FLAG)
        hass.data[DATA_RESTART_READ] = True

    state = system_state.async_get(hass)
    waiting = _Waiting()
    _async_count_flag(
        lasts,
        waiting,
        RESTART_WAITING,
        RESTART_FLAG,
        required=state.home_assistant_restart_required,
        put_off=state.home_assistant_restart_dismissed,
    )

    is_restart_waiting = CLAIMS[RESTART_WAITING]
    waiting_since = dt_util.utcnow() - _LASTS
    waiting.open += sum(
        1
        for issue in issues.open
        if is_restart_waiting(issue) and issue.created <= waiting_since
    )
    waiting.ignored += sum(
        1
        for issue in issues.ignored
        if is_restart_waiting(issue) and issue.created <= waiting_since
    )

    return waiting.reading()


@callback
def _async_read_reboot(hass: HomeAssistant, lasts: Lasts) -> Reading:
    """Return whether a reboot of the host has waited a day.

    The Supervisor keeps this flag over a restart of Home Assistant, and the
    hassio integration mirrors it while its config entry is loaded
    (`components/hassio/__init__.py:518-534`, `helpers/system_state.py:113-134`).
    So the timer is kept while that entry is not loaded: the flag reads down
    then, without saying anything.
    """
    supervisor = async_supervisor(hass)
    if supervisor is Supervisor.NOT_THERE:
        lasts.async_forget(REBOOT_WAITING, REBOOT_FLAG)
        return Reading(CheckState.NOTHING_TO_LOOK_AT)

    if supervisor is Supervisor.NOT_LOADED:
        return Reading(CheckState.COULD_NOT_LOOK)

    state = system_state.async_get(hass)
    waiting = _Waiting()
    _async_count_flag(
        lasts,
        waiting,
        REBOOT_WAITING,
        REBOOT_FLAG,
        required=state.host_reboot_required,
        put_off=state.host_reboot_dismissed,
    )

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
        REBOOT_WAITING: _async_read_reboot(hass, lasts),
    }
