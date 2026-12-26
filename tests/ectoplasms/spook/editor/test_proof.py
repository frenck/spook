"""The one thing an editor asks without signing in, seen from the outside."""

from __future__ import annotations

import asyncio
import gzip
import hashlib
import hmac
from http import HTTPStatus
import json
import logging
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest

from homeassistant.auth.const import GROUP_ID_ADMIN, GROUP_ID_USER
from homeassistant.auth.models import (
    TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN,
    TOKEN_TYPE_NORMAL,
)

from custom_components.spook.ectoplasms.spook.editor import proof as subject
from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from collections.abc import AsyncGenerator

    from aiohttp import ClientResponse
    from aiohttp.test_utils import TestClient
    from pytest_homeassistant.typing import ClientSessionGenerator

    from homeassistant.auth.models import Credentials, RefreshToken, User
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")

PATH = "/api/spook/editor/proof"
EDITOR = "http://127.0.0.1:12345/"
ADDRESS = "http://homeassistant.local:8123/"
NONCE = "0123456789abcdef" * 4


def _sign(token: str, label: str, nonce: str = NONCE, address: str = ADDRESS) -> str:
    """Sign the way the editor does, written out on purpose."""
    text = f"spook editor proof: {label}\n{nonce}\n{address}"
    return hmac.new(token.encode(), text.encode(), hashlib.sha256).hexdigest()


def _question(token: str, nonce: str = NONCE, address: str = ADDRESS) -> dict[str, str]:
    """Return what an editor sends."""
    return {
        "nonce": nonce,
        "address": address,
        "proof": _sign(token, "question", nonce, address),
    }


@pytest.fixture(name="editor_home")
async def fixture_editor_home(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, skip_dependency_setup: None
) -> ConfigEntry:
    """Load Spook, with no background inspections."""
    _ = skip_dependency_setup
    return await bare_spook(hass, monkeypatch)()


@pytest.fixture(name="stranger")
async def fixture_stranger(
    hass_client_no_auth: ClientSessionGenerator,
) -> TestClient:
    """Return somebody on the network who did not sign in."""
    return await hass_client_no_auth()


@pytest.fixture(name="signed_in")
async def fixture_signed_in(
    hass: HomeAssistant, hass_admin_user: User, hass_admin_credential: Credentials
) -> RefreshToken:
    """Return the sign-in of an editor."""
    return await hass.auth.async_create_refresh_token(
        hass_admin_user, EDITOR, credential=hass_admin_credential
    )


async def _seen(answer: ClientResponse) -> tuple[Any, ...]:
    """Return all of an answer that somebody can tell apart."""
    headers = {name: value for name, value in answer.headers.items() if name != "Date"}
    return answer.status, await answer.read(), headers


async def _nothing(answer: ClientResponse) -> tuple[Any, ...]:
    """Check that this is the empty answer, and return all of it."""
    seen = await _seen(answer)
    assert seen[:2] == (HTTPStatus.NOT_FOUND, b"")
    return seen


def test_the_editor_signs_the_same() -> None:
    """`vscode/test/desktop/proof.test.ts` has the same two on its side."""
    assert (
        subject.sign("refresh-token", subject.QUESTION, NONCE, ADDRESS)
        == "f60bdca5df5daaa7ce1e194ee728137c283d7621355ebf3fa1e1f4f3d8d8f522"
    )
    assert (
        subject.sign("refresh-token", subject.ANSWER, NONCE, ADDRESS)
        == "9c4729244fe75a233eb558a02ec84d546a350198e38028e5ef23893d00a9f065"
    )


async def test_right_question(stranger: TestClient, signed_in: RefreshToken) -> None:
    """Only the proof comes back, for this question at this address."""
    answer = await stranger.post(PATH, json=_question(signed_in.token))
    assert answer.status == HTTPStatus.OK
    assert answer.headers["Cache-Control"] == "no-store"
    assert await answer.json() == {"proof": _sign(signed_in.token, "answer")}


