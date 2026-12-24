"""One-use sign-in for the editor's integrated browser."""

from __future__ import annotations

import hashlib
import re
import secrets
from time import monotonic
from typing import TYPE_CHECKING

from aiohttp import web

from homeassistant.auth import InvalidAuthError
from homeassistant.auth.models import TOKEN_TYPE_NORMAL, RefreshToken
from homeassistant.components.http import KEY_HASS, HomeAssistantView
from homeassistant.components.http.auth_util import async_user_not_allowed_do_auth
from homeassistant.core import callback
from homeassistant.util.hass_dict import HassKey

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

_CLIENT = "https://spook.boo/vscode/browser/"
_PENDING = HassKey[dict[str, tuple[float, str, str, str]]]("spook_browser_pending")
_REGISTERED = HassKey[bool]("spook_browser_registered")
_LINKED = HassKey[dict[str, RefreshToken]]("spook_browser_linked")
_HEADERS = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}

# Match the frontend's common/auth/token_storage.ts. Leave independently
# signed-in browser accounts alone. Never forward a proof across redirects.
_SCRIPT = """
(async () => {
  const page = new URLSearchParams(location.search).get("page");
  const [proof, id = ""] = location.hash.slice(1).split("&");
  let destination = "/";
  if (page === "repairs" || page === "logs") destination = "/config/" + page;
  if (page === "device" && /^[a-f0-9]{32}$/.test(id)) destination = "/config/devices/device/" + id;
  if ((page === "entity" || page === "helper") && id.length <= 255 && /^[a-z0-9_]+[.][a-z0-9_]+$/.test(id)) {
    destination = (page === "entity" ? "/config/entities" : "/config/helpers") + "?search=" + id;
  }
  history.replaceState(null, "", location.pathname);
  try {
    const saved = JSON.parse(localStorage.getItem("hassTokens"));
    if (saved && !saved.clientId?.startsWith("CLIENT_PREFIX")) return;
    if (!/^[a-f0-9]{64}$/.test(proof)) return;
    const headers = {"X-Spook-Browser": proof};
    if (saved?.refresh_token && crypto.subtle) {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(saved.refresh_token));
      headers["X-Spook-Session"] = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    }
    const response = await fetch(location.pathname, {
      method: "POST", mode: "same-origin", redirect: "error",
      credentials: "omit", headers
    });
    if (!response.ok || response.status === 204) return;
    const data = await response.json();
    data.hassUrl = location.origin;
    data.expires = Date.now() + data.expires_in * 1000;
    localStorage.setItem("hassTokens", JSON.stringify(data));
  } finally {
    location.replace(destination);
  }
})();
""".replace("CLIENT_PREFIX", _CLIENT)


def _browser_token(token: RefreshToken) -> bool:
    return (
        token.token_type == TOKEN_TYPE_NORMAL
        and token.client_name == "Spook (VS Code browser)"
        and (token.client_id or "").startswith(_CLIENT)
    )


def is_editor_sign_in(token: RefreshToken | None) -> bool:
    """Tell whether an administrator signed in with VS Code on a desktop."""
    return bool(
        token
        and token.user.is_admin
        and token.user.is_active
        and token.token_type == TOKEN_TYPE_NORMAL
        and token.credential
        and re.fullmatch(r"http://127\.0\.0\.1:[0-9]+/", token.client_id or "")
    )


@callback
def prepare_browser(
    hass: HomeAssistant, connection: ActiveConnection, digest: str, origin: str
) -> bool:
    """Only keep the digest, scoped to the signed-in desktop and its address."""
    pending = hass.data.get(_PENDING)
    parent = connection.refresh_token_id
    if pending is None or not parent or not connection.remote:
        return False
    token = hass.auth.async_get_refresh_token(parent)
    if not token or token.user is not connection.user or not is_editor_sign_in(token):
        return False
    now = monotonic()
    for key, (until, *_) in list(pending.items()):
        if until <= now:
            del pending[key]
    pending[parent] = (now + 30, digest, origin, connection.remote)
    return True


@callback
def _link(hass: HomeAssistant, parent: str, child: RefreshToken) -> None:
    """Revoke browser access with the editor, never the other way around."""
    linked = hass.data.setdefault(_LINKED, {})
    linked[child.id] = child

    @callback
    def revoke() -> None:
        hass.auth.async_remove_refresh_token(child)

    unsubscribe = hass.auth.async_register_revoke_token_callback(parent, revoke)

    @callback
    def unlink() -> None:
        linked.pop(child.id, None)
        # Parent revocation is iterating its own callbacks.
        if hass.auth.async_get_refresh_token(parent) is not None:
            unsubscribe()

    hass.auth.async_register_revoke_token_callback(child.id, unlink)


