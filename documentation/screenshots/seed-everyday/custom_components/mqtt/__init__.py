"""A stand-in for MQTT, for the screenshots on spook.boo. Not MQTT.

It talks to no broker and has no devices. Spook adds its MQTT action to a
home that has MQTT, and this is enough to be one.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.typing import ConfigType


async def async_setup(_hass: HomeAssistant, _config: ConfigType) -> bool:
    """Be there."""
    return True
