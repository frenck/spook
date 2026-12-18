"""Spook - Your homie. Whether the Supervisor is there, and has its say yet."""

from __future__ import annotations

from enum import StrEnum
from typing import TYPE_CHECKING, Final

from homeassistant.core import callback
from homeassistant.helpers.hassio import is_hassio

from ..readings import CheckState, Reading

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

    from .issues import Issues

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


@callback
def async_supervisor_asks(hass: HomeAssistant, key: str) -> set[str]:
    """Return the ID of each issue of a kind the Supervisor reports now.

    Read from what the hassio integration holds of it, its issues by UUID
    (`components/hassio/coordinator.py:196-201`), each with a key of its
    context and type (`components/hassio/issues.py:58-72`). Every ask is an
    issue of its own, also one that is no repair. The ID is the UUID the way
    a repair of it is named (`components/hassio/coordinator.py:428-436`).
    """
    issues = hass.data.get(DATA_SUPERVISOR_ISSUES)
    if issues is None or issues.data is None:
        return set()

    return {issue.uuid.hex for issue in issues.data.issues.values() if issue.key == key}


@callback
def async_read_supervisor_issues(
    hass: HomeAssistant,
    issues: Issues,
    belongs: Callable[[ir.IssueEntry], bool],
) -> Reading:
    """Return the reading of a check made of what the Supervisor raised.

    Only a home with a Supervisor has one to ask. Until it was read, none of
    its issues is raised yet: they are not persistent, so a start brings
    them back only when the Supervisor raises them again
    (`components/hassio/coordinator.py:345-354`, `:369-378`, `:428-436`).
    """
    supervisor = async_supervisor(hass)
    if supervisor is Supervisor.NOT_THERE:
        return Reading(CheckState.NOTHING_TO_LOOK_AT)

    if supervisor is Supervisor.NOT_LOADED:
        return Reading(CheckState.COULD_NOT_LOOK)

    return issues.reading(belongs)
