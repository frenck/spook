"""Tests pinning what HomeKit Bridge does with a linked sensor that is gone.

These run HomeKit Bridge's own code, not Spook's. The repair reads linked
sensors from a bridge's options, and claims something goes missing in the
Home app when one is gone. If Home Assistant ever changes either, these
fail before the repair starts telling people things that are not true.
"""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from annotationlib import Format
from inspect import signature
import logging
from typing import TYPE_CHECKING
from unittest.mock import patch

from homeassistant.components.homekit import CONFIG_SCHEMA, async_setup_entry
from homeassistant.components.homekit.accessories import HomeDriver
from homeassistant.components.homekit.iidmanager import AccessoryIIDStorage
from homeassistant.components.homekit.type_locks import Lock
from homeassistant.components.homekit.util import async_update_entries_from_yaml
from homeassistant.config_entries import SOURCE_IMPORT, SOURCE_USER
from homeassistant.helpers.json import json_dumps
import pytest
from pytest_homeassistant.common import MockConfigEntry

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import device_registry as dr, entity_registry as er


@pytest.fixture(name="hk_driver")
def fixture_hk_driver(hass: HomeAssistant) -> Iterator[HomeDriver]:
    """Return a HomeKit driver that never opens a socket.

    The accessories are real; only the parts of the HomeKit library that
    talk to the network are switched off.
    """
    # Home Assistant Core 2027.2 takes the config entry, before that its ID.
    entry = MockConfigEntry(domain="homekit", entry_id="mock_entry")
    parameters = signature(
        AccessoryIIDStorage, annotation_format=Format.STRING
    ).parameters
    takes_entry = "entry" in parameters
    iid_storage = AccessoryIIDStorage(hass, entry if takes_entry else entry.entry_id)

    with (
        patch("pyhap.accessory_driver.AsyncZeroconf"),
        patch("pyhap.accessory_driver.AccessoryEncoder"),
        patch("pyhap.accessory_driver.HAPServer.async_stop"),
        patch("pyhap.accessory_driver.HAPServer.async_start"),
        patch("pyhap.accessory_driver.AccessoryDriver.publish"),
        patch("pyhap.accessory_driver.AccessoryDriver.persist"),
    ):
        yield HomeDriver(
            hass,
            entry_id="mock_entry",
            bridge_name="HASS Bridge",
            entry_title="HASS Bridge",
            iid_storage=iid_storage,
            pincode=b"123-45-678",
            address="127.0.0.1",
            loop=hass.loop,
        )


async def _lock(
    hass: HomeAssistant, hk_driver: HomeDriver, config: dict[str, str]
) -> Lock:
    """Build the HomeKit accessory for a lock, with the given entity config."""
    hass.states.async_set("lock.front_door", "locked")
    await hk_driver.iid_storage.async_initialize()
    return Lock(hass, hk_driver, "Front door", "lock.front_door", 2, config)


