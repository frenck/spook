"""Spook - Your homie. Whether the Supervisor is there, and has its say yet."""

from __future__ import annotations

from enum import StrEnum
from typing import TYPE_CHECKING, Final

from homeassistant.core import callback
from homeassistant.helpers.hassio import is_hassio

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

HASSIO: Final = "hassio"

# Where the hassio integration keeps what the Supervisor reported
# (`components/hassio/const.py:157-159`). By name: importing its constants
# imports the integration, and that needs the Supervisor's client library.
DATA_SUPERVISOR_ISSUES: Final = "supervisor_issues"


class Supervisor(StrEnum):
    """Where the Supervisor stands, for a check that reads it."""

    NOT_THERE = "not_there"
    NOT_LOADED = "not_loaded"
    LOADED = "loaded"


@callback
def async_supervisor(hass: HomeAssistant) -> Supervisor:
    """Return whether the home has a Supervisor, and whether it was read.

    The hassio integration only loads with a Supervisor to talk to
    (`components/hassio/__init__.py:344-352`), and loaded is what Home
    Assistant itself asks (`helpers/hassio.py:9-14`). What the Supervisor
    says, its issues and its reboot flag, arrives with its config entry
    (`components/hassio/__init__.py:498-534`, `:619-623`). Until that entry
    is loaded, nothing it said is there to read.

    A loaded entry is not enough: setup asks for the issues once and goes
    on when that fails (`components/hassio/__init__.py:619-623`,
    `helpers/update_coordinator.py:430-433`). Its data stays None until an
    ask gets through (`helpers/update_coordinator.py:125`, `:457`), and
    until then no unsupported version and no reboot reads the same as none.
    """
    if not is_hassio(hass):
        return Supervisor.NOT_THERE

    if not hass.config_entries.async_loaded_entries(HASSIO):
        return Supervisor.NOT_LOADED

    issues = hass.data.get(DATA_SUPERVISOR_ISSUES)
    if issues is None or issues.data is None:
        return Supervisor.NOT_LOADED

    return Supervisor.LOADED
