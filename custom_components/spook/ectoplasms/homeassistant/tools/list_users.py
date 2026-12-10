"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup
from ....llm_tools.people import ATTR_USER_ID, PERSON_DOMAIN, user_row

if TYPE_CHECKING:
    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# The auth provider of the users and passwords Home Assistant keeps itself.
_LOCAL_PROVIDER = "homeassistant"


def _username(user: User) -> str | None:
    """Return the username a user signs in with, as the users page shows it.

    Only the local login has one. Its credentials hold nothing else that is
    read here: the password hash stays with the auth provider.
    """
    return next(
        (
            credential.data.get("username")
            for credential in user.credentials
            if credential.auth_provider_type == _LOCAL_PROVIDER
        ),
        None,
    )


def _last_active(user: User) -> str | None:
    """Return when the user last did anything, None for never.

    Every app, browser and long-lived token signed in as the user has a
    token of its own, stamped when it is used. Only that stamp is read,
    never the token itself.
    """
    used = [
        token.last_used_at
        for token in user.refresh_tokens.values()
        if token.last_used_at is not None
    ]
    return max(used).isoformat() if used else None


def _row(user: User, person: State | None) -> JsonObjectType:
    """Return what the users page shows of a user."""
    return {
        **user_row(user),
        "username": _username(user),
        "active": user.is_active,
        "local_only": user.local_only,
        "person": (
            None
            if person is None
            else {ATTR_ENTITY_ID: person.entity_id, "name": person.name}
        ),
        "last_active": _last_active(user),
    }


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List the users of this Home Assistant."""

    domain = DOMAIN
    name = "spook__list_users"
    group = ToolGroup.PEOPLE_AND_ACCESS
    icon = "mdi:account-outline"
    title = "List users"
    description = (
        "List the users who can sign in to Home Assistant, by name: their "
        "username, whether they are an administrator, whether they can sign "
        "in at all (active) and only from the home network (local_only), the "
        "person they are linked to, and when they were last active. Use it "
        "when someone asks who has an account, who is an admin, who can log "
        "in from outside the home, or which accounts are unused. Answers 'who "
        "has access' and 'who has not used Home Assistant in a while'. Users "
        "Home Assistant made for itself, like the Supervisor and the cloud, "
        "are left out unless asked for. Use spook__whoami for who is asking, "
        "spook__list_people for where people are."
    )
    annotations = READ_ONLY
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "include_system",
                description=(
                    "Also list the users Home Assistant made for itself, "
                    "apart, under system_users (default: false)."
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
        """List the users, by name, with the people they are linked to."""
        # The first person of a user, as spook__whoami picks it. Two people
        # from YAML can point at the same user.
        people: dict[str, State] = {}
        for state in hass.states.async_all(PERSON_DOMAIN):
            if user_id := state.attributes.get(ATTR_USER_ID):
                people.setdefault(user_id, state)

        users = sorted(
            await hass.auth.async_get_users(),
            key=lambda user: ((user.name or "").casefold(), user.id),
        )
        accounts = [user for user in users if not user.system_generated]
        system = [user for user in users if user.system_generated]

        data: JsonObjectType = {
            "total": len(accounts),
            "users": [_row(user, people.get(user.id)) for user in accounts],
        }
        if args["include_system"]:
            data["system_users"] = [_row(user, people.get(user.id)) for user in system]
        else:
            data["system_users_left_out"] = len(system)

        return ToolResult(data=data)
