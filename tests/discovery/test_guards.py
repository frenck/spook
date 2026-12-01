"""Tests for when discovery stays quiet about a device."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock, patch

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.components.dhcp import DHCPData, async_index_integration_matchers
from homeassistant.components.dhcp.models import DATA_DHCP
from homeassistant.components.ssdp.const import (
    DOMAIN as SSDP_DOMAIN,
    SSDP_SCANNER,
)
from homeassistant.components.ssdp.scanner import IntegrationMatchers
from homeassistant.components.zeroconf.const import (
    DATA_DISCOVERY as ZEROCONF_DISCOVERY,
)
from homeassistant.config_entries import SOURCE_IGNORE, ConfigEntryDisabler
from homeassistant.helpers.discovery_flow import DiscoveryKey
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.service_info.dhcp import DhcpServiceInfo

from custom_components.spook.discovery import DiscoveredDevice, guards
from custom_components.spook.discovery.schema import (
    PROTOCOL_APPS,
    PROTOCOL_BLUETOOTH,
    PROTOCOL_DHCP,
    PROTOCOL_SSDP,
    PROTOCOL_ZEROCONF,
)

from .helpers import app_message, bluetooth_info, fixtures, ssdp_info, zeroconf_info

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


async def test_what_home_assistant_discovery_runs_with_decides(
    hass: HomeAssistant,
) -> None:
    """Claimed by the matchers Home Assistant's own discovery started with."""
    hass.data[ZEROCONF_DISCOVERY] = SimpleNamespace(
        zeroconf_types={"_meshtastic._tcp.local.": [{"domain": "lora_thing"}]}
    )

    assert await guards.async_reason_to_stay_quiet(hass, _device()) == (
        "the device is claimed by lora_thing"
    )


async def test_installed_before_home_assistant_discovery_knows_it(
    hass: HomeAssistant,
) -> None:
    """Installed without a restart: the card stays Spook's, for what it asks for."""
    hass.data[ZEROCONF_DISCOVERY] = SimpleNamespace(zeroconf_types={})

    with (
        patch.object(
            guards,
            "async_get_custom_components",
            AsyncMock(return_value={"meshtastic": object()}),
        ),
        patch.object(
            guards,
            "async_get_zeroconf",
            AsyncMock(
                return_value={
                    "_meshtastic._tcp.local.": [
                        {"domain": "lora_thing", "name": "nope*"},
                        {"domain": "meshtastic"},
                    ]
                }
            ),
        ),
    ):
        assert await guards.async_reason_to_stay_quiet(hass, _device()) is None


async def test_a_changed_zeroconf_falls_back_to_the_loader(
    hass: HomeAssistant,
) -> None:
    """Without the table it runs with, the one it would start with now decides."""
    hass.data[ZEROCONF_DISCOVERY] = SimpleNamespace()

    with patch.object(
        guards,
        "async_get_zeroconf",
        AsyncMock(return_value={"_meshtastic._tcp.local.": [{"domain": "lora_thing"}]}),
    ):
        assert await guards.async_reason_to_stay_quiet(hass, _device()) == (
            "the device is claimed by lora_thing"
        )


OPENCCU = {"manufacturer": "OpenCCU", "manufacturerURL": "https://openccu.de"}


def _ccu() -> DiscoveredDevice:
    """Return an OpenCCU, as discovery hands it to its guards."""
    return DiscoveredDevice(
        domain="homematicip_local",
        protocol=PROTOCOL_SSDP,
        service_info=ssdp_info(fixtures("homematicip_local", "matches", "ssdp")[0]),
    )


def _running_ssdp(
    hass: HomeAssistant, matchers: dict[str, list[dict[str, str]]]
) -> None:
    """Have Home Assistant's SSDP discovery run, with the matchers it started with."""
    integration_matchers = IntegrationMatchers()
    integration_matchers.async_setup(matchers)
    hass.data[SSDP_DOMAIN] = {
        SSDP_SCANNER: SimpleNamespace(integration_matchers=integration_matchers)
    }


async def test_an_ssdp_device_nobody_has_is_suggested(hass: HomeAssistant) -> None:
    """Home Assistant's SSDP runs, and nothing in it asks for an OpenCCU."""
    _running_ssdp(
        hass, {"dlna_dmr": [{"st": "urn:schemas-upnp-org:device:MediaRenderer:1"}]}
    )

    assert await guards.async_reason_to_stay_quiet(hass, _ccu()) is None


