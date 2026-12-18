"""One editor negotiation belongs to one connection and one load of Spook."""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

from homeassistant.exceptions import Unauthorized

from ...base.websocket import DATA_WEBSOCKET_COMMANDS
from ...writing.automation_editor import (
    AutomationNotEditableError,
    InvalidAutomationError,
)
from ...writing.config_writing import (
    ConfigConflictError,
    ConfigStorageError,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

OPEN: Final = "spook/editor/open_automation"
SAVE: Final = "spook/editor/save_automation"
_SESSION: Final = object()


@dataclass(slots=True)
class _Session:
    """Home Assistant removes connection subscriptions on disconnect or revocation."""

    commands: object
    protocol: int

    def __call__(self) -> None:
        """Nothing else needs releasing when the connection drops this session."""


def negotiate(
    hass: HomeAssistant, connection: ActiveConnection, protocol: int | None
) -> list[str]:
    """Replace any previous negotiation, even if the new one failed."""
    connection.subscriptions.pop(_SESSION, None)
    if protocol is None:
        return []
    commands = hass.data[DATA_WEBSOCKET_COMMANDS]
    connection.subscriptions[_SESSION] = _Session(commands, protocol)
    return [
        capability
        for command, capability in (
            (OPEN, "automation.open"),
            (SAVE, "automation.save"),
        )
        if command in commands
    ]


class _NegotiationRequiredError(Exception):
    """The editor and this load of Spook have no agreement."""


@contextmanager
def editor_request(
    hass: HomeAssistant, connection: ActiveConnection, msg_id: int
) -> Iterator[Callable[[], None]]:
    """Check access now and again at the point of use after waiting."""
    session = connection.subscriptions.get(_SESSION)

    def check() -> None:
        if not connection.user.is_admin:
            raise Unauthorized
        if (
            not isinstance(session, _Session)
            or connection.subscriptions.get(_SESSION) is not session
            or session.commands is not hass.data.get(DATA_WEBSOCKET_COMMANDS)
        ):
            raise _NegotiationRequiredError

    try:
        yield check
    except _NegotiationRequiredError:
        connection.send_error(
            msg_id, "negotiation_required", "Check editor compatibility again."
        )
    except ConfigConflictError:
        connection.send_error(
            msg_id, "conflict", "This automation has changed since it was opened."
        )
    except InvalidAutomationError as err:
        connection.send_error(msg_id, "invalid_config", str(err))
    except AutomationNotEditableError as err:
        connection.send_error(msg_id, "not_editable", str(err))
    except ConfigStorageError as err:
        connection.send_error(msg_id, "storage_error", str(err))
