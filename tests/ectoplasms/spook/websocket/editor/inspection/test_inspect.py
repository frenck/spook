"""Only a paired administrator's browser and editor exchange selections."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from homeassistant.auth.const import GROUP_ID_ADMIN, GROUP_ID_USER
from homeassistant.components.frontend import DATA_PANELS, async_panel_exists
from homeassistant.setup import async_setup_component

from custom_components.spook.frontend.draft_panel import DRAFT_URL_PREFIX
from tests.bare_spook_helpers import bare_spook
from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask, refusal

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

EDITOR = {"type": "spook/editor/inspect", "side": "editor", "session": "f" * 32}
BROWSER = {**EDITOR, "side": "browser"}
PREVIEW_EDITOR = {**EDITOR, "preview": True}
PREVIEW_BROWSER = {**BROWSER, "preview": True}
DRAFT = {
    **EDITOR,
    "type": "spook/editor/preview_send",
    "message": {"draft": {"views": []}},
}
CHANGE = {**DRAFT, "side": "browser", "message": {"change": {"views": [{}]}}}
PANEL = DRAFT_URL_PREFIX + EDITOR["session"]
POINT = {**EDITOR, "type": "spook/editor/point", "path": ["actions", 0]}


@pytest.fixture(name="entry", autouse=True)
async def fixture_entry(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, skip_dependency_setup: None
) -> ConfigEntry:
    """Load Spook for its websocket commands."""
    _ = skip_dependency_setup
    return await bare_spook(hass, monkeypatch)()


async def _negotiate(client: MockHAClientWebSocket) -> None:
    result = await ask(client, CHECK)
    assert "editor.inspect" in result["result"]["capabilities"]


async def test_round_trip(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, entry: ConfigEntry
) -> None:
    """Replay only the latest editor selection and clear it on unsubscribe."""
    editor = await hass_ws_client(hass)
    browser = await hass_ws_client(hass)
    await _negotiate(editor)
    sub = await ask(editor, EDITOR)
    assert sub["success"]
    assert (await ask(editor, {**POINT, "path": ["triggers", 1]}))["success"]
    assert (await ask(editor, POINT))["success"]
    tab = await ask(browser, BROWSER)
    assert tab["success"]
    assert (await browser.receive_json())["event"] == {"path": POINT["path"]}
    assert (await ask(browser, {**POINT, "side": "browser", "path": ["actions", 2]}))[
        "success"
    ]
    assert (await editor.receive_json())["event"] == {"path": ["actions", 2]}
    assert (
        await ask(editor, {"type": "unsubscribe_events", "subscription": sub["id"]})
    )["success"]
    assert (await browser.receive_json())["event"] == {"closed": True}
    assert await refusal(browser, BROWSER) == "not_subscribed"
    assert await refusal(editor, POINT) == "not_subscribed"
    assert (await ask(editor, EDITOR))["success"]
    assert (await ask(browser, BROWSER))["success"]
    assert await hass.config_entries.async_unload(entry.entry_id)
    for client in (editor, browser):
        assert (await client.receive_json())["event"] == {"not_loaded": True}


async def test_scope(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """Reject impersonation and isolate sessions even with the same identifier."""
    denied = await hass_ws_client(hass, hass_read_only_access_token)
    for command in (BROWSER, POINT):
        assert await refusal(denied, command) == "unauthorized"
    editor = await hass_ws_client(hass)
    assert await refusal(editor, EDITOR) == "negotiation_required"
    await _negotiate(editor)
    assert (await ask(editor, EDITOR))["success"]
    assert (await ask(editor, POINT))["success"]
    browser = await hass_ws_client(hass)
    assert (await ask(browser, BROWSER))["success"]
    assert (await browser.receive_json())["event"] == {"path": POINT["path"]}
    other = await hass_ws_client(hass)
    assert await refusal(other, BROWSER) == "already_subscribed"
    assert await refusal(other, {**POINT, "side": "browser"}) == "not_subscribed"
    user = await hass.auth.async_create_user("Other admin", group_ids=[GROUP_ID_ADMIN])
    token = await hass.auth.async_create_refresh_token(user, "https://example.org")
    isolated = await hass_ws_client(hass, hass.auth.async_create_access_token(token))
    assert await refusal(isolated, BROWSER) == "not_subscribed"
    assert await refusal(isolated, {**POINT, "side": "browser"}) == "not_subscribed"
    assert (await ask(editor, POINT))["success"]


async def test_validation(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Reject paths containing anything except short names and array indexes."""
    client = await hass_ws_client(hass)
    for path in ([True], [-1], [""], ["a" * 257], [{}], [0] * 65, "actions"):
        assert await refusal(client, {**POINT, "path": path}) == "invalid_format"
    for fields in ({"side": "unknown"}, {"session": "a" * 32 + "\n"}):
        assert await refusal(client, {**EDITOR, **fields}) == "invalid_format"


