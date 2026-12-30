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
from ipaddress import ip_address
from typing import TYPE_CHECKING, Final
from uuid import uuid4

from yarl import URL

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.network import NoURLAvailableError, get_url
from homeassistant.helpers.storage import Store
from homeassistant.util.hass_dict import HassKey

from ....base.settings import (
    VSCODE_ACCESS,
    VSCODE_ANYWHERE,
    VSCODE_HOME_NETWORK,
    VSCODE_HOME_NETWORK_TAILSCALE,
    async_get_settings,
)
from ....const import LOGGER
from .tailscale import is_tailscale, own_tailscale_addresses

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

STORAGE_KEY: Final = "spook.editor_starts"
STORAGE_VERSION: Final = 1

# An editor that stayed away for more starts than this asks once too often.
KEPT_STARTS: Final = 100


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

    A certificate is never for such an address.
    """
    api = hass.config.api
    if api is None or api.use_ssl:
        return []

    return [f"http://{address}:{api.port}" for address in own_tailscale_addresses(hass)]


def _goes_through_tailscale(url: str) -> bool:
    """Return whether this is an address or a name of Tailscale."""
    host = URL(url).host or ""
    try:
        return is_tailscale(ip_address(host))
    except ValueError:
        return host.endswith(".ts.net")


def own_addresses(hass: HomeAssistant) -> list[str]:
    """Return the addresses this home knows for itself.

    The nearest first, then the ones that work from elsewhere. Only where the
    home takes VS Code from: an editor offers these to the person.
    """
    access = async_get_settings(hass).choice(VSCODE_ACCESS)
    options = [{"allow_external": False, "allow_cloud": False}]
    if access == VSCODE_ANYWHERE:
        options.append({"allow_internal": False, "allow_cloud": False})

    addresses = []
    for allowed in options:
        try:
            addresses.append(get_url(hass, **allowed))
        except NoURLAvailableError:
            continue

    if access == VSCODE_ANYWHERE and "cloud" in hass.config.components:
        # Its library is only there once the cloud is.
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.cloud import (  # noqa: PLC0415
            CloudNotAvailable,
            async_remote_ui_url,
        )

        with suppress(CloudNotAvailable):
            addresses.append(async_remote_ui_url(hass))

    if access in (VSCODE_ANYWHERE, VSCODE_HOME_NETWORK_TAILSCALE):
        addresses.extend(_tailscale_addresses(hass))

    # Somebody can have one of Tailscale as the local address of the home.
    if access == VSCODE_HOME_NETWORK:
        addresses = [url for url in addresses if not _goes_through_tailscale(url)]

    return list(dict.fromkeys(addresses))


async def async_remove_editor_starts(hass: HomeAssistant) -> None:
    """Forget the starts, for Spook being removed."""
    hass.data.pop(DATA_STARTS, None)
    await _store(hass).async_remove()
