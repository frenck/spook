"""A Hue Bridge for the X-ray tests: `aiohue`'s real controllers, made-up bridge.

The way Home Assistant's own Hue tests build one (`create_mock_api_v2` in
`tests/components/hue/conftest.py`): the bridge's resources from a trimmed
copy of their fixture, read by the controllers `aiohue` really has. Only the
connection is made up. A change comes the way the bridge sends one: as an
event on its event stream.
"""

from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any, Final
from unittest.mock import Mock

from aiohue import v2 as aiohue_v2
from aiohue.v2.controllers.events import EventStreamStatus, EventType
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import device_registry as dr

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_RESOURCES: Final = Path(__file__).parents[2] / "fixtures" / "hue_v2_resources.json"

# The Hue device IDs of the fixture, by what they are.
BRIDGE: Final = "4a507550-8742-4087-8bf5-c2334f29891c"
FLOOR_LAMP: Final = "0b216218-d811-4c95-8c55-bbcda50f9d50"
CEILING: Final = "60b849cc-a8b5-4034-8881-ed1cd560fd13"
STRIP: Final = "b9e76da7-ac22-476a-986d-e466e62e962f"
SOCKET: Final = "fcdfab5d-8e04-4e9c-a999-7f92cb38c4fc"
DIMMER: Final = "342daec9-391b-480b-abdd-87f1aa04ce3b"
# Known to the bridge, never registered in Home Assistant.
BUTTON: Final = "7745ebea-dd33-429c-a900-bae4e7ae1107"

# The IEEE address the bridge gives each.
MAC: Final = {
    FLOOR_LAMP: "00:17:88:01:09:aa:bb:65",
    CEILING: "00:17:88:01:06:aa:bb:58",
    STRIP: "00:17:88:aa:aa:bb:0d:ab",
    SOCKET: "00:12:4b:00:1f:aa:bb:f3",
    DIMMER: "00:17:88:01:08:aa:cc:60",
    BUTTON: "00:17:88:01:aa:cc:87:b6",
}


def stream(api: Mock, *, connected: bool) -> None:
    """Connect or drop the bridge's event stream, with no bridge to talk to.

    `aiohue` keeps whether it is connected to itself: set it as it would.
    """
    api.events._status = (  # noqa: SLF001 # pylint: disable=protected-access
        EventStreamStatus.CONNECTED if connected else EventStreamStatus.DISCONNECTED
    )


def _api() -> Mock:
    """Return a version 2 API with `aiohue`'s real controllers, and no bridge."""
    api = Mock(spec=aiohue_v2.HueBridgeV2)
    api.logger = logging.getLogger(__name__)
    api.config = aiohue_v2.ConfigController(api)
    api.events = aiohue_v2.EventStream(api)
    stream(api, connected=True)
    api.devices = aiohue_v2.DevicesController(api)
    api.sensors = aiohue_v2.SensorsController(api)
    return api


class Hue:
    """A Hue Bridge: its entry, its API, and its devices in the registry."""

    def __init__(self, hass: HomeAssistant, *, api_version: int = 2) -> None:
        """Set up the entry, with the bridge as its runtime data."""
        self.hass = hass
        self.api = _api()
        self.entry = MockConfigEntry(domain="hue", title="Hue Bridge")
        self.entry.add_to_hass(hass)
        # The two attributes of Home Assistant's `HueBridge` the reader uses.
        self.entry.runtime_data = SimpleNamespace(api_version=api_version, api=self.api)
        self.devices: dict[str, str] = {}

    async def async_load(self, **statuses: str) -> None:
        """Load the bridge's resources, and register its devices, then load.

        `statuses` gives a device, by its Hue device ID, another word than
        connected.
        """
        resources: list[dict[str, Any]] = json.loads(_RESOURCES.read_text())
        for resource in resources:
            if resource["type"] != "zigbee_connectivity":
                continue
            owner = resource["owner"]["rid"]
            resource["status"] = statuses.get(owner, resource["status"])

        await asyncio.gather(
            self.api.config.initialize(resources),
            self.api.devices.initialize(resources),
            self.api.sensors.initialize(resources),
        )

        # The way Home Assistant registers them (`components/hue/v2/device.py`).
        registry = dr.async_get(self.hass)
        bridge = registry.async_get_or_create(
            config_entry_id=self.entry.entry_id,
            identifiers={("hue", BRIDGE)},
            name="Hue Bridge",
        )
        self.devices[BRIDGE] = bridge.id
        for hue_device in (FLOOR_LAMP, CEILING, STRIP, SOCKET, DIMMER):
            self.devices[hue_device] = registry.async_get_or_create(
                config_entry_id=self.entry.entry_id,
                identifiers={("hue", hue_device)},
                name=hue_device,
                via_device_id=bridge.id,
            ).id

        self.entry.mock_state(self.hass, ConfigEntryState.LOADED)

    async def async_say(self, hue_device: str, status: str) -> None:
        """Have the bridge push another word for a device, on its event stream."""
        (resource,) = (
            resource
            for resource in self.api.sensors.zigbee_connectivity
            if resource.owner.rid == hue_device
        )
        self.api.events.emit(
            EventType.RESOURCE_UPDATED,
            {"id": resource.id, "type": "zigbee_connectivity", "status": status},
        )
        # The controller handles it in a task of its own.
        await asyncio.sleep(0)