async def _preview(
    editor: MockHAClientWebSocket, browser: MockHAClientWebSocket
) -> tuple[int, int]:
    """Pair both sides of a preview. Returns their subscriptions."""
    await _negotiate(editor)
    waiting = await ask(editor, PREVIEW_EDITOR)
    assert waiting["success"]
    tab = await ask(browser, PREVIEW_BROWSER)
    assert tab["success"]
    assert (await editor.receive_json())["event"] == {"ready": True}
    return waiting["id"], tab["id"]


async def test_preview_hands_messages_over_both_ways(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """A draft goes to the page, a change comes back, and nothing is kept."""
    editor = await hass_ws_client(hass)
    browser = await hass_ws_client(hass)
    assert await refusal(editor, DRAFT) == "negotiation_required"
    _, tab = await _preview(editor, browser)

    assert (await ask(editor, DRAFT))["success"]
    assert (await browser.receive_json())["event"] == {"message": DRAFT["message"]}
    assert (await ask(browser, CHANGE))["success"]
    assert (await editor.receive_json())["event"] == {"message": CHANGE["message"]}

    # Without its page there is nobody to hand it to, and the next page starts
    # without it.
    assert (await ask(browser, {"type": "unsubscribe_events", "subscription": tab}))[
        "success"
    ]
    assert (await editor.receive_json())["event"] == {"ready": False}
    assert await refusal(editor, DRAFT) == "not_subscribed"
    assert (await ask(browser, PREVIEW_BROWSER))["success"]
    assert (await editor.receive_json())["event"] == {"ready": True}
    assert (await ask(editor, DRAFT))["success"]
    assert (await browser.receive_json())["event"] == {"message": DRAFT["message"]}


async def test_preview_belongs_to_one_administrator(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """Nobody else gets in, and neither does another connection of the same one."""
    editor = await hass_ws_client(hass)
    browser = await hass_ws_client(hass)
    await _preview(editor, browser)

    other = await hass_ws_client(hass)
    await _negotiate(other)
    for message in (DRAFT, CHANGE):
        assert await refusal(other, message) == "not_subscribed"
    # The editor cannot speak for the page.
    assert await refusal(editor, CHANGE) == "not_subscribed"

    user = await hass.auth.async_create_user("Other admin", group_ids=[GROUP_ID_ADMIN])
    token = await hass.auth.async_create_refresh_token(user, "https://example.org")
    isolated = await hass_ws_client(hass, hass.auth.async_create_access_token(token))
    for message in (PREVIEW_BROWSER, CHANGE):
        assert await refusal(isolated, message) == "not_subscribed"

    denied = await hass_ws_client(hass, hass_read_only_access_token)
    for message in (PREVIEW_BROWSER, CHANGE):
        assert await refusal(denied, message) == "unauthorized"


async def test_preview_page_is_only_there_while_the_editor_is(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, entry: ConfigEntry
) -> None:
    """Its page comes and goes with the editor, and only an administrator sees it."""
    editor = await hass_ws_client(hass)
    browser = await hass_ws_client(hass)
    assert await async_setup_component(hass, "lovelace", {})
    assert not async_panel_exists(hass, PANEL)
    waiting, _ = await _preview(editor, browser)

    panel = hass.data[DATA_PANELS][PANEL]
    assert panel.component_name == "lovelace"
    assert panel.require_admin
    assert not panel.show_in_sidebar

    # No dashboard is behind it, so there is nothing to read or to overwrite.
    for command in (
        {"type": "lovelace/config", "url_path": PANEL},
        {"type": "lovelace/config/save", "url_path": PANEL, "config": {"views": []}},
    ):
        assert await refusal(browser, command) == "config_not_found"

    assert (await ask(editor, {"type": "unsubscribe_events", "subscription": waiting}))[
        "success"
    ]
    assert (await browser.receive_json())["event"] == {"closed": True}
    assert not async_panel_exists(hass, PANEL)

    # A dropped connection takes it away too, and so does Spook unloading.
    assert (await ask(editor, PREVIEW_EDITOR))["success"]
    assert async_panel_exists(hass, PANEL)
    await editor.close()
    await hass.async_block_till_done()
    assert not async_panel_exists(hass, PANEL)

    again = await hass_ws_client(hass)
    await _negotiate(again)
    assert (await ask(again, PREVIEW_EDITOR))["success"]
    assert await hass.config_entries.async_unload(entry.entry_id)
    assert not async_panel_exists(hass, PANEL)


async def test_two_previews_stay_apart(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """The end of one preview leaves the page of another one alone."""
    first = await hass_ws_client(hass)
    second = await hass_ws_client(hass)
    for client, session in ((first, "a" * 32), (second, "b" * 32)):
        await _negotiate(client)
        assert (await ask(client, {**PREVIEW_EDITOR, "session": session}))["success"]

    await first.close()
    await hass.async_block_till_done()
    assert not async_panel_exists(hass, DRAFT_URL_PREFIX + "a" * 32)
    assert async_panel_exists(hass, DRAFT_URL_PREFIX + "b" * 32)


async def test_the_newest_connection_takes_over_a_preview(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Coming back after a drop does not wait for the old connection to die."""
    editor = await hass_ws_client(hass)
    browser = await hass_ws_client(hass)
    await _preview(editor, browser)

    tab = await hass_ws_client(hass)
    assert (await ask(tab, PREVIEW_BROWSER))["success"]
    assert (await browser.receive_json())["event"] == {"replaced": True}
    assert (await editor.receive_json())["event"] == {"ready": False}
    assert (await editor.receive_json())["event"] == {"ready": True}

    back = await hass_ws_client(hass)
    await _negotiate(back)
    assert (await ask(back, PREVIEW_EDITOR))["success"]
    assert (await editor.receive_json())["event"] == {"replaced": True}
    assert (await tab.receive_json())["event"] == {"closed": True}
    assert async_panel_exists(hass, PANEL)


async def test_a_preview_that_gets_no_page_leaves_nothing_behind(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Two administrators cannot show a draft at the same address."""
    editor = await hass_ws_client(hass)
    await _negotiate(editor)
    assert (await ask(editor, PREVIEW_EDITOR))["success"]

    user = await hass.auth.async_create_user("Other admin", group_ids=[GROUP_ID_ADMIN])
    token = await hass.auth.async_create_refresh_token(user, "https://example.org")
    access = hass.auth.async_create_access_token(token)
    other = await hass_ws_client(hass, access)
    await _negotiate(other)
    assert await refusal(other, PREVIEW_EDITOR) == "already_subscribed"
    page = await hass_ws_client(hass, access)
    assert await refusal(page, PREVIEW_BROWSER) == "not_subscribed"
    assert async_panel_exists(hass, PANEL)

    await editor.close()
    await hass.async_block_till_done()
    assert (await ask(other, PREVIEW_EDITOR))["success"]


async def test_a_preview_ends_with_the_rights_of_its_user(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Whoever is no administrator anymore sees no draft anymore."""
    user = await hass.auth.async_create_user("Other admin", group_ids=[GROUP_ID_ADMIN])
    token = await hass.auth.async_create_refresh_token(user, "https://example.org")
    access = hass.auth.async_create_access_token(token)
    editor = await hass_ws_client(hass, access)
    browser = await hass_ws_client(hass, access)
    await _preview(editor, browser)

    # Any other change of an account is none of its business.
    await hass.auth.async_update_user(user, name="Still an admin")
    assert (await ask(browser, CHANGE))["success"]
    assert (await editor.receive_json())["event"] == {"message": CHANGE["message"]}

    await hass.auth.async_update_user(user, group_ids=[GROUP_ID_USER])
    assert (await browser.receive_json())["event"] == {"ended": True}
    assert (await editor.receive_json())["event"] == {"ended": True}
    assert not async_panel_exists(hass, PANEL)


async def test_inspection_without_preview(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """An ordinary inspection never relays a draft or sends ready events."""
    editor = await hass_ws_client(hass)
    browser = await hass_ws_client(hass)
    await _negotiate(editor)
    assert (await ask(editor, EDITOR))["success"]
    assert await refusal(browser, {**BROWSER, "preview": True}) == "not_subscribed"
    assert (await ask(browser, BROWSER))["success"]
    assert await refusal(editor, DRAFT) == "not_subscribed"
    assert not async_panel_exists(hass, PANEL)


async def test_reveal(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> None:
    """Only an editor can ask its current inspection browser to scroll once."""
    editor = await hass_ws_client(hass)
    browser = await hass_ws_client(hass)
    await _negotiate(editor)
    assert (await ask(editor, EDITOR))["success"]
    reveal = {**POINT, "reveal": True}
    assert await refusal(editor, reveal) == "not_subscribed"
    tab = await ask(browser, BROWSER)
    assert tab["success"]
    assert await refusal(browser, {**reveal, "side": "browser"}) == "not_subscribed"
    assert await refusal(editor, {**POINT, "reveal": 1}) == "invalid_format"
    assert (await ask(editor, reveal))["success"]
    assert (await browser.receive_json())["event"] == {
        "path": POINT["path"],
        "reveal": True,
    }
    assert (
        await ask(browser, {"type": "unsubscribe_events", "subscription": tab["id"]})
    )["success"]
    assert (await ask(browser, BROWSER))["success"]
    assert (await browser.receive_json())["event"] == {"path": POINT["path"]}
    assert (await ask(editor, {**POINT, "reveal": False}))["success"]
    assert (await browser.receive_json())["event"] == {"path": POINT["path"]}
