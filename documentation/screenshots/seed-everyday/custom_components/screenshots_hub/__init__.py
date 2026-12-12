"""A hub in the garden that does not answer, for the screenshots on spook.boo.

There is no hub. Home Assistant keeps trying to set it up, the way it does
with a real one that lost its power, so a dashboard has a failed integration
to show.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.exceptions import ConfigEntryNotReady

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant


async def async_setup_entry(_hass: HomeAssistant, _entry: ConfigEntry) -> bool:
    """Find that it does not answer."""
    message = "${everyday.hub_silent}"
    raise ConfigEntryNotReady(message)
