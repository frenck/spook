"""A TV the screenshots home finds on its network, and nobody set up.

For the guide on discovered devices: Home Assistant lists it under
Discovered, the same as a real one, with its Ignore button.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.config_entries import SOURCE_DISCOVERY
from homeassistant.helpers import discovery_flow

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.typing import ConfigType

DOMAIN = "screenshots_discovery"


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Find the TV, under the name the seed gives it."""
    # A callback, not a coroutine: it starts the flow once Home Assistant runs.
    discovery_flow.async_create_flow(
        hass,
        DOMAIN,
        context={"source": SOURCE_DISCOVERY},
        data={"name": config[DOMAIN]["name"]},
    )
    return True


async def async_setup_entry(_hass: HomeAssistant, _entry: ConfigEntry) -> bool:
    """Nothing to set up: the TV only has to be found."""
    return True
