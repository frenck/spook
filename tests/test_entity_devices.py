"""Tests for the devices Spook adds its entities to."""

from __future__ import annotations

from dataclasses import asdict
from typing import TYPE_CHECKING

import pytest

from homeassistant.helpers.device_registry import DeviceEntryType
from homeassistant.loader import async_get_integration

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.happiness.entity import HappinessSpookEntity
from custom_components.spook.ectoplasms.homeassistant.entity import (
    HomeAssistantSpookEntity,
)
from custom_components.spook.ectoplasms.repairs.entity import RepairsSpookEntity
from custom_components.spook.entity import SpookEntityDescription

from tests.documentation_helpers import REFERRAL, page

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


DOCUMENTATION = "https://spook.boo/"

DEVICES = [
    (
        HomeAssistantSpookEntity,
        "Home Assistant",
        "https://spook.boo/devices-entities",
    ),
    (RepairsSpookEntity, "Repairs", "https://spook.boo/repairs"),
    (HappinessSpookEntity, "Happiness", "https://spook.boo/happiness"),
]


@pytest.mark.parametrize(("entity_class", "name", "documentation_url"), DEVICES)
async def test_device_is_spooks_and_runs_its_version(
    hass: HomeAssistant,
    entity_class: type[
        HomeAssistantSpookEntity | RepairsSpookEntity | HappinessSpookEntity
    ],
    name: str,
    documentation_url: str,
) -> None:
    """Test the device says Spook made it, and shows Spook's version.

    It used to say Home Assistant made it, and showed Home Assistant's version
    as its firmware, while Spook is what puts it there.
    """
    integration = await async_get_integration(hass, DOMAIN)
    entity = entity_class(SpookEntityDescription(key="test"))
    entity.hass = hass

    # Home Assistant 2026.12 made the device info a dataclass, and reading it
    # as the dict it was before is deprecated.
    device_info = entity.device_info
    if not isinstance(device_info, dict):
        device_info = asdict(device_info)

    assert device_info["manufacturer"] == "Spook 👻"
    assert device_info["name"] == name
    assert device_info["sw_version"] == str(integration.version)
    assert device_info["configuration_url"] == documentation_url + REFERRAL
    assert device_info["entry_type"] is DeviceEntryType.SERVICE


@pytest.mark.parametrize(("entity_class", "name", "documentation_url"), DEVICES)
def test_device_links_to_a_page_that_exists(
    entity_class: type[
        HomeAssistantSpookEntity | RepairsSpookEntity | HappinessSpookEntity
    ],
    name: str,
    documentation_url: str,
) -> None:
    """Test the link on the device leads to a page the site serves.

    A page renamed or not written yet reads fine on the device, and lands on
    the site's not found page.
    """
    assert documentation_url.startswith(DOCUMENTATION), name
    assert page(documentation_url.removeprefix(DOCUMENTATION)) is not None, (
        entity_class.__name__
    )
