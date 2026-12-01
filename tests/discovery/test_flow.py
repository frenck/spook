"""Tests for discovery from announcement to the integration's own flow.

Through Home Assistant's own flow manager, its own Marketplace and its own
loader. Only the network and GitHub are stood in for.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from dataclasses import replace
import json
from pathlib import Path
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry
from zeroconf import ServiceStateChange

from homeassistant.components.marketplace.const import CONF_WARNING_ACCEPTED
from homeassistant.components.marketplace.exceptions import MarketplaceError
from homeassistant.config_entries import SOURCE_IGNORE, SOURCE_ZEROCONF, FlowType
from homeassistant.data_entry_flow import (
    EVENT_DATA_ENTRY_FLOW_PROGRESS_UPDATE,
    FlowResultType,
)
from homeassistant.helpers.discovery_flow import DiscoveryKey

import custom_components
from custom_components.spook.const import DOMAIN
from custom_components.spook.discovery import DATA_DISCOVERY, DiscoveredDevice

from .conftest import HearingListener, fake_install
from .helpers import fixtures, zeroconf_info

if TYPE_CHECKING:
    from collections.abc import Callable

    import pytest

    from homeassistant.components.marketplace.base import MarketplaceManager
    from homeassistant.components.marketplace.repositories.base import Repository
    from homeassistant.core import Event, HomeAssistant

    from .conftest import Discovery

MANIFEST = Path(__file__).parents[2] / "custom_components" / "spook" / "manifest.json"

RADIO = zeroconf_info(fixtures("meshtastic", "matches")[0])
RADIO_UNIQUE_ID = "meshtastic:Meshtastic._meshtastic._tcp.local."


async def _open_card(hass: HomeAssistant, discovery: Discovery) -> dict[str, Any]:
    """Announce the radio, and return its card's flow as the dialog opens it."""
    await discovery.announce(RADIO)
    (flow,) = discovery.flows()
    return await hass.config_entries.flow.async_configure(flow["flow_id"])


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
        "repository_url": "https://github.com/meshtastic/home-assistant",
        "marketplace_url": (
            "/marketplace/_my_redirect/marketplace_repository"
            "?owner=meshtastic&repository=home-assistant&category=integration"
        ),
        "documentation_url": "https://spook.boo/discovery",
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


async def test_switching_off_in_labs_takes_the_cards_down(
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

    # Installed is installed: no second card for a second radio.
    await discovery.announce(replace(RADIO, name="Other._meshtastic._tcp.local."))
    assert discovery.flows() == []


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
    assert (
        "meshtastic:Busy._meshtastic._tcp.local." in hass.data[DATA_DISCOVERY].refused
    )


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
    """A preview that cannot start stays off, and Spook keeps running."""
    await discovery.switch(enabled=False)

    async def _async_start(_listener: HearingListener) -> None:
        msg = "No multicast here"
        raise OSError(msg)

    monkeypatch.setattr(HearingListener, "async_start", _async_start)
    await discovery.switch(enabled=True)

    assert not hass.data[DATA_DISCOVERY].enabled
    assert "Discovery could not start listening" in caplog.text
