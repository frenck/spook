"""Tests for the Spook cloud switches."""

from __future__ import annotations

from pathlib import Path
import subprocess
import sys
from typing import TYPE_CHECKING
from unittest.mock import MagicMock

from pytest_homeassistant.common import MockConfigEntry, MockEntityPlatform

from homeassistant.components.switch import DOMAIN as SWITCH_DOMAIN
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    label_registry as lr,
)

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.cloud.switch import (
    SWITCHES,
    HomeAssistantCloudSpookSwitchEntity,
)
from custom_components.spook.xray.model import async_overview, async_read_model

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

REPOSITORY_ROOT = Path(__file__).parents[3]


def test_loading_the_platform_leaves_the_cloud_integration_alone() -> None:
    """Test importing the cloud switches does not import the cloud integration.

    It is imported for every house at startup, on the single import thread,
    and the cloud integration brings Alexa, Google Assistant and camera with
    it. A house that does not use the cloud should not pay for that. #1898.

    In a fresh interpreter, because this one has long imported it for others.
    """
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import sys\n"
                "import custom_components.spook.ectoplasms.cloud.switch\n"
                "print('homeassistant.components.cloud' in sys.modules)\n"
            ),
        ],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "False"


def _spook(hass: HomeAssistant) -> MockConfigEntry:
    """Return Spook's config entry, added to Home Assistant."""
    entry = MockConfigEntry(domain=DOMAIN)
    entry.add_to_hass(hass)
    return entry


async def _async_add_the_switches(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    """Add the cloud switches the way Spook does, for a house not signed in."""
    cloud = MagicMock(is_logged_in=False, is_connected=False)
    platform = MockEntityPlatform(hass, domain=SWITCH_DOMAIN, platform_name=DOMAIN)
    platform.config_entry = entry
    await platform.async_add_entities(
        HomeAssistantCloudSpookSwitchEntity(cloud, description)
        for description in SWITCHES
    )
    await hass.async_block_till_done()


async def test_the_link_is_a_service(hass: HomeAssistant) -> None:
    """Test Home Assistant Link is a service, not a device in the house.

    Without a Cloud sign-in its switches are unavailable. As a device, X-ray
    then called it unreachable and asked for a room for it.
    """
    entry = _spook(hass)
    await _async_add_the_switches(hass, entry)

    device = dr.async_get(hass).async_get_device_by_identifier(
        (DOMAIN, "cloud"), entry.entry_id
    )
    assert device is not None
    assert device.entry_type is dr.DeviceEntryType.SERVICE

    overview = async_overview(hass, async_read_model(hass))

    assert overview["services"] == [device.id]
    assert not overview["no_room"]
    assert overview["counts"]["unavailable"] == 0


async def test_an_existing_link_keeps_what_the_person_set(
    hass: HomeAssistant,
) -> None:
    """Test the link of an earlier version becomes a service in place.

    Same device, and the room, name, labels and disabled state a person gave
    it stay.
    """
    registry = dr.async_get(hass)
    entry = _spook(hass)
    office = ar.async_get(hass).async_create("Office")
    label = lr.async_get(hass).async_create("Cloud")
    before = registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={(DOMAIN, "cloud")},
        name="Home Assistant Link",
    )
    registry.async_update_device(
        before.id,
        area_id=office.id,
        name_by_user="Nabu Casa",
        labels={label.label_id},
        disabled_by=dr.DeviceEntryDisabler.USER,
    )

    await _async_add_the_switches(hass, entry)

    after = registry.async_get_device_by_identifier((DOMAIN, "cloud"), entry.entry_id)
    assert after is not None
    assert after.id == before.id
    assert after.entry_type is dr.DeviceEntryType.SERVICE
    assert after.area_id == office.id
    assert after.name_by_user == "Nabu Casa"
    assert after.labels == {label.label_id}
    assert after.disabled_by is dr.DeviceEntryDisabler.USER
