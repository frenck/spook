"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.energy import DOMAIN

from ....energy_dashboard.devices import STATISTIC_IDS, async_remove_devices
from ....services import AbstractSpookAdminService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall


class SpookService(AbstractSpookAdminService):
    """Energy service that takes individual devices off the energy dashboard.

    What deleting a device under Settings > Dashboards > Energy does, by
    hand, one at a time. The devices that were part of it stay on, and stop
    saying so, the same as there. One that is not on it is no change.
    """

    domain = DOMAIN
    service = "remove_device"
    schema = {vol.Required("stat_consumption"): STATISTIC_IDS}

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call."""
        await async_remove_devices(self.hass, call.data["stat_consumption"])
