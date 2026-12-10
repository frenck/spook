"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....llm_tools.people import user_row
from ....system.user_settings import (
    UserSettings,
    async_apply_settings,
    async_check_settings,
    async_set_language,
    async_users_to_change,
    check_language,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

_SETTINGS: Final = ("name", "administrator", "local_only", "language")


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Change a user's name, administrator flag, local access or language."""

    domain = DOMAIN
    name = "spook__update_user"
    group = ToolGroup.PEOPLE_AND_ACCESS
    icon = "mdi:account-cog-outline"
    title = "Update a user"
    description = (
        "Change a user by the user_id spook__list_users gives: their name, "
        "whether they are an administrator, whether they can only sign in "
        "from the home network (local_only), and the language they see Home "
        "Assistant in, like fr or en-GB. Use it when someone wants to rename "
        "a user, make them an admin or take that away, keep them to the home "
        "network, or change their language. Give at least one; the rest stays as "
        "it is. A dashboard they have open switches language right away. "
        "Their person keeps its own name. Refused: users Home Assistant made "
        "for itself, taking the owner's administrator flag away, the last "
        "administrator, and the person asking giving up their own or making "
        "themselves local only. Whether "
        "a user can sign in at all is not changed here."
    )
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required("user_id", description="The user to change."): str,
            probatio.Optional("name", description="Their new name."): str,
            probatio.Optional(
                "administrator",
                description="Whether they are an administrator.",
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Optional(
                "local_only",
                description="Whether they can only sign in from the home network.",
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Optional(
                "language",
                description=(
                    "The language they see Home Assistant in, as a language "
                    "code like fr, de or en-GB."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Check the user and every setting, then change them."""
        if not any(setting in args for setting in _SETTINGS):
            return error(
                f"Nothing to change: give at least one of {', '.join(_SETTINGS)}."
            )

        settings = UserSettings(
            name=args.get("name"),
            administrator=args.get("administrator"),
            local_only=args.get("local_only"),
        )
        language: str | None = args.get("language")

        try:
            users = await async_users_to_change(hass, [args["user_id"]])
            if settings.changes_anything:
                settings = await async_check_settings(hass, users, settings)
            if language is not None:
                check_language(language)
        except HomeAssistantError as err:
            return error(f"{str(err).rstrip('.')}. Nothing was changed.")

        # The conversation runs as the person asking. Without their
        # administrator flag, the next thing they ask is refused. Local only,
        # they are locked out asking from outside or through the cloud.
        if llm_context.context and llm_context.context.user_id == args["user_id"]:
            if settings.administrator is False:
                return error(
                    "That is the person asking, and without their "
                    "administrator flag they could not ask Spook for anything "
                    "else. Change it in the users dialog, or ask another "
                    "administrator. Nothing was changed."
                )
            if settings.local_only:
                return error(
                    "That is the person asking, and local only they could "
                    "not sign in from outside the home network or through "
                    "Home Assistant Cloud, this conversation included. Change "
                    "it in the users dialog, or ask another administrator. "
                    "Nothing was changed."
                )

        if settings.changes_anything:
            await async_apply_settings(hass, users, settings)
        if language is not None:
            await async_set_language(hass, users, language)

        user = users[0]
        return ToolResult(
            data={
                "action": "updated",
                "user": {**user_row(user), "local_only": user.local_only},
                "changed": [setting for setting in _SETTINGS if setting in args],
            }
        )
