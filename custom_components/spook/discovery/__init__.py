"""Spook - Your homie. Discovery of devices that need an integration from the Marketplace.

Home Assistant discovers devices for the integrations it has. A device that
needs a custom integration announces itself all the same, and nothing
happens. Spook listens for the devices in its catalog: curated entries,
each checked against the integration's own discovery. A match shows up as a
discovered card in Devices and services. Its flow explains what was found,
installs the integration from the Marketplace once somebody asks for it, and
hands the device over to that integration's own flow.

It listens on the network, over Bluetooth and to infrared receivers, so
somebody must be able to say no: discovery is one of Spook's own settings,
on until somebody switches it off on the Settings page of the panel.
Switching it is followed while Home Assistant runs, both ways.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final

from homeassistant.config_entries import (
    SOURCE_BLUETOOTH,
    SOURCE_DHCP,
    SOURCE_HASSIO,
    SOURCE_INTEGRATION_DISCOVERY,
    SOURCE_SSDP,
    SOURCE_USER,
    SOURCE_ZEROCONF,
    signal_discovered_config_entry_removed,
)
from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.core import callback
from homeassistant.data_entry_flow import UnknownFlow
from homeassistant.helpers import discovery_flow
from homeassistant.helpers.discovery_flow import DiscoveryKey
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.event import async_call_later
from homeassistant.helpers.service_info.dhcp import DhcpServiceInfo
from homeassistant.helpers.service_info.hassio import HassioServiceInfo
from homeassistant.helpers.service_info.ssdp import SsdpServiceInfo
from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo
from homeassistant.util.hass_dict import HassKey

from ..base.settings import DISCOVERY, SIGNAL_SETTINGS_CHANGED, async_get_settings
from ..const import DOMAIN, LOGGER
from .entries import CatalogEntry, load_catalog
from .guards import (
    async_candidates_to_offer,
    async_has_config_entry,
    async_integration_has_app_message,
    async_needs_infrared_emitter,
    async_remember_installed,
)
from .infrared import InfraredServiceInfo
from .listeners.apps import AppsListener
from .listeners.dhcp import DhcpListener
from .listeners.infrared import InfraredListener
from .listeners.ssdp import SsdpListener
from .listeners.zeroconf import ZeroconfListener
from .matching import ssdp_matching_rule, ssdp_udn
from .schema import (
    PROTOCOL_APPS,
    PROTOCOL_BLUETOOTH,
    PROTOCOL_DHCP,
    PROTOCOL_INFRARED,
    PROTOCOL_SSDP,
    PROTOCOL_ZEROCONF,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Coroutine

    from homeassistant.components.bluetooth import BluetoothServiceInfoBleak
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant
    from homeassistant.setup import EventComponentLoaded

    from .listeners import Listener
    from .listeners.bluetooth import BluetoothListener

DATA_DISCOVERY: HassKey[SpookDiscovery] = HassKey(f"{DOMAIN}_discovery")

# How long after the integration's own flow closed to look at its device
# again. Home Assistant closes that flow before the entry that closed it, a
# set up one or an ignored one, is stored. Looking at once would miss it.
HANDOFF_SETTLE_SECONDS: Final = 5


@dataclass(frozen=True, slots=True)
class DiscoveredDevice:
    """A device Spook found, as its own discovery flow gets it."""

    domain: str
    protocol: str
    service_info: (
        ZeroconfServiceInfo
        | SsdpServiceInfo
        | BluetoothServiceInfoBleak
        | DhcpServiceInfo
        | HassioServiceInfo
        | InfraredServiceInfo
    )

    #: What the device is, when the rule that found it says more than the
    #: entry does. Else the entry's own word for it.
    device: str | None = None

    #: One card for the integration, not one per device: its own setup
    #: takes every device at once.
    card_per_integration: bool = False

    @property
    def unique_id(self) -> str:
        """Return the ID of Spook's flow for it: one per device.

        Not per integration: a device that fits more than one gets one card,
        with a choice in it. Ignoring that card ignores the device.

        By the device, not by service: one device often announces more than
        one service. A Meshtastic radio its own and its web server, so by
        host name. An SSDP device a service per type it answers to, so by
        its UDN. A Bluetooth device by its address, like Home Assistant does.
        A DHCP request is always about one thing, so by MAC address.
        An app by its slug: one card per app, whatever its message says.

        Unless the entry says one card for the integration: then by its
        domain, so every device it finds shares the one card. A remote
        control always does, see `CatalogEntry.card_per_integration`.
        """
        if self.card_per_integration:
            return f"integration:{self.domain}"

        info = self.service_info
        if isinstance(info, SsdpServiceInfo):
            return f"{self.protocol}:{_udn(info).lower()}"

        if isinstance(info, DhcpServiceInfo):
            return f"{self.protocol}:{info.macaddress}"

        if isinstance(info, HassioServiceInfo):
            return f"{self.protocol}:{info.slug}"

        if isinstance(info, ZeroconfServiceInfo):
            return f"{self.protocol}:{(info.hostname or info.name).lower()}"

        return f"{self.protocol}:{info.address.lower()}"

    @property
    def suggestion(self) -> tuple[str, str]:
        """Return what Spook suggests: this integration, for this device."""
        return (self.domain, self.unique_id)

    @property
    def service_id(self) -> str:
        """Return the name of the service it announced, the one a goodbye names.

        For Bluetooth, the address: the one that stops being heard. Over
        DHCP a device has just the one, its MAC address. For an app, the ID
        of its message: the one the Supervisor stops listing. For infrared,
        the receiver: a remote control never says goodbye, a receiver that
        goes takes what it heard along.
        """
        info = self.service_info
        if isinstance(info, InfraredServiceInfo):
            return info.receiver

        if isinstance(info, SsdpServiceInfo):
            return info.ssdp_usn

        if isinstance(info, DhcpServiceInfo):
            return info.macaddress

        if isinstance(info, HassioServiceInfo):
            return info.uuid

        if isinstance(info, ZeroconfServiceInfo):
            return info.name

        return info.address

    @property
    def service_key(self) -> tuple[str, str]:
        """Return what tells this announcement apart from the device's others.

        A receiver can hear more than one device of an integration: LG's air
        conditioner and its TV. Each keeps its own, so the one heard last
        does not push out the other.
        """
        info = self.service_info
        if isinstance(info, InfraredServiceInfo) and info.device:
            return (self.domain, f"{info.receiver} {info.device}")

        return (self.domain, self.service_id)

    @property
    def discovery_key(self) -> DiscoveryKey:
        """Return Spook's own key for it, to look again once it is un-ignored."""
        info = self.service_info
        if isinstance(info, InfraredServiceInfo):
            return DiscoveryKey(
                domain=DOMAIN, key=(self.protocol, self.domain), version=1
            )

        if isinstance(info, SsdpServiceInfo):
            return DiscoveryKey(
                domain=DOMAIN, key=(self.protocol, _udn(info)), version=1
            )

        if isinstance(info, DhcpServiceInfo):
            return DiscoveryKey(
                domain=DOMAIN, key=(self.protocol, info.macaddress), version=1
            )

        if isinstance(info, HassioServiceInfo):
            return DiscoveryKey(
                domain=DOMAIN, key=(self.protocol, info.slug), version=1
            )

        if isinstance(info, ZeroconfServiceInfo):
            return DiscoveryKey(
                domain=DOMAIN, key=(self.protocol, info.type, info.name), version=1
            )

        return DiscoveryKey(domain=DOMAIN, key=(self.protocol, info.address), version=1)

    @property
    def handoff_source(self) -> str:
        """Return the source of the integration's own flow.

        Infrared has no discovery step in any integration: Spook starts the
        one somebody would start by hand.
        """
        if isinstance(self.service_info, InfraredServiceInfo):
            return SOURCE_USER

        if isinstance(self.service_info, SsdpServiceInfo):
            return SOURCE_SSDP

        if isinstance(self.service_info, DhcpServiceInfo):
            return SOURCE_DHCP

        if isinstance(self.service_info, HassioServiceInfo):
            return SOURCE_HASSIO

        if isinstance(self.service_info, ZeroconfServiceInfo):
            return SOURCE_ZEROCONF

        return SOURCE_BLUETOOTH

    @property
    def handoff_discovery_key(self) -> DiscoveryKey | None:
        """Return the key Home Assistant's own discovery would have used.

        So ignoring the integration's flow, and taking that back, works as
        if Home Assistant had found the device itself. None for infrared:
        Home Assistant's discovery does not hear it, and the flow Spook
        starts is the one a person would start.
        """
        info = self.service_info
        if isinstance(info, InfraredServiceInfo):
            return None

        if isinstance(info, SsdpServiceInfo):
            return DiscoveryKey(domain=SOURCE_SSDP, key=_udn(info), version=1)

        if isinstance(info, DhcpServiceInfo):
            return DiscoveryKey(domain=SOURCE_DHCP, key=info.macaddress, version=1)

        if isinstance(info, HassioServiceInfo):
            return DiscoveryKey(domain=SOURCE_HASSIO, key=info.uuid, version=1)

        if isinstance(info, ZeroconfServiceInfo):
            return DiscoveryKey(
                domain=SOURCE_ZEROCONF, key=(info.type, info.name), version=1
            )

        return DiscoveryKey(domain=SOURCE_BLUETOOTH, key=info.address, version=1)


