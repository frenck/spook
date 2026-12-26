"""Tests for discovery from announcement to the integration's own flow.

Through Home Assistant's own flow manager, its own Marketplace and its own
loader. Only the network and GitHub are stood in for.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

import asyncio
from dataclasses import replace
from datetime import timedelta
from ipaddress import ip_address
import json
from pathlib import Path
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed
from zeroconf import ServiceStateChange

from homeassistant.components.marketplace.const import CONF_WARNING_ACCEPTED
from homeassistant.components.marketplace.exceptions import MarketplaceError
from homeassistant.components.zeroconf.const import (
    DATA_DISCOVERY as ZEROCONF_DISCOVERY,
)
from homeassistant.const import EVENT_HOMEASSISTANT_STARTED
from homeassistant.core import CoreState
from homeassistant.config_entries import (
    SOURCE_DHCP,
    SOURCE_IGNORE,
    SOURCE_ZEROCONF,
    FlowType,
)
from homeassistant.data_entry_flow import (
    EVENT_DATA_ENTRY_FLOW_PROGRESS_UPDATE,
    FlowResultType,
)
from homeassistant.helpers.discovery_flow import DiscoveryKey
from homeassistant.helpers.service_info.dhcp import DhcpServiceInfo
from homeassistant.loader import async_get_zeroconf
from homeassistant.util import dt as dt_util

import custom_components
from custom_components.spook.const import DOMAIN
from custom_components.spook import discovery as spook_discovery
from custom_components.spook.base.settings import (
    DISCOVERY,
    LOW_BATTERY_LEVEL,
    async_get_settings,
)
from custom_components.spook.discovery import (
    DATA_DISCOVERY,
    HANDOFF_SETTLE_SECONDS,
    DiscoveredDevice,
    async_setup_discovery,
)

from tests.documentation_helpers import REFERRAL

from .conftest import HearingListener, fake_install
from .helpers import fixtures, zeroconf_info

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.components.marketplace.base import MarketplaceManager
    from homeassistant.components.marketplace.repositories.base import Repository
    from homeassistant.core import Event, HomeAssistant

    from .conftest import Discovery

MANIFEST = Path(__file__).parents[2] / "custom_components" / "spook" / "manifest.json"

RADIO = zeroconf_info(fixtures("meshtastic", "matches")[0])
RADIO_WEB = zeroconf_info(fixtures("meshtastic", "matches")[1])
RADIO_UNIQUE_ID = "zeroconf:meshtastic.local."

# A radio on the block the tests give Meshtastic a DHCP rule for.
RADIO_REQUEST = DhcpServiceInfo(
    ip="192.168.1.30", hostname="meshtastic-radio", macaddress="02deadbeef01"
)
RADIO_REQUEST_UNIQUE_ID = "dhcp:02deadbeef01"
OTHER_RADIO = replace(
    RADIO,
    name="Other._meshtastic._tcp.local.",
    hostname="Other.local.",
    ip_address=ip_address("192.168.1.88"),
)


async def _open_card(hass: HomeAssistant, discovery: Discovery) -> dict[str, Any]:
    """Announce the radio, and return its card's flow as the dialog opens it."""
    await discovery.announce(RADIO)
    (flow,) = discovery.flows()
    return await hass.config_entries.flow.async_configure(flow["flow_id"])


def _settle(hass: HomeAssistant) -> None:
    """Let the time pass after which a closed hand-off gets another look."""
    async_fire_time_changed(
        hass, dt_util.utcnow() + timedelta(seconds=HANDOFF_SETTLE_SECONDS + 1)
    )


async def _through_progress(hass: HomeAssistant, flow_id: str) -> dict[str, Any]:
    """Submit a step that runs a job, and return what comes after its progress.

    A job with nothing to wait for is done before the progress shows.
    """
    result = await hass.config_entries.flow.async_configure(flow_id, {})
    if result["type"] is not FlowResultType.SHOW_PROGRESS:
        return result

    await hass.async_block_till_done()
    return await hass.config_entries.flow.async_configure(flow_id)


def test_spook_never_becomes_a_single_entry_integration() -> None:
    """With `single_config_entry`, one ignored card would end discovery for good.

    Home Assistant then aborts every flow of Spook that is not started by a
    person while any entry, an ignored one included, exists.
    """
    assert "single_config_entry" not in json.loads(MANIFEST.read_text())


async def test_a_device_gets_a_discovered_card(discovery: Discovery) -> None:
    """A radio on the network shows up under Spook, next to Spook's own entry."""
    await discovery.announce(RADIO)

    (flow,) = discovery.flows()
    assert flow["step_id"] == "explain"
    assert flow["context"]["unique_id"] == RADIO_UNIQUE_ID
    assert flow["context"]["title_placeholders"] == {
        "device": "Meshtastic radio",
        "name": "Meshtastic",
    }
    assert flow["context"]["discovery_key"] == DiscoveryKey(
        domain=DOMAIN,
        key=(
            "zeroconf",
            "_meshtastic._tcp.local.",
            "Meshtastic._meshtastic._tcp.local.",
        ),
        version=1,
    )


