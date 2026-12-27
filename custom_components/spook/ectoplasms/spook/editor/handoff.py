"""One-use tickets for opening something from Home Assistant in an editor."""

from __future__ import annotations

from dataclasses import dataclass, replace
from functools import partial
import secrets
from time import monotonic
from typing import TYPE_CHECKING, Any, Final

from homeassistant.core import HassJob, callback
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.event import async_call_later
from homeassistant.util.hass_dict import HassKey

from ....const import DOMAIN
from ....dashboards.editor import DASHBOARDS
from ....issues.exclusions import async_get_issue_owners
from ....references.finding_places import find_place
from ....writing.config_writing import ConfigConflictError, ConfigStorageError
from ....writing.managed_editor import (
    EDITORS,
    InvalidDraftError,
    NotEditableError,
)

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.core import HomeAssistant

    from ....references.finding_places import Place


@dataclass(frozen=True, slots=True)
class SavedDocument:
    """A document as Home Assistant has it saved, and what it calls it."""

    kind: str
    key: str
    document_id: str
    config: dict[str, Any]


@dataclass(frozen=True, slots=True)
class _Address:
    """Where a saved document is, and where in it to land. Never its content."""

    kind: str
    key: str
    document_id: str
    place: Place | None


@dataclass(frozen=True, slots=True)
class _Ticket:
    """Keep only what to open and its intended recipient.

    A template from the template tool is saved nowhere, so there is no address
    to keep: its ticket holds the text itself.
    """

    user_id: str
    expires: float
    opens: _Address | str
    dispatched: bool = False


_TICKETS: HassKey[dict[str, _Ticket]] = HassKey("spook_editor_handoffs")
_LIMIT: Final = 64
_LIFETIME: Final = 60


async def saved_document(
    hass: HomeAssistant, kind: str, key: str
) -> SavedDocument | None:
    """Match the exact storage key in the requested editor's file index."""
    try:
        if kind == "dashboard":
            if key not in DASHBOARDS.paths(hass):
                return None
            dashboard = await DASHBOARDS.async_open(hass, key)
            return SavedDocument(kind, key, key, dashboard.config)
        if (editor := EDITORS.get(kind)) is not None:
            files = await editor.async_files(hass)
            for entity_id, (stored_key, config) in files.items():
                if stored_key == key:
                    return SavedDocument(kind, key, entity_id, config)
    except ConfigConflictError, ConfigStorageError, InvalidDraftError, NotEditableError:
        return None
    return None


async def saved_id(hass: HomeAssistant, kind: str, key: str) -> str | None:
    """Return what Home Assistant calls the document saved under this key."""
    document = await saved_document(hass, kind, key)
    return document.document_id if document else None


async def saved_documents(
    hass: HomeAssistant, ids: list[str]
) -> dict[str, dict[str, str]]:
    """Return which of these entities and dashboards an editor can open, and how.

    What is made in YAML, is in a package, or is not there is left out.
    """
    documents: dict[str, dict[str, str]] = {}

    for kind, editor in EDITORS.items():
        entity_ids = [item for item in ids if item.startswith(f"{kind}.")]
        if not entity_ids:
            continue

        try:
            files = await editor.async_files(hass)
        except ConfigStorageError, InvalidDraftError, NotEditableError:
            continue

        for entity_id in entity_ids:
            if entity_id in files:
                documents[entity_id] = {"kind": kind, "key": files[entity_id][0]}

    for path in set(ids).intersection(DASHBOARDS.paths(hass)):
        if await saved_document(hass, "dashboard", path):
            documents[path] = {"kind": "dashboard", "key": path}

    return documents


@callback
def finding_place(
    hass: HomeAssistant, document: SavedDocument, issue_id: str
) -> Place | None:
    """Return where in its document an issue of Spook is about, if that is known.

    Only for an issue that is up, and about this document.
    """
    is_dashboard = document.kind == "dashboard"
    issue_entry = ir.async_get(hass).async_get_issue(DOMAIN, issue_id)
    owner = async_get_issue_owners(hass).get(issue_id)
    if (
        issue_entry is None
        or not issue_entry.active
        or owner is None
        or owner.kind != ("dashboard" if is_dashboard else "entity")
        or owner.thing_id != document.document_id
    ):
        return None

    return find_place(
        document.config,
        owner.findings,
        owner.findings_kind,
        has_steps=not is_dashboard,
    )


