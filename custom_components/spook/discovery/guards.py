"""Spook - Your homie. When discovery stays quiet about a device.

A suggestion to install something is only worth showing when nothing else
has the device covered. Home Assistant's own card is always the better
answer, and so is an integration that is installed already, once Home
Assistant's discovery knows about it.
"""

from __future__ import annotations

from contextlib import suppress
from typing import TYPE_CHECKING, Any, Final

from homeassistant.config_entries import SOURCE_HASSIO
from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.service_info.dhcp import DhcpServiceInfo
from homeassistant.helpers.service_info.ssdp import SsdpServiceInfo
from homeassistant.loader import (
    async_get_bluetooth,
    async_get_custom_components,
    async_get_dhcp,
    async_get_ssdp,
    async_get_zeroconf,
)
from homeassistant.util.hass_dict import HassKey

from ..const import LOGGER
from .infrared import InfraredServiceInfo
from .listeners.dhcp import running_matchers as dhcp_running_matchers
from .matching import (
    bluetooth_claimed_by,
    dhcp_claimed_by,
    ssdp_claimed_by,
    zeroconf_claimed_by,
)
from .schema import (
    PROTOCOL_APPS,
    PROTOCOL_BLUETOOTH,
    PROTOCOL_INFRARED,
    PROTOCOL_ZEROCONF,
)

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping, Sequence

    from homeassistant.core import HomeAssistant

    from . import DiscoveredDevice

# What a moved or renamed internal of zeroconf, SSDP or Bluetooth raises when
# touched.
_MOVED = (ImportError, AttributeError, KeyError, TypeError)

# The custom integrations there were when Spook first started, which is
# while Home Assistant starts. Its discovery of apps reads their messages
# right after, for the integrations it has then.
_INSTALLED_AT_START: Final[HassKey[frozenset[str]]] = HassKey(
    "spook_discovery_installed_at_start"
)


async def async_remember_installed(hass: HomeAssistant) -> None:
    """Remember which custom integrations are installed, as Spook first starts.

    Once: a reload of Spook is no restart of Home Assistant. An integration
    installed in between is still one Home Assistant's discovery of apps
    does not know about.
    """
    if _INSTALLED_AT_START in hass.data:
        return

    hass.data[_INSTALLED_AT_START] = frozenset(await async_get_custom_components(hass))


async def async_candidates_to_offer(
    hass: HomeAssistant, candidates: Sequence[DiscoveredDevice]
) -> list[DiscoveredDevice]:
    """Return the integrations to offer for one device, none to stay quiet.

    A device can fit more than one integration. A reason to stay quiet
    about one of them is a reason for all: an integration that has a config
    entry, or that Home Assistant's own discovery knows, has the device
    covered, the way a built-in one would. Offering the others next to it
    only competes with that.

    One that is installed, and that Home Assistant's discovery only learns
    about at the next restart, is the one somebody picked already. The card
    offers that one alone.
    """
    for device in candidates:
        if reason := await async_reason_to_stay_quiet(hass, device):
            LOGGER.debug("Discovery stays quiet about %s: %s", device.unique_id, reason)
            return []

    installed = await async_get_custom_components(hass)
    return [device for device in candidates if device.domain in installed] or list(
        candidates
    )


# One reason after the other, each its own way out.
# pylint: disable-next=too-many-return-statements
async def async_reason_to_stay_quiet(  # noqa: PLR0911
    hass: HomeAssistant, device: DiscoveredDevice
) -> str | None:
    """Return why the device is not Spook's to suggest, None when it is.

    The reason is for the debug log, nobody else reads it.
    """
    domain = device.domain

    if async_has_config_entry(hass, device):
        return f"{domain} has a config entry already"

    if claimed_by := await _async_claimed_by_running(hass, device):
        return f"the device is claimed by {claimed_by}"

    if async_integration_has_app_message(hass, device):
        return f"{domain} has a flow for the app's message already"

    # Most integrations for a remote control send their commands through an
    # emitter, and their setup stops right away without one. A card that
    # leads to that only gets in the way. The rule that heard it says when
    # the receiver alone is enough, like for LG's TV.
    if async_needs_infrared_emitter(hass, device):
        return "there is no infrared emitter to set it up with"

    # Installed, and known to the loader: through the Marketplace at once,
    # copied in by hand once Home Assistant scans for it again. Home
    # Assistant's own discovery only learns about it at the next restart.
    # Until then the card stays Spook's, for the devices the integration
    # asks for itself. Only those: Spook never discovers more for an
    # integration than it does on its own.
    if domain in await async_get_custom_components(hass):
        if device.protocol == PROTOCOL_APPS:
            if await _async_installed_at_start(hass, domain):
                return f"{domain} is installed already"
        elif not await _async_claimed_by_itself(hass, device):
            return f"{domain} is installed already"

    return None


