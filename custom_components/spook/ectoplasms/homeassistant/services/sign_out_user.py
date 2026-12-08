"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.auth.models import TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN
from homeassistant.components.homeassistant import DOMAIN
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN as SPOOK_DOMAIN
from ....services import AbstractSpookAdminService
from ....system.sessions import is_session

if TYPE_CHECKING:
    from homeassistant.auth.models import RefreshToken
    from homeassistant.core import ServiceCall

CONF_INCLUDE_LONG_LIVED_TOKENS = "include_long_lived_tokens"


class SpookService(AbstractSpookAdminService):
    """Home Assistant service to sign a user out everywhere.

    Every browser and app they are signed in on. Their long-lived access
    tokens only when asked: those are keys handed to something, like a
    dashboard on the wall, and do not come back once removed.
    """

    domain = DOMAIN
    service = "sign_out_user"
    schema = {
        vol.Required("user_id"): vol.All(
            cv.ensure_list, [cv.string], vol.Length(min=1)
        ),
        vol.Optional(CONF_INCLUDE_LONG_LIVED_TOKENS, default=False): cv.boolean,
    }

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call."""
        with_tokens: bool = call.data[CONF_INCLUDE_LONG_LIVED_TOKENS]

        # Everything is looked up before anything goes, like disabling a
        # user does. A bad one late in the list should not leave the first
        # ones signed out behind an error.
        tokens: dict[str, RefreshToken] = {}
        for user_id in call.data["user_id"]:
            user = await self.hass.auth.async_get_user(user_id)
            if user is None:
                raise ServiceValidationError(
                    translation_domain=SPOOK_DOMAIN,
                    translation_key="user_not_found",
                    translation_placeholders={"user_id": user_id},
                )
            if user.system_generated:
                raise ServiceValidationError(
                    translation_domain=SPOOK_DOMAIN,
                    translation_key="cannot_sign_out_system_user",
                    translation_placeholders={"user_id": user_id},
                )

            # By ID: a user named twice is still signed out once.
            tokens.update(
                (token.id, token)
                for token in user.refresh_tokens.values()
                if is_session(token)
                or (
                    with_tokens
                    and token.token_type == TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN
                )
            )

        for token in tokens.values():
            self.hass.auth.async_remove_refresh_token(token)
