"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN as SPOOK_DOMAIN
from ....services import AbstractSpookAdminService
from ....system.user_settings import (
    UserSettings,
    async_apply_settings,
    async_check_settings,
    async_users_to_change,
)

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall

CONF_ADMINISTRATOR = "administrator"
CONF_LOCAL_ONLY = "local_only"
CONF_NAME = "name"


class SpookService(AbstractSpookAdminService):
    """Home Assistant service to change what the users dialog changes.

    A user's name, whether they are an administrator, and whether they can
    only sign in from the home network. Whether they can sign in at all is
    for disable_user and enable_user.
    """

    domain = DOMAIN
    service = "update_user"
    schema = {
        vol.Required("user_id"): vol.All(
            cv.ensure_list, [cv.string], vol.Length(min=1)
        ),
        vol.Optional(CONF_NAME): cv.string,
        vol.Optional(CONF_ADMINISTRATOR): cv.boolean,
        vol.Optional(CONF_LOCAL_ONLY): cv.boolean,
    }

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call."""
        settings = UserSettings(
            name=call.data.get(CONF_NAME),
            administrator=call.data.get(CONF_ADMINISTRATOR),
            local_only=call.data.get(CONF_LOCAL_ONLY),
        )
        if not settings.changes_anything:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="user_nothing_to_update",
            )

        users = await async_users_to_change(self.hass, call.data["user_id"])
        settings = await async_check_settings(self.hass, users, settings)

        await async_apply_settings(self.hass, users, settings)
