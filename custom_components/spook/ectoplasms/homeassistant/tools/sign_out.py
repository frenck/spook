"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.auth.models import TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN
from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....dashboards.tools import fingerprint
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....llm_tools.people import user_row
from ....system.sessions import describe_token, is_session, is_shown

if TYPE_CHECKING:
    from homeassistant.auth.models import RefreshToken, User
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

_NOT_WHAT_WAS_SHOWN: Final = (
    "What this would sign out is not what the list with this confirm token "
    "showed: somebody signed in or out since, or the token is of another "
    "list. Nothing was signed out. List again without confirm, show the "
    "person that list, and confirm with its token."
)


def _token(user: User, tokens: list[RefreshToken]) -> str:
    """Return the confirm token: who, and what of theirs goes, in short.

    Not when each was last used: a browser that is open uses its session
    all the time, and would hand out a new token for every look.
    """
    return fingerprint(
        [
            user.id,
            sorted(
                [token.id, token.token_type, token.client_id, token.client_name]
                for token in tokens
            ),
        ]
    )


def _session(
    hass: HomeAssistant, session_id: str
) -> tuple[User, list[RefreshToken]] | ToolResult:
    """Return one session or long-lived access token, or why it stays."""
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
    return token.user, [token]


async def _async_everywhere(
    hass: HomeAssistant, user_id: str, llm_context: LLMContext, *, with_tokens: bool
) -> tuple[User, list[RefreshToken]] | ToolResult:
    """Return a user and every browser and app they are signed in on, or why not.

    Their long-lived access tokens too, if asked.
    """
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

    return user, [
        token
        for token in list(user.refresh_tokens.values())
        if is_session(token)
        or (
            with_tokens
            and is_shown(token)
            and token.token_type == TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN
        )
    ]


async def _async_what_goes(
    hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
) -> tuple[User, list[RefreshToken]] | ToolResult:
    """Return the user and what of theirs would be signed out, or why not."""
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
        return _session(hass, session_id)

    if user_id is not None and session_id is None:
        return await _async_everywhere(
            hass, user_id, llm_context, with_tokens=args["include_long_lived_tokens"]
        )

    return error("Give one of session_id and user_id, not both or neither.")


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Sign out one session, or one user everywhere."""

    domain = DOMAIN
    name = "spook__sign_out"
    group = ToolGroup.PEOPLE_AND_ACCESS
    icon = "mdi:logout"
    title = "Sign out"
    description = (
        "Sign out one session, or remove one long-lived access token, by the "
        "session_id spook__list_sessions gives. Use it when someone wants to "
        "log a person out, kick a phone, browser or app off, end the session "
        "of a lost device, or revoke or delete an access token. Or sign one "
        "user out of every "
        "browser and app with user_id, which leaves their long-lived access "
        "tokens alone unless include_long_lived_tokens is true; that option "
        "goes with user_id only. Give one of session_id and user_id. Two "
        "steps: without confirm it signs out nothing, and returns the user "
        "and each session and token that would go, with its client, its "
        "name and when it was last used, with a confirm token. Show that to "
        "the person. Only after they agree, call again with the same "
        "arguments and confirm set to that token. It refuses when anything "
        "in the list changed since. Whoever used it is signed out on the "
        "spot. A removed long-lived access token does not come back, and "
        "whatever used it stops working. Tokens Home Assistant uses itself "
        "are refused, and so is signing out the person asking everywhere, "
        "which would end this conversation."
    )
    prompt_hint = (
        "Before signing anybody out, call spook__sign_out without confirm "
        "and show the person what it lists."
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
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the list the person saw and agreed "
                    "to, to sign that out. Left out, it only lists."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List what would be signed out, or sign it out once confirmed.

        From the last look to the sign out nothing is awaited, so the
        confirm signs out what the list showed, and nothing else.
        """
        if isinstance(
            found := await _async_what_goes(hass, args, llm_context), ToolResult
        ):
            return found
        user, tokens = found

        token = _token(user, tokens)
        listed = [describe_token(refresh) for refresh in tokens]

        if (confirm := args.get("confirm")) is None:
            return ToolResult(
                data={
                    "action": "nothing_signed_out",
                    "user": user_row(user),
                    "would_sign_out": listed,
                    "confirm": token,
                    "next": (
                        "Show the person who, and each session and token "
                        "that would go. Only when they agree, call again "
                        "with the same arguments and confirm set to this "
                        "confirm token."
                    ),
                }
            )
        if confirm != token:
            return error(_NOT_WHAT_WAS_SHOWN)

        for refresh in tokens:
            hass.auth.async_remove_refresh_token(refresh)

        return ToolResult(
            data={"action": "signed_out", "user": user_row(user), "signed_out": listed}
        )
