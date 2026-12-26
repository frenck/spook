"""What tells an editor that two addresses are one home.

The ID of a home is not enough for that: a restored copy has the same one. So
a home also has an ID for each time it started. Two addresses with the same
start are one running home. And a home that does not know a start an editor saw
before is a copy, or was put back from a backup.
"""

from __future__ import annotations

import asyncio
from contextlib import suppress
from dataclasses import dataclass, field
from ipaddress import IPv4Network, ip_address
from typing import TYPE_CHECKING, Final
from uuid import uuid4

from homeassistant.components.network import async_get_loaded_adapters
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.network import NoURLAvailableError, get_url
from homeassistant.helpers.storage import Store
from homeassistant.util.hass_dict import HassKey

from ....const import LOGGER

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

STORAGE_KEY: Final = "spook.editor_starts"
STORAGE_VERSION: Final = 1

# An editor that stayed away for more starts than this asks once too often.
KEPT_STARTS: Final = 100

# Tailscale gives every machine an address out of these.
TAILSCALE_ADDRESSES: Final = IPv4Network("100.64.0.0/10")


@dataclass(slots=True)
class _Starts:
    """The starts of this home that an editor could have seen, newest last."""

    ids: list[str] = field(default_factory=list)
    # Without what was written down, nobody can tell which starts were ours.
    readable: bool = True


DATA_STARTS: Final[HassKey[_Starts]] = HassKey(STORAGE_KEY)
_LOCK: Final[HassKey[asyncio.Lock]] = HassKey(f"{STORAGE_KEY}.lock")


def _store(hass: HomeAssistant) -> Store[dict[str, list[str]]]:
    """Return where the starts are. They are made up, and say nothing."""
    return Store(hass, STORAGE_VERSION, STORAGE_KEY, private=True)


async def async_starts(hass: HomeAssistant) -> _Starts:
    """Return the starts, with this one at the end.

    This start gets its ID when the first editor asks, and keeps it until Home
    Assistant stops, also when Spook reloads. A start no editor saw is one
    nobody will ever ask about.
    """
    async with hass.data.setdefault(_LOCK, asyncio.Lock()):
        if (known := hass.data.get(DATA_STARTS)) is not None:
            return known

        store = _store(hass)
        starts = _Starts()
        try:
            stored = await store.async_load() or {}
            starts.ids = [start for start in stored["starts"] if isinstance(start, str)]
        except KeyError:
            pass
        except (HomeAssistantError, NotImplementedError, TypeError) as err:
            LOGGER.warning("Spook could not read the starts it knows: %s", err)
            starts.readable = False

        starts.ids = [*starts.ids, uuid4().hex][-KEPT_STARTS:]
        # Write it down before an editor hears of it. A crash would otherwise
        # make this home look like a copy of itself.
        await store.async_save({"starts": starts.ids})
        hass.data[DATA_STARTS] = starts
        return starts


def _tailscale_addresses(hass: HomeAssistant) -> list[str]:
    """Return where this home is in Tailscale, when it runs on this machine.

    Home Assistant turns on only the network adapter it uses itself, so this
    looks at the others as well. A certificate is never for such an address.
    """
    api = hass.config.api
    if api is None or api.use_ssl:
        return []

    return [
        f"http://{ipv4['address']}:{api.port}"
        for adapter in async_get_loaded_adapters(hass)
        for ipv4 in adapter["ipv4"]
        if ip_address(ipv4["address"]) in TAILSCALE_ADDRESSES
    ]


def own_addresses(hass: HomeAssistant) -> list[str]:
    """Return the addresses this home knows for itself.

    The nearest first, then the ones that work from elsewhere.
    """
    addresses = []
    for options in (
        {"allow_external": False, "allow_cloud": False},
        {"allow_internal": False, "allow_cloud": False},
    ):
        try:
            addresses.append(get_url(hass, **options))
        except NoURLAvailableError:
            continue

    if "cloud" in hass.config.components:
        # Its library is only there once the cloud is.
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.cloud import (  # noqa: PLC0415
            CloudNotAvailable,
            async_remote_ui_url,
        )

        with suppress(CloudNotAvailable):
            addresses.append(async_remote_ui_url(hass))

    addresses.extend(_tailscale_addresses(hass))

    return list(dict.fromkeys(addresses))


async def async_remove_editor_starts(hass: HomeAssistant) -> None:
    """Forget the starts, for Spook being removed."""
    hass.data.pop(DATA_STARTS, None)
    await _store(hass).async_remove()
