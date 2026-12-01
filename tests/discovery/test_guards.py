"""Tests for when discovery stays quiet about a device."""

from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import AsyncMock, patch

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.config_entries import SOURCE_IGNORE, ConfigEntryDisabler

from custom_components.spook.discovery import DiscoveredDevice, guards
from custom_components.spook.discovery.schema import PROTOCOL_ZEROCONF

from .helpers import fixtures, zeroconf_info

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


def _device() -> DiscoveredDevice:
    """Return a Meshtastic radio, as discovery hands it to its guards."""
    return DiscoveredDevice(
        domain="meshtastic",
        protocol=PROTOCOL_ZEROCONF,
        service_info=zeroconf_info(fixtures("meshtastic", "matches")[0]),
    )


async def test_a_device_nobody_has_is_suggested(hass: HomeAssistant) -> None:
    """Not installed, no entry, nobody claims it: that is what discovery is for."""
    assert await guards.async_reason_to_stay_quiet(hass, _device()) is None


@pytest.mark.parametrize(
    "entry",
    [
        MockConfigEntry(domain="meshtastic"),
        MockConfigEntry(domain="meshtastic", source=SOURCE_IGNORE),
        MockConfigEntry(domain="meshtastic", disabled_by=ConfigEntryDisabler.USER),
    ],
    ids=["set up", "ignored", "disabled"],
)
async def test_any_entry_of_the_integration_is_reason_enough(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    """Somebody already decided about the integration."""
    entry.add_to_hass(hass)

    assert await guards.async_reason_to_stay_quiet(hass, _device()) == (
        "meshtastic has a config entry already"
    )


async def test_an_installed_integration_is_reason_enough(hass: HomeAssistant) -> None:
    """Home Assistant's own discovery takes it from there."""
    with patch.object(
        guards,
        "async_get_custom_components",
        AsyncMock(return_value={"meshtastic": object()}),
    ):
        assert await guards.async_reason_to_stay_quiet(hass, _device()) == (
            "meshtastic is installed already"
        )


async def test_a_device_another_integration_claims_is_left_to_it(
    hass: HomeAssistant,
) -> None:
    """Home Assistant's own card is always the better answer."""
    with patch.object(
        guards,
        "async_get_zeroconf",
        AsyncMock(return_value={"_meshtastic._tcp.local.": [{"domain": "lora_thing"}]}),
    ):
        assert await guards.async_reason_to_stay_quiet(hass, _device()) == (
            "the device is claimed by lora_thing"
        )
