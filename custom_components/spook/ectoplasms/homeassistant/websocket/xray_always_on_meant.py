"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.components.websocket_api import ERR_NOT_FOUND
from homeassistant.helpers import device_registry as dr

from ....base.settings import async_get_settings
from ....base.websocket import AbstractSpookWebSocketCommand
from ....xray.energy import async_get_xray_energy
from ....xray.model import async_get_xray

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Say a device is meant to be always on, like the fridge, or not.

    For administrators only, like X-ray itself.
    """

    command = "spook/xray/always_on_meant"
    admin_only = True
    schema = {
        vol.Required("device_id"): str,
        vol.Required("meant"): bool,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Put the device on X-ray's list of what is meant to be on, or off it.

        A device that is not there is refused: there is nothing to say it
        about. Once removed, a device leaves the list by itself. Ticks
        `energy` on `spook/xray/subscribe`, so an open page asks again.

        Kept by the device it stands for, the way the answer shows it: a
        twin is the same thing. Every device on the list that stands for
        it goes off, so one thing is on the list once, and off it for good.
        """
        device_id = msg["device_id"]
        energy = await async_get_xray_energy(hass).async_map()

        # Asked after the read: a device removed during it has had its
        # remove event, and kept now it would stay on the list for good.
        if dr.async_get(hass).async_get(device_id) is None:
            connection.send_error(
                msg["id"], ERR_NOT_FOUND, f"There is no device {device_id}."
            )
            return

        stands_for = energy.stands_for(device_id)
        settings = async_get_settings(hass)
        for listed in list(settings.always_on_meant):
            if listed != stands_for and energy.stands_for(listed) == stands_for:
                settings.async_set_always_on_meant(listed, meant=False)
        settings.async_set_always_on_meant(stands_for, meant=msg["meant"])
        async_get_xray(hass).async_note_energy_changed(())
        connection.send_result(msg["id"])