async def test_question_asked_again(
    stranger: TestClient, signed_in: RefreshToken
) -> None:
    """Whoever overheard a question gets nothing for it."""
    question = _question(signed_in.token)
    assert (await stranger.post(PATH, json=question)).status == HTTPStatus.OK
    await _nothing(await stranger.post(PATH, json=question))

    # The question cannot be used for anything else either.
    for change in ({"nonce": "f" * 64}, {"address": "http://192.168.1.9:8123/"}):
        await _nothing(await stranger.post(PATH, json=question | change))


async def test_answer_is_no_question(
    stranger: TestClient, signed_in: RefreshToken
) -> None:
    """An answer that is sent back proves nothing."""
    answer = await stranger.post(PATH, json=_question(signed_in.token))
    proof = (await answer.json())["proof"]
    for nonce in (NONCE, "f" * 64):
        await _nothing(
            await stranger.post(
                PATH, json={"nonce": nonce, "address": ADDRESS, "proof": proof}
            )
        )


async def test_same_answer_for_all_strangers(
    hass: HomeAssistant,
    stranger: TestClient,
    signed_in: RefreshToken,
    editor_home: ConfigEntry,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Nobody can tell why there was no answer, and nothing gets logged."""
    caplog.set_level(logging.INFO)
    caplog.clear()
    good = _question(signed_in.token)
    rubbish: list[Any] = [
        [],
        None,
        1,
        "spook",
        {},
        {**good, "more": "x"},
        {key: value for key, value in good.items() if key != "address"},
        {**good, "nonce": "short"},
        {**good, "nonce": NONCE + "\n"},
        {**good, "nonce": NONCE.upper()},
        {**good, "nonce": 1},
        {**good, "address": None},
        {**good, "address": "two\nlines"},
        {**good, "proof": "é" * 64},
        {**good, "proof": [good["proof"]]},
        _question("somebody else"),
    ]
    broken = (b"", b"\x00\xff", b"{", b"[" * 1000, b'{"nonce": "\\ud800"}')
    answers = [
        *[await stranger.post(PATH, json=body) for body in rubbish],
        *[await stranger.post(PATH, data=body) for body in broken],
        *[
            await getattr(stranger, method)(PATH)
            for method in ("get", "put", "patch", "delete")
        ],
    ]

    assert await hass.config_entries.async_unload(editor_home.entry_id)
    answers.append(await stranger.post(PATH, json=good))

    seen = [await _nothing(answer) for answer in answers]
    assert all(answer == seen[0] for answer in seen)
    # Home Assistant turns the access log of its web server off.
    assert not [
        record
        for record in caplog.records
        if record.name != "aiohttp.access"
        and ("proof" in record.getMessage() or record.levelno >= logging.WARNING)
    ]


async def test_works_again_after_a_reload(
    hass: HomeAssistant,
    stranger: TestClient,
    signed_in: RefreshToken,
    editor_home: ConfigEntry,
) -> None:
    """Reloading Spook does not leave the endpoint silent."""
    assert await hass.config_entries.async_reload(editor_home.entry_id)
    answer = await stranger.post(PATH, json=_question(signed_in.token))
    assert answer.status == HTTPStatus.OK


async def test_very_large_request(
    stranger: TestClient, signed_in: RefreshToken
) -> None:
    """No more is read than a question can be, however it comes in."""
    padded = json.dumps(_question(signed_in.token)).encode()
    megabyte = b" " * 1024 * 1024

    async def endless() -> AsyncGenerator[bytes]:
        """Send without saying how much is coming."""
        yield padded
        for _ in range(4):
            yield megabyte

    await _nothing(await stranger.post(PATH, data=padded + megabyte))
    await _nothing(await stranger.post(PATH, data=endless()))
    # Small on the network, and large after it is unpacked.
    await _nothing(
        await stranger.post(
            PATH,
            data=gzip.compress(padded + megabyte),
            headers={"Content-Encoding": "gzip"},
        )
    )
    await _nothing(
        await stranger.post(PATH, data=b"no gzip", headers={"Content-Encoding": "gzip"})
    )


async def test_request_that_never_ends(stranger: TestClient) -> None:
    """Somebody who sends nothing does not keep the home waiting."""
    never = asyncio.Event()

    async def silent() -> AsyncGenerator[bytes]:
        yield b"{"
        await never.wait()

    with patch.object(subject, "READ_SECONDS", 0.05):
        await _nothing(await stranger.post(PATH, data=silent()))


async def test_strangers_cannot_use_it_up(
    stranger: TestClient, signed_in: RefreshToken
) -> None:
    """However often somebody asks the wrong thing, the right question counts."""
    for number in range(400):
        question = _question("wrong", f"{number:064x}")
        await _nothing(await stranger.post(PATH, json=question))

    for number in range(3):
        question = _question(signed_in.token, f"{number:064x}")
        answer = await stranger.post(PATH, json=question)
        assert answer.status == HTTPStatus.OK


def test_only_so_many_are_remembered() -> None:
    """What was answered takes a fixed amount of memory."""
    desk = subject._Desk()  # noqa: SLF001  # pylint: disable=protected-access
    assert all(desk.first_time(str(number)) for number in range(1000))
    assert not desk.first_time("999")
    assert len(desk.answered) == subject.REMEMBERED


async def test_revoked(
    hass: HomeAssistant, stranger: TestClient, signed_in: RefreshToken
) -> None:
    """A sign-in that ended is one of a stranger."""
    hass.auth.async_remove_refresh_token(signed_in)
    await _nothing(await stranger.post(PATH, json=_question(signed_in.token)))


async def test_not_an_administrator(
    hass: HomeAssistant,
    stranger: TestClient,
    hass_admin_user: User,
    signed_in: RefreshToken,
) -> None:
    """Only administrators can use the editor, so only they get an answer."""
    await hass.auth.async_create_user("Owner", group_ids=[GROUP_ID_ADMIN])
    await hass.auth.async_update_user(
        hass_admin_user, group_ids=[GROUP_ID_USER], is_active=True
    )
    await _nothing(await stranger.post(PATH, json=_question(signed_in.token)))

    await hass.auth.async_update_user(hass_admin_user, group_ids=[GROUP_ID_ADMIN])
    answer = await stranger.post(PATH, json=_question(signed_in.token))
    assert answer.status == HTTPStatus.OK


async def test_user_who_may_not_sign_in_now(
    hass: HomeAssistant,
    stranger: TestClient,
    hass_admin_user: User,
    signed_in: RefreshToken,
) -> None:
    """The same people as for signing in: not when turned off or elsewhere."""
    await hass.auth.async_create_user("Owner", group_ids=[GROUP_ID_ADMIN])
    await hass.auth.async_update_user(hass_admin_user, is_active=False)
    await _nothing(await stranger.post(PATH, json=_question(signed_in.token)))

    await hass.auth.async_update_user(hass_admin_user, is_active=True, local_only=True)
    with patch("homeassistant.components.http.auth_util.is_local", return_value=False):
        await _nothing(
            await stranger.post(PATH, json=_question(signed_in.token, "1" * 64))
        )


@pytest.mark.parametrize(
    ("client", "token_type"),
    [
        ("https://home.example.com/", TOKEN_TYPE_NORMAL),
        (EDITOR, TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN),
    ],
)
# pylint: disable-next=too-many-arguments,too-many-positional-arguments
async def test_sign_in_of_something_else(  # noqa: PLR0913, PLR0917
    hass: HomeAssistant,
    stranger: TestClient,
    hass_admin_user: User,
    hass_admin_credential: Credentials,
    client: str,
    token_type: str,
) -> None:
    """A browser or an access token somebody made is not an editor."""
    token = await hass.auth.async_create_refresh_token(
        hass_admin_user,
        client,
        client_name="Something else",
        token_type=token_type,
        credential=hass_admin_credential,
    )
    await _nothing(await stranger.post(PATH, json=_question(token.token)))
