"""Pair one editor and one browser tab owned by the same administrator."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.auth import EVENT_USER_UPDATED
from homeassistant.components import websocket_api
from homeassistant.core import callback
from homeassistant.util.hass_dict import HassKey

from ....base.websocket import ERR_NOT_LOADED, async_end_with_spook
from ....const import DOMAIN
from ....frontend.draft_panel import async_show_draft_panel
from .session import editor_request

if TYPE_CHECKING:
    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant

SESSION = vol.All(str, vol.Match(r"^[a-f0-9]{32}\Z"))
PAIR = {
    vol.Required("session"): SESSION,
    vol.Required("side"): vol.In(("editor", "browser")),
}


@dataclass(slots=True)
class _Endpoint:
    """A connection and its subscription for this document."""

    connection: websocket_api.ActiveConnection
    subscription: int
    preview: bool
    path: list[str | int] | None = None

    def send(self, **event: Any) -> None:
        """Send to this subscription only while the user is still an administrator."""
        if self.connection.user.is_admin:
            self.connection.send_message(
                websocket_api.event_message(self.subscription, event)
            )


_ENDPOINTS: HassKey[dict[tuple[str, str, str], _Endpoint]] = HassKey(
    "spook_editor_inspection"
)
_SUBSCRIPTIONS: HassKey[dict[str, set[CALLBACK_TYPE]]] = HassKey(
    "spook_editor_inspection_subscriptions"
)


@callback
def _async_allowed(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> bool:
    """Require negotiation only from the editor, not Spook's own browser bundle."""
    if msg["side"] == "browser":
        return True
    with editor_request(hass, connection, msg["id"]) as check:
        check()
        return True
    return False


def _notify_peer(hass: HomeAssistant, key: tuple[str, str, str]) -> None:
    """Tell the side that stays that the other one left."""
    endpoints = hass.data[_ENDPOINTS]
    user, session, side = key
    if side == "browser":
        if (editor := endpoints.get((user, session, "editor"))) and editor.preview:
            editor.send(ready=False)
    elif browser := endpoints.get((user, session, "browser")):
        browser.connection.subscriptions.pop(browser.subscription)()
        browser.connection.send_message(
            websocket_api.event_message(browser.subscription, {"closed": True})
        )


def _is_waiting(editor: _Endpoint | None, browser: _Endpoint) -> bool:
    """Say whether an editor of an administrator waits for this browser."""
    return (
        editor is not None
        and editor.preview == browser.preview
        and editor.connection is not browser.connection
        and editor.connection.user.is_admin
    )


def _nothing() -> None:
    """Take nothing away, for a side without a page of its own."""


@callback
def _async_claim(
    endpoints: dict[tuple[str, str, str], _Endpoint],
    key: tuple[str, str, str],
    endpoint: _Endpoint,
) -> bool:
    """Say whether this side is free, or becomes free for this endpoint.

    A dropped connection can linger here for a minute. Whoever comes back for
    the same preview takes its place.
    """
    earlier = endpoints.get(key)
    if earlier is None:
        # Somebody else can show a draft at the same address.
        return not endpoint.preview or not any(
            session == key[1] and user != key[0] for user, session, _ in endpoints
        )
    if not (earlier.preview and endpoint.preview):
        return False
    earlier.connection.subscriptions.pop(earlier.subscription)()
    earlier.send(replaced=True)
    return True


@callback
def _async_open_page(
    hass: HomeAssistant, key: tuple[str, str, str], *, preview: bool
) -> CALLBACK_TYPE:
    """Add the page of a preview, for as long as its user is an administrator."""
    user, session, side = key
    if side != "editor" or not preview:
        return _nothing
    remove_panel = async_show_draft_panel(hass, session)

    @callback
    def check(event: Event) -> None:
        endpoints = hass.data[_ENDPOINTS]
        editor = endpoints[user, session, "editor"]
        if event.data["user_id"] != user or editor.connection.user.is_admin:
            return
        browser = endpoints.get((user, session, "browser"))
        for endpoint in filter(None, (browser, editor)):
            endpoint.connection.send_message(
                websocket_api.event_message(endpoint.subscription, {"ended": True})
            )
            endpoint.connection.subscriptions.pop(endpoint.subscription)()

    remove_check = hass.bus.async_listen(EVENT_USER_UPDATED, check)

    @callback
    def remove() -> None:
        remove_check()
        remove_panel()

    return remove


