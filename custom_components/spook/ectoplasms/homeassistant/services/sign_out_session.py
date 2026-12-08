"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN as SPOOK_DOMAIN
from ....services import AbstractSpookAdminService
from ....system.sessions import is_shown

if TYPE_CHECKING:
    from homeassistant.auth.models import RefreshToken
    from homeassistant.core import ServiceCall


class SpookService(AbstractSpookAdminService):
    """Home Assistant service to sign out a session, or remove a token.

    By the ID `homeassistant.list_sessions` gives, never the token itself.
    Whoever used it is signed out on the spot: Home Assistant closes the
    connections that run on it, and the next request fails. A long-lived
    access token is gone for good.
    """

    domain = DOMAIN
    service = "sign_out_session"
    schema = {
        vol.Required("session_id"): vol.All(
            cv.ensure_list, [cv.string], vol.Length(min=1)
        )
    }

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call."""
        # Everything is looked up before anything goes. A bad one late in
        # the list should not leave the first ones signed out behind an error.
        tokens: dict[str, RefreshToken] = {}
        for session_id in call.data["session_id"]:
            token = self.hass.auth.async_get_refresh_token(session_id)
            if token is None:
                raise ServiceValidationError(
                    translation_domain=SPOOK_DOMAIN,
                    translation_key="session_not_found",
                    translation_placeholders={"session_id": session_id},
                )

            # How the Supervisor and integrations talk to Home Assistant.
            # Removing one of those cuts them off.
            if not is_shown(token):
                raise ServiceValidationError(
                    translation_domain=SPOOK_DOMAIN,
                    translation_key="cannot_sign_out_system_token",
                    translation_placeholders={"session_id": session_id},
                )
            tokens[token.id] = token

        for token in tokens.values():
            self.hass.auth.async_remove_refresh_token(token)
