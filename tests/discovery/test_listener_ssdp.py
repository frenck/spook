"""Tests for discovery's SSDP listener, against a stand-in for Home Assistant's SSDP."""

from __future__ import annotations

from dataclasses import replace
from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock, Mock, patch

from homeassistant.components import ssdp
from homeassistant.components.ssdp import SsdpChange

from custom_components.spook.discovery.entries import load_catalog
from custom_components.spook.discovery.listeners.ssdp import SsdpListener

from .helpers import fixtures, ssdp_info

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.service_info.ssdp import SsdpServiceInfo

    from custom_components.spook.discovery.entries import CatalogEntry

CCU = ssdp_info(fixtures("homematicip_local", "matches", "ssdp")[0])
CLASSIC_CCU = ssdp_info(fixtures("homematicip_local", "look_alikes", "ssdp")[0])


def _listener(
    hass: HomeAssistant, catalog: Any = None
) -> tuple[SsdpListener, list[tuple[str, str]], list[str]]:
    """Return a listener for the real catalog, and what it reports."""
    found: list[tuple[str, str]] = []
    gone: list[str] = []

    def _found(entry: CatalogEntry, info: SsdpServiceInfo) -> None:
        found.append((entry.domain, info.ssdp_usn))

    listener = SsdpListener(
        hass,
        load_catalog().values() if catalog is None else catalog,
        _found,
        gone.append,
    )
    return listener, found, gone


async def test_it_listens_along_with_home_assistant(hass: HomeAssistant) -> None:
    """One callback on Home Assistant's own SSDP, for everything, gone on stop."""
    hass.config.components.add("ssdp")
    listener, _, _ = _listener(hass)
    unsubscribe = Mock()

    with patch.object(
        ssdp, "async_register_callback", AsyncMock(return_value=unsubscribe)
    ) as register:
        await listener.async_start()

    register.assert_awaited_once_with(hass, listener.async_hear)

    await listener.async_stop()

    unsubscribe.assert_called_once_with()


async def test_without_ssdp_it_stays_silent(hass: HomeAssistant) -> None:
    """Without Home Assistant's SSDP there is nothing to listen along with."""
    listener, _, _ = _listener(hass)

    with patch.object(ssdp, "async_register_callback") as register:
        await listener.async_start()
        await listener.async_stop()

    register.assert_not_called()


async def test_without_ssdp_rules_it_stays_silent(hass: HomeAssistant) -> None:
    """A catalog without SSDP rules asks Home Assistant for nothing."""
    hass.config.components.add("ssdp")
    catalog = [replace(entry, ssdp=()) for entry in load_catalog().values()]
    listener, _, _ = _listener(hass, catalog)

    with patch.object(ssdp, "async_register_callback") as register:
        await listener.async_start()

    register.assert_not_called()


async def test_it_reports_what_matches(hass: HomeAssistant) -> None:
    """An OpenCCU is reported for its integration, a classic CCU is not."""
    listener, found, _ = _listener(hass)

    listener.async_hear(CCU, SsdpChange.ALIVE)
    listener.async_hear(CLASSIC_CCU, SsdpChange.ALIVE)
    listener.async_hear(CCU, SsdpChange.UPDATE)

    assert found == [
        ("homematicip_local", CCU.ssdp_usn),
        ("homematicip_local", CCU.ssdp_usn),
    ]


async def test_a_device_without_an_id_is_not_reported(hass: HomeAssistant) -> None:
    """Without a UDN, a card could not be ignored for good."""
    listener, found, _ = _listener(hass)
    upnp = {key: value for key, value in CCU.upnp.items() if key != "UDN"}

    listener.async_hear(replace(CCU, ssdp_udn=None, upnp=upnp), SsdpChange.ALIVE)

    assert not found


async def test_a_device_with_its_id_only_in_the_description(
    hass: HomeAssistant,
) -> None:
    """The UDN of the description stands in when the announcement has none."""
    listener, found, _ = _listener(hass)

    listener.async_hear(replace(CCU, ssdp_udn=None), SsdpChange.ALIVE)

    assert found == [("homematicip_local", CCU.ssdp_usn)]


async def test_a_goodbye_of_a_matched_service_is_reported(
    hass: HomeAssistant,
) -> None:
    """A device Spook reported that leaves is reported gone, once."""
    listener, _, gone = _listener(hass)

    listener.async_hear(CCU, SsdpChange.ALIVE)
    listener.async_hear(CCU, SsdpChange.BYEBYE)
    listener.async_hear(CCU, SsdpChange.BYEBYE)

    assert gone == [CCU.ssdp_usn]


async def test_one_goodbye_is_for_every_service_of_the_device(
    hass: HomeAssistant,
) -> None:
    """Home Assistant passes on the first goodbye of a device, and forgets the rest.

    So one goodbye takes all services of the device with it, here as there.
    """
    listener, _, gone = _listener(hass)
    basic = replace(
        CCU,
        ssdp_st="urn:schemas-upnp-org:device:Basic:1",
        ssdp_usn=f"{CCU.ssdp_udn}::urn:schemas-upnp-org:device:Basic:1",
    )

    listener.async_hear(CCU, SsdpChange.ALIVE)
    listener.async_hear(basic, SsdpChange.ALIVE)
    listener.async_hear(CCU, SsdpChange.BYEBYE)

    assert gone == [CCU.ssdp_usn, basic.ssdp_usn]


async def test_a_goodbye_of_anything_else_is_not_discoverys_business(
    hass: HomeAssistant,
) -> None:
    """Every device on the network says goodbye now and then. Only ours count."""
    listener, _, gone = _listener(hass)

    listener.async_hear(CLASSIC_CCU, SsdpChange.ALIVE)
    listener.async_hear(CLASSIC_CCU, SsdpChange.BYEBYE)

    assert not gone