@callback
def async_inspect(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Bind this subscription until disconnect, unsubscribe or Spook unload."""
    if not _async_allowed(hass, connection, msg):
        return
    if not (entries := hass.config_entries.async_loaded_entries(DOMAIN)):
        connection.send_error(
            msg["id"], ERR_NOT_LOADED, "Spook is not loaded right now."
        )
        return
    endpoints = hass.data.setdefault(_ENDPOINTS, {})
    side = msg["side"]
    key = connection.user.id, msg["session"], side
    endpoint = _Endpoint(connection, msg["id"], msg.get("preview", False))
    editor = endpoints.get((*key[:2], "editor")) if side == "browser" else None
    if side == "browser" and not _is_waiting(editor, endpoint):
        connection.send_error(
            msg["id"], "not_subscribed", "No editor is waiting for this browser."
        )
        return
    if not _async_claim(endpoints, key, endpoint):
        connection.send_error(
            msg["id"], "already_subscribed", "This side is already connected."
        )
        return
    close_page = _async_open_page(hass, key, preview=endpoint.preview)
    endpoints[key] = endpoint

    @callback
    def remove() -> None:
        remove_unload()
        del endpoints[key]
        close_page()

    @callback
    def stop() -> None:
        remove()
        _notify_peer(hass, key)

    @callback
    def unload() -> None:
        remove()
        connection.subscriptions.pop(endpoint.subscription, None)
        connection.send_message(
            websocket_api.event_message(endpoint.subscription, {"not_loaded": True})
        )

    remove_unload = async_end_with_spook(hass, _SUBSCRIPTIONS, entries[0], unload)
    connection.subscriptions[endpoint.subscription] = stop
    connection.send_result(endpoint.subscription)
    if editor and endpoint.preview:
        editor.send(ready=True)
    # Loading a dashboard and signing in may take longer than the first selection.
    if editor and editor.path is not None:
        endpoint.send(path=editor.path)


@callback
def async_point(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Only the connection holding this subscription may move the selection."""
    if not _async_allowed(hass, connection, msg):
        return
    endpoints = hass.data.get(_ENDPOINTS, {})
    user, session, side = connection.user.id, msg["session"], msg["side"]
    sender = endpoints.get((user, session, side))
    if sender is None or sender.connection is not connection:
        connection.send_error(
            msg["id"], "not_subscribed", "Subscribe before selecting a path."
        )
        return
    other = "browser" if side == "editor" else "editor"
    peer = endpoints.get((user, session, other))
    reveal = msg.get("reveal", False)
    if reveal and (
        side != "editor"
        or sender.preview
        or not peer
        or not peer.connection.user.is_admin
    ):
        connection.send_error(
            msg["id"],
            "not_subscribed",
            "Pair an inspection browser before revealing a path.",
        )
        return
    if side == "editor":
        # A later browser can follow the selection, but must never scroll on replay.
        sender.path = msg["path"]
    if peer:
        if reveal:
            peer.send(path=msg["path"], reveal=True)
        else:
            peer.send(path=msg["path"])
    connection.send_result(msg["id"])


@callback
def async_preview_send(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Hand a message to the other side once. Nothing of a draft stays here."""
    if not _async_allowed(hass, connection, msg):
        return
    endpoints = hass.data.get(_ENDPOINTS, {})
    user, session, side = connection.user.id, msg["session"], msg["side"]
    sender = endpoints.get((user, session, side))
    peer = endpoints.get((user, session, "browser" if side == "editor" else "editor"))
    if (
        not sender
        or sender.connection is not connection
        or not sender.preview
        or not peer
        or not peer.connection.user.is_admin
    ):
        connection.send_error(
            msg["id"], "not_subscribed", "The other side of this preview is not here."
        )
        return
    peer.send(message=msg["message"])
    connection.send_result(msg["id"])