@callback
def async_has_config_entry(hass: HomeAssistant, device: DiscoveredDevice) -> bool:
    """Return whether the device's integration has a config entry.

    Ignored and disabled ones too: somebody already decided about it.
    """
    return bool(
        hass.config_entries.async_entries(
            device.domain, include_ignore=True, include_disabled=True
        )
    )


@callback
def async_needs_infrared_emitter(hass: HomeAssistant, device: DiscoveredDevice) -> bool:
    """Return whether a remote control needs an emitter Home Assistant lacks."""
    info = device.service_info
    if not isinstance(info, InfraredServiceInfo) or not info.emitter:
        return False

    return not async_has_infrared_emitter(hass)


@callback
def async_has_infrared_emitter(hass: HomeAssistant) -> bool:
    """Return whether Home Assistant has an infrared emitter, any at all."""
    if "infrared" not in hass.config.components:
        return False

    # Imported here: the library it brings along is only there when Home
    # Assistant's infrared integration is.
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.infrared import async_get_emitters  # noqa: PLC0415

    return bool(async_get_emitters(hass))


@callback
def async_integration_has_app_message(
    hass: HomeAssistant, device: DiscoveredDevice
) -> bool:
    """Return whether the integration's own flow has an app's message already.

    Home Assistant hears a new message of an app at once, and starts the
    integration's flow for it when the integration is installed by then,
    also one installed since it started. Its card is the better one.
    """
    if device.protocol != PROTOCOL_APPS:
        return False

    key = device.handoff_discovery_key
    return any(
        flow["context"].get("discovery_key") == key
        for flow in hass.config_entries.flow.async_progress_by_handler(
            device.domain, match_context={"source": SOURCE_HASSIO}
        )
    )


async def _async_installed_at_start(hass: HomeAssistant, domain: str) -> bool:
    """Return whether Home Assistant's discovery of apps knows the integration.

    It reads the messages of apps once, when it starts, for the
    integrations installed then, and after that only hears of new ones. An
    integration installed since gets the message of an app that was there
    already only after the next restart, so until then the card stays
    Spook's. An app asks for its integration by name, so there is nothing
    else to compare.

    Nothing remembered, as when discovery did not set up: installed counts
    as known. Quiet is the safe side.
    """
    if (installed := hass.data.get(_INSTALLED_AT_START)) is None:
        return True

    return domain in installed


async def _async_claimed_by_running(
    hass: HomeAssistant, device: DiscoveredDevice
) -> str | None:
    """Return the integration Home Assistant's running discovery gives it to."""
    # Home Assistant gives an app's message to the integration it names,
    # and to no other. Its discovery does not hear infrared at all.
    if device.protocol in (PROTOCOL_APPS, PROTOCOL_INFRARED):
        return None

    info = device.service_info
    if isinstance(info, SsdpServiceInfo):
        return await _async_ssdp_claimed_by_running(hass, info)

    if device.protocol == PROTOCOL_BLUETOOTH:
        if (running := _running_bluetooth_matchers()) is None:
            running = await async_get_bluetooth(hass)
        return bluetooth_claimed_by(running, info)  # type: ignore[arg-type]

    if isinstance(info, DhcpServiceInfo):
        return await _async_dhcp_claimed_by_running(hass, info)

    return _claimed_by(await _async_running_matchers(hass), device)


async def _async_claimed_by_itself(
    hass: HomeAssistant, device: DiscoveredDevice
) -> bool:
    """Return whether the integration's own matchers ask for the device."""
    info = device.service_info
    if isinstance(info, SsdpServiceInfo):
        matchers = await async_get_ssdp(hass)
        own = {device.domain: matchers.get(device.domain, [])}
        return ssdp_claimed_by(own, info) is not None

    if device.protocol == PROTOCOL_BLUETOOTH:
        own_bluetooth = [
            matcher
            for matcher in await async_get_bluetooth(hass)
            if matcher.get("domain") == device.domain
        ]
        return bluetooth_claimed_by(own_bluetooth, info) is not None  # type: ignore[arg-type]

    if isinstance(info, DhcpServiceInfo):
        own_dhcp = [
            m for m in await async_get_dhcp(hass) if m["domain"] == device.domain
        ]
        return dhcp_claimed_by(own_dhcp, info) is not None

    matchers = await async_get_zeroconf(hass)
    return _claimed_by(matchers, device, only=device.domain) is not None


