"""Tests for what an action reaches through a target: only the entities it takes.

`light.turn_on` on the kitchen switches on its lights, not its thermostat.
`homeassistant.turn_on` hands each entity to the `turn_on` of its own
domain, so it skips a sensor, which has none. What `spook__automation_reach`
and `spook__xray_impact` say rests on this.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.setup import async_setup_component

from custom_components.spook.xray.model import DATA_XRAY, async_get_xray
from custom_components.spook.xray.usage import (
    DATA_XRAY_USAGE,
    async_find_place,
    async_get_xray_usage,
    async_impact,
    async_reach,
)
import pytest

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


@dataclass(frozen=True, slots=True)
class _Kitchen:
    """The devices in the kitchen, by what they are."""

    lamp: str
    plug: str
    thermometer: str
    thermometer_sensor: str


@pytest.fixture(autouse=True)
async def stop_xray(hass: HomeAssistant) -> Any:
    """Stop X-ray after each test, the way Spook unloading does."""
    yield
    for key in (DATA_XRAY_USAGE, DATA_XRAY):
        if (kept := hass.data.get(key)) is not None:
            kept.async_stop()


@pytest.fixture
async def kitchen(hass: HomeAssistant) -> _Kitchen:
    """Set up a kitchen with a lamp, a plug and a thermometer."""
    for domain in ("homeassistant", "light", "sensor", "switch"):
        assert await async_setup_component(hass, domain, {})
    area = ar.async_get(hass).async_create("Kitchen")
    entry = MockConfigEntry(domain="hue")
    entry.add_to_hass(hass)
    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)

    def device(domain: str, key: str) -> tuple[str, str]:
        device_id = device_registry.async_get_or_create(
            config_entry_id=entry.entry_id, identifiers={("hue", key)}, name=key
        ).id
        device_registry.async_update_device(device_id, area_id=area.id)
        entity_id = entity_registry.async_get_or_create(
            domain, "hue", key, config_entry=entry, device_id=device_id
        ).entity_id
        hass.states.async_set(entity_id, "off")
        return device_id, entity_id

    lamp, _ = device("light", "lamp")
    plug, _ = device("switch", "plug")
    thermometer, thermometer_sensor = device("sensor", "thermometer")
    return _Kitchen(lamp, plug, thermometer, thermometer_sensor)


async def _async_reached(hass: HomeAssistant, action: dict[str, Any]) -> set[str]:
    """Return the devices one automation with this action reaches."""
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "kitchen",
                    "alias": "Kitchen",
                    "triggers": [{"trigger": "homeassistant", "event": "start"}],
                    "actions": [action],
                }
            ]
        },
    )
    await hass.async_block_till_done()
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    (key,) = async_find_place(usages, "Kitchen")
    return set(async_reach(hass, model, usages, key)["devices"])


@pytest.mark.parametrize(
    "target",
    [{"area_id": "kitchen"}, {"area_id": "Kitchen"}],
)
async def test_a_light_action_on_an_area_reaches_its_lights(
    hass: HomeAssistant, kitchen: _Kitchen, target: dict[str, str]
) -> None:
    """Test `light.turn_on` on the kitchen reaches the lamp only, by ID or name."""
    reached = await _async_reached(hass, {"action": "light.turn_on", "target": target})

    assert reached == {kitchen.lamp}


async def test_a_generic_action_on_an_area_reaches_what_it_can_switch(
    hass: HomeAssistant, kitchen: _Kitchen
) -> None:
    """Test `homeassistant.turn_on` on the kitchen skips the thermometer.

    A sensor has no `turn_on`: Home Assistant passes it over.
    """
    reached = await _async_reached(
        hass, {"action": "homeassistant.turn_on", "target": {"area_id": "kitchen"}}
    )

    assert reached == {kitchen.lamp, kitchen.plug}

    impact = async_impact(
        hass,
        await async_get_xray(hass).async_index(),
        await async_get_xray_usage(hass).async_usages(),
        entity_id=kitchen.thermometer_sensor,
    )
    assert impact is not None
    assert not any(impact["uses"].values())

    impact = async_impact(
        hass,
        await async_get_xray(hass).async_index(),
        await async_get_xray_usage(hass).async_usages(),
        device_id=kitchen.plug,
    )
    assert impact is not None
    assert {row["id"] for row in impact["uses"]["automation"]} == {"automation.kitchen"}


async def test_a_light_action_on_devices_reaches_those_with_a_light(
    hass: HomeAssistant, kitchen: _Kitchen
) -> None:
    """Test `light.turn_on` on the lamp and the thermometer reaches the lamp."""
    reached = await _async_reached(
        hass,
        {
            "action": "light.turn_on",
            "target": {"device_id": [kitchen.lamp, kitchen.thermometer]},
        },
    )

    assert reached == {kitchen.lamp}


async def test_a_device_named_without_a_filter_is_reached(
    hass: HomeAssistant, kitchen: _Kitchen
) -> None:
    """Test an action that takes any entity still reaches the device it names."""
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "kitchen",
                    "alias": "Kitchen",
                    "triggers": [{"trigger": "homeassistant", "event": "start"}],
                    "actions": [
                        {
                            "action": "light.turn_on",
                            "target": {"device_id": kitchen.lamp},
                        },
                        {
                            "action": "homeassistant.update_entity",
                            "target": {"device_id": kitchen.thermometer},
                        },
                    ],
                }
            ]
        },
    )
    await hass.async_block_till_done()
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    (key,) = async_find_place(usages, "Kitchen")

    assert set(async_reach(hass, model, usages, key)["devices"]) == {
        kitchen.lamp,
        kitchen.thermometer,
    }


async def test_a_generic_action_reaches_an_integration_that_came_late(
    hass: HomeAssistant, kitchen: _Kitchen
) -> None:
    """Test the lights count once they have a `turn_on`, without a reload.

    An integration can set up after X-ray read the automation. What the
    automation was read as must not keep passing over its lights.
    """
    light_turn_on = hass.services.async_services_internal()["light"].pop("turn_on")
    reached = await _async_reached(
        hass, {"action": "homeassistant.turn_on", "target": {"area_id": "kitchen"}}
    )
    assert reached == {kitchen.plug}

    hass.services.async_services_internal()["light"]["turn_on"] = light_turn_on
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    (key,) = async_find_place(usages, "Kitchen")

    assert set(async_reach(hass, model, usages, key)["devices"]) == {
        kitchen.lamp,
        kitchen.plug,
    }
