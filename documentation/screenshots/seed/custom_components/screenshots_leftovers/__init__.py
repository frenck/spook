"""Entities an integration that is gone left behind, for the screenshots on spook.boo.

A custom integration taken out of `custom_components` leaves its entities in
the entity registry, for good. Home Assistant shows them as not provided,
and Spook raises a repair about them. The guide on removing unavailable
entities shows both.

Nothing here provides these entities. It only writes them into the registry,
the way the removed integration once did. Home Assistant gives each one its
unavailable, restored state when it has started.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.helpers import entity_registry as er

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.typing import ConfigType

# The integration that was removed. No integration has this name, so the
# loader cannot find it: that is what Spook's repair looks for.
GONE = "garage_sensors"

LEFT_BEHIND = (
    ("binary_sensor", "garage_door_contact", "door"),
    ("sensor", "garage_temperature", "temperature"),
    ("sensor", "garage_sensor_battery", "battery"),
)


async def async_setup(hass: HomeAssistant, _config: ConfigType) -> bool:
    """Write the entities the garage sensors left behind into the registry."""
    registry = er.async_get(hass)

    for domain, object_id, device_class in LEFT_BEHIND:
        registry.async_get_or_create(
            domain,
            GONE,
            object_id,
            suggested_object_id=object_id,
            original_device_class=device_class,
        )

    return True
