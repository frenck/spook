"""Tests for the http.unban_ip action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
from contextlib import suppress
from http import HTTPStatus
from ipaddress import ip_address
import threading
from typing import TYPE_CHECKING
from unittest.mock import patch

from homeassistant.components.http.ban import (
    KEY_FAILED_LOGIN_ATTEMPTS,
    IpBan,
    IpBanManager,
)
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
from homeassistant.util.file import WriteError
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.http import bans

from .conftest import THRESHOLD, async_call, async_set_up_http, ban_manager

if TYPE_CHECKING:
    from pathlib import Path

    from aiohttp.test_utils import TestClient
    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import ClientSessionGenerator

    from homeassistant.core import HomeAssistant

# The address the test client knocks from.
CLIENT = "127.0.0.1"

# An address Home Assistant bans while Spook is busy with the file.
NEWCOMER = "198.51.100.23"

# What follows an address in the file, the way Home Assistant writes it.
BANNED_AT = "\n  banned_at: '2026-11-20T08:00:00+00:00'\n"

# A ban file somebody has been in: a comment, an IPv6 address in capitals, a
# ban Home Assistant cannot read and a key that is not an address at all.
BAN_FILE = """# Banned by Home Assistant.

203.0.113.7:
  banned_at: '2026-11-20T08:00:00+00:00'

2001:DB8::1:
  banned_at: '2026-11-01T08:00:00+00:00'

192.0.2.1:
  banned_at: not a time

not-an-address:
  banned_at: '2026-11-01T08:00:00+00:00'
