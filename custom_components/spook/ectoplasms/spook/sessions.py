"""Spook - Your homie. Who is signed in, from where, for an administrator.

Home Assistant shows each user their own sessions and long-lived access
tokens, on their profile. This describes those of every user, for the
commands that list them and remove one, so both answer the same way.

What a token is made of stays here. The token itself and its key sign
somebody in: they never go into an answer. Only what the profile page shows
does, and the ID to remove it by.

Users Home Assistant made for itself, like the Supervisor's or Home
Assistant Cloud's, are left out, and so are system tokens. Those are how the
Supervisor and integrations talk to Home Assistant: removing one cuts them
off.

When a long-lived access token was last used, Home Assistant records since
2026.12. Before that, and for a token not used since, there is no last use:
that says nothing about whether it is still in use.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.auth.models import (
    TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN,
    TOKEN_TYPE_NORMAL,
)
from homeassistant.util import dt as dt_util

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.auth.models import RefreshToken, User
    from homeassistant.core import HomeAssistant

# The kinds of token shown: a session of somebody who signed in, in a
# browser or an app, and a long-lived access token. Not the system ones.
SHOWN_TOKEN_TYPES: Final = frozenset(
    {TOKEN_TYPE_NORMAL, TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN}
)

# The error code of a remove of the session that asks for it. Home
# Assistant closes the connection the moment its token is gone, before the
# answer is out. Signing out is the way to end that one.
ERR_CURRENT_SESSION: Final = "current_session"


def is_shown(token: RefreshToken) -> bool:
    """Return whether a token is one this shows, and so one it removes."""
    return not token.user.system_generated and token.token_type in SHOWN_TOKEN_TYPES


def _last_use(token: RefreshToken) -> tuple[datetime | None, str | None]:
    """Return when and from where a token was really last used, if on record.

    Making a long-lived access token counts as a use in Home Assistant, from
    no address: it hands out the token right away. A use since 2026.12 comes
    with the address it came from. So a long-lived access token without an
    address has no use on record, whatever its time says.
    """
    if (
        token.token_type == TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN
        and not token.last_used_ip
    ):
        return None, None
    return token.last_used_at, token.last_used_ip


def _describe_token(
    token: RefreshToken, current_token_id: str | None
) -> dict[str, Any]:
    """Describe one session or long-lived access token, without the token."""
    last_used_at, last_used_ip = _last_use(token)
    return {
        "id": token.id,
        "type": token.token_type,
        "client_id": token.client_id,
        "client_name": token.client_name,
        "created_at": token.created_at.isoformat(),
        "last_used_at": last_used_at.isoformat() if last_used_at else None,
        "last_used_ip": last_used_ip,
        # A long-lived access token never expires. A session does, after a
        # while unused, unless somebody switched that off on their profile.
        "expire_at": (
            dt_util.utc_from_timestamp(token.expire_at).isoformat()
            if token.expire_at
            else None
        ),
        "is_current": token.id == current_token_id,
    }


def _last_seen(token: RefreshToken) -> float:
    """Return when a token was last used, or made, for the order of the list."""
    last_used_at, _ = _last_use(token)
    return (last_used_at or token.created_at).timestamp()


def _describe_user(user: User, current_token_id: str | None) -> dict[str, Any]:
    """Describe one user, with their sessions and tokens, most recent first."""
    tokens = sorted(
        (token for token in user.refresh_tokens.values() if is_shown(token)),
        key=_last_seen,
        reverse=True,
    )
    return {
        "id": user.id,
        "name": user.name,
        "is_owner": user.is_owner,
        "is_admin": user.is_admin,
        "is_active": user.is_active,
        "local_only": user.local_only,
        "tokens": [_describe_token(token, current_token_id) for token in tokens],
    }


async def async_describe_sessions(
    hass: HomeAssistant, current_token_id: str | None
) -> dict[str, Any]:
    """Describe every user who can sign in, and where they are signed in.

    Users by name. A user signed in nowhere is listed too, with no tokens:
    that is an answer as well. `current_token_id` is the token of whoever
    asks, so the frontend can mark their own session.
    """
    users = [
        user for user in await hass.auth.async_get_users() if not user.system_generated
    ]
    users.sort(key=lambda user: ((user.name or "").casefold(), user.id))

    return {"users": [_describe_user(user, current_token_id) for user in users]}
