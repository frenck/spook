"""Hand a saved document to Studio Code Server, which is the Supervisor here."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest

from homeassistant.auth.const import GROUP_ID_ADMIN
from homeassistant.components import hassio
from homeassistant.components.http.const import DATA_SUPERVISOR_USER
from homeassistant.helpers import entity_registry as er

from custom_components.spook.ectoplasms.spook.editor import handoff
from custom_components.spook.issues.exclusions import IssueOwner

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask, refusal
from tests.ectoplasms.spook.websocket.editor.workspace.test_handoff import _file_issue

if TYPE_CHECKING:
    from collections.abc import Callable, Coroutine, Iterator

    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    type Connect = Callable[[], Coroutine[Any, Any, MockHAClientWebSocket]]

LISTEN = {"type": "spook/editor/web_listen"}
HANDOFF = {"type": "spook/editor/handoff", "kind": "automation", "key": "hall"}
TEMPLATE = {"type": "spook/editor/handoff_template", "template": "{{ now() }}"}
APP = {"slug": "a0d7b954_vscode", "state": "started"}
HALLWAY = {"kind": "automation", "key": "hall", "id": "automation.hallway"}


@pytest.fixture(name="apps", autouse=True)
def fixture_apps(editor_home: ConfigEntry) -> Iterator[list[dict[str, str]]]:
    """Return the apps Home Assistant knows of: Studio Code Server, running."""
    _ = editor_home
    apps = [APP]
    with patch.object(hassio, "get_apps_list", return_value=apps):
        yield apps


async def _connect(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, name: str
) -> MockHAClientWebSocket:
    """Connect as another administrator."""
    user = await hass.auth.async_create_user(name, group_ids=[GROUP_ID_ADMIN])
    token = await hass.auth.async_create_refresh_token(user, "https://example.com/app")
    return await hass_ws_client(hass, hass.auth.async_create_access_token(token))


@pytest.fixture(name="studio")
async def fixture_studio(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> Connect:
    """Return what connects as the Supervisor, the way an app does."""
    user = await hass.auth.async_create_system_user(
        "Supervisor", group_ids=[GROUP_ID_ADMIN]
    )
    hass.data[DATA_SUPERVISOR_USER] = user
    token = await hass.auth.async_create_refresh_token(user)

    async def connect() -> MockHAClientWebSocket:
        return await hass_ws_client(hass, hass.auth.async_create_access_token(token))

    return connect


async def _listen(editor: MockHAClientWebSocket) -> str:
    """Agree on a protocol, subscribe, and return the code of this window."""
    assert (await ask(editor, CHECK))["success"]
    assert (await ask(editor, LISTEN))["success"]
    return (await editor.receive_json())["event"]["session"]


async def _nothing_came(editor: MockHAClientWebSocket) -> None:
    """Check that no event is ahead of the answer to a ping."""
    assert (await ask(editor, {"type": "ping"}))["type"] == "pong"


async def _send(browser: MockHAClientWebSocket, session: str | None = None) -> str:
    """Ask for a ticket, send it, and return it."""
    ticket = (await ask(browser, HANDOFF))["result"]["ticket"]
    assert (await ask(browser, _message(ticket, session)))["success"]
    return ticket


def _message(ticket: str, session: str | None = None) -> dict[str, str]:
    return {
        "type": "spook/editor/studio_send",
        "ticket": ticket,
        **({"session": session} if session else {}),
    }


async def _redeem(editor: MockHAClientWebSocket) -> dict[str, Any]:
    """Take the ticket that arrived, and return what it is for."""
    event = (await editor.receive_json())["event"]
    assert event.keys() == {"ticket"}
    assert re.fullmatch("[a-f0-9]{48}", event["ticket"])
    redeem = {"type": "spook/editor/redeem", "ticket": event["ticket"]}
    result = (await ask(editor, redeem))["result"]

    assert await refusal(editor, redeem) == "not_found"
    return result


async def test_chosen_window(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, studio: Connect
) -> None:
    """One of two windows gets it, with the place of the finding, and once."""
    _file_issue(
        hass,
        "gone_hallway",
        IssueOwner("entity", "automation.hallway", ("light.hall",), "entity"),
    )
    browser = await hass_ws_client(hass)
    first, second = await studio(), await studio()
    left, right = await _listen(first), await _listen(second)

    answer = (await ask(browser, {**HANDOFF, "issue_id": "gone_hallway"}))["result"]
    assert answer.keys() == {"ticket", "studio", "studio_app"}
    assert sorted(answer["studio"]) == sorted([left, right])

    assert (await ask(browser, _message(answer["ticket"], right)))["success"]
    assert await _redeem(second) == {
        **HALLWAY,
        "place": {"path": ["triggers", 0, "entity_id"], "text": "light.hall"},
    }
    await _nothing_came(first)

    # It is used up, also for the person who sent it.
    for session in (left, right, None):
        message = _message(answer["ticket"], session)
        assert await refusal(browser, message) == "not_found"
    await ask(browser, CHECK)
    redeem = {"type": "spook/editor/redeem", "ticket": answer["ticket"]}
    assert await refusal(browser, redeem) == "not_found"


async def test_connects_later(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, studio: Connect
) -> None:
    """What waits goes to the next window, and not to the one after it."""
    browser = await hass_ws_client(hass)
    assert (await ask(browser, HANDOFF))["result"]["studio"] == []
    await _send(browser)

    first, second = await studio(), await studio()
    await _listen(first)
    await _listen(second)

    assert await _redeem(first) == HALLWAY
    await _nothing_came(second)


async def test_too_late(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, studio: Connect
) -> None:
    """After two minutes nothing opens anymore."""
    browser = await hass_ws_client(hass)
    window = await studio()

    with patch.object(handoff, "monotonic") as clock:
        clock.return_value = 100
        await _send(browser)
        clock.return_value = 220
        await _listen(window)
        await _nothing_came(window)

        await _send(browser)
        clock.return_value = 339
        await _listen(window)
        assert await _redeem(window) == HALLWAY


async def test_one_waits_for_each(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, studio: Connect
) -> None:
    """Of what somebody sent only the last waits, behind that of another."""
    browser = await hass_ws_client(hass)
    other = await _connect(hass, hass_ws_client, "Other admin")
    for _ in range(3):
        await _send(browser)
    script = await ask(other, {**HANDOFF, "kind": "script"})
    assert (await ask(other, _message(script["result"]["ticket"])))["success"]
    await _send(browser)

    first, second, third = await studio(), await studio(), await studio()
    for window in (first, second, third):
        await _listen(window)

    assert (await _redeem(first))["kind"] == "script"
    assert await _redeem(second) == HALLWAY
    await _nothing_came(third)


async def test_who_may(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    studio: Connect,
) -> None:
    """Only the owner of a ticket sends it, and only the Supervisor gets it."""
    browser = await hass_ws_client(hass)
    other = await _connect(hass, hass_ws_client, "Other admin")
    ticket = (await ask(browser, HANDOFF))["result"]["ticket"]

    reader = await hass_ws_client(hass, hass_read_only_access_token)
    assert await refusal(reader, _message(ticket)) == "unauthorized"
    assert await refusal(other, _message(ticket)) == "not_found"

    # Another editor is no Studio Code Server, whoever has it open.
    person = await hass_ws_client(hass)
    code = await _listen(person)
    assert (await ask(browser, HANDOFF))["result"]["studio"] == []
    assert await refusal(browser, _message(ticket, code)) == "not_found"

    # And one that connects while something waits gets nothing.
    assert (await ask(browser, _message(ticket)))["success"]
    await _listen(await _connect(hass, hass_ws_client, "Third admin"))
    await _listen(person)
    await _nothing_came(person)

    # A ticket of the Supervisor is no use to a person who learns of it.
    window = await studio()
    await _listen(window)
    passed_on = (await window.receive_json())["event"]
    redeem = {"type": "spook/editor/redeem", **passed_on}
    assert await refusal(person, redeem) == "not_found"
    assert (await ask(window, redeem))["result"] == HALLWAY


async def test_never_a_template(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, studio: Connect
) -> None:
    """Text that is saved nowhere is not offered, and refused when sent anyway."""
    browser = await hass_ws_client(hass)
    window = await studio()
    code = await _listen(window)

    answer = (await ask(browser, TEMPLATE))["result"]
    assert answer.keys() == {"ticket"}
    for session in (code, None):
        message = _message(answer["ticket"], session)
        assert await refusal(browser, message) == "not_found"

    await _nothing_came(window)
    await ask(browser, CHECK)
    redeem = {"type": "spook/editor/redeem", **answer}
    assert (await ask(browser, redeem))["result"]["template"] == "{{ now() }}"


async def test_renamed_while_it_waits(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, studio: Connect
) -> None:
    """What is not the same document anymore does not open."""
    browser = await hass_ws_client(hass)
    await _send(browser)
    er.async_get(hass).async_update_entity(
        "automation.hallway", new_entity_id="automation.renamed"
    )

    window = await studio()
    await _listen(window)
    passed_on = (await window.receive_json())["event"]

    redeem = {"type": "spook/editor/redeem", **passed_on}
    assert await refusal(window, redeem) == "not_found"


async def test_gone_with_spook(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    editor_home: ConfigEntry,
    studio: Connect,
) -> None:
    """Nothing is written down, so a restart takes away what waited."""
    browser = await hass_ws_client(hass)
    await _send(browser)
    assert await hass.config_entries.async_reload(editor_home.entry_id)

    window = await studio()
    await _listen(window)

    await _nothing_came(window)


@pytest.mark.usefixtures("studio")
@pytest.mark.parametrize(
    ("installed", "runs"),
    [
        (["a0d7b954_vscode"], "a0d7b954_vscode"),
        (["df843657_vscode"], "df843657_vscode"),
        (["40817795_vscode"], "40817795_vscode"),
        (["40817795_vscode", "a0d7b954_vscode"], "a0d7b954_vscode"),
    ],
)
async def test_which_app_runs(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    apps: list[dict[str, str]],
    installed: list[str],
    runs: str,
) -> None:
    """It can also come from the beta or the edge repository."""
    apps[:] = [{"slug": slug, "state": "started"} for slug in installed]
    browser = await hass_ws_client(hass)

    answer = (await ask(browser, HANDOFF))["result"]

    assert answer["studio"] == []
    assert answer["studio_app"] == runs
    assert (await ask(browser, _message(answer["ticket"])))["success"]


@pytest.mark.usefixtures("studio")
@pytest.mark.parametrize(
    "installed",
    [
        [],
        [{**APP, "state": "stopped"}],
        [{**APP, "slug": "local_vscode"}],
        [{"slug": APP["slug"]}],
    ],
)
async def test_app_does_not_run(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    apps: list[dict[str, str]],
    installed: list[dict[str, str]],
) -> None:
    """Without the app there is no choice, and nothing waits for it."""
    apps[:] = installed
    browser = await hass_ws_client(hass)

    answer = (await ask(browser, HANDOFF))["result"]

    assert answer.keys() == {"ticket"}
    assert await refusal(browser, _message(answer["ticket"])) == "not_found"


async def test_no_supervisor(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, studio: Connect
) -> None:
    """The other choices do not depend on what the Supervisor says."""
    _ = studio
    browser = await hass_ws_client(hass)
    with patch.object(hassio, "get_apps_list", side_effect=hassio.HassioNotReadyError):
        assert (await ask(browser, HANDOFF))["result"].keys() == {"ticket"}

    del hass.data[DATA_SUPERVISOR_USER]
    assert (await ask(browser, HANDOFF))["result"].keys() == {"ticket"}