@callback
def _is_bluetooth(event_data: EventComponentLoaded) -> bool:
    """Return whether the integration just set up is Home Assistant's Bluetooth."""
    return event_data["component"] == "bluetooth"


def _udn(info: SsdpServiceInfo) -> str:
    """Return the UDN of an SSDP device.

    The listener only hears devices that have one. The USN stands in for the
    type checker, never for a device.
    """
    return ssdp_udn(info) or info.ssdp_usn


# Switching is all there is to do from outside, the rest follows from it.
# pylint: disable-next=too-few-public-methods,too-many-instance-attributes
class SpookDiscovery:
    """Discovery while Spook runs: the catalog, the listeners, what was refused."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Set up discovery, switched off."""
        self.hass = hass
        self.catalog: dict[str, CatalogEntry] = {}
        self.enabled = False

        # Devices an integration refused after it was installed for them, by
        # integration and device. Offering those again would only end the
        # same way, for as long as Spook runs. Another integration that fits
        # the device can still be offered.
        self.refused: set[tuple[str, str]] = set()

        # The services that are on the network now, with the latest of what
        # each said: an address or a port can change before somebody selects
        # Install, and a device can say goodbye on one service while it is
        # still there on another.
        self.present: dict[tuple[str, str], DiscoveredDevice] = {}

        # Devices handed to their integration's own flow, by unique ID, with
        # that flow's ID. Its card is the one to look at while it is open,
        # also after discovery was switched off and on: that card stays.
        self.handed_off: dict[str, str] = {}

        # Offers still deciding whether to put up a card, by integration and
        # service: a service name, a Bluetooth or a MAC address. A goodbye,
        # or switching off, while one decides makes it old news.
        self._offers: dict[tuple[str, str], asyncio.Task[None]] = {}

        self._catalog_loaded = False
        self._zeroconf: ZeroconfListener | None = None
        self._listeners: list[Listener] = []
        self._bluetooth: BluetoothListener | None = None
        self._dhcp: DhcpListener | None = None

        # Waiting for Home Assistant to set up Bluetooth, when it had none
        # yet as discovery started.
        self._unsubscribe_bluetooth_loaded: CALLBACK_TYPE | None = None
        self._unsubscribe_removed: list[CALLBACK_TYPE] = []

        # Devices to look at again once a closed hand-off has settled.
        self._look_again: dict[str, CALLBACK_TYPE] = {}
        self._lock = asyncio.Lock()

    async def async_switch(self, *, enabled: bool) -> None:
        """Start or stop listening. Switching twice to the same is a no-op."""
        async with self._lock:
            if enabled == self.enabled:
                return

            if enabled:
                await self._async_start()
            else:
                await self._async_stop()

    async def _async_start(self) -> None:
        """Load the catalog once, and start listening for its devices."""
        if not self._catalog_loaded:
            self.catalog = await self.hass.async_add_executor_job(load_catalog)
            self._catalog_loaded = True

        # Before the listeners start: a browser reports what zeroconf has in
        # its cache already while it is being created, all of it at once.
        self.enabled = True

        # Spook's own cards, and the integration's own flows Spook handed a
        # device to: Home Assistant's discovery does not look again at those
        # before it knows the integration, at the next restart.
        self._unsubscribe_removed = [
            async_dispatcher_connect(
                self.hass,
                signal_discovered_config_entry_removed(domain),
                self._async_ignore_taken_back,
            )
            for domain in (
                DOMAIN,
                SOURCE_ZEROCONF,
                SOURCE_SSDP,
                SOURCE_BLUETOOTH,
                SOURCE_DHCP,
                SOURCE_HASSIO,
            )
        ]

        # A device handed to its integration's own flow gets another look
        # once that flow closed. Set up or ignored in there, the guards keep
        # quiet. Closed without an answer, the card comes back: a device does
        # not always announce itself again, and the Bluetooth listener
        # reports a device only once.
        self._unsubscribe_removed.append(
            self.hass.config_entries.flow.async_subscribe_flow(self._async_flow_changed)
        )

        self._zeroconf = ZeroconfListener(
            self.hass,
            self.catalog.values(),
            self._async_found_zeroconf,
            self._async_gone,
        )
        self._dhcp = DhcpListener(
            self.hass,
            self.catalog.values(),
            self._async_found_dhcp,
            self._async_gone,
        )
        self._listeners = [
            self._zeroconf,
            SsdpListener(
                self.hass,
                self.catalog.values(),
                self._async_found_ssdp,
                self._async_gone,
            ),
            self._dhcp,
            AppsListener(
                self.hass,
                self.catalog.values(),
                self._async_found_app,
                self._async_gone,
            ),
            InfraredListener(
                self.hass,
                self.catalog.values(),
                self._async_found_infrared,
                self._async_gone,
            ),
        ]

        # Discovery that cannot start, a zeroconf that cannot bind for one,
        # stays off. It never takes the rest of Spook down with it.
        try:
            for listener in self._listeners:
                await listener.async_start()
        # pylint: disable-next=broad-exception-caught
        except Exception:  # noqa: BLE001
            LOGGER.exception("Discovery could not start listening, it stays off")
            await self._async_stop()
            return

        await self._async_start_bluetooth()

    async def _async_start_bluetooth(self) -> None:
        """Start listening to Bluetooth, when Home Assistant has it.

        A home without Bluetooth gets the other protocols, and not a word about
        it: nothing is wrong. Bluetooth set up later, an adapter plugged in
        after the start, is listened to from then on. Bluetooth that fails to
        start is worth a word, but it never takes the other protocols down
        with it.
        """
        if "bluetooth" not in self.hass.config.components:
            LOGGER.debug("Discovery waits for Home Assistant to set up Bluetooth")
            self._unsubscribe_bluetooth_loaded = self.hass.bus.async_listen(
                EVENT_COMPONENT_LOADED,
                self._async_bluetooth_loaded,
                event_filter=_is_bluetooth,
            )
            return

        try:
            # Imported here: it brings Bluetooth's libraries along, and a
            # Home Assistant without them still has the other protocols.
            # pylint: disable-next=import-outside-toplevel
            from .listeners.bluetooth import BluetoothListener  # noqa: PLC0415
        except ImportError as err:
            LOGGER.debug("Discovery skips Bluetooth: %s", err)
            return

        self._bluetooth = BluetoothListener(
            self.hass,
            self.catalog.values(),
            self._async_found_bluetooth,
            self._async_gone,
            self._async_heard_again_bluetooth,
        )

        try:
            await self._bluetooth.async_start()
        # pylint: disable-next=broad-exception-caught
        except Exception:  # noqa: BLE001
            LOGGER.exception("Discovery could not start listening to Bluetooth")

            # The callbacks that did register may have reported devices
            # already. Nothing follows them once it stops, so they go now.
            heard = self._bluetooth.heard
            await self._bluetooth.async_stop()
            self._bluetooth = None
            for address in heard:
                self._async_gone(address)

    async def _async_bluetooth_loaded(
        self, _event: Event[EventComponentLoaded]
    ) -> None:
        """Start listening to Bluetooth, now that Home Assistant has it."""
        async with self._lock:
            if self._unsubscribe_bluetooth_loaded is None:
                return

            self._unsubscribe_bluetooth_loaded()
            self._unsubscribe_bluetooth_loaded = None
            await self._async_start_bluetooth()

    async def _async_stop(self) -> None:
        """Stop listening, and take down the cards Spook put up.

        Not the card somebody is working through: that can be an install
        halfway, and cutting it off leaves the Marketplace halfway too. It
        ends the way it would have, and nothing new comes after it.
        """
        self.enabled = False

        for unsubscribe in self._unsubscribe_removed:
            unsubscribe()
        self._unsubscribe_removed.clear()
        for pending in self._look_again.values():
            pending()
        self._look_again.clear()
        self.present.clear()
        for offer in self._offers.values():
            offer.cancel()
        self._offers.clear()

        for listener in self._listeners:
            await listener.async_stop()
        self._listeners.clear()
        self._zeroconf = None
        self._dhcp = None

        if self._unsubscribe_bluetooth_loaded is not None:
            self._unsubscribe_bluetooth_loaded()
            self._unsubscribe_bluetooth_loaded = None

        if self._bluetooth is not None:
            await self._bluetooth.async_stop()
            self._bluetooth = None

        flows = self.hass.config_entries.flow
        for flow in flows.async_progress_by_handler(
            DOMAIN, match_context={"source": SOURCE_INTEGRATION_DISCOVERY}
        ):
            if not flow["context"].get("dismiss_protected"):
                flows.async_abort(flow["flow_id"])

    @callback
    def _async_found_zeroconf(
        self, entry: CatalogEntry, info: ZeroconfServiceInfo
    ) -> None:
        """Consider a zeroconf announcement that matches an entry."""
        self._async_found(
            DiscoveredDevice(
                domain=entry.domain,
                protocol=PROTOCOL_ZEROCONF,
                service_info=info,
                card_per_integration=entry.card_per_integration,
            )
        )

    @callback
    def _async_found_ssdp(self, entry: CatalogEntry, info: SsdpServiceInfo) -> None:
        """Consider an SSDP announcement that matches an entry."""
        rule = ssdp_matching_rule(entry, info)
        self._async_found(
            DiscoveredDevice(
                domain=entry.domain,
                protocol=PROTOCOL_SSDP,
                service_info=info,
                card_per_integration=entry.card_per_integration,
                device=rule.device if rule is not None else None,
            )
        )

    @callback
    def _async_found_bluetooth(
        self, entry: CatalogEntry, info: BluetoothServiceInfoBleak
    ) -> None:
        """Consider a Bluetooth device that matches an entry."""
        self._async_found(
            DiscoveredDevice(
                domain=entry.domain,
                protocol=PROTOCOL_BLUETOOTH,
                service_info=info,
                card_per_integration=entry.card_per_integration,
            )
        )

    @callback
    def _async_heard_again_bluetooth(
        self, entry: CatalogEntry, info: BluetoothServiceInfoBleak
    ) -> None:
        """Keep the latest of what a Bluetooth device said, for its hand-off."""
        device = DiscoveredDevice(
            domain=entry.domain,
            protocol=PROTOCOL_BLUETOOTH,
            service_info=info,
            card_per_integration=entry.card_per_integration,
        )
        if self.enabled and device.service_key in self.present:
            self.present[device.service_key] = device

    @callback
    def _async_found_dhcp(self, entry: CatalogEntry, info: DhcpServiceInfo) -> None:
        """Consider a DHCP request that matches an entry."""
        self._async_found(
            DiscoveredDevice(
                domain=entry.domain,
                protocol=PROTOCOL_DHCP,
                service_info=info,
                card_per_integration=entry.card_per_integration,
            )
        )

    @callback
    def _async_found_infrared(
        self, entry: CatalogEntry, info: InfraredServiceInfo
    ) -> None:
        """Consider a remote control a receiver heard, that matches an entry."""
        self._async_found(
            DiscoveredDevice(
                domain=entry.domain,
                protocol=PROTOCOL_INFRARED,
                service_info=info,
                card_per_integration=entry.card_per_integration,
                device=info.device,
            )
        )

    @callback
    def _async_flow_changed(self, change: str, flow_id: str) -> None:
        """Look again at a device whose hand-off just ended."""
        if change != "removed":
            return

        unique_id = next(
            (
                unique_id
                for unique_id, handed_to in self.handed_off.items()
                if handed_to == flow_id
            ),
            None,
        )
        if unique_id is None:
            return

        del self.handed_off[unique_id]

        @callback
        def _async_look_again(_now: Any) -> None:
            """Offer the device again, unless it was set up or ignored in there."""
            self._look_again.pop(unique_id, None)
            if device := next(
                (
                    device
                    for device in self.present.values()
                    if device.unique_id == unique_id
                ),
                None,
            ):
                self._async_found(device)

        if (pending := self._look_again.pop(unique_id, None)) is not None:
            pending()
        self._look_again[unique_id] = async_call_later(
            self.hass, HANDOFF_SETTLE_SECONDS, _async_look_again
        )

    @callback
    def _async_found_app(self, entry: CatalogEntry, info: HassioServiceInfo) -> None:
        """Consider an app's message that matches an entry."""
        self._async_found(
            DiscoveredDevice(
                domain=entry.domain,
                protocol=PROTOCOL_APPS,
                service_info=info,
                card_per_integration=entry.card_per_integration,
            )
        )

    @callback
    def _async_found(self, device: DiscoveredDevice) -> None:
        """Consider a device the listeners matched to the catalog."""
        if not self.enabled or device.suggestion in self.refused:
            return

        self.present[device.service_key] = device

        # Home Assistant's side has it now: the integration's own flow for
        # the app's message, or a config entry made or ignored since Spook's
        # card went up. Spook's card goes.
        taken_over = async_integration_has_app_message(self.hass, device)
        if taken_over or async_has_config_entry(self.hass, device):
            self._async_take_down(device.unique_id)
            return

        # Devices repeat themselves. One card per device is plenty, Spook's or
        # the integration's own. Also when it fits a second integration: the
        # card that is up already offers both.
        if self._async_is_handed_off(device) or (
            self.hass.config_entries.flow.async_progress_by_handler(
                DOMAIN, match_context={"unique_id": device.unique_id}
            )
        ):
            return

        key = device.service_key
        if key in self._offers:
            return

        offer = self.hass.async_create_background_task(
            self._async_offer(device), name=f"spook discovery {device.unique_id}"
        )
        self._offers[key] = offer
        offer.add_done_callback(lambda _: self._async_offer_done(key, offer))

    @callback
    def _async_take_down(self, unique_id: str) -> None:
        """Take down Spook's card of a device, unless somebody works through it."""
        flows = self.hass.config_entries.flow
        for flow in flows.async_progress_by_handler(
            DOMAIN, match_context={"unique_id": unique_id}
        ):
            if not flow["context"].get("dismiss_protected"):
                flows.async_abort(flow["flow_id"])

    @callback
    def _async_offer_done(
        self, key: tuple[str, str], offer: asyncio.Task[None]
    ) -> None:
        """Forget an offer once it decided, unless a newer one took its place."""
        if self._offers.get(key) is offer:
            del self._offers[key]

    async def _async_offer(self, device: DiscoveredDevice) -> None:
        """Put up a discovered card for the device, unless it is covered."""
        # The task starts eagerly, while the listener is still reporting the
        # announcement to the other entries it matches. Those go first, so
        # the card is decided on every integration the device fits.
        await asyncio.sleep(0)

        if not await async_candidates_to_offer(
            self.hass, self.async_candidates(device)
        ):
            return

        discovery_flow.async_create_flow(
            self.hass,
            DOMAIN,
            {"source": SOURCE_INTEGRATION_DISCOVERY},
            device,
            discovery_key=device.discovery_key,
        )

    @callback
    def async_latest(self, device: DiscoveredDevice) -> DiscoveredDevice | None:
        """Return the latest of what a device said, None once it is gone.

        From the service its card came from, or else from one of its other
        services that is still there, for the same integration.
        """
        if (latest := self.present.get(device.service_key)) is not None:
            return latest

        return next(
            (
                other
                for other in self.present.values()
                if other.suggestion == device.suggestion
            ),
            None,
        )

    @callback
    def async_candidates(self, device: DiscoveredDevice) -> list[DiscoveredDevice]:
        """Return the integrations of the catalog the device fits, right now.

        One each, with the latest of what the device said, by name. Not one
        that refused the device already. A fixed order, not a ranking: Spook
        does not pick between integrations it did not write.
        """
        candidates: dict[str, DiscoveredDevice] = {}
        for other in self.present.values():
            if (
                other.unique_id != device.unique_id
                or other.domain not in self.catalog
                or other.suggestion in self.refused
            ):
                continue

            # One card for an integration can stand for more devices: LG's
            # air conditioner on one receiver, its TV on another. The first
            # heard that can be set up right now, so the card never leads
            # to a setup that stops for want of an emitter. None that can:
            # the first heard, and the guards keep the card away.
            chosen = candidates.setdefault(other.domain, other)
            if async_needs_infrared_emitter(
                self.hass, chosen
            ) and not async_needs_infrared_emitter(self.hass, other):
                candidates[other.domain] = other

        return sorted(
            candidates.values(),
            key=lambda candidate: (
                self.catalog[candidate.domain].name.casefold(),
                candidate.domain,
            ),
        )

    @callback
    def _async_is_handed_off(self, device: DiscoveredDevice) -> bool:
        """Return whether the integration's own flow has the device right now."""
        if (flow_id := self.handed_off.get(device.unique_id)) is None:
            return False

        try:
            self.hass.config_entries.flow.async_get(flow_id)
        except UnknownFlow:
            del self.handed_off[device.unique_id]
            return False

        return True

    @callback
    def _async_gone(self, name: str, domain: str | None = None) -> None:
        """Take down the card of a device that said goodbye.

        With `domain`, only for that integration: a device over DHCP that
        asks under a name only another entry takes is still there, for that
        other one. Not a card somebody is working through: a device often
        goes quiet exactly because it is being set up. Not one of a device
        that is still there on another service either.
        """

        def _is_gone(device: DiscoveredDevice) -> bool:
            return device.service_id == name and domain in (None, device.domain)

        # Every offer has its device in `present`: it goes in there first.
        gone_keys = [key for key, device in self.present.items() if _is_gone(device)]
        for key in gone_keys:
            if (offer := self._offers.pop(key, None)) is not None:
                offer.cancel()

        gone = [self.present.pop(key) for key in gone_keys]

        # A remote control that needs an emitter Home Assistant lacks keeps
        # no card up: the TV's receiver left, the air conditioner that is
        # left would lead to a setup that stops right away.
        still_there = {
            device.unique_id
            for device in self.present.values()
            if not async_needs_infrared_emitter(self.hass, device)
        }
        gone_ids = {device.unique_id for device in gone} - still_there

        self.hass.config_entries.flow.async_dismiss_discovery_flows(
            DiscoveredDevice,
            lambda device: bool(
                device.unique_id in gone_ids
                or (_is_gone(device) and device.unique_id not in still_there)
            ),
        )

    @callback
    def _async_ignore_taken_back(self, entry: ConfigEntry) -> None:
        """Look at a device again, once somebody took back ignoring it.

        Ignored on Spook's own card, or on the integration's own flow Spook
        handed the device to. A device on SSDP needs no asking again: the
        one that is there is in `present`, and Home Assistant hears it again
        by itself every ten minutes. Nor an app: its message is in `present`
        for as long as the Supervisor lists it.
        """
        if self._zeroconf is not None:
            for service_type, name in self._zeroconf_services(entry):
                self._zeroconf.async_look_again(service_type, name)

        if self._bluetooth is not None:
            for address in self._bluetooth_addresses(entry):
                self._bluetooth.async_look_again(address)

        if self._dhcp is not None:
            for macaddress in self._dhcp_addresses(entry):
                self._dhcp.async_look_again(macaddress)

        # Ignore names the services that announced while it was ignored, not
        # the ones that were there already. One of those can be the one left.
        # An integration's own entry has an ID of its own choosing, so for
        # that one every device of the integration gets another look. The
        # guards keep it to the devices nobody has decided about yet.
        for device in list(self.present.values()):
            if device.unique_id == entry.unique_id or (
                entry.domain != DOMAIN and device.domain == entry.domain
            ):
                self._async_found(device)

    def _zeroconf_services(self, entry: ConfigEntry) -> list[tuple[str, str]]:
        """Return the zeroconf services an ignored entry remembers."""
        services: list[tuple[str, str]] = []

        for discovery_key in entry.discovery_keys.get(DOMAIN, ()):
            match discovery_key:
                case DiscoveryKey(
                    version=1, key=(protocol, str() as service_type, str() as name)
                ) if protocol == PROTOCOL_ZEROCONF:
                    services.append((service_type, name))

        if entry.domain not in self.catalog:
            return services

        for discovery_key in entry.discovery_keys.get(SOURCE_ZEROCONF, ()):
            match discovery_key:
                case DiscoveryKey(
                    version=1, key=(str() as service_type, str() as name)
                ):
                    services.append((service_type, name))

        return services

    def _bluetooth_addresses(self, entry: ConfigEntry) -> list[str]:
        """Return the Bluetooth addresses an ignored entry remembers."""
        addresses: list[str] = []

        for discovery_key in entry.discovery_keys.get(DOMAIN, ()):
            match discovery_key:
                case DiscoveryKey(version=1, key=(protocol, str() as address)) if (
                    protocol == PROTOCOL_BLUETOOTH
                ):
                    addresses.append(address)

        if entry.domain not in self.catalog:
            return addresses

        for discovery_key in entry.discovery_keys.get(SOURCE_BLUETOOTH, ()):
            match discovery_key:
                case DiscoveryKey(version=1, key=str() as address):
                    addresses.append(address)

        return addresses

    def _dhcp_addresses(self, entry: ConfigEntry) -> list[str]:
        """Return the MAC addresses an ignored entry remembers."""
        addresses: list[str] = []

        for discovery_key in entry.discovery_keys.get(DOMAIN, ()):
            match discovery_key:
                case DiscoveryKey(version=1, key=(protocol, str() as macaddress)) if (
                    protocol == PROTOCOL_DHCP
                ):
                    addresses.append(macaddress)

        if entry.domain not in self.catalog:
            return addresses

        for discovery_key in entry.discovery_keys.get(SOURCE_DHCP, ()):
            match discovery_key:
                case DiscoveryKey(version=1, key=str() as macaddress):
                    addresses.append(macaddress)

        return addresses


