"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.helpers import config_validation as cv

from ....services import AbstractSpookAdminService
from ..preview_features import LABS_DOMAIN, async_set_preview_feature

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall


class SpookService(AbstractSpookAdminService):
    """Labs service to switch a preview feature off.

    The Labs page switches them by hand only. This does it from an
    automation: winter mode off once the snow stops. An admin action, as
    the Labs page is for admins.
    """

    domain = LABS_DOMAIN
    service = "disable_preview_feature"
    schema = {
        vol.Required("preview_feature"): cv.string,
    }

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call."""
        await async_set_preview_feature(
            self.hass, call.data["preview_feature"], enabled=False
        )
