"""Spook - Your homie. How far behind Home Assistant is, and what is too old.

None of these has a lasts. A version does not flap: it only changes with an
update, and a start or a reload leaves it where it was.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

from homeassistant.components.update import ATTR_LATEST_VERSION, DOMAIN as UPDATE
from homeassistant.const import MAJOR_VERSION, MINOR_VERSION, __version__
from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util

from ..catalogue import HOME_ASSISTANT_AGE
from ..readings import CheckState, Reading, age_reading
from .claims import CLAIMS
from .supervisor import HASSIO, Supervisor, async_supervisor

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .issues import Issues

UNSUPPORTED_VERSIONS: Final = "unsupported_versions"
FIRMWARE_REJECTED: Final = "firmware_rejected"

# The Supervisor's update entity for Core: `home_assistant_core_` and the key
# of its description (`components/hassio/entity.py:213`, `update.py:46-49`,
# `const.py:143`). Found by its unique ID, since the entity ID is the user's.
CORE_UPDATE_UNIQUE_ID: Final = "home_assistant_core_version_latest"

# A build from the development branch has no release to be behind on. Its
# patch version is `0.dev0` (`const.py:26-28` on the development branch).
_DEVELOPMENT: Final = ".dev"

_MONTHS_A_YEAR: Final = 12


# `date.weekday()` counts from Monday as 0.
_WEDNESDAY: Final = 2


def _release(version: str) -> tuple[int, int] | None:
    """Return the year and month of a version like 2026.11.3, or None.

    A release is named after the year and month it ships in, so that is all
    there is to count by. A beta like 2026.12.0b1 is the release it leads to.
    """
    year, _, rest = version.partition(".")
    month = rest.partition(".")[0]
    if not year.isdigit() or not month.isdigit():
        return None

    if not 1 <= int(month) <= _MONTHS_A_YEAR:
        return None

    return int(year), int(month)


@callback
def _async_latest_release(hass: HomeAssistant) -> tuple[int, int]:
    """Return the year and month of the newest release.

    The Supervisor knows which one is out: its update entity says so. Without
    it, or when it says nothing that reads as a version, the calendar is as
    good as it gets: there is a release every month.
    """
    entity_id = er.async_get(hass).async_get_entity_id(
        UPDATE, HASSIO, CORE_UPDATE_UNIQUE_ID
    )
    if (
        entity_id is not None
        and (state := hass.states.get(entity_id)) is not None
        and isinstance(latest := state.attributes.get(ATTR_LATEST_VERSION), str)
        and (release := _release(latest)) is not None
    ):
        return release

    # A release ships on the first Wednesday of its month, in the evening.
    # Until the day after, the newest one out is last month's, and counting
    # this month would put every home a month further behind than it is.
    today = dt_util.now()
    first_wednesday = 1 + (_WEDNESDAY - today.replace(day=1).weekday()) % 7
    if today.day > first_wednesday:
        return today.year, today.month

    if today.month == 1:
        return today.year - 1, _MONTHS_A_YEAR

    return today.year, today.month - 1


@callback
def _async_read_age(hass: HomeAssistant) -> Reading:
    """Return how many months Home Assistant is behind the newest release.

    A beta ahead of the newest release is not behind at all.
    """
    if _DEVELOPMENT in __version__:
        return Reading(CheckState.NOTHING_TO_LOOK_AT)

    latest_year, latest_month = _async_latest_release(hass)
    months_behind = (latest_year - MAJOR_VERSION) * _MONTHS_A_YEAR + (
        latest_month - MINOR_VERSION
    )

    return age_reading(max(months_behind, 0))


@callback
def _async_read_unsupported(hass: HomeAssistant, issues: Issues) -> Reading:
    """Return whether the Supervisor calls a version in the home unsupported.

    Only a home with a Supervisor has one to ask. Until its config entry is
    loaded, the issues are not raised yet: they are not persistent, so a
    start brings them back only when the Supervisor raises them again.
    """
    supervisor = async_supervisor(hass)
    if supervisor is Supervisor.NOT_THERE:
        return Reading(CheckState.NOTHING_TO_LOOK_AT)

    if supervisor is Supervisor.NOT_LOADED:
        return Reading(CheckState.COULD_NOT_LOOK)

    return issues.reading(CLAIMS[UNSUPPORTED_VERSIONS])


@callback
def async_read_versions(hass: HomeAssistant, issues: Issues) -> dict[str, Reading]:
    """Return how up to date the versions in the home are, by the key of the check.

    Firmware an integration rejects always has something to look at: any
    home can add a Shelly, a Matter or a Z-Wave server, or an ESPHome
    Bluetooth proxy.
    """
    return {
        HOME_ASSISTANT_AGE: _async_read_age(hass),
        UNSUPPORTED_VERSIONS: _async_read_unsupported(hass, issues),
        FIRMWARE_REJECTED: issues.reading(CLAIMS[FIRMWARE_REJECTED]),
    }