async def test_what_home_assistant_ssdp_runs_with_decides(hass: HomeAssistant) -> None:
    """Claimed by the matchers Home Assistant's SSDP discovery started with."""
    _running_ssdp(hass, {"ccu_thing": [OPENCCU]})

    assert await guards.async_reason_to_stay_quiet(hass, _ccu()) == (
        "the device is claimed by ccu_thing"
    )


async def test_an_ssdp_matcher_matches_the_way_home_assistant_does(
    hass: HomeAssistant,
) -> None:
    """Values exactly, keys in any case: a matcher in other words claims nothing."""
    _running_ssdp(
        hass,
        {
            "lower_case": [{"manufacturer": "openccu"}],
            "other_key_case": [{"MANUFACTURER": "OpenCCU"}],
        },
    )

    assert await guards.async_reason_to_stay_quiet(hass, _ccu()) is None


async def test_without_ssdp_running_the_loader_decides(hass: HomeAssistant) -> None:
    """Without the table it runs with, the one it would start with now decides."""
    with patch.object(
        guards,
        "async_get_ssdp",
        AsyncMock(return_value={"ccu_thing": [OPENCCU], "other": [{"st": "x"}]}),
    ):
        assert await guards.async_reason_to_stay_quiet(hass, _ccu()) == (
            "the device is claimed by ccu_thing"
        )


async def test_a_changed_ssdp_falls_back_to_the_loader(hass: HomeAssistant) -> None:
    """A moved internal of Home Assistant's SSDP is the loader's table, not an error."""
    hass.data[SSDP_DOMAIN] = {SSDP_SCANNER: SimpleNamespace()}

    with patch.object(
        guards, "async_get_ssdp", AsyncMock(return_value={"ccu_thing": [OPENCCU]})
    ):
        assert await guards.async_reason_to_stay_quiet(hass, _ccu()) == (
            "the device is claimed by ccu_thing"
        )


async def test_installed_before_home_assistant_ssdp_knows_it(
    hass: HomeAssistant,
) -> None:
    """Installed without a restart: the card stays Spook's, for what it asks for."""
    _running_ssdp(hass, {})

    with (
        patch.object(
            guards,
            "async_get_custom_components",
            AsyncMock(return_value={"homematicip_local": object()}),
        ),
        patch.object(
            guards,
            "async_get_ssdp",
            AsyncMock(return_value={"homematicip_local": [OPENCCU]}),
        ),
    ):
        assert await guards.async_reason_to_stay_quiet(hass, _ccu()) is None


async def test_installed_and_not_asking_for_it_over_ssdp(hass: HomeAssistant) -> None:
    """An installed integration that does not ask for the device is left alone."""
    _running_ssdp(hass, {})

    with (
        patch.object(
            guards,
            "async_get_custom_components",
            AsyncMock(return_value={"homematicip_local": object()}),
        ),
        patch.object(guards, "async_get_ssdp", AsyncMock(return_value={})),
    ):
        assert await guards.async_reason_to_stay_quiet(hass, _ccu()) == (
            "homematicip_local is installed already"
        )


def _bluetooth_device() -> DiscoveredDevice:
    """Return a Meshtastic radio heard over Bluetooth."""
    return DiscoveredDevice(
        domain="meshtastic",
        protocol=PROTOCOL_BLUETOOTH,
        service_info=bluetooth_info(fixtures("meshtastic", "matches", "bluetooth")[0]),
    )


MESHTASTIC_SERVICE = "6ba1b218-15a8-461f-9fa8-5dcae273eafd"


async def test_a_bluetooth_device_nobody_has_is_suggested(
    hass: HomeAssistant,
) -> None:
    """Not installed, no entry, no matcher of Home Assistant claims it."""
    with patch.object(guards, "_running_bluetooth_matchers", return_value=None):
        assert (
            await guards.async_reason_to_stay_quiet(hass, _bluetooth_device()) is None
        )


async def test_a_bluetooth_device_home_assistant_runs_a_matcher_for(
    hass: HomeAssistant,
) -> None:
    """Claimed by the matchers Home Assistant's Bluetooth discovery started with."""
    with patch.object(
        guards,
        "_running_bluetooth_matchers",
        return_value=[{"domain": "lora_thing", "service_uuid": MESHTASTIC_SERVICE}],
    ):
        assert await guards.async_reason_to_stay_quiet(hass, _bluetooth_device()) == (
            "the device is claimed by lora_thing"
        )