async def async_setup_discovery(
    hass: HomeAssistant,
) -> Callable[[], Coroutine[Any, Any, None]]:
    """Follow the switch in Spook's settings, listening while it is on.

    Returns what stops it all again, for when Spook unloads.
    """
    discovery = hass.data[DATA_DISCOVERY] = SpookDiscovery(hass)
    settings = async_get_settings(hass)
    await async_remember_installed(hass)

    # Whether the setting is still followed. A change that was sent out just
    # before the unload can arrive after it, and would start the listening
    # again on a discovery nobody stops any more.
    following = True

    async def _async_settings_changed() -> None:
        """Follow the switch. Any other setting changing is a no-op here."""
        if not following:
            return

        await discovery.async_switch(enabled=settings.switch(DISCOVERY))

    unsubscribe = async_dispatcher_connect(
        hass, SIGNAL_SETTINGS_CHANGED, _async_settings_changed
    )

    # A setup that does not get to the end undoes itself: nobody else gets
    # the unload below to do it.
    try:
        await discovery.async_switch(enabled=settings.switch(DISCOVERY))
    except BaseException:
        following = False
        unsubscribe()
        hass.data.pop(DATA_DISCOVERY, None)
        await discovery.async_switch(enabled=False)
        raise

    async def _async_unload() -> None:
        """Stop following the setting, and stop listening."""
        nonlocal following
        following = False
        unsubscribe()
        hass.data.pop(DATA_DISCOVERY, None)
        await discovery.async_switch(enabled=False)

    return _async_unload
