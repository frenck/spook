"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers import config_validation as cv

from ....services import AbstractSpookAdminService
from ....system.user_settings import (
    async_set_language,
    async_users_to_change,
    check_language,
)

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall


class SpookService(AbstractSpookAdminService):
    """Home Assistant service to set the language a user sees.

    The one they pick on their profile. Their frontend listens to it, so an
    open dashboard of theirs switches right away.
    """

    domain = DOMAIN
    service = "set_user_language"
    schema = {
        vol.Required("user_id"): vol.All(
            cv.ensure_list, [cv.string], vol.Length(min=1)
        ),
        vol.Required("language"): cv.string,
    }

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call."""
        language = check_language(call.data["language"])
        users = await async_users_to_change(self.hass, call.data["user_id"])

        await async_set_language(self.hass, users, language)
