"""Tests for the http.list_bans action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.exceptions import ServiceValidationError, Unauthorized
import pytest

from custom_components.spook.ectoplasms.http.services import list_bans

from .conftest import async_call, async_set_up_http

if TYPE_CHECKING:
    from pathlib import Path

    from aiohttp.test_utils import TestClient
    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import ClientSessionGenerator

    from homeassistant.core import HomeAssistant

# As Home Assistant writes them, and as somebody might by hand: an IPv6
# address in capitals, a time without a time zone, one Home Assistant cannot
# read, and one that is not an address at all.
BAN_FILE = """
203.0.113.7:
  banned_at: '2026-11-20T08:00:00+00:00'

2001:DB8::1:
  banned_at: '2026-11-01T08:00:00+00:00'

198.51.100.4:
  banned_at: '2026-07-01T12:00:00'

192.0.2.1:
  banned_at: not a time

not-an-address:
  banned_at: '2026-11-01T08:00:00+00:00'
"""


async def test_lists_nothing_without_bans(
    hass: HomeAssistant, client: TestClient, hass_admin_user: MockUser
) -> None:
    """No ban file, no bans."""
    _ = client

    assert await async_call(hass, "list_bans", hass_admin_user) == {"bans": []}


async def test_lists_the_bans_oldest_first(
    hass: HomeAssistant,
    hass_client_no_auth: ClientSessionGenerator,
    ban_file: Path,
    hass_admin_user: MockUser,
) -> None:
    """The bans Home Assistant loaded, in UTC, addresses written out the same way."""
    ban_file.write_text(BAN_FILE)  # noqa: ASYNC240
    await async_set_up_http(hass, hass_client_no_auth)

    assert await async_call(hass, "list_bans", hass_admin_user) == {
        "bans": [
            # Home Assistant takes a time without a time zone as local time.
            {"ip_address": "198.51.100.4", "banned_at": "2026-07-01T19:00:00+00:00"},
            {"ip_address": "2001:db8::1", "banned_at": "2026-11-01T08:00:00+00:00"},
            {"ip_address": "203.0.113.7", "banned_at": "2026-11-20T08:00:00+00:00"},
        ]
    }


async def test_lists_a_ban_made_while_running(
    hass: HomeAssistant, client: TestClient, hass_admin_user: MockUser
) -> None:
    """Failed logins until Home Assistant bans the address, which is listed."""
    for _ in range(2):
        await client.get("/api/")

    bans = (await async_call(hass, "list_bans", hass_admin_user))["bans"]  # type: ignore[index]

    assert [ban["ip_address"] for ban in bans] == ["127.0.0.1"]


async def test_refused_for_a_non_admin(
    hass: HomeAssistant, client: TestClient, hass_read_only_user: MockUser
) -> None:
    """Who got banned is for an admin to see."""
    _ = client

    with pytest.raises(Unauthorized):
        await async_call(hass, "list_bans", hass_read_only_user)


async def test_says_banning_is_off(
    hass: HomeAssistant,
    hass_client_no_auth: ClientSessionGenerator,
    ban_file: Path,
    hass_admin_user: MockUser,
) -> None:
    """With IP banning off, Home Assistant keeps no bans at all."""
    ban_file.write_text(BAN_FILE)  # noqa: ASYNC240
    await async_set_up_http(hass, hass_client_no_auth, ip_ban_enabled=False)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "list_bans", hass_admin_user)

    assert raised.value.translation_key == "http_ip_ban_disabled"


async def test_says_banning_is_off_without_a_web_server(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Without the web server, there is nothing that bans."""
    hass.config.components.add("http")
    assert hass.http is None
    assert list_bans.SpookService(hass).async_register()

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "list_bans", hass_admin_user)

    assert raised.value.translation_key == "http_ip_ban_disabled"
