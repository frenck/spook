"""Four cameras that only ever see one drawing, for the camera wall on spook.boo.

Each is a device with a camera, and the motion and the person sensor most
camera integrations put next to it. The action `screenshots_cameras.see` says
which of them see something.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

from homeassistant.const import Platform
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.dispatcher import async_dispatcher_send

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant, ServiceCall

DOMAIN = "screenshots_cameras"
PLATFORMS = [Platform.BINARY_SENSOR, Platform.CAMERA]


@dataclass(frozen=True)
class Place:
    """Where a camera hangs, and what it is called."""

    key: str
    name: str
    area: str

    @property
    def picture(self) -> Path:
        """Return the drawing of what it sees."""
        return Path(__file__).parent / f"{self.key}.jpg"

    @property
    def device(self) -> DeviceInfo:
        """Return the device the entities are on."""
        return DeviceInfo(identifiers={(DOMAIN, self.key)}, name=self.name)


PLACES = (
    Place("living_room", "${xray.area.living_room}", "living_room"),
    Place("front_door", "${everyday.front_door}", "hallway"),
    Place("driveway", "${everyday.driveway}", "garden"),
    Place("garden", "${xray.area.garden}", "garden"),
)


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Hang the cameras in their rooms."""
    devices = dr.async_get(hass)
    for place in PLACES:
        device = devices.async_get_or_create(
            config_entry_id=entry.entry_id, **place.device
        )
        devices.async_update_device(device.id, area_id=place.area)

    async def see(call: ServiceCall) -> None:
        async_dispatcher_send(hass, DOMAIN, call.data["cameras"])

    hass.services.async_register(DOMAIN, "see", see)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True
