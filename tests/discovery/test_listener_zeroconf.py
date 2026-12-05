"""Tests for discovery's zeroconf listener, against a stand-in for the network."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock, MagicMock, patch

from zeroconf import BadTypeInNameException, ServiceStateChange

from custom_components.spook.discovery.entries import load_catalog
from custom_components.spook.discovery.listeners import zeroconf as listener_module
from custom_components.spook.discovery.listeners.zeroconf import ZeroconfListener

from .helpers import fixtures, zeroconf_info

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo

    from custom_components.spook.discovery.entries import CatalogEntry

RADIO = zeroconf_info(fixtures("meshtastic", "matches")[0])
LOOK_ALIKE = zeroconf_info(fixtures("meshtastic", "look_alikes")[0])


class _Service:
    """A zeroconf service lookup, answered from what the test says."""

    cached = True

    # Set to make the device take its time answering, until it is set again.
    answer: asyncio.Event | None = None

    def __init__(self, service_type: str, name: str) -> None:
        """Look a service up, refusing a name zeroconf would refuse."""
        if name.startswith("bad"):
            raise BadTypeInNameException(name)
        self.type = service_type
        self.name = name

    def load_from_cache(self, _zeroconf: Any) -> bool:
        """Return whether the details are in the cache."""
        return self.cached

    async def async_request(self, _zeroconf: Any, _timeout: int) -> bool:
        """Ask the network, which always answers here, sooner or later."""
        if self.answer is not None:
            await self.answer.wait()
        return True


def _listener(
    hass: HomeAssistant,
) -> tuple[ZeroconfListener, list[tuple[str, str]], list[str]]:
    """Return a listener for the real catalog, and what it reports."""
    found: list[tuple[str, str]] = []
    gone: list[str] = []

    def _found(entry: CatalogEntry, info: ZeroconfServiceInfo) -> None:
        found.append((entry.domain, info.name))

    listener = ZeroconfListener(hass, load_catalog().values(), _found, gone.append)
    return listener, found, gone


def _info_of(service: _Service) -> ZeroconfServiceInfo | None:
    """Return what Home Assistant's zeroconf makes of a service."""
    return {RADIO.name: RADIO, LOOK_ALIKE.name: LOOK_ALIKE}.get(service.name)


async def test_it_browses_for_the_types_of_the_catalog(hass: HomeAssistant) -> None:
    """The service types of the catalog, each once, on Home Assistant's own instance."""
    listener, _, _ = _listener(hass)
    browser = MagicMock(async_cancel=AsyncMock())
    instance = MagicMock()

    with (
        patch.object(
            listener_module,
            "async_get_async_instance",
            AsyncMock(return_value=instance),
        ),
        patch.object(
            listener_module, "AsyncServiceBrowser", return_value=browser
        ) as browser_class,
    ):
        await listener.async_start()

    browser_class.assert_called_once_with(
        instance.zeroconf,
        [
            "_acit._tcp.local.",
            "_airlink._tcp.local.",
            "_airplay._tcp.local.",
            "_azimut-broker._tcp.local.",
            "_beaver._tcp.local.",
            "_bindicator._tcp.local.",
            "_cala._tcp.local.",
            "_camera-ui._tcp.local.",
            "_comp-sat-tcp._tcp.local.",
            "_domintellmodule._tcp.local.",
            "_ewelink._tcp.local.",
            "_fcast._tcp.local.",
            "_freeds._tcp.local.",
            "_gardena-smart._tcp.local.",
            "_homey._tcp.local.",
            "_http._tcp.local.",
            "_huesync._tcp.local.",
            "_ibediv._tcp.local.",
            "_ibemeter._tcp.local.",
            "_ibeplug._tcp.local.",
            "_infuse-np._tcp.local.",
            "_iota._tcp.local.",
            "_ipmi._tcp.local.",
            "_junghome._tcp.local.",
            "_keba-device._tcp.local.",
            "_kef-info._tcp.local.",
            "_lightwave._tcp.local.",
            "_matic_hermes._tcp.local.",
            "_meshtastic._tcp.local.",
            "_miot-central._tcp.local.",
            "_ml-gwconnect._tcp.local.",
            "_oca._udp.local.",
            "_openccu-loom._tcp.local.",
            "_openhasp._tcp.local.",
            "_plaiiinlight._tcp.local.",
            "_poolside._tcp.local.",
            "_prusa-connect._tcp.local.",
            "_ravlight._tcp.local.",
            "_rest-P40-keba-wallbox._tcp.local.",
            "_salt_sentry._tcp.local.",
            "_sofabaton_hub._udp.local.",
            "_solarbuffer._tcp.local.",
            "_splashme._tcp.local.",
            "_sproutlink._tcp.local.",
            "_ssh._tcp.local.",
            "_syncleo._udp.local.",
            "_teufelstreaming._tcp.local.",
            "_tewke-coap._udp.local.",
            "_uc-remote._tcp.local.",
            "_unraid-mgmt-agent._tcp.local.",
            "_upgrait-hc._tcp.local.",
            "_vaca._tcp.local.",
            "_vimar-devctrl._tcp.local.",
            "_violet-controller._tcp.local.",
            "_weatherlinklive._tcp.local.",
            "_whdc-device._tcp.local.",
            "_xbg._tcp.local.",
            "_yandexio._tcp.local.",
            "_yi-hack._tcp.local.",
            "_zapp._tcp.local.",
            "_zendure._tcp.local.",
        ],
        handlers=[listener.async_service_update],
    )

    await listener.async_stop()
    browser.async_cancel.assert_awaited_once()


