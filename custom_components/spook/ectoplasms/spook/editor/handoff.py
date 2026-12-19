"""One-use addresses for opening a saved document from Home Assistant."""

from __future__ import annotations

from dataclasses import dataclass, replace
import secrets
from time import monotonic
from typing import TYPE_CHECKING, Final

from homeassistant.util.hass_dict import HassKey

from ....dashboards.editor import DASHBOARDS
from ....writing.config_writing import ConfigConflictError, ConfigStorageError
from ....writing.managed_editor import (
    AUTOMATIONS,
    SCRIPTS,
    InvalidDraftError,
    NotEditableError,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


@dataclass(frozen=True, slots=True)
class _Ticket:
    """Keep only the document address and its intended recipient."""

    user_id: str
    kind: str
    key: str
    document_id: str
    expires: float
    dispatched: bool = False


_TICKETS: HassKey[dict[str, _Ticket]] = HassKey("spook_editor_handoffs")
_LIMIT: Final = 64
_LIFETIME: Final = 60


async def saved_id(hass: HomeAssistant, kind: str, key: str) -> str | None:
    """Match the exact storage key in the requested editor's file index."""
    try:
        if kind == "dashboard":
            if key not in DASHBOARDS.paths(hass):
                return None
            await DASHBOARDS.async_open(hass, key)
            return key
        editor = {"automation": AUTOMATIONS, "script": SCRIPTS}.get(kind)
        if editor is not None:
            files = await editor.async_files(hass)
            for entity_id, (stored_key, _) in files.items():
                if stored_key == key:
                    return entity_id
    except ConfigConflictError, ConfigStorageError, InvalidDraftError, NotEditableError:
        return None
    return None


def issue(
    hass: HomeAssistant, user_id: str, kind: str, key: str, document_id: str
) -> str:
    """Keep a bounded set of short-lived tickets in this home only."""
    tickets = hass.data.setdefault(_TICKETS, {})
    now = monotonic()
    while tickets:
        oldest = next(iter(tickets))
        if len(tickets) < _LIMIT and tickets[oldest].expires > now:
            break
        del tickets[oldest]
    token = secrets.token_hex(24)
    tickets[token] = _Ticket(user_id, kind, key, document_id, now + _LIFETIME)
    return token


def claim_dispatch(hass: HomeAssistant, user_id: str, token: str) -> bool:
    """Allow one web delivery while leaving redemption to the editor."""
    tickets = hass.data.get(_TICKETS, {})
    ticket = tickets.get(token)
    if (
        ticket is None
        or ticket.user_id != user_id
        or ticket.dispatched
        or ticket.expires <= monotonic()
    ):
        return False
    tickets[token] = replace(ticket, dispatched=True)
    return True


async def redeem(
    hass: HomeAssistant, user_id: str, token: str
) -> dict[str, str] | None:
    """Consume before awaiting storage so concurrent redemptions cannot race."""
    tickets = hass.data.get(_TICKETS, {})
    ticket = tickets.get(token)
    if ticket is None or ticket.user_id != user_id:
        return None
    del tickets[token]
    if ticket.expires <= monotonic():
        return None
    current = await saved_id(hass, ticket.kind, ticket.key)
    if current != ticket.document_id or ticket.expires <= monotonic():
        return None
    return {"kind": ticket.kind, "id": current, "key": ticket.key}