async def test_the_card_explains(hass: HomeAssistant, discovery: Discovery) -> None:
    """The first step says what was found, by whom, and where to look."""
    result = await _open_card(hass, discovery)

    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "explain"
    assert result["description_placeholders"] == {
        "device": "Meshtastic radio",
        "name": "Meshtastic",
        "author": "meshtastic",
        "repository_url": f"https://github.com/meshtastic/home-assistant{REFERRAL}",
        "marketplace_url": (
            "/marketplace/_my_redirect/marketplace_repository"
            "?owner=meshtastic&repository=home-assistant&category=integration"
        ),
        "documentation_url": f"https://spook.boo/discovery{REFERRAL}",
    }


async def test_a_look_alike_gets_no_card(discovery: Discovery) -> None:
    """A web server named like the radio is not the radio."""
    await discovery.announce(zeroconf_info(fixtures("meshtastic", "look_alikes")[0]))

    assert discovery.flows() == []


async def test_a_device_that_repeats_itself_gets_one_card(
    discovery: Discovery,
) -> None:
    """Devices announce themselves again and again. One card is plenty."""
    await discovery.announce(RADIO)
    await discovery.announce(replace(RADIO, port=4404))

    assert len(discovery.flows()) == 1


async def test_a_device_with_two_services_gets_one_card(
    discovery: Discovery,
) -> None:
    """The radio announces itself and its web server: still one radio."""
    await discovery.announce(RADIO)
    await discovery.announce(RADIO_WEB)

    (flow,) = discovery.flows()
    assert flow["context"]["unique_id"] == RADIO_UNIQUE_ID


