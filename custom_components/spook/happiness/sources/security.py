"""Spook - Your homie. What Home Assistant and the Supervisor say is not safe.

Every one of these is an issue Home Assistant or the Supervisor raises
itself, so Spook takes over how they find it and how it is ignored. None
has a lasts: each is raised for a setting or a state, which a start or a
reload does not produce.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

from homeassistant.core import callback

from ..readings import CheckState, Reading
from .claims import CLAIMS
from .domains import async_read_by_config_entries
from .supervisor import async_read_supervisor_issues

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .issues import Issues

# The keys of the checks. Two of them only sound like a secret.
LEAKED_PASSWORD: Final = "leaked_password"  # noqa: S105
DOCKER_EXPOSED: Final = "docker_exposed"
APPS_UNPROTECTED: Final = "apps_unprotected"
THREAD_DEFAULT_PASSPHRASE: Final = "thread_default_passphrase"  # noqa: S105
OUTDATED_ENCRYPTION: Final = "outdated_encryption"

OTBR: Final = "otbr"


@callback
def _async_read_thread(hass: HomeAssistant, issues: Issues) -> Reading:
    """Return whether a Thread network of the home uses a default secret.

    The border router checks its network when its entry sets up, and again
    when its network is changed from Home Assistant
    (`components/otbr/__init__.py:80-81`, `websocket_api.py:197`, `:258`).
    The issue is not persistent, so a start has it back only once the entry
    loaded again. Without a border router there is no network to check.
    """
    return async_read_by_config_entries(
        hass, OTBR, issues.reading(CLAIMS[THREAD_DEFAULT_PASSPHRASE])
    )


@callback
def _async_read_encryption(hass: HomeAssistant, issues: Issues) -> Reading:
    """Return whether the web server encrypts with a profile that is outdated.

    The web server decides once, as it sets up, and says whether it uses
    SSL right after (`components/http/__init__.py:214`, `:272-274`). Before
    that it said neither. A server without SSL encrypts nothing itself, and
    has the issue taken down (`:148-153`): a proxy in front of it may well
    do the encrypting, and Spook cannot see that one.
    """
    if hass.config.api is None:
        return Reading(CheckState.COULD_NOT_LOOK)

    if not hass.config.api.use_ssl:
        return Reading(CheckState.NOTHING_TO_LOOK_AT)

    return issues.reading(CLAIMS[OUTDATED_ENCRYPTION])


@callback
def async_read_security(hass: HomeAssistant, issues: Issues) -> dict[str, Reading]:
    """Return how safe the home is, by the key of the check.

    Leaked passwords, Docker and AppArmor are the Supervisor's to say, so
    only a home with one has anything to look at there.
    """
    return {
        LEAKED_PASSWORD: async_read_supervisor_issues(
            hass, issues, CLAIMS[LEAKED_PASSWORD]
        ),
        DOCKER_EXPOSED: async_read_supervisor_issues(
            hass, issues, CLAIMS[DOCKER_EXPOSED]
        ),
        APPS_UNPROTECTED: async_read_supervisor_issues(
            hass, issues, CLAIMS[APPS_UNPROTECTED]
        ),
        THREAD_DEFAULT_PASSPHRASE: _async_read_thread(hass, issues),
        OUTDATED_ENCRYPTION: _async_read_encryption(hass, issues),
    }
