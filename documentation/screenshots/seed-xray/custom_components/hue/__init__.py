"""A stand-in for Philips Hue, for the X-ray screenshots on spook.boo. Not Hue.

It talks to no bridge. It holds what a Hue Bridge tells Home Assistant of
its own Zigbee network, in the shape Spook's own Hue reader reads
(`custom_components/spook/xray/links/hue.py`): the bridge on
`entry.runtime_data`, with `aiohue`'s Zigbee connectivity of every device.
One word per device, whether it reaches the bridge, and nothing about the
way. So what the pictures say of the lamps comes from Spook's own reader,
the way it does in a real home. The devices come from `screenshots_home`.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from homeassistant.helpers import device_registry as dr

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

DOMAIN = "hue"


class _Controller:  # pylint: disable=too-few-public-methods
    """One of `aiohue`'s controllers: what it holds, and who listens."""

    def __init__(self, items: list[SimpleNamespace]) -> None:
        """Hold these."""
        self.items = items

    def subscribe(self, _callback: Any, *_args: Any) -> Any:
        """Listen for changes. Nothing here changes."""
        return lambda: None


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Hold the bridge's network, and make its devices."""
    home = hass.data["screenshots_home"]
    # The Hue device ID of each, by its place in the list.
    hue_id = {
        device.name: f"0000{index:04x}-5eed-4b0b-8000-00000000{index:04x}"
        for index, device in enumerate(home.hue)
    }

    def known_by(device: Any) -> dict[str, Any]:
        """Return how the bridge knows a device, and the bridge itself by MAC."""
        if device.via is None:
            return {
                "identifiers": {(DOMAIN, hue_id[device.name])},
                "connections": {(dr.CONNECTION_NETWORK_MAC, home.mac(device.name))},
            }
        return {
            "identifiers": {(DOMAIN, hue_id[device.name])},
            "via_device": (DOMAIN, hue_id[device.via]),
        }

    home.add_devices(entry, ((device, known_by(device)) for device in home.hue))

    # The bridge's word for each lamp: it arrives, or it is gone.
    connectivity = [
        SimpleNamespace(
            owner=SimpleNamespace(rid=hue_id[device.name]),
            status=SimpleNamespace(
                value="connected" if device.reachable else "disconnected"
            ),
            mac_address=f"00:17:88:01:00:00:00:{index:02x}",
        )
        for index, device in enumerate(home.hue)
        if device.via is not None
    ]

    entry.runtime_data = SimpleNamespace(
        api_version=2,
        api=SimpleNamespace(
            config=SimpleNamespace(
                bridge_device=SimpleNamespace(id=hue_id[home.hue_bridge])
            ),
            # The event stream, connected: the words are of now.
            events=SimpleNamespace(
                connected=True, subscribe=lambda _callback: lambda: None
            ),
            sensors=SimpleNamespace(zigbee_connectivity=_Controller(connectivity)),
        ),
    )

    await hass.config_entries.async_forward_entry_setups(entry, home.platforms)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Let the bridge go."""
    return await hass.config_entries.async_unload_platforms(
        entry, hass.data["screenshots_home"].platforms
    )
