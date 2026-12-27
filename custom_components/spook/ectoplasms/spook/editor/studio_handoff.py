"""Hand a saved document to Studio Code Server.

That is an app in this home, and it connects as the Supervisor, whoever has it
open. So a ticket of a person is no use there. An administrator can trade one
for a ticket of the Supervisor, for a saved document only.

Home Assistant knows which user the Supervisor is. What an editor says about
itself plays no part in it.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

from homeassistant.components.http.const import DATA_SUPERVISOR_USER
from homeassistant.core import callback
from homeassistant.util.hass_dict import HassKey

from .handoff import pass_on
from .web_handoff import dispatch, sessions

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# The name of an app starts with a hash of the repository it comes from. So the
# same app has another name from the beta and the edge repository.
_APPS: Final = ("a0d7b954_vscode", "df843657_vscode", "40817795_vscode")

# The app takes a while to load, and Spook to connect in it. The dialog of Open
# in VS Code names this too.
_LIFETIME: Final = 120

# The tickets for the next window that connects, by the administrator who sent
# them. A ticket is only good for as long as it lives, also in here.
_WAITING: HassKey[dict[str, str]] = HassKey("spook_editor_studio_waiting")


def _supervisor(hass: HomeAssistant) -> str | None:
    """Return the ID of the user the Supervisor connects as, if there is one."""
    user = hass.data.get(DATA_SUPERVISOR_USER)
    return user.id if user else None


@callback
def studio_app(hass: HomeAssistant) -> str | None:
    """Return the slug of the app that runs, by what Home Assistant knows already.

    The Supervisor tells it about every app that starts or stops, so the
    dialog has nothing to wait for.
    """
    # Imported here: it is loaded already on a system with a Supervisor.
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components import hassio  # noqa: PLC0415

    try:
        running = {
            app["slug"]
            for app in hassio.get_apps_list(hass)
            if app["slug"] in _APPS and app["state"] == "started"
        }
    except hassio.HassioNotReadyError, AttributeError, KeyError, TypeError:
        # The other places to open something do not depend on this.
        return None
    return next((slug for slug in _APPS if slug in running), None)


@callback
def studio_windows(hass: HomeAssistant) -> list[str] | None:
    """Return the windows with Spook connected, or None if the app is not there."""
    supervisor = _supervisor(hass)
    if supervisor is None or studio_app(hass) is None:
        return None
    return sessions(hass, supervisor)


@callback
def send_to_studio(
    hass: HomeAssistant, user_id: str, ticket: str, session: str | None
) -> bool:
    """Send a document to this window, or without one to the next that connects."""
    supervisor = _supervisor(hass)
    windows = studio_windows(hass)
    if (
        supervisor is None
        or windows is None
        or (session is not None and session not in windows)
    ):
        return False
    if (token := pass_on(hass, user_id, ticket, supervisor, _LIFETIME)) is None:
        return False
    if session is not None:
        return dispatch(hass, supervisor, session, token)

    # Only the last one of each administrator waits, at the end of the line.
    waiting = hass.data.setdefault(_WAITING, {})
    waiting.pop(user_id, None)
    waiting[user_id] = token
    return True


@callback
def open_what_waits(hass: HomeAssistant, user_id: str, session: str) -> None:
    """Send the document that waits the longest to a window that just connected."""
    if user_id != _supervisor(hass):
        return
    waiting = hass.data.get(_WAITING, {})
    while waiting:
        token = waiting.pop(next(iter(waiting)))
        if dispatch(hass, user_id, session, token):
            return
