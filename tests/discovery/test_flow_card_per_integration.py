"""Tests for an entry that asks for one card for the whole integration.

Some integrations set up every device in one go: a mesh, an account. A card
per device would offer the same setup again for each one. Meshtastic stands
in for such an integration here, with two radios on the network.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from dataclasses import replace
import json
from typing import TYPE_CHECKING, Any

import probatio
import pytest
from pytest_homeassistant.common import MockConfigEntry
from zeroconf import ServiceStateChange

from homeassistant.config_entries import SOURCE_IGNORE

from custom_components.spook.const import DOMAIN
from custom_components.spook.discovery.entries import CATALOG_PATH, load_catalog
from custom_components.spook.discovery.schema import CATALOG_ENTRY

from . import conftest
from .helpers import fixtures, zeroconf_info

if TYPE_CHECKING:
    from homeassistant.components.zeroconf import ZeroconfServiceInfo
    from homeassistant.core import HomeAssistant

    from custom_components.spook.discovery.entries import CatalogEntry

    from .conftest import Discovery

RADIO = zeroconf_info(fixtures("meshtastic", "matches")[0])
OTHER_RADIO = replace(
    RADIO,
    name="Other._meshtastic._tcp.local.",
    hostname="Other.local.",
)
CARD_UNIQUE_ID = "integration:meshtastic"


@pytest.fixture(autouse=True)
def one_card_for_meshtastic(monkeypatch: pytest.MonkeyPatch) -> None:
    """Have the catalog ask for one card for Meshtastic, not one per radio."""

    def _catalog() -> dict[str, CatalogEntry]:
        catalog = load_catalog()
        catalog["meshtastic"] = replace(
            catalog["meshtastic"], card_per_integration=True
        )
        return catalog

    monkeypatch.setattr(conftest, "load_catalog", _catalog)


async def _goodbye(
    hass: HomeAssistant, discovery: Discovery, info: ZeroconfServiceInfo
) -> None:
    """Have a radio leave the network."""
    discovery.listener.async_service_update(
        None, info.type, info.name, ServiceStateChange.Removed
    )
    await hass.async_block_till_done()


async def test_two_devices_share_one_card(discovery: Discovery) -> None:
    """Two radios, one card: the setup it starts takes them both."""
    await discovery.announce(RADIO)
    await discovery.announce(OTHER_RADIO)

    (card,) = discovery.flows()
    assert card["context"]["unique_id"] == CARD_UNIQUE_ID


async def test_the_card_stays_while_one_device_is_there(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """One radio gone, the other still there: the card stays, for that one."""
    await discovery.announce(RADIO)
    await discovery.announce(OTHER_RADIO)

    await _goodbye(hass, discovery, RADIO)
    (card,) = discovery.flows()
    assert card["context"]["unique_id"] == CARD_UNIQUE_ID

    await _goodbye(hass, discovery, OTHER_RADIO)
    assert discovery.flows() == []


async def test_an_entry_of_the_integration_keeps_every_device_quiet(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Set up once: a radio that shows up later is no news either."""
    MockConfigEntry(domain="meshtastic", unique_id="!a1b2c3d4").add_to_hass(hass)

    await discovery.announce(RADIO)
    await discovery.announce(OTHER_RADIO)

    assert discovery.flows() == []


async def test_ignoring_the_card_ignores_the_integration(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Not interested is about the integration: a second radio stays quiet."""
    await discovery.announce(RADIO)
    (card,) = discovery.flows()

    await hass.config_entries.flow.async_init(
        DOMAIN,
        context={
            "source": SOURCE_IGNORE,
            "discovery_key": card["context"]["discovery_key"],
        },
        data={"unique_id": CARD_UNIQUE_ID, "title": "Meshtastic"},
    )
    await hass.async_block_till_done()
    await discovery.announce(OTHER_RADIO)

    assert discovery.flows() == []


def test_an_entry_says_one_card_per_integration() -> None:
    """The catalog takes the flag, and nothing but the two kinds of card."""
    entry: dict[str, Any] = json.loads(
        (CATALOG_PATH / "meshtastic.json").read_text(encoding="utf-8")
    )

    assert CATALOG_ENTRY({**entry, "card": "integration"})["card"] == "integration"
    assert CATALOG_ENTRY({**entry, "card": "device"})["card"] == "device"
    with pytest.raises(probatio.Invalid):
        CATALOG_ENTRY({**entry, "card": "home"})
