"""Fixtures for the discovery tests.

Discovery switched on in Labs, with a listener that hears what the test says
instead of the network, and the Marketplace of the Marketplace tools' tests.
An install writes a small Meshtastic integration into `custom_components`,
the way the Marketplace would, so the hand-off meets a real config flow.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from dataclasses import dataclass, field, replace
import json
import sys
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant import loader
from homeassistant.components.labs import async_update_preview_feature
from homeassistant.components.dhcp import DHCPData, async_index_integration_matchers
from homeassistant.components.dhcp.models import DATA_DHCP
from homeassistant.components.marketplace.enums import MarketplaceSignal
from homeassistant.components.ssdp import SsdpChange
from homeassistant.components.zeroconf.const import (
    DATA_DISCOVERY as ZEROCONF_DISCOVERY,
)
from homeassistant.config_entries import ConfigEntryState
from homeassistant.setup import async_setup_component
from homeassistant.loader import async_get_dhcp, async_get_zeroconf

import custom_components
from custom_components.spook import discovery as spook_discovery
from custom_components.spook.const import DOMAIN
from custom_components.spook.discovery import PREVIEW_FEATURE, async_setup_discovery
from custom_components.spook.discovery.entries import DhcpRule, load_catalog
from custom_components.spook.discovery.listeners.dhcp import DhcpListener
from custom_components.spook.discovery.listeners.apps import AppsListener
from custom_components.spook.discovery.listeners.ssdp import SsdpListener
from custom_components.spook.discovery.listeners.zeroconf import ZeroconfListener

# The Marketplace, as the tests of Spook's Marketplace tools set it up.
from tests.ectoplasms.marketplace.conftest import (  # noqa: F401  pylint: disable=unused-import
    add_repository,
    github_token,
    marketplace,
)

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Callable, Iterator
    from pathlib import Path

    from homeassistant.components.marketplace.repositories.base import Repository
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.service_info.dhcp import DhcpServiceInfo
    from homeassistant.helpers.service_info.hassio import HassioServiceInfo
    from homeassistant.helpers.service_info.ssdp import SsdpServiceInfo
    from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo

    from custom_components.spook.discovery.entries import CatalogEntry

    from tests.ectoplasms.marketplace.conftest import AddRepository

MESHTASTIC_REPOSITORY = "meshtastic/home-assistant"

# Meshtastic has no DHCP rule in the catalog. The tests give it one, on a
# locally administered block no maker owns, so the DHCP path has a radio to
# find and an integration to hand it to.
TEST_DHCP_RULE = DhcpRule(macaddress="02DEAD*", hostname="meshtastic*")

# And VACA one on the same block, told apart by name, for a device that
# matches both, or moves from one entry to the other.
TEST_DHCP_RULE_VACA = DhcpRule(macaddress="02DEAD*", hostname="*-vaca")

# A Meshtastic integration that does what the real one does with zeroconf:
# turn away an `_http` name that is not exactly the radio's, else ask. Over
# Bluetooth it asks, by address.
_FAKE_CONFIG_FLOW = '''
"""Config flow of the Meshtastic stand-in."""

from homeassistant.config_entries import ConfigFlow


class MeshtasticStandInFlow(ConfigFlow, domain="meshtastic"):
    """Handle a discovered radio."""

    async def async_step_zeroconf(self, discovery_info):
        """Take the radio, or turn it away."""
        if discovery_info.name.startswith("Busy"):
            return self.async_abort(
                reason="busy", description_placeholders={"who": "another client"}
            )
        if discovery_info.name.startswith("Crash"):
            return {"never": "a result"}["missing"]
        if discovery_info.name.startswith("Odd"):
            return self.async_abort(reason="not_in_its_translations")
        if discovery_info.name.startswith("Twice"):
            return self.async_abort(
                reason="already_in_progress", translation_domain="homeassistant"
            )
        if discovery_info.name.startswith("Eager"):
            return self.async_create_entry(title="Radio", data={})
        await self.async_set_unique_id(discovery_info.host)
        self._abort_if_unique_id_configured()
        return await self.async_step_discovery_zeroconf_confirm()

    async def async_step_discovery_zeroconf_confirm(self, user_input=None):
        """Ask to connect, and connect once asked."""
        if user_input is not None:
            return self.async_create_entry(title="Radio", data={})
        return self.async_show_form(step_id="discovery_zeroconf_confirm")

    async def async_step_bluetooth(self, discovery_info):
        """Take the radio, by its address."""
        await self.async_set_unique_id(discovery_info.address)
        self._abort_if_unique_id_configured()
        return await self.async_step_discovery_bluetooth_confirm()

    async def async_step_discovery_bluetooth_confirm(self, user_input=None):
        """Ask to connect."""
        return self.async_show_form(step_id="discovery_bluetooth_confirm")

    async def async_step_dhcp(self, discovery_info):
        """Take a radio that asked for an address."""
        await self.async_set_unique_id(discovery_info.macaddress)
        self._abort_if_unique_id_configured()
        self.context["title_placeholders"] = {"ip": discovery_info.ip}
        return await self.async_step_discovery_dhcp_confirm()

    async def async_step_discovery_dhcp_confirm(self, user_input=None):
        """Ask to connect."""
        return self.async_show_form(step_id="discovery_dhcp_confirm")
'''

_FAKE_TRANSLATIONS = {
    "config": {
        "abort": {"busy": "The radio is talking to {who}"},
        "step": {
            "discovery_zeroconf_confirm": {"title": "Connect via TCP/IP"},
            "discovery_dhcp_confirm": {"title": "Connect to the radio"},
        },
    }
}


class HearingListener(ZeroconfListener):
    """A zeroconf listener that hears what the test announces."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        """Set up, and remember what was heard, to look at it again."""
        super().__init__(*args, **kwargs)
        self.heard: dict[tuple[str, str], ZeroconfServiceInfo] = {}
        self.listening = False

    async def async_start(self) -> None:
        """Listen, without a network."""
        self.listening = True

    async def async_stop(self) -> None:
        """Stop listening."""
        self.listening = False

    def async_look_again(self, service_type: str, name: str) -> None:
        """Hear a service again, as the network would answer once more."""
        if info := self.heard.get((service_type, name)):
            self.async_hear(info)

    def announce(self, info: ZeroconfServiceInfo) -> None:
        """Hear an announcement."""
        self.heard[(info.type, info.name)] = info
        self.async_hear(info)


class HearingSsdpListener(SsdpListener):
    """An SSDP listener that hears what the test announces."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        """Set up, not listening yet."""
        super().__init__(*args, **kwargs)
        self.listening = False

    async def async_start(self) -> None:
        """Listen, without a network."""
        self.listening = True

    async def async_stop(self) -> None:
        """Stop listening."""
        await super().async_stop()
        self.listening = False


class HearingDhcpListener(DhcpListener):
    """A DHCP listener that hears what the test says a device asked."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        """Set up, and remember what was heard, as DHCP discovery would."""
        super().__init__(*args, **kwargs)
        self.heard: dict[str, DhcpServiceInfo] = {}
        self.listening = False

    async def async_start(self) -> None:
        """Listen, without a network: no callback, no timer, only the list."""
        self._unsubscribe.append(lambda: None)
        self.listening = True

    async def async_stop(self) -> None:
        """Stop listening."""
        self.listening = False
        await super().async_stop()

    def _snapshot(self) -> list[DhcpServiceInfo]:
        """Return what was heard, as DHCP discovery keeps it."""
        return list(self.heard.values())

    def request(self, info: DhcpServiceInfo) -> None:
        """Hear a device ask for an address."""
        self.heard[info.macaddress] = info
        self.async_hear(info)


class HearingAppsListener(AppsListener):
    """An apps listener that hears what the test has the Supervisor list."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        """Set up, not listening yet."""
        super().__init__(*args, **kwargs)
        self.listening = False

    async def async_start(self) -> None:
        """Listen, without a Supervisor."""
        self.listening = True

    async def async_stop(self) -> None:
        """Stop listening."""
        await super().async_stop()
        self.listening = False

    def withdraw(self, uuid: str) -> None:
        """Have the Supervisor drop a message, as when its app stops."""
        self._gone(uuid)


@dataclass
class Discovery:
    """Discovery under test, and what the test drives it with."""

    hass: HomeAssistant
    listeners: list[HearingListener] = field(default_factory=list)
    dhcp_listeners: list[HearingDhcpListener] = field(default_factory=list)
    ssdp_listeners: list[HearingSsdpListener] = field(default_factory=list)
    apps_listeners: list[HearingAppsListener] = field(default_factory=list)

    @property
    def apps(self) -> HearingAppsListener:
        """Return the apps listener that runs now."""
        return self.apps_listeners[-1]

    async def announce_app(self, service: str, info: HassioServiceInfo) -> None:
        """Have an app leave a message with the Supervisor, and discovery read it."""
        self.apps.async_hear(service, info)
        await self.hass.async_block_till_done(wait_background_tasks=True)

    @property
    def ssdp(self) -> HearingSsdpListener:
        """Return the SSDP listener that runs now."""
        return self.ssdp_listeners[-1]

    async def announce_ssdp(self, info: SsdpServiceInfo, change: str = "ALIVE") -> None:
        """Have a device announce itself over SSDP, or say goodbye with BYEBYE."""
        self.ssdp.async_hear(info, SsdpChange[change])
        await self.hass.async_block_till_done(wait_background_tasks=True)

    @property
    def listener(self) -> HearingListener:
        """Return the listener that runs now."""
        return self.listeners[-1]

    @property
    def dhcp_listener(self) -> HearingDhcpListener:
        """Return the DHCP listener that runs now."""
        return self.dhcp_listeners[-1]

    async def request(self, info: DhcpServiceInfo) -> None:
        """Have a device ask for an address, and wait for discovery to act on it."""
        self.dhcp_listener.request(info)
        await self.hass.async_block_till_done(wait_background_tasks=True)

    async def announce(self, info: ZeroconfServiceInfo) -> None:
        """Have a device announce itself, and wait for discovery to act on it.

        Discovery decides in a background task, so the wait includes those.
        """
        self.listener.announce(info)
        await self.hass.async_block_till_done(wait_background_tasks=True)

    async def switch(self, *, enabled: bool) -> None:
        """Switch discovery in Labs."""
        await async_update_preview_feature(self.hass, DOMAIN, PREVIEW_FEATURE, enabled)
        await self.hass.async_block_till_done()

    def flows(self) -> list[dict[str, Any]]:
        """Return Spook's discovery flows in progress."""
        return [
            flow
            for flow in self.hass.config_entries.flow.async_progress_by_handler(DOMAIN)
            if flow["context"]["source"] == "integration_discovery"
        ]