async def test_a_bluetooth_matcher_that_does_not_fit_claims_nothing(
    hass: HomeAssistant,
) -> None:
    """Home Assistant's own matcher decides, connectable and all."""
    with patch.object(
        guards,
        "_running_bluetooth_matchers",
        return_value=[
            {
                "domain": "lora_thing",
                "service_uuid": MESHTASTIC_SERVICE,
                "local_name": "LoRa*",
            },
            {
                "domain": "uart_thing",
                "service_uuid": "6e400001-b5a3-f393-e0a9-e50e24dcca9e",
            },
        ],
    ):
        assert (
            await guards.async_reason_to_stay_quiet(hass, _bluetooth_device()) is None
        )


async def test_without_bluetooth_s_own_matchers_the_loader_decides(
    hass: HomeAssistant,
) -> None:
    """Bluetooth not set up, or moved: the matchers it would start with now."""
    with (
        patch.object(guards, "_running_bluetooth_matchers", return_value=None),
        patch.object(
            guards,
            "async_get_bluetooth",
            AsyncMock(
                return_value=[
                    {"domain": "lora_thing", "service_uuid": MESHTASTIC_SERVICE}
                ]
            ),
        ),
    ):
        assert await guards.async_reason_to_stay_quiet(hass, _bluetooth_device()) == (
            "the device is claimed by lora_thing"
        )


def test_bluetooth_s_own_matchers_without_bluetooth() -> None:
    """No manager: nothing to read, and no error either."""
    with patch("habluetooth.get_manager", side_effect=RuntimeError("not set")):
        assert guards._running_bluetooth_matchers() is None  # noqa: SLF001  pylint: disable=protected-access


async def test_a_bluetooth_device_of_an_integration_installed_since_the_restart(
    hass: HomeAssistant,
) -> None:
    """Installed without a restart: the card stays Spook's, for what it asks for."""
    with (
        patch.object(guards, "_running_bluetooth_matchers", return_value=[]),
        patch.object(
            guards,
            "async_get_custom_components",
            AsyncMock(return_value={"meshtastic": object()}),
        ),
        patch.object(
            guards,
            "async_get_bluetooth",
            AsyncMock(
                return_value=[
                    {"domain": "meshtastic", "service_uuid": MESHTASTIC_SERVICE}
                ]
            ),
        ),
    ):
        assert (
            await guards.async_reason_to_stay_quiet(hass, _bluetooth_device()) is None
        )


async def test_a_bluetooth_device_an_installed_integration_does_not_ask_for(
    hass: HomeAssistant,
) -> None:
    """Installed, and its own matchers do not take the device: not Spook's to push."""
    with (
        patch.object(guards, "_running_bluetooth_matchers", return_value=[]),
        patch.object(
            guards,
            "async_get_custom_components",
            AsyncMock(return_value={"meshtastic": object()}),
        ),
        patch.object(guards, "async_get_bluetooth", AsyncMock(return_value=[])),
    ):
        assert await guards.async_reason_to_stay_quiet(hass, _bluetooth_device()) == (
            "meshtastic is installed already"
        )


def _plug() -> DiscoveredDevice:
    """Return a made-up plug that asked for an address, as the guards get it."""
    return DiscoveredDevice(
        domain="ghost_plug",
        protocol=PROTOCOL_DHCP,
        service_info=DhcpServiceInfo(
            ip="192.168.1.20", hostname="ghost-plug", macaddress="02deadbeef01"
        ),
    )


def _dhcp_running(hass: HomeAssistant, matchers: list[dict[str, Any]]) -> None:
    """Start Home Assistant's DHCP discovery's table with these matchers."""
    hass.data[DATA_DHCP] = DHCPData(
        integration_matchers=async_index_integration_matchers(matchers)
    )


async def test_a_plug_nobody_has_is_suggested(hass: HomeAssistant) -> None:
    """Over DHCP the same as over zeroconf."""
    _dhcp_running(hass, [{"domain": "printer", "hostname": "printer*"}])

    assert await guards.async_reason_to_stay_quiet(hass, _plug()) is None


async def test_a_plug_dhcp_discovery_gives_another_integration(
    hass: HomeAssistant,
) -> None:
    """Claimed the way Home Assistant reads a block: by its first six characters."""
    _dhcp_running(hass, [{"domain": "socket_thing", "macaddress": "02DEAD9*"}])

    assert await guards.async_reason_to_stay_quiet(hass, _plug()) == (
        "the device is claimed by socket_thing"
    )


