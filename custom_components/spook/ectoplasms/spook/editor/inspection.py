"""Pair one editor and one browser tab owned by the same administrator."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.core import callback
from homeassistant.helpers.json import json_bytes
from homeassistant.util.hass_dict import HassKey

from ....base.websocket import ERR_NOT_LOADED, async_end_with_spook
from ....const import DOMAIN
from .session import editor_request

if TYPE_CHECKING:
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

SESSION = vol.All(str, vol.Match(r"^[a-f0-9]{32}\Z"))
MAX_CARD_BYTES = 64 * 1024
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
    """Close the paired tab's picker or pause its editor's preview stream."""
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
    user, session, side = connection.user.id, msg["session"], msg["side"]
    endpoint = _Endpoint(connection, msg["id"], msg.get("preview", False))
    key = user, session, side
    if key in endpoints:
        connection.send_error(
            msg["id"], "already_subscribed", "This side is already connected."
        )
        return
    editor = endpoints.get((user, session, "editor"))
    if side == "browser" and (
        editor is None
        or editor.preview != endpoint.preview
        or editor.connection is connection
        or not editor.connection.user.is_admin
    ):
        connection.send_error(
            msg["id"], "not_subscribed", "No editor is waiting for this browser."
        )
        return
    endpoints[key] = endpoint

    @callback
    def remove() -> None:
        remove_unload()
        del endpoints[key]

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
def async_preview_card(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Forward a draft card once. Never retain it for the next browser."""
    with editor_request(hass, connection, msg["id"]) as check:
        check()
        endpoints = hass.data.get(_ENDPOINTS, {})
        user, session = connection.user.id, msg["session"]
        editor = endpoints.get((user, session, "editor"))
        browser = endpoints.get((user, session, "browser"))
        if (
            not editor
            or editor.connection is not connection
            or not editor.preview
            or not browser
            or not browser.connection.user.is_admin
        ):
            connection.send_error(
                msg["id"], "not_subscribed", "Pair a card preview browser first."
            )
            return
        try:
            size = len(json_bytes(msg["card"]))
        except TypeError, ValueError:
            connection.send_error(msg["id"], "invalid_config", "Invalid card data.")
            return
        if size > MAX_CARD_BYTES:
            connection.send_error(msg["id"], "too_large", "Card exceeds 64 KiB.")
            return
        browser.send(card=msg["card"])
        connection.send_result(msg["id"])