async def _async_ssdp_claimed_by_running(
    hass: HomeAssistant, info: SsdpServiceInfo
) -> str | None:
    """Return the integration Home Assistant's SSDP discovery gives it to.

    Asked with the matchers it started with: an integration installed after
    that is not in them until the next restart. Without those to ask, the
    loader's table stands in, the one it would start with now.
    """
    with suppress(*_MOVED):
        # Imported here: a moved internal is the loader's table, not a Spook
        # that fails to load. The SSDP integration's requirements come with
        # it, and are only there when that integration is.
        # pylint: disable-next=import-outside-toplevel
        from async_upnp_client.utils import CaseInsensitiveDict  # noqa: PLC0415

        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.ssdp.const import (  # noqa: PLC0415
            DOMAIN as SSDP_DOMAIN,
            SSDP_SCANNER,
        )

        if (running := hass.data.get(SSDP_DOMAIN)) is not None:
            fields = CaseInsensitiveDict(dict(info.ssdp_headers), **info.upnp)
            claimed = running[SSDP_SCANNER].integration_matchers.async_matching_domains(
                fields
            )
            return min(claimed) if claimed else None

    return ssdp_claimed_by(await async_get_ssdp(hass), info)


async def _async_dhcp_claimed_by_running(
    hass: HomeAssistant, info: DhcpServiceInfo
) -> str | None:
    """Return the integration Home Assistant's DHCP discovery gives it to.

    Asked with the matchers it started with, read through the DHCP
    listener, the one place that touches DHCP's internals. Without those,
    the loader's list stands in. Also the integrations that follow the
    devices they have over DHCP: one that has this one hears of it itself.
    """
    matchers = dhcp_running_matchers(hass)
    if matchers is None:
        matchers = await async_get_dhcp(hass)

    return dhcp_claimed_by(matchers, info) or _dhcp_registered_to(
        hass, matchers, info.macaddress
    )


def _dhcp_registered_to(
    hass: HomeAssistant, matchers: Iterable[Mapping[str, Any]], macaddress: str
) -> str | None:
    """Return the integration that follows the device by its MAC address, if any.

    The integrations that ask Home Assistant's DHCP discovery for devices
    they have already: one of those has this one, and hears of its new
    address. Not Spook's to suggest.
    """
    following = {
        str(matcher["domain"])
        for matcher in matchers
        if matcher.get("registered_devices")
    }
    if not following:
        return None

    # One device per config entry: every integration that has the device
    # has its own entry for it, the way Home Assistant's DHCP discovery
    # looks them up too.
    for device in dr.async_get(hass).async_get_devices(
        connections={(dr.CONNECTION_NETWORK_MAC, dr.format_mac(macaddress))}
    ):
        entry = hass.config_entries.async_get_entry(device.config_entry_id)
        if entry is not None and entry.domain in following:
            return entry.domain

    return None


async def _async_running_matchers(hass: HomeAssistant) -> Mapping[str, Any]:
    """Return the matchers Home Assistant's zeroconf discovery runs with.

    Built once, when it started: an integration installed after that is not
    in it until the next restart. Without it to look at, the loader's table
    stands in, the one it would start with now.
    """
    with suppress(*_MOVED):
        # Imported here: a moved internal is the loader's table, not a Spook
        # that fails to load.
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.zeroconf.const import (  # noqa: PLC0415
            DATA_DISCOVERY,
        )

        if (running := hass.data.get(DATA_DISCOVERY)) is not None:
            return dict(running.zeroconf_types)

    return await async_get_zeroconf(hass)


def _running_bluetooth_matchers() -> list[dict[str, Any]] | None:
    """Return the matchers Home Assistant's Bluetooth discovery runs with.

    Held by its manager, in private. None when that cannot be had: not set
    up, or moved. The loader's list then stands in, the one it would start
    with now.
    """
    with suppress(*_MOVED, RuntimeError):
        # Imported here, and for Bluetooth's libraries too: a Home Assistant
        # without them still loads Spook.
        # pylint: disable-next=import-outside-toplevel
        from habluetooth import get_manager  # noqa: PLC0415

        # pylint: disable-next=protected-access
        matcher = get_manager()._integration_matcher  # noqa: SLF001
        # pylint: disable-next=protected-access
        return list(matcher._integration_matchers)  # noqa: SLF001

    return None


def _claimed_by(
    matchers: Mapping[str, Any],
    device: DiscoveredDevice,
    *,
    only: str | None = None,
) -> str | None:
    """Return the integration whose matchers claim the device, if any does.

    Home Assistant's own zeroconf matchers, built-in and installed
    integrations alike, asked the way its discovery asks them. With `only`,
    the matchers of that one integration.
    """
    if device.protocol != PROTOCOL_ZEROCONF:
        return None

    if only is not None:
        matchers = {
            service_type: [m for m in found if m.get("domain") == only]
            for service_type, found in matchers.items()
        }

    return zeroconf_claimed_by(matchers, device.service_info)
