"""Tests for discovery over SSDP, from announcement to the integration's own flow.

The path after the card is the one zeroconf takes, tested in `test_flow.py`.
These are about what SSDP does differently: a device is its UDN, it answers
on a service per type, and the hand-off is an SSDP one.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from dataclasses import replace
import json
import sys
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant import loader
from homeassistant.config_entries import SOURCE_IGNORE, SOURCE_SSDP
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers.discovery_flow import DiscoveryKey

import custom_components
from custom_components.spook.const import DOMAIN

from .conftest import fake_install
from .helpers import fixtures, ssdp_info

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator
    from pathlib import Path

    from homeassistant.components.marketplace.repositories.base import Repository
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.marketplace.conftest import AddRepository

    from .conftest import Discovery

CCU = ssdp_info(fixtures("homematicip_local", "matches", "ssdp")[0])
UDN = "uuid:upnp-BasicDevice-1_0-3014F711A0001F0123456789"
CCU_UNIQUE_ID = f"homematicip_local:{UDN.lower()}"

# The same CCU, answering a search for its device type instead.
CCU_BASIC = replace(
    CCU,
    ssdp_st="urn:schemas-upnp-org:device:Basic:1",
    ssdp_usn=f"{UDN}::urn:schemas-upnp-org:device:Basic:1",
)

# What Homematic(IP) Local does with an SSDP announcement: an ID from the
# serial at the end of the description, then its own setup.
_FAKE_CONFIG_FLOW = '''
"""Config flow of the Homematic(IP) Local stand-in."""

from homeassistant.config_entries import ConfigFlow


class HomematicStandInFlow(ConfigFlow, domain="homematicip_local"):
    """Handle a discovered CCU."""

    async def async_step_ssdp(self, discovery_info):
        """Take the CCU."""
        await self.async_set_unique_id(discovery_info.upnp["modelDescription"][-10:])
        self._abort_if_unique_id_configured()
        return await self.async_step_central()

    async def async_step_central(self, user_input=None):
        """Ask for the CCU's credentials."""
        return self.async_show_form(step_id="central")
'''


@pytest.fixture
def drop_homematic(
    hass: HomeAssistant, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Callable[[], None]]:
    """Return what puts the Homematic(IP) Local stand-in into `custom_components`."""
    folder = tmp_path / "custom_components"
    monkeypatch.setattr(
        custom_components, "__path__", [*custom_components.__path__, str(folder)]
    )

    def _drop() -> None:
        integration = folder / "homematicip_local"
        integration.mkdir(parents=True)
        (integration / "__init__.py").write_text('"""Stand-in."""\n')
        (integration / "config_flow.py").write_text(_FAKE_CONFIG_FLOW)
        (integration / "manifest.json").write_text(
            json.dumps(
                {
                    "domain": "homematicip_local",
                    "name": "Homematic(IP) Local for OpenCCU",
                    "codeowners": [],
                    "config_flow": True,
                    "documentation": "https://github.com/SukramJ/homematicip_local",
                    "iot_class": "local_push",
                    "requirements": [],
                    "version": "2.13.0",
                    "ssdp": [
                        {
                            "manufacturer": "OpenCCU",
                            "manufacturerURL": "https://openccu.de",
                        }
                    ],
                }
            )
        )
        loader.async_clear_custom_components_cache(hass)

    yield _drop

    for module in [
        name
        for name in sys.modules
        if name.startswith("custom_components.homematicip_local")
    ]:
        del sys.modules[module]


@pytest.fixture
def homematic_repository(add_repository: AddRepository) -> Repository:
    """Return Homematic(IP) Local, in the Marketplace's default catalog."""
    return add_repository("SukramJ/homematicip_local", domain="homematicip_local")


async def test_an_openccu_gets_a_discovered_card(discovery: Discovery) -> None:
    """A CCU on SSDP shows up under Spook, keyed by its UDN."""
    await discovery.announce_ssdp(CCU)

    (flow,) = discovery.flows()
    assert flow["step_id"] == "explain"
    assert flow["context"]["unique_id"] == CCU_UNIQUE_ID
    assert flow["context"]["title_placeholders"] == {
        "device": "OpenCCU",
        "name": "Homematic(IP) Local for OpenCCU",
    }
    assert flow["context"]["discovery_key"] == DiscoveryKey(
        domain=DOMAIN, key=("ssdp", UDN), version=1
    )


async def test_a_classic_ccu_gets_no_card(discovery: Discovery) -> None:
    """An eQ-3 CCU is not what the integration asks for over SSDP."""
    await discovery.announce_ssdp(
        ssdp_info(fixtures("homematicip_local", "look_alikes", "ssdp")[0])
    )

    assert discovery.flows() == []


async def test_a_ccu_on_two_services_gets_one_card(discovery: Discovery) -> None:
    """One answer per type it is searched for: still one CCU."""
    await discovery.announce_ssdp(CCU)
    await discovery.announce_ssdp(CCU_BASIC)

    (flow,) = discovery.flows()
    assert flow["context"]["unique_id"] == CCU_UNIQUE_ID


async def test_a_ccu_that_says_goodbye_loses_its_card(discovery: Discovery) -> None:
    """One goodbye is the whole CCU, as Home Assistant hears it: gone from the page."""
    await discovery.announce_ssdp(CCU)
    await discovery.announce_ssdp(CCU_BASIC)

    await discovery.announce_ssdp(CCU, "BYEBYE")

    assert discovery.flows() == []


async def test_ignoring_a_ccu_sticks_and_taking_it_back_shows_it_again(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Ignore and un-ignore work through Spook's own key, by UDN."""
    await discovery.announce_ssdp(CCU)
    (flow,) = discovery.flows()

    await hass.config_entries.flow.async_init(
        DOMAIN,
        context={
            "source": SOURCE_IGNORE,
            "discovery_key": flow["context"]["discovery_key"],
        },
        data={"unique_id": CCU_UNIQUE_ID, "title": "OpenCCU"},
    )
    await hass.async_block_till_done()

    await discovery.announce_ssdp(CCU_BASIC)
    assert discovery.flows() == []

    (ignored,) = hass.config_entries.async_entries(DOMAIN, include_ignore=True)[1:]
    await hass.config_entries.async_remove(ignored.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert [flow["context"]["unique_id"] for flow in discovery.flows()] == [
        CCU_UNIQUE_ID
    ]


async def test_install_and_hand_off_over_ssdp(
    hass: HomeAssistant,
    discovery: Discovery,
    homematic_repository: Repository,
    drop_homematic: Callable[[], None],
) -> None:
    """The integration's own flow gets the CCU as Home Assistant's SSDP would give it."""
    fake_install(homematic_repository, drop_homematic)
    await discovery.announce_ssdp(CCU)
    (flow,) = discovery.flows()
    card = await hass.config_entries.flow.async_configure(flow["flow_id"])

    result: dict[str, Any] = await hass.config_entries.flow.async_configure(
        card["flow_id"], {}
    )
    if result["type"] is FlowResultType.SHOW_PROGRESS:
        await hass.async_block_till_done()
        result = await hass.config_entries.flow.async_configure(card["flow_id"])

    assert result["reason"] == "handed_off"
    handed_to = hass.config_entries.flow.async_get(result["next_flow"][1])
    assert handed_to["handler"] == "homematicip_local"
    assert handed_to["step_id"] == "central"
    assert handed_to["context"]["unique_id"] == "0123456789"
    assert handed_to["context"]["source"] == SOURCE_SSDP
    assert handed_to["context"]["discovery_key"] == DiscoveryKey(
        domain="ssdp", key=UDN, version=1
    )