async def test_a_linked_battery_sensor_that_is_gone_drops_the_battery(
    hass: HomeAssistant,
    hk_driver: HomeDriver,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test a missing linked battery sensor leaves the accessory without one.

    One warning in the log, and the Home app shows no battery at all.
    """
    caplog.set_level(logging.WARNING)
    accessory = await _lock(
        hass, hk_driver, {"linked_battery_sensor": "sensor.renamed_away"}
    )

    assert "Battery sensor state missing: sensor.renamed_away" in caplog.text
    assert accessory.linked_battery_sensor is None
    assert accessory.get_service("BatteryService") is None


async def test_a_linked_battery_sensor_that_exists_adds_the_battery(
    hass: HomeAssistant,
    hk_driver: HomeDriver,
) -> None:
    """Test the same link, to a sensor that is there, does add the battery."""
    hass.states.async_set("sensor.front_door_battery", "80")
    accessory = await _lock(
        hass, hk_driver, {"linked_battery_sensor": "sensor.front_door_battery"}
    )

    assert accessory.get_service("BatteryService") is not None


async def test_a_linked_doorbell_that_is_gone_drops_the_doorbell(
    hass: HomeAssistant,
    hk_driver: HomeDriver,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test a missing linked doorbell leaves the lock without a doorbell.

    Not even a log line for this one.
    """
    caplog.set_level(logging.WARNING)
    gone = await _lock(hass, hk_driver, {"linked_doorbell_sensor": "event.gone"})
    hass.states.async_set("event.doorbell", "unknown")
    there = await _lock(hass, hk_driver, {"linked_doorbell_sensor": "event.doorbell"})

    assert gone.get_service("Doorbell") is None
    assert there.get_service("Doorbell") is not None
    assert "event.gone" not in caplog.text


async def test_a_yaml_bridge_brings_its_entity_config_into_the_options(
    hass: HomeAssistant,
) -> None:
    """Test linked sensors from YAML end up in the options Spook reads.

    A bridge from YAML is imported once, and its YAML is copied into the
    entry's options again on every start after that.
    """
    entry = MockConfigEntry(
        domain="homekit",
        source=SOURCE_IMPORT,
        data={"name": "HASS Bridge", "port": 21064},
        options={},
    )
    entry.add_to_hass(hass)
    config = CONFIG_SCHEMA(
        {
            "homekit": {
                "name": "HASS Bridge",
                "entity_config": {
                    "lock.front_door": {
                        "linked_battery_sensor": "sensor.front_door_battery"
                    }
                },
            }
        }
    )

    async_update_entries_from_yaml(hass, config, start_import_flow=False)

    # HomeKit fills in its defaults next to it, like a low battery threshold.
    lock_config = entry.options["entity_config"]["lock.front_door"]
    assert lock_config["linked_battery_sensor"] == "sensor.front_door_battery"


async def test_a_ui_bridge_saves_the_sensors_it_linked_by_itself(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a UI bridge keeps sensors it linked by itself, in its options.

    HomeKit links a device's battery, motion and doorbell sensors to its
    accessory on every start. It means to do that on a copy, but the copy is
    shallow: an entity that already has settings of its own, like a camera
    set to copy its video, gets the link written into the bridge's options.
    Saved with them, it wins over the fresh link of the next start, also
    after that sensor was renamed.
    """
    entry = MockConfigEntry(
        domain="homekit",
        source=SOURCE_USER,
        data={"name": "HASS Bridge", "port": 21064, "advertise_ip": ["127.0.0.1"]},
        options={
            "filter": {
                "include_domains": [],
                "include_entities": ["camera.porch"],
                "exclude_domains": [],
                "exclude_entities": [],
            },
            "entity_config": {"camera.porch": {"video_codec": "copy"}},
        },
    )
    entry.add_to_hass(hass)
    device = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("demo", "porch")}
    )
    entity_registry.async_get_or_create(
        "camera",
        "demo",
        "porch_camera",
        device_id=device.id,
        suggested_object_id="porch",
    )
    entity_registry.async_get_or_create(
        "event",
        "demo",
        "porch_doorbell",
        device_id=device.id,
        suggested_object_id="porch_doorbell",
        original_device_class="doorbell",
    )
    hass.states.async_set("camera.porch", "idle")
    hass.states.async_set("event.porch_doorbell", "unknown")

    # Set up for real, up to the point HomeKit would start serving.
    with patch("homeassistant.components.homekit.HomeKit.async_start"):
        await async_setup_entry(hass, entry)
    # Pylint guesses the runtime data of another integration for this entry.
    # pylint: disable-next=no-member
    await entry.runtime_data.homekit.async_configure_accessories()

    # HomeKit linked the doorbell, in the settings it runs with. Those are
    # its own: there is no public way to them.
    # pylint: disable-next=no-member
    running = entry.runtime_data.homekit._config["camera.porch"]  # noqa: SLF001
    assert running["linked_doorbell_sensor"] == "event.porch_doorbell"

    saved = entry.options["entity_config"]["camera.porch"]

    # Home Assistant 2027.1 copies deep (home-assistant/core#196984): a new
    # link stays out of the options. One an earlier release saved stays in
    # them, so the repair still finds it there.
    if "linked_doorbell_sensor" not in saved:
        assert saved == {"video_codec": "copy"}
        return

    assert saved["linked_doorbell_sensor"] == "event.porch_doorbell"
    assert "linked_doorbell_sensor" in json_dumps(entry.as_storage_fragment)
