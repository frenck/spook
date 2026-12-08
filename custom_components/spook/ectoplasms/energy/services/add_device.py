"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.energy import DOMAIN
from homeassistant.helpers import config_validation as cv

from ....energy_dashboard.devices import (
    DEVICE_FIELDS,
    STATISTIC_IDS,
    async_add_devices,
    statistic_id_validator,
)
from ....services import AbstractSpookAdminService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall


def _name(value: Any) -> str | None:
    """Return the name, or None when empty: that takes it away again."""
    if value is None:
        return None
    return cv.string(value).strip() or None


class SpookService(AbstractSpookAdminService):
    """Energy service that puts individual devices on the energy dashboard.

    What adding a device under Settings > Dashboards > Energy does, by hand,
    one at a time. A device on it already stays where it is, and gets what
    is given for it. Asked again, nothing changes.
    """

    domain = DOMAIN
    service = "add_device"
    schema = {
        vol.Required("stat_consumption"): STATISTIC_IDS,
        # Empty, or null in YAML, takes it away again.
        vol.Optional("name"): _name,
        vol.Optional("stat_rate"): vol.Any(None, "", cv.entity_id),
        vol.Optional("included_in_stat"): vol.Any(None, "", statistic_id_validator),
    }

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call."""
        await async_add_devices(
            self.hass,
            call.data["stat_consumption"],
            {
                field: call.data[field] or None
                for field in DEVICE_FIELDS
                if field in call.data
            },
        )
