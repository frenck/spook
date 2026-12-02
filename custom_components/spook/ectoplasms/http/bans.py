"""Spook - Your homie. Shared handling of Home Assistant's IP bans."""

from __future__ import annotations

import asyncio
from ipaddress import IPv4Address, IPv6Address, ip_address
from typing import TYPE_CHECKING, Any

from homeassistant.components.http.ban import (
    IP_BANS_FILE,
    KEY_BAN_MANAGER,
    KEY_FAILED_LOGIN_ATTEMPTS,
)
from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.util import yaml as yaml_util
from homeassistant.util.file import write_utf8_file_atomic
from homeassistant.util.hass_dict import HassKey

from ...const import DOMAIN

if TYPE_CHECKING:
    from collections.abc import Iterable

    from aiohttp.web import Application

    from homeassistant.components.http.ban import IpBanManager
    from homeassistant.core import HomeAssistant

type IPAddress = IPv4Address | IPv6Address

# Two unbans at once would each read the file, and the last one to write it
# would put back what the first one took out.
_DATA_FILE_LOCK: HassKey[asyncio.Lock] = HassKey("spook_http_ip_bans_file_lock")


@callback
def async_get_ban_manager(hass: HomeAssistant) -> tuple[Application, IpBanManager]:
    """Return the web app and the manager of its bans, or why there are none.

    Home Assistant only keeps bans with `ip_ban_enabled` on, which it is
    unless somebody turned it off.
    """
    if (http := hass.http) is None or (
        ban_manager := http.app.get(KEY_BAN_MANAGER)
    ) is None:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="http_ip_ban_disabled",
        )

    return http.app, ban_manager


@callback
def async_lift_bans(
    app: Application, ban_manager: IpBanManager, addresses: Iterable[IPAddress]
) -> list[IPAddress]:
    """Lift the bans on these addresses, right away. Return the ones lifted.

    The failed logins go too. Kept, the next mistake from that address would
    ban it again straight away.
    """
    failed_logins = app[KEY_FAILED_LOGIN_ATTEMPTS]
    lifted: list[IPAddress] = []

    for address in addresses:
        failed_logins.pop(address, None)
        if ban_manager.ip_bans_lookup.pop(address, None) is not None:
            lifted.append(address)

    return lifted


async def async_forget_bans(
    hass: HomeAssistant, ban_manager: IpBanManager, addresses: set[IPAddress]
) -> set[IPAddress]:
    """Take the bans on these addresses out of the file. Return those taken out.

    Raises a translated error when the file could not be read or written.
    """
    lock = hass.data.setdefault(_DATA_FILE_LOCK, asyncio.Lock())
    async with lock:
        try:
            return await hass.async_add_executor_job(
                _forget_bans, ban_manager.path, addresses
            )
        except (OSError, HomeAssistantError) as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="http_unban_not_saved",
                translation_placeholders={
                    "file": IP_BANS_FILE,
                    "error": str(err),
                },
            ) from err


def _parse(key: Any) -> IPAddress | None:
    """Return the address a key in the file stands for, if it is one.

    Parsed the way Home Assistant does when it loads the file, so a key it
    reads as an address is read as the same one here.
    """
    try:
        return ip_address(key)
    except ValueError:
        return None


def _forget_bans(path: str, addresses: set[IPAddress]) -> set[IPAddress]:
    """Rewrite the ban file without the bans on these addresses.

    Read from the file itself, not from what Home Assistant has in memory:
    an entry it could not load stays, as it was. Addresses are compared once
    parsed, so `2001:DB8::1` in the file is `2001:db8::1`.

    This runs in the executor.
    """
    try:
        bans = yaml_util.load_yaml_dict(path)
    except FileNotFoundError:
        return set()

    kept: dict[Any, Any] = {}
    forgotten: set[IPAddress] = set()
    for key, value in bans.items():
        address = _parse(key)
        if address is not None and address in addresses:
            forgotten.add(address)
        else:
            kept[key] = value

    if forgotten:
        # The same shape Home Assistant appends a ban in, so the next one it
        # adds looks like the rest.
        write_utf8_file_atomic(
            path,
            "".join("\n" + yaml_util.dump({key: value}) for key, value in kept.items()),
        )

    return forgotten
