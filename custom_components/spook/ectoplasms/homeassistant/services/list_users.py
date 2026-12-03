"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.core import SupportsResponse
from homeassistant.helpers import config_validation as cv

from ....services import AbstractSpookAdminService

if TYPE_CHECKING:
    from homeassistant.auth.models import User
    from homeassistant.core import ServiceCall, ServiceResponse
    from homeassistant.util.json import JsonObjectType

CONF_INCLUDE_SYSTEM_GENERATED = "include_system_generated"

# The auth provider of the usernames and passwords Home Assistant keeps itself.
_LOCAL_PROVIDER = "homeassistant"


def _user_row(user: User) -> JsonObjectType:
    """Return what the users page shows of a user.

    Of the credentials only the kind of login. The username is the one piece
    of credential data read, as the users page shows it too. Never a token.
    """
    username = next(
        (
            credential.data.get("username")
            for credential in user.credentials
            if credential.auth_provider_type == _LOCAL_PROVIDER
        ),
        None,
    )

    return {
        "id": user.id,
        "username": username,
        "name": user.name,
        "is_owner": user.is_owner,
        "is_admin": user.is_admin,
        "is_active": user.is_active,
        "local_only": user.local_only,
        "system_generated": user.system_generated,
        "group_ids": [group.id for group in user.groups],
        "credentials": [
            {"type": credential.auth_provider_type} for credential in user.credentials
        ],
    }


class SpookService(AbstractSpookAdminService):
    """Home Assistant service to list the users.

    Who can log in, who is an administrator, who only from home. An admin
    action, like Home Assistant's own listing: it says who has the keys.
    """

    domain = DOMAIN
    service = "list_users"
    schema = {vol.Optional(CONF_INCLUDE_SYSTEM_GENERATED, default=False): cv.boolean}
    supports_response = SupportsResponse.ONLY

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""
        # The users Home Assistant made for itself, like the Supervisor and
        # the cloud, are left out by default. The users page hides them too.
        users = [
            user
            for user in await self.hass.auth.async_get_users()
            if call.data[CONF_INCLUDE_SYSTEM_GENERATED] or not user.system_generated
        ]
        users.sort(key=lambda user: ((user.name or "").casefold(), user.id))

        return {"users": [_user_row(user) for user in users]}