class BrowserSessionView(HomeAssistantView):
    """Serve a static landing page and consume a single proof on its own origin."""

    url = "/api/spook/editor/browser"
    name = "api:spook:editor:browser"
    requires_auth = False

    async def get(self, request: web.Request) -> web.Response:
        """Strip the fragment before making any further requests."""
        if request.headers.get("Sec-Fetch-Site", "none") != "none":
            raise web.HTTPForbidden
        nonce = secrets.token_hex(16)
        return web.Response(
            text=f'<!doctype html><meta name="color-scheme" content="light dark"><script nonce="{nonce}">{_SCRIPT}</script>',
            content_type="text/html",
            headers={
                **_HEADERS,
                "Content-Security-Policy": f"default-src 'none'; script-src 'nonce-{nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
            },
        )

    async def post(self, request: web.Request) -> web.Response:
        """Consume before awaiting. Never share the editor refresh token."""
        hass = request.app[KEY_HASS]
        proof = request.headers.get("X-Spook-Browser", "")
        origin = request.headers.get("Origin")
        pending = hass.data.get(_PENDING, {})
        if (
            not re.fullmatch("[a-f0-9]{64}", proof)
            or not origin
            or request.headers.get("Sec-Fetch-Site", "same-origin") != "same-origin"
        ):
            raise web.HTTPForbidden
        digest = hashlib.sha256(proof.encode()).hexdigest()
        parent = next(
            (
                key
                for key, (until, expected, site, remote) in pending.items()
                if remote == request.remote
                and until > monotonic()
                and site == origin
                and secrets.compare_digest(expected, digest)
            ),
            None,
        )
        if not parent:
            raise web.HTTPForbidden
        del pending[parent]
        token = hass.auth.async_get_refresh_token(parent)
        if (
            not token
            or not is_editor_sign_in(token)
            or async_user_not_allowed_do_auth(hass, token.user, request)
        ):
            raise web.HTTPForbidden
        client = _CLIENT + parent
        # Reuse a matching browser session so other open tabs stay signed in.
        existing = request.headers.get("X-Spook-Session", "")
        if re.fullmatch("[a-f0-9]{64}", existing) and any(
            previous.client_id == client
            and _browser_token(previous)
            and secrets.compare_digest(
                hashlib.sha256(previous.token.encode()).hexdigest(), existing
            )
            for previous in token.user.refresh_tokens.values()
        ):
            return web.Response(status=204, headers=_HEADERS)
        child = await hass.auth.async_create_refresh_token(
            token.user,
            client,
            client_name="Spook (VS Code browser)",
            credential=token.credential,
        )
        if (
            hass.data.get(_PENDING) is not pending
            or hass.auth.async_get_refresh_token(parent) is not token
            or not is_editor_sign_in(token)
        ):
            hass.auth.async_remove_refresh_token(child)
            raise web.HTTPForbidden
        try:
            access = hass.auth.async_create_access_token(child, request.remote)
        except InvalidAuthError as err:
            hass.auth.async_remove_refresh_token(child)
            raise web.HTTPForbidden from err
        _link(hass, parent, child)
        for previous in list(token.user.refresh_tokens.values()):
            if (
                previous.client_id == client
                and previous is not child
                and _browser_token(previous)
            ):
                hass.auth.async_remove_refresh_token(previous)
        return self.json(
            {
                "access_token": access,
                "refresh_token": child.token,
                "clientId": client,
                "expires_in": int(child.access_token_expiration.total_seconds()),
                "token_type": "Bearer",
            },
            headers=_HEADERS,
        )


async def async_setup_browser_sessions(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Restore revocation links after a restart and close sessions on unload."""
    if hass.http is not None and not hass.data.get(_REGISTERED):
        hass.http.register_view(BrowserSessionView())
        hass.data[_REGISTERED] = True
    users = await hass.auth.async_get_users()
    hass.data[_PENDING] = {}
    for user in users:
        for child in list(user.refresh_tokens.values()):
            if _browser_token(child) and (client := child.client_id):
                parent = client.removeprefix(_CLIENT)
                if is_editor_sign_in(user.refresh_tokens.get(parent)):
                    _link(hass, parent, child)
                else:
                    hass.auth.async_remove_refresh_token(child)

    @callback
    def unload() -> None:
        hass.data.pop(_PENDING, None)
        # Administrators can be added after setup, so go by the sessions
        # themselves instead of the users known back then.
        for child in list(hass.data.get(_LINKED, {}).values()):
            hass.auth.async_remove_refresh_token(child)

    return unload