def issue(
    hass: HomeAssistant,
    user_id: str,
    document: SavedDocument,
    place: Place | None = None,
) -> str:
    """Hand out a ticket for a saved document."""
    address = _Address(document.kind, document.key, document.document_id, place)
    return _keep(hass, user_id, address)


def issue_template(hass: HomeAssistant, user_id: str, template: str) -> str:
    """Hand out a ticket for a template that is saved nowhere."""
    return _keep(hass, user_id, template)


def _keep(
    hass: HomeAssistant,
    user_id: str,
    opens: _Address | str,
    lifetime: int = _LIFETIME,
) -> str:
    """Keep a bounded set of short-lived tickets in this home only."""
    if (tickets := hass.data.get(_TICKETS)) is None:
        tickets = hass.data[_TICKETS] = {}
        for entry in hass.config_entries.async_loaded_entries(DOMAIN):
            entry.async_on_unload(partial(async_forget_tickets, hass))

    if len(tickets) >= _LIMIT:
        del tickets[next(iter(tickets))]
    token = secrets.token_hex(24)
    tickets[token] = _Ticket(user_id, monotonic() + lifetime, opens)

    # Nobody may ever ask for this one, or for another after it. Its text
    # should not stay in memory for that.
    @callback
    def expire(_: datetime) -> None:
        """Take out a ticket nobody used."""
        tickets.pop(token, None)

    async_call_later(hass, lifetime, HassJob(expire, cancel_on_shutdown=True))
    return token


@callback
def async_forget_tickets(hass: HomeAssistant) -> None:
    """Take out every ticket, once Spook is gone and none can be used."""
    hass.data.pop(_TICKETS, {}).clear()


def _undelivered(hass: HomeAssistant, user_id: str, token: str) -> _Ticket | None:
    """Return a ticket of this user that works, and did not go to an editor yet."""
    ticket = hass.data.get(_TICKETS, {}).get(token)
    if (
        ticket is None
        or ticket.user_id != user_id
        or ticket.dispatched
        or ticket.expires <= monotonic()
    ):
        return None
    return ticket


def claim_dispatch(hass: HomeAssistant, user_id: str, token: str) -> bool:
    """Allow one web delivery while leaving redemption to the editor."""
    if (ticket := _undelivered(hass, user_id, token)) is None:
        return False
    hass.data[_TICKETS][token] = replace(ticket, dispatched=True)
    return True


def pass_on(
    hass: HomeAssistant, user_id: str, token: str, recipient: str, lifetime: int
) -> str | None:
    """Trade a ticket for one that only another user can redeem.

    Only for a saved document. The text of a template belongs to the person
    who typed it, and never changes hands.
    """
    ticket = _undelivered(hass, user_id, token)
    if ticket is None or isinstance(ticket.opens, str):
        return None
    del hass.data[_TICKETS][token]
    return _keep(hass, recipient, ticket.opens, lifetime)


async def redeem(
    hass: HomeAssistant, user_id: str, token: str
) -> dict[str, Any] | None:
    """Consume before awaiting storage so concurrent redemptions cannot race."""
    tickets = hass.data.get(_TICKETS, {})
    ticket = tickets.get(token)
    if ticket is None or ticket.user_id != user_id:
        return None
    del tickets[token]
    if ticket.expires <= monotonic():
        return None
    if isinstance(ticket.opens, str):
        return {"kind": "template", "template": ticket.opens}

    address = ticket.opens
    current = await saved_id(hass, address.kind, address.key)
    if current != address.document_id or ticket.expires <= monotonic():
        return None

    document: dict[str, Any] = {
        "kind": address.kind,
        "id": current,
        "key": address.key,
    }
    if address.place is not None:
        document["place"] = {
            "path": list(address.place.path),
            "text": address.place.text,
        }
    return document
