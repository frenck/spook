"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.auth.models import TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN
from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools import AbstractSpookTool, error
from ....people_tools import user_row
from ....sessions import describe_token, is_session, is_shown

if TYPE_CHECKING:
    from homeassistant.auth.models import RefreshToken, User
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


def _signed_out(user: User, tokens: list[RefreshToken]) -> ToolResult:
    """Return what was signed out, without the tokens themselves."""
    return ToolResult(
        data={
            "action": "signed_out",
            "user": user_row(user),
            "signed_out": [describe_token(token) for token in tokens],
        }
    )


def _sign_out_session(hass: HomeAssistant, session_id: str) -> ToolResult:
    """Sign out one session, or remove one long-lived access token."""
    token = hass.auth.async_get_refresh_token(session_id)
    if token is None:
        return error(
            f"There is no session or long-lived access token with the ID "
            f"{session_id}. It may be signed out already; "
            "spook__list_sessions lists what is left."
        )
    if not is_shown(token):
        return error(
            "That token belongs to Home Assistant itself, for the Supervisor "
            "or an integration, and stays."
        )

    hass.auth.async_remove_refresh_token(token)
    return _signed_out(token.user, [token])


async def _async_sign_out_user(
    hass: HomeAssistant, user_id: str, llm_context: LLMContext, *, with_tokens: bool
) -> ToolResult:
    """Sign a user out of every browser and app, and their tokens if asked."""
    user = await hass.auth.async_get_user(user_id)
    if user is None or user.system_generated:
        return error(
            f"There is no user with the ID {user_id} who can sign in. "
            "spook__list_users lists them."
        )

    # The conversation itself runs on one of their sessions. A person who
    # wants out of everything can sign out on their profile page.
    if llm_context.context and llm_context.context.user_id == user.id:
        return error(
            "That is the person asking, and signing them out everywhere would "
            "end this conversation too. Sign out other sessions one at a time "
            "by session_id instead."
        )

    tokens = [
        token
        for token in list(user.refresh_tokens.values())
        if is_session(token)
        or (
            with_tokens
            and is_shown(token)
            and token.token_type == TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN
        )
    ]
    for token in tokens:
        hass.auth.async_remove_refresh_token(token)

    return _signed_out(user, tokens)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Sign out one session, or one user everywhere."""

    domain = DOMAIN
    name = "spook__sign_out"
    title = "Sign out"
    description = (
        "Sign out one session, or remove one long-lived access token, by the "
        "session_id spook__list_sessions gives. Or sign one user out of every "
        "browser and app with user_id, which leaves their long-lived access "
        "tokens alone unless include_long_lived_tokens is true; that option "
        "goes with user_id only. Give one of "
        "session_id and user_id. Whoever used it is signed out on the spot. "
        "A removed long-lived access token does not come back, and whatever "
        "used it stops working, so only do this when the person asked for it. "
        "Tokens Home Assistant uses itself are refused, and so is signing out "
        "the person asking everywhere, which would end this conversation."
    )
    # Signing in again brings a session back. A long-lived access token is
    # gone for good. Idempotent as MCP means it: the same call again changes
    # nothing more. By session_id it answers that the ID is not there, since
    # a session signed out already and a mistyped ID look the same.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "session_id",
                description="The session or long-lived access token to sign out.",
            ): str,
            probatio.Optional(
                "user_id",
                description="The user to sign out of every browser and app.",
            ): str,
            probatio.Optional(
                "include_long_lived_tokens",
                description=(
                    "With user_id, also remove their long-lived access tokens "
                    "(default: false)."
                ),
                default=False,
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Sign out the session, or the user everywhere."""
        session_id: str | None = args.get("session_id")
        user_id: str | None = args.get("user_id")

        if session_id is not None and user_id is None:
            # Quietly ignoring it would let the caller believe the
            # long-lived access tokens are gone.
            if args["include_long_lived_tokens"]:
                return error(
                    "include_long_lived_tokens goes with user_id. By "
                    "session_id, give the ID of the long-lived access token "
                    "itself."
                )
            return _sign_out_session(hass, session_id)

        if user_id is not None and session_id is None:
            return await _async_sign_out_user(
                hass,
                user_id,
                llm_context,
                with_tokens=args["include_long_lived_tokens"],
            )

        return error("Give one of session_id and user_id, not both or neither.")
