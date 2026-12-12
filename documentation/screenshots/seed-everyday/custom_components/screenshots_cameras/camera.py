"""The cameras themselves."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.camera import Camera

from . import PLACES, Place

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddEntitiesCallback


async def async_setup_entry(
    _hass: HomeAssistant, _entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Add a camera for every place."""
    async_add_entities(DrawnCamera(place) for place in PLACES)


class DrawnCamera(Camera):
    """A camera that always sees the same drawing."""

    _attr_has_entity_name = True
    _attr_name = None

    def __init__(self, place: Place) -> None:
        """Look at this place."""
        super().__init__()
        self.entity_id = f"camera.{place.key}"
        self._attr_unique_id = place.key
        self._attr_device_info = place.device
        self._picture = place.picture

    async def async_camera_image(
        self,
        width: int | None = None,  # noqa: ARG002
        height: int | None = None,  # noqa: ARG002
    ) -> bytes | None:
        """Return the drawing."""
        return await self.hass.async_add_executor_job(self._picture.read_bytes)