"""


@pytest.fixture(name="banned")
async def fixture_banned(
    hass: HomeAssistant,
    hass_client_no_auth: ClientSessionGenerator,
    ban_file: Path,
) -> TestClient:
    """Return a client for a web server that loaded the ban file above."""
    ban_file.write_text(BAN_FILE)  # noqa: ASYNC240
    return await async_set_up_http(hass, hass_client_no_auth)


async def _async_bans_after_restart(hass: HomeAssistant) -> set[str]:
    """Return the bans Home Assistant would load from the file on a restart."""
    reloaded = IpBanManager(hass)
    await reloaded.async_load()
    return {str(address) for address in reloaded.ip_bans_lookup}


async def test_unbans_and_keeps_the_rest_of_the_file(
    hass: HomeAssistant,
    banned: TestClient,
    ban_file: Path,
    hass_admin_user: MockUser,
) -> None:
    """Lifted now, gone from the file, and every other entry left as it was."""
    _ = banned

    response = await async_call(
        hass, "unban_ip", hass_admin_user, ip_address="203.0.113.7"
    )

    assert response == {"unbanned": ["203.0.113.7"]}
    assert ip_address("203.0.113.7") not in ban_manager(hass).ip_bans_lookup
    assert await _async_bans_after_restart(hass) == {"2001:db8::1"}
    assert ban_file.read_text() == (  # noqa: ASYNC240
        "\n2001:DB8::1:\n  banned_at: '2026-11-01T08:00:00+00:00'\n"
        "\n192.0.2.1:\n  banned_at: not a time\n"
        "\nnot-an-address:\n  banned_at: '2026-11-01T08:00:00+00:00'\n"
    )


async def test_matches_an_address_written_differently(
    hass: HomeAssistant,
    banned: TestClient,
    ban_file: Path,
    hass_admin_user: MockUser,
) -> None:
    """`2001:db8:0::1` is the `2001:DB8::1` in the file."""
    _ = banned

    response = await async_call(
        hass, "unban_ip", hass_admin_user, ip_address="2001:db8:0::1"
    )

    assert response == {"unbanned": ["2001:db8::1"]}
    assert ip_address("2001:db8::1") not in ban_manager(hass).ip_bans_lookup
    assert await _async_bans_after_restart(hass) == {"203.0.113.7"}
    assert "2001:DB8::1" not in ban_file.read_text()  # noqa: ASYNC240


async def test_unbans_several_at_once(
    hass: HomeAssistant,
    banned: TestClient,
    hass_admin_user: MockUser,
) -> None:
    """Every address in one go, in the order asked, each once."""
    _ = banned

    response = await async_call(
        hass,
        "unban_ip",
        hass_admin_user,
        ip_address=["2001:db8::1", "198.51.100.99", "203.0.113.7", "2001:db8::1"],
    )

    assert response == {"unbanned": ["2001:db8::1", "203.0.113.7"]}
    assert ban_manager(hass).ip_bans_lookup == {}
    assert await _async_bans_after_restart(hass) == set()


async def test_an_address_that_is_not_banned_is_not_an_error(
    hass: HomeAssistant,
    banned: TestClient,
    ban_file: Path,
    hass_admin_user: MockUser,
) -> None:
    """Nothing to lift: the answer says so, and the file is not touched."""
    _ = banned

    response = await async_call(
        hass, "unban_ip", hass_admin_user, ip_address="198.51.100.99"
    )

    assert response == {"unbanned": []}
    assert set(map(str, ban_manager(hass).ip_bans_lookup)) == {
        "203.0.113.7",
        "2001:db8::1",
    }
    # The comment is still there, so the file was not written.
    assert ban_file.read_text() == BAN_FILE  # noqa: ASYNC240


async def test_works_without_asking_for_a_response(
    hass: HomeAssistant,
    banned: TestClient,
    hass_admin_user: MockUser,
) -> None:
    """From an automation that does not want to know."""
    _ = banned

    response = await async_call(
        hass,
        "unban_ip",
        hass_admin_user,
        return_response=False,
        ip_address="203.0.113.7",
    )

    assert response is None
    assert ip_address("203.0.113.7") not in ban_manager(hass).ip_bans_lookup


async def test_a_request_from_the_address_is_let_in_again(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    ban_file: Path,
    hass_admin_user: MockUser,
) -> None:
    """Refused while banned, let in right after, without a restart."""
    ban_file.write_text(f"{CLIENT}:{BANNED_AT}")  # noqa: ASYNC240
    client = await async_set_up_http(hass, hass_client)

    assert (await client.get("/api/")).status == HTTPStatus.FORBIDDEN

    await async_call(hass, "unban_ip", hass_admin_user, ip_address=CLIENT)

    assert (await client.get("/api/")).status == HTTPStatus.OK


async def test_forgets_the_failed_logins(
    hass: HomeAssistant,
    client: TestClient,
    ban_file: Path,
    hass_admin_user: MockUser,
) -> None:
    """Banned by Home Assistant itself, unbanned, and one more mistake is fine.

    With the failed logins kept, that one mistake would ban it again.
    """
    for _ in range(THRESHOLD):
        assert (await client.get("/api/")).status == HTTPStatus.UNAUTHORIZED
    assert (await client.get("/api/")).status == HTTPStatus.FORBIDDEN
    assert CLIENT in ban_file.read_text()  # noqa: ASYNC240

    response = await async_call(hass, "unban_ip", hass_admin_user, ip_address=CLIENT)

    assert response == {"unbanned": [CLIENT]}
    assert ip_address(CLIENT) not in hass.http.app[KEY_FAILED_LOGIN_ATTEMPTS]
    assert await _async_bans_after_restart(hass) == set()

    assert (await client.get("/api/")).status == HTTPStatus.UNAUTHORIZED
    assert ip_address(CLIENT) not in ban_manager(hass).ip_bans_lookup
    assert (await client.get("/api/")).status == HTTPStatus.UNAUTHORIZED


async def test_forgets_the_failed_logins_of_an_address_not_banned(
    hass: HomeAssistant,
    client: TestClient,
    hass_admin_user: MockUser,
) -> None:
    """A clean slate, even for an address one mistake away from a ban."""
    assert (await client.get("/api/")).status == HTTPStatus.UNAUTHORIZED

    response = await async_call(hass, "unban_ip", hass_admin_user, ip_address=CLIENT)

    assert response == {"unbanned": []}
    assert ip_address(CLIENT) not in hass.http.app[KEY_FAILED_LOGIN_ATTEMPTS]


async def test_unbans_without_a_file(
    hass: HomeAssistant,
    client: TestClient,
    ban_file: Path,
    hass_admin_user: MockUser,
) -> None:
    """A ban only in memory is lifted, and no file appears for it."""
    _ = client
    ban_manager(hass).ip_bans_lookup[ip_address("203.0.113.7")] = IpBan("203.0.113.7")

    response = await async_call(
        hass, "unban_ip", hass_admin_user, ip_address="203.0.113.7"
    )

    assert response == {"unbanned": ["203.0.113.7"]}
    assert ban_manager(hass).ip_bans_lookup == {}
    assert not ban_file.exists()  # noqa: ASYNC240


async def test_unbans_a_ban_only_in_the_file(
    hass: HomeAssistant,
    client: TestClient,
    ban_file: Path,
    hass_admin_user: MockUser,
) -> None:
    """Added by hand after the start, it would apply after the next restart."""
    _ = client
    ban_file.write_text(f"203.0.113.7:{BANNED_AT}")  # noqa: ASYNC240

    response = await async_call(
        hass, "unban_ip", hass_admin_user, ip_address="203.0.113.7"
    )

    assert response == {"unbanned": ["203.0.113.7"]}
    assert await _async_bans_after_restart(hass) == set()


def _ban_like_home_assistant(manager: IpBanManager, address: str) -> None:
    """Ban an address the way Home Assistant does: in memory, then in the file."""
    ban = manager.ip_bans_lookup[ip_address(address)] = IpBan(address)
    manager._add_ban(ban)  # noqa: SLF001  # pylint: disable=protected-access


async def test_a_ban_added_during_the_rewrite_stays_in_the_file(
    hass: HomeAssistant,
    banned: TestClient,
    ban_file: Path,
    hass_admin_user: MockUser,
) -> None:
    """Home Assistant bans an address while Spook rewrites the file.

    Its append lands after Spook read the file and before Spook replaced it.
    Left at that, the ban is gone from the file, and the address gets in
    again after a restart.
    """
    _ = banned
    manager = ban_manager(hass)
    write = bans.write_utf8_file_atomic

    def _write_after_a_ban(path: str, data: str) -> None:
        _ban_like_home_assistant(manager, NEWCOMER)
        write(path, data)

    with patch.object(bans, "write_utf8_file_atomic", _write_after_a_ban):
        response = await async_call(
            hass, "unban_ip", hass_admin_user, ip_address="203.0.113.7"
        )

    assert response == {"unbanned": ["203.0.113.7"]}
    assert ip_address(NEWCOMER) in manager.ip_bans_lookup
    assert NEWCOMER in ban_file.read_text()  # noqa: ASYNC240
    assert await _async_bans_after_restart(hass) == {"2001:db8::1", NEWCOMER}


async def test_a_ban_added_during_the_rewrite_next_to_an_unreadable_entry(
    hass: HomeAssistant,
    banned: TestClient,
    hass_admin_user: MockUser,
) -> None:
    """The file holds an entry for the address, but one Home Assistant skips.

    That entry does not keep the address banned after a restart, so the new
    ban still goes back in.
    """
    _ = banned
    manager = ban_manager(hass)
    write = bans.write_utf8_file_atomic

    def _write_after_a_ban(path: str, data: str) -> None:
        _ban_like_home_assistant(manager, "192.0.2.1")
        write(path, data)

    with patch.object(bans, "write_utf8_file_atomic", _write_after_a_ban):
        await async_call(hass, "unban_ip", hass_admin_user, ip_address="203.0.113.7")

    assert await _async_bans_after_restart(hass) == {"2001:db8::1", "192.0.2.1"}


async def test_a_stopped_unban_finishes_its_file_before_the_next_one(
    hass: HomeAssistant,
    banned: TestClient,
    hass_admin_user: MockUser,
) -> None:
    """The automation that called it is stopped while the file is written.

    The write in its thread carries on. If the next unban got to the file
    before that write landed, the write would put that ban back.
    """
    _ = banned
    write = bans.write_utf8_file_atomic
    writing = asyncio.Event()
    release = threading.Event()
    writes = 0

    def _hold_the_first_write(path: str, data: str) -> None:
        nonlocal writes
        writes += 1
        if writes == 1:
            hass.loop.call_soon_threadsafe(writing.set)
            release.wait(5)
        write(path, data)

    with patch.object(bans, "write_utf8_file_atomic", _hold_the_first_write):
        first = hass.async_create_task(
            async_call(hass, "unban_ip", hass_admin_user, ip_address="203.0.113.7")
        )
        await writing.wait()
        first.cancel()
        with suppress(asyncio.CancelledError):
            await first

        # The call is gone, its write is not: the file is still taken.
        assert hass.data[bans._DATA_FILE_LOCK].locked()  # noqa: SLF001  # pylint: disable=protected-access

        second = hass.async_create_task(
            async_call(hass, "unban_ip", hass_admin_user, ip_address="2001:db8::1")
        )
        release.set()
        await second
        await hass.async_block_till_done()

    assert await _async_bans_after_restart(hass) == set()


async def test_a_ban_added_after_the_rewrite_is_written_once(
    hass: HomeAssistant,
    banned: TestClient,
    ban_file: Path,
    hass_admin_user: MockUser,
) -> None:
    """Its own append made it into the new file, so Spook adds nothing."""
    _ = banned
    manager = ban_manager(hass)
    write = bans.write_utf8_file_atomic

    def _ban_after_the_write(path: str, data: str) -> None:
        write(path, data)
        _ban_like_home_assistant(manager, NEWCOMER)

    with patch.object(bans, "write_utf8_file_atomic", _ban_after_the_write):
        await async_call(hass, "unban_ip", hass_admin_user, ip_address="203.0.113.7")

    assert ban_file.read_text().count(NEWCOMER) == 1  # noqa: ASYNC240
    assert await _async_bans_after_restart(hass) == {"2001:db8::1", NEWCOMER}


async def test_a_file_with_every_ban_is_written_once(
    hass: HomeAssistant,
    banned: TestClient,
    ban_file: Path,
    hass_admin_user: MockUser,
) -> None:
    """Nothing went missing, so the rewrite is the last word."""
    _ = banned
    write = bans.write_utf8_file_atomic
    written: list[str] = []

    def _write_and_note(path: str, data: str) -> None:
        write(path, data)
        written.append(data)

    with patch.object(bans, "write_utf8_file_atomic", _write_and_note):
        await async_call(hass, "unban_ip", hass_admin_user, ip_address="203.0.113.7")

    assert len(written) == 1
    assert ban_file.read_text() == written[0]  # noqa: ASYNC240


async def test_a_failed_restore_still_lifts_the_ban(
    hass: HomeAssistant,
    banned: TestClient,
    hass_admin_user: MockUser,
) -> None:
    """Putting back a ban that went missing fails like the rewrite does."""
    _ = banned

    with (
        patch.object(bans, "_restore_bans", side_effect=OSError("disk full")),
        pytest.raises(HomeAssistantError) as raised,
    ):
        await async_call(hass, "unban_ip", hass_admin_user, ip_address="203.0.113.7")

    assert raised.value.translation_key == "http_unban_not_saved"
    assert ip_address("203.0.113.7") not in ban_manager(hass).ip_bans_lookup


async def test_a_failed_write_still_lifts_the_ban(
    hass: HomeAssistant,
    banned: TestClient,
    ban_file: Path,
    hass_admin_user: MockUser,
) -> None:
    """Let in until the next restart, and told it will not last."""
    _ = banned

    with (
        patch.object(
            bans, "write_utf8_file_atomic", side_effect=WriteError("disk full")
        ),
        pytest.raises(HomeAssistantError) as raised,
    ):
        await async_call(hass, "unban_ip", hass_admin_user, ip_address="203.0.113.7")

    assert not isinstance(raised.value, ServiceValidationError)
    assert raised.value.translation_key == "http_unban_not_saved"
    assert raised.value.translation_placeholders == {
        "file": "ip_bans.yaml",
        "error": "disk full",
    }
    assert ip_address("203.0.113.7") not in ban_manager(hass).ip_bans_lookup
    assert ban_file.read_text() == BAN_FILE  # noqa: ASYNC240


async def test_a_file_that_cannot_be_read_still_lifts_the_ban(
    hass: HomeAssistant,
    client: TestClient,
    ban_file: Path,
    hass_admin_user: MockUser,
) -> None:
    """A file that is no longer YAML cannot be rewritten either."""
    _ = client
    ban_manager(hass).ip_bans_lookup[ip_address("203.0.113.7")] = IpBan("203.0.113.7")
    ban_file.write_text("203.0.113.7: [\n")  # noqa: ASYNC240

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "unban_ip", hass_admin_user, ip_address="203.0.113.7")

    assert raised.value.translation_key == "http_unban_not_saved"
    assert ban_manager(hass).ip_bans_lookup == {}


async def test_refuses_something_that_is_not_an_address(
    hass: HomeAssistant,
    banned: TestClient,
    hass_admin_user: MockUser,
) -> None:
    """A typo in an address is caught before anything is lifted."""
    _ = banned

    with pytest.raises(vol.Invalid):
        await async_call(
            hass,
            "unban_ip",
            hass_admin_user,
            ip_address=["203.0.113.7", "203.0.113.700"],
        )

    assert ip_address("203.0.113.7") in ban_manager(hass).ip_bans_lookup


async def test_refused_for_a_non_admin(
    hass: HomeAssistant,
    banned: TestClient,
    hass_read_only_user: MockUser,
) -> None:
    """Who gets in is for an admin to say."""
    _ = banned

    with pytest.raises(Unauthorized):
        await async_call(
            hass, "unban_ip", hass_read_only_user, ip_address="203.0.113.7"
        )

    assert ip_address("203.0.113.7") in ban_manager(hass).ip_bans_lookup


async def test_says_banning_is_off(
    hass: HomeAssistant,
    hass_client_no_auth: ClientSessionGenerator,
    ban_file: Path,
    hass_admin_user: MockUser,
) -> None:
    """With IP banning off there is nothing to lift, and the file stays."""
    ban_file.write_text(BAN_FILE)  # noqa: ASYNC240
    await async_set_up_http(hass, hass_client_no_auth, ip_ban_enabled=False)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "unban_ip", hass_admin_user, ip_address="203.0.113.7")

    assert raised.value.translation_key == "http_ip_ban_disabled"
    assert ban_file.read_text() == BAN_FILE  # noqa: ASYNC240
