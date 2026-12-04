"""A garden hub for the tests of spook__remove_config_entry and spook__remove_device.

A hub of a made-up integration, loaded, with a sprinkler on it. One
automation switches the sprinkler on twice: by its entity ID, and by its
device.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    async_mock_service,
    mock_config_flow,
    mock_integration,
    mock_platform,
)

from homeassistant.config_entries import ConfigFlow
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.setup import async_setup_component

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

SPRINKLER = "switch.sprinkler"
AUTOMATION = "automation.water_the_plants"


async def async_setup_garden_hub(
    hass: HomeAssistant, domain: str, **module: Any
) -> dr.DeviceEntry:
    """Set up the hub of an integration, and return its sprinkler.

    What else the integration does, like letting a device go, comes in as
    `module`.
    """

    async def _setup_entry(*_: object) -> None:
        """Set the hub up: there is nothing to it."""

    async def _unload_entry(*_: object) -> None:
        """Unload the hub: there is nothing to it."""

    mock_integration(
        hass,
        MockModule(
            domain,
            async_setup_entry=_setup_entry,
            async_unload_entry=_unload_entry,
            **module,
        ),
    )

    # Home Assistant sets an entry up from its config flow's module.
    mock_platform(hass, f"{domain}.config_flow")
    entry = MockConfigEntry(domain=domain, title="Garden hub")
    entry.add_to_hass(hass)
    with mock_config_flow(domain, ConfigFlow):
        assert await hass.config_entries.async_setup(entry.entry_id)

    sprinkler = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={(domain, "sprinkler")},
        name="Sprinkler",
    )
    er.async_get(hass).async_get_or_create(
        "switch",
        domain,
        "sprinkler",
        suggested_object_id="sprinkler",
        config_entry=entry,
        device_id=sprinkler.id,
    )
    hass.states.async_set(SPRINKLER, "off")
    async_mock_service(hass, "switch", "turn_on")

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "water",
                    "alias": "Water the plants",
                    "triggers": [{"trigger": "event", "event_type": "dry"}],
                    "actions": [
                        {"action": "switch.turn_on", "entity_id": SPRINKLER},
                        {
                            "action": "switch.turn_on",
                            "target": {"device_id": sprinkler.id},
                        },
                    ],
                }
            ]
        },
    )

    # No dashboards: the usage finding reads them, and wants them there.
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    await hass.async_block_till_done()
    return sprinkler