async def test_a_changed_dhcp_falls_back_to_the_loader(hass: HomeAssistant) -> None:
    """Without the table it runs with, the one it would start with now decides."""
    with patch.object(
        guards,
        "async_get_dhcp",
        AsyncMock(return_value=[{"domain": "socket_thing", "macaddress": "02DEAD*"}]),
    ):
        assert await guards.async_reason_to_stay_quiet(hass, _plug()) == (
            "the device is claimed by socket_thing"
        )


async def test_a_plug_an_integration_has_already_is_left_to_it(
    hass: HomeAssistant,
) -> None:
    """An integration that follows its own devices over DHCP has this one."""
    _dhcp_running(hass, [{"domain": "socket_thing", "registered_devices": True}])
    entry = MockConfigEntry(domain="socket_thing")
    entry.add_to_hass(hass)
    dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        connections={(dr.CONNECTION_NETWORK_MAC, "02:de:ad:be:ef:01")},
    )

    assert await guards.async_reason_to_stay_quiet(hass, _plug()) == (
        "the device is claimed by socket_thing"
    )


async def test_a_plug_known_to_an_integration_that_does_not_follow_it(
    hass: HomeAssistant,
) -> None:
    """A router that lists every client does not have the plug covered."""
    _dhcp_running(hass, [{"domain": "socket_thing", "registered_devices": True}])
    entry = MockConfigEntry(domain="router_thing")
    entry.add_to_hass(hass)
    dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        connections={(dr.CONNECTION_NETWORK_MAC, "02:de:ad:be:ef:01")},
    )

    assert await guards.async_reason_to_stay_quiet(hass, _plug()) is None


@pytest.mark.parametrize(
    ("own_matchers", "reason"),
    [
        ([{"domain": "ghost_plug", "macaddress": "02DEAD*"}], None),
        (
            [{"domain": "ghost_plug", "hostname": "other*"}],
            "ghost_plug is installed already",
        ),
    ],
    ids=["it asks for the plug", "it does not ask for the plug"],
)
async def test_a_plug_installed_before_dhcp_discovery_knows_it(
    hass: HomeAssistant, own_matchers: list[dict[str, Any]], reason: str | None
) -> None:
    """The card stays Spook's until the restart, for what the integration asks for."""
    _dhcp_running(hass, [])

    with (
        patch.object(
            guards,
            "async_get_custom_components",
            AsyncMock(return_value={"ghost_plug": object()}),
        ),
        patch.object(guards, "async_get_dhcp", AsyncMock(return_value=own_matchers)),
    ):
        assert await guards.async_reason_to_stay_quiet(hass, _plug()) == reason


async def test_an_installed_integration_for_an_app_without_memory_stays_quiet(
    hass: HomeAssistant,
) -> None:
    """Spook reloaded: which were there when Home Assistant started is unknown.

    Quiet is the safe side: Home Assistant may well have read the message.
    """
    device = DiscoveredDevice(
        domain="ranzenpost",
        protocol=PROTOCOL_APPS,
        service_info=app_message(fixtures("ranzenpost", "matches", "apps")[0])[1],
    )

    with patch.object(
        guards,
        "async_get_custom_components",
        AsyncMock(return_value={"ranzenpost": object()}),
    ):
        assert await guards.async_reason_to_stay_quiet(hass, device) == (
            "ranzenpost is installed already"
        )


async def test_an_app_whose_message_the_integration_has_stays_quiet(
    hass: HomeAssistant,
) -> None:
    """The integration's own flow has the message: its card is the one to show."""
    device = DiscoveredDevice(
        domain="ranzenpost",
        protocol=PROTOCOL_APPS,
        service_info=app_message(fixtures("ranzenpost", "matches", "apps")[0])[1],
    )
    flows = [
        {
            "context": {
                "discovery_key": DiscoveryKey(domain="hassio", key="another", version=1)
            }
        },
        {"context": {"discovery_key": device.handoff_discovery_key}},
    ]

    with patch.object(
        hass.config_entries.flow, "async_progress_by_handler", return_value=flows
    ) as progress:
        assert await guards.async_reason_to_stay_quiet(hass, device) == (
            "ranzenpost has a flow for the app's message already"
        )

    progress.assert_called_with("ranzenpost", match_context={"source": "hassio"})

    with patch.object(
        hass.config_entries.flow, "async_progress_by_handler", return_value=flows[:1]
    ):
        assert await guards.async_reason_to_stay_quiet(hass, device) is None
