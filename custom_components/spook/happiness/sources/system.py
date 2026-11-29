"""Spook - Your homie. What Home Assistant and the Supervisor say about the system.

Every one of these is an issue Home Assistant, the Supervisor or an
integration raises itself. None has a lasts: each is raised for something
the machine is or did, which a start or a reload does not produce.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

from homeassistant.core import CoreState, callback
from homeassistant.helpers.hassio import is_hassio

from ..readings import CheckState, Reading
from .claims import CLAIMS
from .domains import async_read_by_config_entries
from .supervisor import HASSIO, async_read_supervisor_issues

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .issues import Issues

SUPERVISOR_UNHEALTHY: Final = "supervisor_unhealthy"
LOW_DISK_SPACE: Final = "low_disk_space"
STORAGE_CORRUPTION: Final = "storage_corruption"
DISK_WEARING_OUT: Final = "disk_wearing_out"
DATABASE: Final = "database"
UNDER_VOLTAGE: Final = "under_voltage"
APP_FAILED_TO_START: Final = "app_failed_to_start"
DEPRECATED_INSTALLATION: Final = "deprecated_installation"
TIME_NOT_SYNCHRONISED: Final = "time_not_synchronised"

# What the Supervisor alone has a say on.
_FROM_THE_SUPERVISOR: Final = (
    SUPERVISOR_UNHEALTHY,
    LOW_DISK_SPACE,
    DISK_WEARING_OUT,
    APP_FAILED_TO_START,
    TIME_NOT_SYNCHRONISED,
)

RECORDER: Final = "recorder"
RPI_POWER: Final = "rpi_power"


@callback
def _async_read_database(hass: HomeAssistant, issues: Issues) -> Reading:
    """Return whether the recorder says its database is in trouble.

    Without the recorder there is no database to be in trouble. Neither of
    its critical issues is persistent: a start has them back only when the
    recorder runs into the same again.
    """
    if RECORDER not in hass.config.components:
        return Reading(CheckState.NOTHING_TO_LOOK_AT)

    return issues.reading(CLAIMS[DATABASE])


@callback
def _async_read_under_voltage(hass: HomeAssistant, issues: Issues) -> Reading:
    """Return whether the Raspberry Pi saw its power supply fall short.

    Only the power supply checker watches it. Its issue is persistent: it
    is back from a start, before the checker loaded, until somebody
    confirms it. Without the checker set up, nothing watches.
    """
    return async_read_by_config_entries(
        hass, RPI_POWER, issues.reading(CLAIMS[UNDER_VOLTAGE])
    )


@callback
def _async_read_deprecated_installation(hass: HomeAssistant, issues: Issues) -> Reading:
    """Return whether Home Assistant runs on an installation it stopped supporting.

    Core checks once the start is done (`components/homeassistant/__init__.py:137`),
    the hassio integration as its entry sets up (`components/hassio/__init__.py:636-639`).
    Not from the issues the Supervisor reported, so its entry being loaded
    is enough. None of these is persistent, so a start has them back only once
    those ran again. Until then, a home without any reads as a home that was
    not checked.
    """
    if hass.state is not CoreState.running:
        return Reading(CheckState.COULD_NOT_LOOK)

    if is_hassio(hass) and not hass.config_entries.async_loaded_entries(HASSIO):
        return Reading(CheckState.COULD_NOT_LOOK)

    return issues.reading(CLAIMS[DEPRECATED_INSTALLATION])


@callback
def async_read_system(hass: HomeAssistant, issues: Issues) -> dict[str, Reading]:
    """Return how the system Home Assistant runs on is doing, by the key of the check.

    Storage corruption always has something to look at: every home has
    storage files. Its issue is persistent, so it is back from a start.
    """
    return {
        key: async_read_supervisor_issues(hass, issues, CLAIMS[key])
        for key in _FROM_THE_SUPERVISOR
    } | {
        STORAGE_CORRUPTION: issues.reading(CLAIMS[STORAGE_CORRUPTION]),
        DATABASE: _async_read_database(hass, issues),
        UNDER_VOLTAGE: _async_read_under_voltage(hass, issues),
        DEPRECATED_INSTALLATION: _async_read_deprecated_installation(hass, issues),
    }