async def test_ignoring_a_device_covers_all_its_services(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """One Ignore for the radio, whichever service brought it up."""
    await discovery.announce(RADIO_WEB)
    (flow,) = discovery.flows()

    await hass.config_entries.flow.async_init(
        DOMAIN,
        context={
            "source": SOURCE_IGNORE,
            "discovery_key": flow["context"]["discovery_key"],
        },
        data={"unique_id": RADIO_UNIQUE_ID, "title": "Meshtastic radio"},
    )
    await hass.async_block_till_done()

    await discovery.announce(RADIO)

    assert discovery.flows() == []


async def test_taking_ignore_back_finds_the_device_on_its_other_service(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Ignored on the radio's own service, which left: its web server brings it back.

    The web server announced itself before Ignore, so Home Assistant did not
    add it to what the ignored entry remembers.
    """
    await discovery.announce(RADIO)
    await discovery.announce(RADIO_WEB)
    (flow,) = discovery.flows()
    await hass.config_entries.flow.async_init(
        DOMAIN,
        context={
            "source": SOURCE_IGNORE,
            "discovery_key": flow["context"]["discovery_key"],
        },
        data={"unique_id": RADIO_UNIQUE_ID, "title": "Meshtastic radio"},
    )
    await hass.async_block_till_done()
    discovery.listener.async_service_update(
        None, RADIO.type, RADIO.name, ServiceStateChange.Removed
    )
    del discovery.listener.heard[(RADIO.type, RADIO.name)]

    (ignored,) = hass.config_entries.async_entries(DOMAIN, include_ignore=True)[1:]
    await hass.config_entries.async_remove(ignored.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)

    (flow,) = discovery.flows()
    assert flow["context"]["unique_id"] == RADIO_UNIQUE_ID


async def test_taking_ignore_back_on_the_integration_finds_the_other_service(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """Ignored on the integration's own card, its service left: the web server stays.

    The integration's entry has an ID of its own, an address here, so the
    radio is found again by its integration.
    """
    fake_install(meshtastic_repository, drop_integration)
    card = await _open_card(hass, discovery)
    result = await _through_progress(hass, card["flow_id"])
    handed_to = hass.config_entries.flow.async_get(result["next_flow"][1])
    await discovery.announce(RADIO_WEB)

    await hass.config_entries.flow.async_init(
        "meshtastic",
        context={
            "source": SOURCE_IGNORE,
            "discovery_key": handed_to["context"]["discovery_key"],
        },
        data={"unique_id": handed_to["context"]["unique_id"], "title": "Radio"},
    )
    await hass.async_block_till_done()
    discovery.listener.async_service_update(
        None, RADIO.type, RADIO.name, ServiceStateChange.Removed
    )
    del discovery.listener.heard[(RADIO.type, RADIO.name)]

    (ignored,) = hass.config_entries.async_entries("meshtastic", include_ignore=True)
    await hass.config_entries.async_remove(ignored.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)

    (flow,) = discovery.flows()
    assert flow["context"]["unique_id"] == RADIO_UNIQUE_ID


async def test_the_hand_off_gets_what_the_device_said_last(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """A radio that moved while its card was open is handed over where it is now."""
    fake_install(meshtastic_repository, drop_integration)
    card = await _open_card(hass, discovery)
    moved = replace(RADIO, ip_address=ip_address("192.168.1.78"), port=4404)
    await discovery.announce(moved)
    await discovery.announce(RADIO_WEB)

    result = await _through_progress(hass, card["flow_id"])

    handed_to = hass.config_entries.flow.async_get(result["next_flow"][1])
    assert handed_to["context"]["unique_id"] == "192.168.1.78"


async def test_a_card_stays_while_the_device_is_there_on_another_service(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """The radio's own service leaves, its web server stays: so does the card.

    The hand-off then gets what the service that is still there said.
    """
    fake_install(meshtastic_repository, drop_integration)
    await discovery.announce(RADIO)
    await discovery.announce(RADIO_WEB)
    discovery.listener.async_service_update(
        None, RADIO.type, RADIO.name, ServiceStateChange.Removed
    )
    await hass.async_block_till_done()

    # Not opened yet, so nothing protects it but the radio still being there.
    (card,) = discovery.flows()
    await hass.config_entries.flow.async_configure(card["flow_id"])
    result = await _through_progress(hass, card["flow_id"])

    handed_to = hass.config_entries.flow.async_get(result["next_flow"][1])
    assert handed_to["context"]["discovery_key"].key == (RADIO_WEB.type, RADIO_WEB.name)


async def test_no_second_card_while_the_integration_has_the_device(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """Handed over and not set up yet: the integration's own card is the one."""
    fake_install(meshtastic_repository, drop_integration)
    card = await _open_card(hass, discovery)
    result = await _through_progress(hass, card["flow_id"])

    await discovery.announce(RADIO)
    assert discovery.flows() == []

    # Off and on again leaves that card alone, and Spook knows it.
    await discovery.switch(enabled=False)
    await discovery.switch(enabled=True)
    await discovery.announce(RADIO)
    assert discovery.flows() == []

    # Once that card is gone, unanswered, the device is Spook's again.
    hass.config_entries.flow.async_abort(result["next_flow"][1])
    await discovery.announce(RADIO)
    assert len(discovery.flows()) == 1


async def test_a_goodbye_while_home_assistant_starts_brings_no_card(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Home Assistant holds cards back until it started. A goodbye still counts."""
    hass.set_state(CoreState.starting)
    await discovery.announce(RADIO)
    discovery.listener.async_service_update(
        None, RADIO.type, RADIO.name, ServiceStateChange.Removed
    )

    hass.set_state(CoreState.running)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert discovery.flows() == []


async def test_ignoring_sticks_and_taking_it_back_shows_the_card_again(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Ignore and un-ignore work through Spook's own discovery key."""
    await discovery.announce(RADIO)
    (flow,) = discovery.flows()

    # What the Ignore button does.
    await hass.config_entries.flow.async_init(
        DOMAIN,
        context={
            "source": SOURCE_IGNORE,
            "discovery_key": flow["context"]["discovery_key"],
        },
        data={"unique_id": RADIO_UNIQUE_ID, "title": "Meshtastic radio"},
    )
    await hass.async_block_till_done()
    (ignored,) = hass.config_entries.async_entries(DOMAIN, include_ignore=True)[1:]
    assert ignored.source == SOURCE_IGNORE

    await discovery.announce(RADIO)
    assert discovery.flows() == []

    # Taking it back is removing the ignored entry.
    await hass.config_entries.async_remove(ignored.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert [flow["context"]["unique_id"] for flow in discovery.flows()] == [
        RADIO_UNIQUE_ID
    ]


async def test_a_device_that_says_goodbye_loses_its_card(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Gone from the network, gone from the page."""
    await discovery.announce(RADIO)
    discovery.listener.async_service_update(
        None, RADIO.type, RADIO.name, ServiceStateChange.Removed
    )
    await hass.async_block_till_done()

    assert discovery.flows() == []


async def test_a_goodbye_while_deciding_brings_no_card(
    hass: HomeAssistant,
    discovery: Discovery,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A device that leaves while Spook still decides about it gets no card."""
    decide = asyncio.Event()

    async def _async_slow_guard(_hass: HomeAssistant, candidates: Any) -> Any:
        await decide.wait()
        return candidates

    monkeypatch.setattr(spook_discovery, "async_candidates_to_offer", _async_slow_guard)
    discovery.listener.announce(RADIO)
    await asyncio.sleep(0)
    discovery.listener.async_service_update(
        None, RADIO.type, RADIO.name, ServiceStateChange.Removed
    )
    decide.set()
    await hass.async_block_till_done(wait_background_tasks=True)

    assert discovery.flows() == []


async def test_discovery_listens_unless_somebody_switched_it_off(
    hass: HomeAssistant,
    discovery: Discovery,
) -> None:
    """On is where it starts: nobody has to go looking for a switch first."""
    assert async_get_settings(hass).switch(DISCOVERY)
    assert hass.data[DATA_DISCOVERY].enabled
    assert discovery.listener.listening


async def test_discovery_switched_off_before_the_start_stays_off(
    hass: HomeAssistant,
    discovery: Discovery,
) -> None:
    """A Spook that sets up with the switch off does not listen for a moment."""
    await discovery.switch(enabled=False)
    listeners = len(discovery.listeners)

    unload = await async_setup_discovery(hass)

    assert not hass.data[DATA_DISCOVERY].enabled
    assert len(discovery.listeners) == listeners
    await unload()


async def test_another_setting_changing_leaves_discovery_alone(
    hass: HomeAssistant,
    discovery: Discovery,
) -> None:
    """The settings tell everybody about any change: only the switch counts."""
    listener = discovery.listener

    async_get_settings(hass).async_set_numbers({LOW_BATTERY_LEVEL: 35})
    await hass.async_block_till_done()

    assert discovery.listener is listener
    assert listener.listening


async def test_a_change_that_arrives_after_the_unload_starts_nothing(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    discovery: Discovery,
) -> None:
    """A change sent out just before the unload can arrive after it.

    Nobody stops what it would start: the discovery is no longer kept.
    """
    await discovery.switch(enabled=False)
    followers: list[Any] = []
    connect = spook_discovery.async_dispatcher_connect

    def _connect(hass: HomeAssistant, signal: str, target: Any) -> Any:
        followers.append(target)
        return connect(hass, signal, target)

    # A second discovery, set up and unloaded again, with what follows the
    # settings for it kept at hand.
    monkeypatch.setattr(spook_discovery, "async_dispatcher_connect", _connect)
    unload = await async_setup_discovery(hass)
    unloaded = hass.data[DATA_DISCOVERY]
    await unload()

    async_get_settings(hass).async_set_switches({DISCOVERY: True})
    await followers[0]()
    await hass.async_block_till_done()

    assert not unloaded.enabled


async def test_switching_off_takes_the_cards_down(
    discovery: Discovery,
) -> None:
    """Off is off: no listening, no cards. On again finds them again."""
    await discovery.announce(RADIO)
    first = discovery.listener

    await discovery.switch(enabled=False)

    assert discovery.flows() == []
    assert not first.listening

    await discovery.switch(enabled=True)
    await discovery.announce(RADIO)

    assert discovery.listener.listening
    assert len(discovery.flows()) == 1


async def test_install_and_hand_off(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """Install from the card, with progress, and land in the integration's own flow."""
    fake_install(meshtastic_repository, drop_integration)
    progress: list[float] = []

    def _progress(event: Event) -> None:
        progress.append(event.data["progress"])

    hass.bus.async_listen(EVENT_DATA_ENTRY_FLOW_PROGRESS_UPDATE, _progress)
    card = await _open_card(hass, discovery)

    result = await _through_progress(hass, card["flow_id"])

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "handed_off"
    flow_type, next_flow_id = result["next_flow"]
    assert flow_type is FlowType.CONFIG_FLOW
    assert progress == [0.3]

    handed_to = hass.config_entries.flow.async_get(next_flow_id)
    assert handed_to["handler"] == "meshtastic"
    assert handed_to["step_id"] == "discovery_zeroconf_confirm"
    assert handed_to["context"]["source"] == SOURCE_ZEROCONF
    assert handed_to["context"]["discovery_key"] == DiscoveryKey(
        domain="zeroconf",
        key=(RADIO.type, RADIO.name),
        version=1,
    )


async def test_set_up_in_the_integration_s_own_flow_stays_set_up(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """The hand-off closes with an entry: the second look keeps quiet."""
    fake_install(meshtastic_repository, drop_integration)
    card = await _open_card(hass, discovery)
    result = await _through_progress(hass, card["flow_id"])

    await hass.config_entries.flow.async_configure(result["next_flow"][1], {})
    _settle(hass)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert len(hass.config_entries.async_entries("meshtastic")) == 1
    assert discovery.flows() == []


async def test_a_hand_off_closed_without_an_answer_brings_the_card_back(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """The device does not announce itself again: Spook looks again by itself."""
    fake_install(meshtastic_repository, drop_integration)
    card = await _open_card(hass, discovery)
    result = await _through_progress(hass, card["flow_id"])

    hass.config_entries.flow.async_abort(result["next_flow"][1])
    _settle(hass)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert [flow["context"]["unique_id"] for flow in discovery.flows()] == [
        RADIO_UNIQUE_ID
    ]


async def test_a_second_radio_before_the_restart(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """Home Assistant's discovery learns the integration at the next restart.

    Until then a second radio still gets Spook's card, which skips the
    install and goes straight to the integration's own flow.
    """
    fake_install(meshtastic_repository, drop_integration)
    card = await _open_card(hass, discovery)
    await _through_progress(hass, card["flow_id"])

    await discovery.announce(OTHER_RADIO)
    (flow,) = discovery.flows()
    await hass.config_entries.flow.async_configure(flow["flow_id"])
    result = await _through_progress(hass, flow["flow_id"])

    assert result["reason"] == "handed_off"
    handed_to = hass.config_entries.flow.async_get(result["next_flow"][1])
    assert handed_to["context"]["discovery_key"].key == (
        OTHER_RADIO.type,
        OTHER_RADIO.name,
    )


async def test_after_the_restart_home_assistant_takes_over(
    hass: HomeAssistant,
    discovery: Discovery,
    drop_integration: Callable[[], None],
) -> None:
    """Once Home Assistant's own discovery knows the integration, Spook is quiet."""
    drop_integration()
    hass.data[ZEROCONF_DISCOVERY].zeroconf_types = await async_get_zeroconf(hass)

    await discovery.announce(RADIO)

    assert discovery.flows() == []


async def test_an_installed_integration_ignored_and_taken_back(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """Ignored on the integration's own flow, before the restart: taken back, seen again.

    Home Assistant's own discovery does not know the integration yet, so it
    cannot look again. Spook does.
    """
    fake_install(meshtastic_repository, drop_integration)
    card = await _open_card(hass, discovery)
    result = await _through_progress(hass, card["flow_id"])
    handed_to = hass.config_entries.flow.async_get(result["next_flow"][1])

    # What the Ignore button does, on the integration's own card.
    await hass.config_entries.flow.async_init(
        "meshtastic",
        context={
            "source": SOURCE_IGNORE,
            "discovery_key": handed_to["context"]["discovery_key"],
        },
        data={"unique_id": handed_to["context"]["unique_id"], "title": "Radio"},
    )
    await hass.async_block_till_done()
    (ignored,) = hass.config_entries.async_entries("meshtastic", include_ignore=True)

    await discovery.announce(RADIO)
    _settle(hass)
    await hass.async_block_till_done(wait_background_tasks=True)
    assert discovery.flows() == []

    await hass.config_entries.async_remove(ignored.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert [flow["context"]["unique_id"] for flow in discovery.flows()] == [
        RADIO_UNIQUE_ID
    ]


async def test_a_device_the_integration_turns_away(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """Its own reason, in its own words, and no second suggestion this run."""
    fake_install(meshtastic_repository, drop_integration)
    busy = replace(RADIO, name="Busy._meshtastic._tcp.local.")
    await discovery.announce(busy)
    (flow,) = discovery.flows()
    await hass.config_entries.flow.async_configure(flow["flow_id"])

    result = await _through_progress(hass, flow["flow_id"])

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "not_accepted"
    assert result["description_placeholders"]["reason"] == (
        "The radio is talking to another client"
    )
    assert ("meshtastic", RADIO_UNIQUE_ID) in hass.data[DATA_DISCOVERY].refused


async def test_an_install_that_needs_a_restart(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """Code the loader knew already waits for a restart, and the card says so."""
    fake_install(meshtastic_repository, drop_integration, restart=True)
    card = await _open_card(hass, discovery)

    result = await _through_progress(hass, card["flow_id"])

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "restart_required"
    assert hass.config_entries.flow.async_progress_by_handler("meshtastic") == []


async def test_an_install_that_fails(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """The Marketplace's own words for why."""
    fake_install(
        meshtastic_repository,
        drop_integration,
        error=MarketplaceError("GitHub said no"),
    )
    card = await _open_card(hass, discovery)

    result = await _through_progress(hass, card["flow_id"])

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "install_failed"
    assert result["description_placeholders"]["error"] == "GitHub said no"


async def test_nobody_read_the_marketplace_warning(
    hass: HomeAssistant,
    discovery: Discovery,
    marketplace: MarketplaceManager,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """Spook does not answer the warning for anyone: it links, and waits."""
    _ = meshtastic_repository
    hass.config_entries.async_update_entry(
        marketplace.configuration.config_entry,
        data={CONF_WARNING_ACCEPTED: {}},
    )
    card = await _open_card(hass, discovery)

    result = await hass.config_entries.flow.async_configure(card["flow_id"], {})
    assert result["step_id"] == "accept_marketplace_warning"

    # Continue before it is installed.
    result = await hass.config_entries.flow.async_configure(card["flow_id"], {})
    assert result["step_id"] == "accept_marketplace_warning"
    assert result["errors"] == {"base": "not_installed"}

    # Installed in the Marketplace meanwhile.
    drop_integration()
    result = await _through_progress(hass, card["flow_id"])

    assert result["reason"] == "handed_off"
    assert meshtastic_repository.data.installed is False


async def test_without_the_marketplace_it_links(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """No Marketplace to install with: the link, and the same continue check."""
    card = await _open_card(hass, discovery)

    result = await hass.config_entries.flow.async_configure(card["flow_id"], {})

    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "install_in_marketplace"


async def test_a_changed_marketplace_becomes_the_link(
    hass: HomeAssistant,
    discovery: Discovery,
    marketplace: MarketplaceManager,
    meshtastic_repository: Repository,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A Marketplace internal that moved is a link, never a traceback."""
    _ = meshtastic_repository
    monkeypatch.delattr(type(marketplace.repositories), "get_by_full_name")
    card = await _open_card(hass, discovery)

    result = await hass.config_entries.flow.async_configure(card["flow_id"], {})

    assert result["step_id"] == "install_in_marketplace"


async def test_only_the_default_catalog_is_installed_from(
    hass: HomeAssistant,
    discovery: Discovery,
    marketplace: MarketplaceManager,
    meshtastic_repository: Repository,
) -> None:
    """A repository somebody added by hand under that name is not the one reviewed."""
    # pylint: disable-next=protected-access
    marketplace.repositories._default_repositories.discard(  # noqa: SLF001
        meshtastic_repository.data.id
    )
    card = await _open_card(hass, discovery)

    result = await hass.config_entries.flow.async_configure(card["flow_id"], {})

    assert result["step_id"] == "install_in_marketplace"


async def test_a_reason_without_words_is_passed_on_as_it_is(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """An integration that has no text for its reason still gets heard."""
    fake_install(meshtastic_repository, drop_integration)
    await discovery.announce(replace(RADIO, name="Odd._meshtastic._tcp.local."))
    (flow,) = discovery.flows()
    await hass.config_entries.flow.async_configure(flow["flow_id"])

    result = await _through_progress(hass, flow["flow_id"])

    assert result["reason"] == "not_accepted"
    assert result["description_placeholders"]["reason"] == "not_in_its_translations"


async def test_a_reason_in_home_assistant_words(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """A reason the integration takes from Home Assistant is said in those words."""
    fake_install(meshtastic_repository, drop_integration)
    await discovery.announce(replace(RADIO, name="Twice._meshtastic._tcp.local."))
    (flow,) = discovery.flows()
    await hass.config_entries.flow.async_configure(flow["flow_id"])

    result = await _through_progress(hass, flow["flow_id"])

    assert result["description_placeholders"]["reason"] == (
        "This is already being configured. Finish the existing configuration"
        " before starting again."
    )


async def test_an_integration_that_sets_itself_up(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """Nothing left to ask: Spook says it is done."""
    fake_install(meshtastic_repository, drop_integration)
    await discovery.announce(replace(RADIO, name="Eager._meshtastic._tcp.local."))
    (flow,) = discovery.flows()
    await hass.config_entries.flow.async_configure(flow["flow_id"])

    result = await _through_progress(hass, flow["flow_id"])

    assert result["reason"] == "set_up"
    assert len(hass.config_entries.async_entries("meshtastic")) == 1


async def test_an_integration_whose_flow_does_not_start(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """Installed, but its setup will not start: the card says what went wrong."""

    def _drop_without_flow() -> None:
        drop_integration()
        folder = Path(list(custom_components.__path__)[-1])
        (folder / "meshtastic" / "config_flow.py").unlink()

    fake_install(meshtastic_repository, _drop_without_flow)
    card = await _open_card(hass, discovery)

    result = await _through_progress(hass, card["flow_id"])

    assert result["reason"] == "start_failed"
    assert result["description_placeholders"]["error"]


async def test_a_device_covered_by_the_time_the_card_opens(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Things change between hearing a device and its flow starting."""
    _ = discovery
    MockConfigEntry(domain="meshtastic").add_to_hass(hass)

    result = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": "integration_discovery"},
        data=DiscoveredDevice(
            domain="meshtastic", protocol="zeroconf", service_info=RADIO
        ),
    )

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "not_needed"


async def test_a_device_for_an_entry_that_is_not_in_the_catalog(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Only what the catalog has is ever offered."""
    _ = discovery
    result = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": "integration_discovery"},
        data=DiscoveredDevice(domain="wled", protocol="zeroconf", service_info=RADIO),
    )

    assert result["reason"] == "not_needed"


async def test_an_integration_whose_flow_crashes(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """Code Spook did not write can throw anything. The card still ends with words."""
    fake_install(meshtastic_repository, drop_integration)
    await discovery.announce(replace(RADIO, name="Crash._meshtastic._tcp.local."))
    (flow,) = discovery.flows()
    await hass.config_entries.flow.async_configure(flow["flow_id"])

    result = await _through_progress(hass, flow["flow_id"])

    assert result["reason"] == "start_failed"
    assert result["description_placeholders"]["error"] == "'missing'"


async def test_an_install_that_crashes(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """An error the Marketplace does not know either still ends the install."""
    fake_install(meshtastic_repository, drop_integration, error=RuntimeError())
    card = await _open_card(hass, discovery)

    result = await _through_progress(hass, card["flow_id"])

    assert result["reason"] == "install_failed"
    assert result["description_placeholders"]["error"] == "RuntimeError"


async def test_installed_meanwhile_skips_the_install(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """Installed in the Marketplace while the card was open: straight to its setup."""
    card = await _open_card(hass, discovery)
    drop_integration()

    result = await _through_progress(hass, card["flow_id"])

    assert result["reason"] == "handed_off"
    assert meshtastic_repository.data.installed is False


async def test_installed_meanwhile_and_waiting_for_a_restart(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """The Marketplace says a restart comes first, so the card says so too."""
    card = await _open_card(hass, discovery)
    drop_integration()
    meshtastic_repository.pending_restart = True

    result = await hass.config_entries.flow.async_configure(card["flow_id"], {})

    assert result["reason"] == "restart_required"
    assert hass.config_entries.flow.async_progress_by_handler("meshtastic") == []


async def test_switching_off_leaves_the_card_somebody_works_through(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """An install halfway is not cut off. The cards nobody opened go."""
    card = await _open_card(hass, discovery)
    await discovery.announce(zeroconf_info(fixtures("vaca", "matches")[0]))

    await discovery.switch(enabled=False)

    assert [flow["flow_id"] for flow in discovery.flows()] == [card["flow_id"]]


async def test_a_listener_that_cannot_start_leaves_discovery_off(
    hass: HomeAssistant,
    discovery: Discovery,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Discovery that cannot start stays off, and Spook keeps running."""
    await discovery.switch(enabled=False)

    async def _async_start(_listener: HearingListener) -> None:
        msg = "No multicast here"
        raise OSError(msg)

    monkeypatch.setattr(HearingListener, "async_start", _async_start)
    await discovery.switch(enabled=True)

    assert not hass.data[DATA_DISCOVERY].enabled
    assert "Discovery could not start listening" in caplog.text


async def test_a_setup_that_fails_undoes_itself(
    hass: HomeAssistant,
    discovery: Discovery,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Nothing of a failed setup stays behind to start on the next switch."""

    def _load_catalog() -> None:
        msg = "The disk is gone"
        raise OSError(msg)

    with monkeypatch.context() as patched:
        patched.setattr(spook_discovery, "load_catalog", _load_catalog)
        with pytest.raises(OSError, match="The disk is gone"):
            await async_setup_discovery(hass)

    assert DATA_DISCOVERY not in hass.data

    # Only the discovery of the fixture follows the setting, no second one.
    await discovery.switch(enabled=False)
    listeners = len(discovery.listeners)
    await discovery.switch(enabled=True)

    assert len(discovery.listeners) == listeners + 1


async def test_a_device_that_asks_for_an_address_gets_a_card(
    discovery: Discovery,
) -> None:
    """Over DHCP, by MAC address, under Spook's own key."""
    await discovery.request(RADIO_REQUEST)
    await discovery.request(replace(RADIO_REQUEST, macaddress="02deae000001"))

    (flow,) = discovery.flows()
    assert flow["step_id"] == "explain"
    assert flow["context"]["unique_id"] == RADIO_REQUEST_UNIQUE_ID
    assert flow["context"]["discovery_key"] == DiscoveryKey(
        domain=DOMAIN, key=("dhcp", "02deadbeef01"), version=1
    )


async def test_a_device_that_asks_again_keeps_its_one_card(
    discovery: Discovery,
) -> None:
    """A new address for the same device is the same device."""
    await discovery.request(RADIO_REQUEST)
    await discovery.request(replace(RADIO_REQUEST, ip="192.168.1.31"))

    assert len(discovery.flows()) == 1


async def test_install_and_hand_off_over_dhcp(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """The integration gets the request as Home Assistant's DHCP discovery has it.

    With the address the device asked with last.
    """
    fake_install(meshtastic_repository, drop_integration)
    await discovery.request(RADIO_REQUEST)
    await discovery.request(replace(RADIO_REQUEST, ip="192.168.1.31"))
    (flow,) = discovery.flows()
    card = await hass.config_entries.flow.async_configure(flow["flow_id"])

    result = await _through_progress(hass, card["flow_id"])

    assert result["reason"] == "handed_off"
    handed_to = hass.config_entries.flow.async_get(result["next_flow"][1])
    assert handed_to["handler"] == "meshtastic"
    assert handed_to["step_id"] == "discovery_dhcp_confirm"
    assert handed_to["context"]["source"] == SOURCE_DHCP
    assert handed_to["context"]["unique_id"] == "02deadbeef01"
    assert handed_to["context"]["discovery_key"] == DiscoveryKey(
        domain="dhcp", key="02deadbeef01", version=1
    )
    assert handed_to["context"]["title_placeholders"] == {"ip": "192.168.1.31"}


async def test_ignoring_a_dhcp_card_and_taking_it_back(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Ignore sticks, taking it back looks at the device again."""
    await discovery.request(RADIO_REQUEST)
    (flow,) = discovery.flows()

    await hass.config_entries.flow.async_init(
        DOMAIN,
        context={
            "source": SOURCE_IGNORE,
            "discovery_key": flow["context"]["discovery_key"],
        },
        data={"unique_id": RADIO_REQUEST_UNIQUE_ID, "title": "Meshtastic radio"},
    )
    await hass.async_block_till_done()
    (ignored,) = hass.config_entries.async_entries(DOMAIN, include_ignore=True)[1:]

    await discovery.request(replace(RADIO_REQUEST, ip="192.168.1.31"))
    assert discovery.flows() == []

    await hass.config_entries.async_remove(ignored.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert [flow["context"]["unique_id"] for flow in discovery.flows()] == [
        RADIO_REQUEST_UNIQUE_ID
    ]


async def test_taking_back_ignore_sees_a_rename_the_listener_missed(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Renamed while ignored, unheard: taken back, no card for what it no longer is.

    Only looking again at what DHCP discovery has now tells: what discovery
    remembers of the device still has the old name.
    """
    await discovery.request(RADIO_REQUEST)
    (flow,) = discovery.flows()
    await hass.config_entries.flow.async_init(
        DOMAIN,
        context={
            "source": SOURCE_IGNORE,
            "discovery_key": flow["context"]["discovery_key"],
        },
        data={"unique_id": RADIO_REQUEST_UNIQUE_ID, "title": "Meshtastic radio"},
    )
    await hass.async_block_till_done()
    (ignored,) = hass.config_entries.async_entries(DOMAIN, include_ignore=True)[1:]

    # What DHCP discovery knows now, without the listener having heard it.
    renamed = replace(RADIO_REQUEST, hostname="printer")
    discovery.dhcp_listener.heard[renamed.macaddress] = renamed

    await hass.config_entries.async_remove(ignored.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert discovery.flows() == []


async def test_an_installed_integration_ignored_over_dhcp_and_taken_back(
    hass: HomeAssistant,
    discovery: Discovery,
    meshtastic_repository: Repository,
    drop_integration: Callable[[], None],
) -> None:
    """Ignored on the integration's own card before the restart: taken back, seen again."""
    fake_install(meshtastic_repository, drop_integration)
    await discovery.request(RADIO_REQUEST)
    (flow,) = discovery.flows()
    card = await hass.config_entries.flow.async_configure(flow["flow_id"])
    result = await _through_progress(hass, card["flow_id"])
    handed_to = hass.config_entries.flow.async_get(result["next_flow"][1])

    await hass.config_entries.flow.async_init(
        "meshtastic",
        context={
            "source": SOURCE_IGNORE,
            "discovery_key": handed_to["context"]["discovery_key"],
        },
        data={"unique_id": handed_to["context"]["unique_id"], "title": "Radio"},
    )
    await hass.async_block_till_done()
    (ignored,) = hass.config_entries.async_entries("meshtastic", include_ignore=True)
    assert discovery.flows() == []

    await hass.config_entries.async_remove(ignored.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert [flow["context"]["unique_id"] for flow in discovery.flows()] == [
        RADIO_REQUEST_UNIQUE_ID
    ]


async def test_switching_off_stops_listening_for_dhcp(discovery: Discovery) -> None:
    """Off is off for DHCP too, and on again hears what DHCP discovery saw."""
    await discovery.request(RADIO_REQUEST)
    first = discovery.dhcp_listener

    await discovery.switch(enabled=False)

    assert discovery.flows() == []
    assert not first.listening

    await discovery.switch(enabled=True)
    await discovery.request(RADIO_REQUEST)

    assert discovery.dhcp_listener.listening
    assert len(discovery.flows()) == 1


async def test_a_device_that_no_longer_matches_loses_its_card(
    discovery: Discovery,
) -> None:
    """Asked again under a name the rule does not take: not this device any more."""
    await discovery.request(RADIO_REQUEST)
    await discovery.request(
        replace(RADIO_REQUEST, hostname="printer", ip="192.168.1.31")
    )

    assert discovery.flows() == []


async def test_a_device_that_moves_to_another_entry_moves_its_card(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Same block, a name another entry takes: the first card goes, the other comes."""
    await discovery.request(RADIO_REQUEST)
    (first,) = discovery.flows()
    await discovery.request(replace(RADIO_REQUEST, hostname="radio-vaca"))

    (card,) = discovery.flows()
    assert card["flow_id"] != first["flow_id"]
    assert card["context"]["title_placeholders"]["name"] == (
        "View Assist Companion App"
    )

    result = await hass.config_entries.flow.async_configure(card["flow_id"])

    assert result["step_id"] == "explain"
    assert result["description_placeholders"]["name"] == "View Assist Companion App"


async def test_matched_by_two_entries_then_by_one_the_card_stays(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """One card with a choice, then the one entry left: same card, no choice."""
    await discovery.request(replace(RADIO_REQUEST, hostname="meshtastic-vaca"))
    (card,) = discovery.flows()
    assert card["context"]["unique_id"] == RADIO_REQUEST_UNIQUE_ID

    result = await hass.config_entries.flow.async_configure(card["flow_id"])
    assert result["step_id"] == "choose"

    await discovery.request(replace(RADIO_REQUEST, hostname="radio-vaca"))
    assert [flow["flow_id"] for flow in discovery.flows()] == [card["flow_id"]]

    result = await hass.config_entries.flow.async_configure(card["flow_id"])

    assert result["step_id"] == "explain"
    assert result["description_placeholders"]["name"] == "View Assist Companion App"
