"""Tests for whether an entity belongs to the building, or to a machine in it."""

from __future__ import annotations

from typing import TYPE_CHECKING

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.helpers import device_registry as dr, entity_registry as er

from custom_components.spook.ideas.device_kinds import is_not_of_the_building

if TYPE_CHECKING:
    import pytest

    from homeassistant.core import HomeAssistant


def _door_on_a_device_of(hass: HomeAssistant, domain: str) -> str:
    """Return a door sensor on a device of an integration, named plainly."""
    entry = MockConfigEntry(domain=domain)
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={(domain, "1")},
        name="Front",
    )
    return (
        er.async_get(hass)
        .async_get_or_create(
            "binary_sensor",
            domain,
            "door",
            config_entry=entry,
            device_id=device.id,
            suggested_object_id="front_door",
        )
        .entity_id
    )


async def test_a_device_of_a_car_integration_is_no_part_of_the_building(
    hass: HomeAssistant, caplog: pytest.LogCaptureFixture
) -> None:
    """Test the integration of an entity's device says it is a car's.

    Nothing in its name says so: only its config entry does. Reading it
    reports no deprecation of the device registry.
    """
    assert is_not_of_the_building(hass, _door_on_a_device_of(hass, "tessie"))
    assert "Detected that custom integration" not in caplog.text


async def test_a_device_of_another_integration_is_of_the_building(
    hass: HomeAssistant, caplog: pytest.LogCaptureFixture
) -> None:
    """Test a door on a device of any other integration is the house's."""
    assert not is_not_of_the_building(hass, _door_on_a_device_of(hass, "zha"))
    assert "Detected that custom integration" not in caplog.text


async def test_a_child_device_is_described_by_its_parent(
    hass: HomeAssistant, caplog: pytest.LogCaptureFixture
) -> None:
    """Test the model and maker of a child device are its parent's.

    A child device has neither: reading them is a deprecation warning, and
    an error from Home Assistant 2027.9.
    """
    entry = MockConfigEntry(domain="zha")
    entry.add_to_hass(hass)
    device_registry = dr.async_get(hass)
    parent = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("zha", "1")},
        name="Kitchen",
        model="Washing machine",
    )
    child = device_registry.async_get_or_create_child(
        config_entry_id=entry.entry_id,
        identifiers={("zha", "1-door")},
        name="Kitchen door",
        parent_device_id=parent.id,
    )
    door = er.async_get(hass).async_get_or_create(
        "binary_sensor",
        "zha",
        "door",
        config_entry=entry,
        device_id=child.id,
        suggested_object_id="kitchen_door",
    )

    assert is_not_of_the_building(hass, door.entity_id)
    assert "ChildDeviceEntry" not in caplog.text
