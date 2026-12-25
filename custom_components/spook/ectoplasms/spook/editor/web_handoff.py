"""Route one browser handoff to one negotiated web editor in this home."""

from __future__ import annotations

from dataclasses import dataclass
import secrets
from typing import TYPE_CHECKING, Any, Final

from homeassistant.core import callback
from homeassistant.util.hass_dict import HassKey

from ....base.websocket import ERR_NOT_LOADED, async_end_with_spook
from ....const import DOMAIN
from .handoff import claim_dispatch
from .session import current_session

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant


@dataclass(slots=True)
class _Listener:
    """A subscription belongs to the negotiation that started it."""

    connection: ActiveConnection
    msg_id: int
    negotiation: object
    user_id: str


_LISTENERS: HassKey[dict[str, _Listener]] = HassKey("spook_editor_web_listeners")
_STOPS: HassKey[dict[str, set[CALLBACK_TYPE]]] = HassKey("spook_editor_web_stops")
_LIMIT: Final = 64


def _active(hass: HomeAssistant) -> dict[str, _Listener]:
    """Discard subscriptions whose editor lost access or negotiated again."""
    listeners = hass.data.setdefault(_LISTENERS, {})
    for listener in list(listeners.values()):
        connection = listener.connection
        if (
            not connection.user.is_admin
            or connection.user.id != listener.user_id
            or current_session(hass, connection) is not listener.negotiation
        ):
            connection.subscriptions.pop(listener.msg_id)()
    return listeners


def _sessions(hass: HomeAssistant, user_id: str) -> list[str]:
    """List only the requesting administrator's active web editors."""
    return sorted(
        session
        for session, listener in _active(hass).items()
        if listener.user_id == user_id
    )


def ticket_answer(hass: HomeAssistant, user_id: str, ticket: str) -> dict[str, Any]:
    """Return a ticket, with the web editors it can go to when there are any."""
    answer: dict[str, Any] = {"ticket": ticket}
    if recipients := _sessions(hass, user_id):
        answer["sessions"] = recipients
    return answer


@callback
def async_listen(
    hass: HomeAssistant, connection: ActiveConnection, msg_id: int
) -> None:
    """Register one web editor until unsubscribe, disconnect or unload."""
    if not (entries := hass.config_entries.async_loaded_entries(DOMAIN)):
        connection.send_error(msg_id, ERR_NOT_LOADED, "Spook is not loaded right now.")
        return
    listeners = _active(hass)
    if len(listeners) >= _LIMIT:
        connection.send_error(msg_id, "limit_exceeded", "Too many web editors.")
        return
    session = secrets.token_hex(6)
    while session in listeners:
        session = secrets.token_hex(6)

    @callback
    def stop() -> None:
        """Release both references to the web editor."""
        listeners.pop(session, None)
        cancel_unload()

    @callback
    def unload() -> None:
        """Tell the editor to subscribe again after Spook reloads."""
        connection.subscriptions.pop(msg_id, None)
        stop()
        connection.send_event(msg_id, {"not_loaded": True})

    cancel_unload = async_end_with_spook(hass, _STOPS, entries[0], unload)
    listeners[session] = _Listener(
        connection, msg_id, current_session(hass, connection), connection.user.id
    )
    connection.subscriptions[msg_id] = stop
    connection.send_result(msg_id)
    connection.send_event(msg_id, {"session": session})


def dispatch(hass: HomeAssistant, user_id: str, session: str, ticket: str) -> bool:
    """Check both ends and claim the delivery before sending, without yielding."""
    listener = _active(hass).get(session)
    if (
        listener is None
        or listener.user_id != user_id
        or not claim_dispatch(hass, user_id, ticket)
    ):
        return False
    listener.connection.send_event(listener.msg_id, {"ticket": ticket})
    return True