@pytest.fixture
async def discovery(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> AsyncIterator[Discovery]:
    """Return discovery, set up and switched on, next to Spook's own entry."""
    _ = skip_dependency_setup
    assert await async_setup_component(hass, "labs", {})

    # Spook itself is there, as it is in every home this runs in. Loaded
    # already: starting a flow sets up the integration, and with it any entry
    # that is not, which is a lot more Spook than these tests are about.
    MockConfigEntry(
        domain=DOMAIN, title="Your homie", data={}, state=ConfigEntryState.LOADED
    ).add_to_hass(hass)

    # Home Assistant's own zeroconf discovery, with the matchers it started
    # with: the integrations installed before this test, and no others.
    hass.data[ZEROCONF_DISCOVERY] = SimpleNamespace(
        zeroconf_types=await async_get_zeroconf(hass)
    )
    hass.data[DATA_DHCP] = DHCPData(
        integration_matchers=async_index_integration_matchers(
            await async_get_dhcp(hass)
        )
    )

    under_test = Discovery(hass)

    def _listener(*args: Any, **kwargs: Any) -> HearingListener:
        listener = HearingListener(*args, **kwargs)
        under_test.listeners.append(listener)
        return listener

    def _dhcp_listener(*args: Any, **kwargs: Any) -> HearingDhcpListener:
        listener = HearingDhcpListener(*args, **kwargs)
        under_test.dhcp_listeners.append(listener)
        return listener

    def _catalog() -> dict[str, CatalogEntry]:
        catalog = load_catalog()
        catalog["meshtastic"] = replace(catalog["meshtastic"], dhcp=(TEST_DHCP_RULE,))
        catalog["vaca"] = replace(catalog["vaca"], dhcp=(TEST_DHCP_RULE_VACA,))
        return catalog

    def _ssdp_listener(*args: Any, **kwargs: Any) -> HearingSsdpListener:
        listener = HearingSsdpListener(*args, **kwargs)
        under_test.ssdp_listeners.append(listener)
        return listener

    monkeypatch.setattr(spook_discovery, "ZeroconfListener", _listener)

    def _apps_listener(*args: Any, **kwargs: Any) -> HearingAppsListener:
        listener = HearingAppsListener(*args, **kwargs)
        under_test.apps_listeners.append(listener)
        return listener

    monkeypatch.setattr(spook_discovery, "SsdpListener", _ssdp_listener)
    monkeypatch.setattr(spook_discovery, "DhcpListener", _dhcp_listener)
    monkeypatch.setattr(spook_discovery, "load_catalog", _catalog)
    monkeypatch.setattr(spook_discovery, "AppsListener", _apps_listener)
    unload = await async_setup_discovery(hass)
    await under_test.switch(enabled=True)

    yield under_test

    await unload()


@pytest.fixture
def drop_integration(
    hass: HomeAssistant, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Callable[[], None]]:
    """Return what puts the Meshtastic stand-in into `custom_components`.

    A folder of its own, added to the package, so the checkout stays clean.
    """
    folder = tmp_path / "custom_components"
    monkeypatch.setattr(
        custom_components, "__path__", [*custom_components.__path__, str(folder)]
    )

    def _drop() -> None:
        integration = folder / "meshtastic"
        (integration / "translations").mkdir(parents=True)
        (integration / "__init__.py").write_text('"""Stand-in."""\n')
        (integration / "config_flow.py").write_text(_FAKE_CONFIG_FLOW)
        (integration / "manifest.json").write_text(
            json.dumps(
                {
                    "domain": "meshtastic",
                    "name": "Meshtastic",
                    "codeowners": [],
                    "config_flow": True,
                    "documentation": "https://github.com/meshtastic/home-assistant",
                    "iot_class": "local_push",
                    "requirements": [],
                    "version": "0.8.0",
                    "bluetooth": [
                        {
                            "service_uuid": "6ba1b218-15a8-461f-9fa8-5dcae273eafd",
                            "connectable": True,
                        }
                    ],
                    "dhcp": [{"macaddress": "02DEAD*"}],
                    "zeroconf": [
                        "_meshtastic._tcp.local.",
                        {"type": "_http._tcp.local.", "name": "meshtastic*"},
                    ],
                }
            )
        )
        (integration / "translations" / "en.json").write_text(
            json.dumps(_FAKE_TRANSLATIONS)
        )

        # What the Marketplace does once the files are written.
        loader.async_clear_custom_components_cache(hass)

    yield _drop

    for module in [
        name for name in sys.modules if name.startswith("custom_components.meshtastic")
    ]:
        del sys.modules[module]


@pytest.fixture
def meshtastic_repository(add_repository: AddRepository) -> Repository:  # noqa: F811
    """Return Meshtastic, in the Marketplace's default catalog."""
    return add_repository(MESHTASTIC_REPOSITORY, domain="meshtastic")


def fake_install(
    repository: Repository,
    drop: Callable[[], None],
    *,
    restart: bool = False,
    error: Exception | None = None,
) -> None:
    """Stand in for the download of an install, with the progress it sends.

    Only the part that reaches GitHub. The Marketplace's own install around
    it still runs: its lock and its bookkeeping.
    """

    async def _async_install_repository(_ref: str | None) -> None:
        repository.marketplace.async_dispatch(
            MarketplaceSignal.REPOSITORY_INSTALL_PROGRESS,
            {"repository": repository.data.full_name, "progress": 30},
        )
        if error is not None:
            raise error

        drop()
        repository.data.installed = True
        repository.pending_restart = restart
        repository.marketplace.async_dispatch(
            MarketplaceSignal.REPOSITORY_INSTALL_PROGRESS,
            {"repository": repository.data.full_name, "progress": False},
        )

    # The method of this one repository, not of every repository of its kind.
    # pylint: disable-next=protected-access
    repository._async_install_repository = _async_install_repository  # noqa: SLF001
