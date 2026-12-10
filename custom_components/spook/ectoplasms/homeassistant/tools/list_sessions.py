"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....system.sessions import async_describe_users

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List where every user is signed in."""

    domain = DOMAIN
    name = "spook__list_sessions"
    group = ToolGroup.PEOPLE_AND_ACCESS
    icon = "mdi:monitor-account"
    title = "List sessions"
    description = (
        "List where the users of Home Assistant are signed in: each session "
        "in a browser or an app (type normal), and each long-lived access "
        "token (type long_lived_access_token), with when it was made, when "
        "and from which address it was last used, and its ID. Use it when "
        "someone asks who is logged in, on which phone or browser, or which "
        "API tokens exist and when they were last used. For how the house can "
        "be reached from outside, use spook__access_audit. Most recent first, "
        "users by name. Answers 'who is signed in', 'from where' and 'which "
        "tokens are there'. A long-lived access token with no last use has "
        "none on record, which does not mean it is unused. Never the tokens "
        "themselves. Use spook__sign_out to sign one out."
    )
    annotations = READ_ONLY
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "user_id",
                description=(
                    "Only this user, by the ID spook__list_users gives "
                    "(default: everybody)."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List every user's sessions, or one user's."""
        user_id: str | None = args.get("user_id")
        if user_id is not None:
            user = await hass.auth.async_get_user(user_id)
            if user is None or user.system_generated:
                return error(
                    f"There is no user with the ID {user_id} who can sign in. "
                    "spook__list_users lists them."
                )

        return ToolResult(
            data=await async_describe_users(
                hass, None if user_id is None else [user_id]
            )
        )
