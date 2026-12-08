"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....base.errors import config_entry_not_found
from ....const import DOMAIN as SPOOK_DOMAIN
from ....services import AbstractSpookAdminService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall

CONF_CONFIG_ENTRY_ID = "config_entry_id"
CONF_DISABLE_NEW_ENTITIES = "disable_new_entities"
CONF_TITLE = "title"


class SpookService(AbstractSpookAdminService):
    """Home Assistant service to rename an integration entry, or change its options.

    The name and the "add new entities" switch of the system options, the
    same as the integrations dashboard changes them. Polling has actions of
    its own. An admin action, like Home Assistant's own update.
    """

    domain = DOMAIN
    service = "update_config_entry"
    schema = {
        vol.Required(CONF_CONFIG_ENTRY_ID): cv.string,
        vol.Optional(CONF_TITLE): vol.All(cv.string, vol.Strip, vol.Length(min=1)),
        vol.Optional(CONF_DISABLE_NEW_ENTITIES): cv.boolean,
    }

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call."""
        changes: dict[str, Any] = {}
        if CONF_TITLE in call.data:
            changes["title"] = call.data[CONF_TITLE]
        if CONF_DISABLE_NEW_ENTITIES in call.data:
            changes["pref_disable_new_entities"] = call.data[CONF_DISABLE_NEW_ENTITIES]

        # Only the entry ID is a call that changes nothing, and that is more
        # likely a mistake than a wish.
        if not changes:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="update_config_entry_without_changes",
            )

        if not (
            entry := self.hass.config_entries.async_get_entry(
                call.data[CONF_CONFIG_ENTRY_ID]
            )
        ):
            raise config_entry_not_found(call.data[CONF_CONFIG_ENTRY_ID])

        self.hass.config_entries.async_update_entry(entry, **changes)
