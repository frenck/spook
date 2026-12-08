"""Spook - Your homie."""

from __future__ import annotations

from typing import Any

from homeassistant.components.person import DOMAIN
from homeassistant.components.person.const import (
    CONF_DEVICE_TRACKERS,
    CONF_PICTURE,
    CONF_USER_ID,
)

from ....ui_helpers.managing import AbstractSpookCreateHelperService
from ..fields import PERSON_FIELDS
from ..rules import async_check_user, check_device_trackers


class SpookService(AbstractSpookCreateHelperService):
    """Person service to create a new person on the fly."""

    domain = DOMAIN
    fields = PERSON_FIELDS

    async def _async_checked(self, data: dict[str, Any]) -> dict[str, Any]:
        """Return the new person, once its user and device trackers check out.

        Stored with a user and a picture, `null` when it has none, the way
        the person dialog stores them. Home Assistant reads the user of
        every person when a user is removed, and fails on one without.
        """
        await async_check_user(self.hass, data.get(CONF_USER_ID))
        check_device_trackers(self.hass, data[CONF_DEVICE_TRACKERS])
        return {CONF_USER_ID: None, CONF_PICTURE: None, **data}
