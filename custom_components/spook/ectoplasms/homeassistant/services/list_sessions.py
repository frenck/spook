"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.core import SupportsResponse
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN as SPOOK_DOMAIN
from ....services import AbstractSpookAdminService
from ....system.sessions import async_describe_users

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookAdminService):
    """Home Assistant service to list where every user is signed in.

    The sessions and long-lived access tokens of every user, as Spook's
    Signed in page shows them. Never a token itself: only what the profile
    page shows, and the ID to sign it out by.
    """

    domain = DOMAIN
    service = "list_sessions"
    schema = {vol.Optional("user_id"): vol.All(cv.ensure_list, [cv.string])}
    supports_response = SupportsResponse.ONLY

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""
        # An empty list is no filter, the same as leaving it out: everybody.
        # Read as a filter, it would list nobody, which is never the question.
        user_ids: list[str] | None = call.data.get("user_id") or None

        # A user that is not there is a mistake in the automation, not a user
        # signed in nowhere. Saying nothing would read as the latter.
        for user_id in user_ids or ():
            if await self.hass.auth.async_get_user(user_id) is None:
                raise ServiceValidationError(
                    translation_domain=SPOOK_DOMAIN,
                    translation_key="user_not_found",
                    translation_placeholders={"user_id": user_id},
                )

        return await async_describe_users(self.hass, user_ids)