async def test_it_reports_matches_only(hass: HomeAssistant) -> None:
    """A radio is reported with its entry, a look-alike is not reported at all."""
    listener, found, _ = _listener(hass)

    with (
        patch.object(listener_module, "AsyncServiceInfo", _Service),
        patch.object(listener_module, "info_from_service", _info_of),
    ):
        for info in (RADIO, LOOK_ALIKE):
            listener.async_service_update(
                MagicMock(), info.type, info.name, ServiceStateChange.Added
            )
        listener.async_service_update(
            MagicMock(), RADIO.type, "bad name", ServiceStateChange.Added
        )

    assert found == [("meshtastic", RADIO.name)]


async def test_it_asks_for_what_is_not_cached(hass: HomeAssistant) -> None:
    """A service it has no details of yet is asked for them, then reported."""
    listener, found, _ = _listener(hass)

    with (
        patch.object(listener_module, "AsyncServiceInfo", _Service),
        patch.object(_Service, "cached", new=False),
        patch.object(listener_module, "info_from_service", _info_of),
    ):
        listener.async_service_update(
            MagicMock(), RADIO.type, RADIO.name, ServiceStateChange.Updated
        )
        await hass.async_block_till_done(wait_background_tasks=True)

    assert found == [("meshtastic", RADIO.name)]


async def test_it_reports_goodbyes(hass: HomeAssistant) -> None:
    """A service that leaves is passed on by name."""
    listener, found, gone = _listener(hass)

    listener.async_service_update(
        MagicMock(), RADIO.type, RADIO.name, ServiceStateChange.Removed
    )

    assert gone == [RADIO.name]
    assert not found


async def test_a_lookup_is_old_news_once_the_device_said_goodbye(
    hass: HomeAssistant,
) -> None:
    """An answer that comes in after the goodbye brings back no card."""
    listener, found, gone = _listener(hass)
    answer = asyncio.Event()

    with (
        patch.object(listener_module, "AsyncServiceInfo", _Service),
        patch.object(_Service, "cached", new=False),
        patch.object(_Service, "answer", new=answer),
        patch.object(listener_module, "info_from_service", _info_of),
    ):
        listener.async_service_update(
            MagicMock(), RADIO.type, RADIO.name, ServiceStateChange.Added
        )
        listener.async_service_update(
            MagicMock(), RADIO.type, RADIO.name, ServiceStateChange.Removed
        )
        answer.set()
        await hass.async_block_till_done(wait_background_tasks=True)

    assert gone == [RADIO.name]
    assert not found


async def test_stopping_drops_the_lookups_still_waiting(
    hass: HomeAssistant,
) -> None:
    """Off is off, for an answer that was still on its way too."""
    listener, found, _ = _listener(hass)
    answer = asyncio.Event()

    with (
        patch.object(listener_module, "AsyncServiceInfo", _Service),
        patch.object(_Service, "cached", new=False),
        patch.object(_Service, "answer", new=answer),
        patch.object(listener_module, "info_from_service", _info_of),
    ):
        listener.async_service_update(
            MagicMock(), RADIO.type, RADIO.name, ServiceStateChange.Added
        )
        listener.async_service_update(
            MagicMock(), RADIO.type, RADIO.name, ServiceStateChange.Updated
        )
        # A stop that waits for the device instead of dropping its lookup
        # fails here rather than hanging the run.
        async with asyncio.timeout(1):
            await listener.async_stop()
        answer.set()
        await hass.async_block_till_done(wait_background_tasks=True)

    assert not found
