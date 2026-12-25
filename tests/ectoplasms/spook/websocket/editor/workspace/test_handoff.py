"""One-time links from Home Assistant to saved editor documents."""

from __future__ import annotations

from datetime import timedelta
import re
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import Mock, patch

from aiohttp import web
import pytest
from pytest_homeassistant.common import async_fire_time_changed

from homeassistant.auth.const import GROUP_ID_ADMIN
from homeassistant.components.lovelace.dashboard import LovelaceStorage
from homeassistant.helpers import entity_registry as er, issue_registry as ir
from homeassistant.util import dt as dt_util

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.spook.editor import handoff
from custom_components.spook.issues.exclusions import (
    IssueOwner,
    async_get_issue_owners,
)

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")

HANDOFF = {"type": "spook/editor/handoff", "kind": "automation", "key": "hall"}
TEMPLATE = {"type": "spook/editor/handoff_template", "template": "{{ now() }}"}


async def _issue(
    browser: MockHAClientWebSocket,
    kind: str = "automation",
    key: str = "hall",
    **about: str,
) -> dict[str, str]:
    """Request a ticket without negotiating editor access."""
    response = await ask(browser, {**HANDOFF, "kind": kind, "key": key, **about})
    assert response["success"]
    assert response["result"].keys() == {"ticket"}
    ticket = response["result"]["ticket"]
    assert re.fullmatch("[a-f0-9]{48}", ticket)
    return {"type": "spook/editor/redeem", "ticket": ticket}


async def test_saved_documents(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Resolve the saved key even if the entity has a different name."""
    saved = LovelaceStorage(hass, {"id": "home", "url_path": "dash-home"})
    await saved.async_save({"views": [{"title": "Private"}]})
    hass.data["lovelace"] = SimpleNamespace(dashboards={"dash-home": saved})
    er.async_get(hass).async_update_entity(
        "script.hall", new_entity_id="script.renamed"
    )
    browser = await hass_ws_client(hass)
    editor = await hass_ws_client(hass)
    await ask(editor, CHECK)
    for kind, key, address in (
        ("automation", "hall", "automation.hallway"),
        ("script", "hall", "script.renamed"),
        ("dashboard", "dash-home", "dash-home"),
    ):
        redeem = await _issue(browser, kind, key)
        assert (await ask(editor, redeem))["result"] == {
            "kind": kind,
            "key": key,
            "id": address,
        }
        assert (await ask(editor, redeem))["error"]["code"] == "not_found"


async def test_anonymous(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Reject handoff requests before authentication."""
    browser = await hass_ws_client(hass)
    # A rejected handshake otherwise leaves aiohttp's heartbeat timer running.
    with patch.object(
        web, "WebSocketResponse", return_value=web.WebSocketResponse(decode_text=False)
    ):
        async with browser.client.ws_connect("/api/websocket") as anonymous:
            assert (await anonymous.receive_json())["type"] == "auth_required"
            await anonymous.send_json({**HANDOFF, "id": 1})
            assert (await anonymous.receive_json())["type"] == "auth_invalid"


async def test_access(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """Only a negotiated connection of the issuing administrator can redeem."""
    browser = await hass_ws_client(hass)

    redeem = await _issue(browser)
    reader = await hass_ws_client(hass, hass_read_only_access_token)
    for command in (HANDOFF, redeem):
        assert (await ask(reader, command))["error"]["code"] == "unauthorized"
    assert (await ask(browser, redeem))["error"]["code"] == "negotiation_required"

    user = await hass.auth.async_create_user("Other admin", group_ids=[GROUP_ID_ADMIN])
    token = await hass.auth.async_create_refresh_token(user, "https://example.com/app")
    other = await hass_ws_client(hass, hass.auth.async_create_access_token(token))
    await ask(other, CHECK)
    assert (await ask(other, redeem))["error"]["code"] == "not_found"
    editor = await hass_ws_client(hass)
    await ask(editor, CHECK)
    assert (await ask(editor, redeem))["success"]


async def test_other_home(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, hass_admin_user: User
) -> None:
    """Even an identical user and document address in another home cannot redeem."""
    browser = await hass_ws_client(hass)
    request = await _issue(browser)
    with patch.object(handoff, "saved_id", return_value="automation.hallway"):
        assert (
            await handoff.redeem(Mock(data={}), hass_admin_user.id, request["ticket"])
            is None
        )
    editor = await hass_ws_client(hass)
    await ask(editor, CHECK)
    assert (await ask(editor, request))["success"]


async def test_invalid_keys(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Entity IDs, aliases, package scripts and unknown dashboards cannot issue links."""
    browser = await hass_ws_client(hass)
    for kind, key in (
        ("automation", "automation.hallway"),
        ("automation", "Hallway"),
        ("automation", " hall "),
        ("script", "script.hall"),
        ("script", "handmade"),
        ("dashboard", "dash-unknown"),
        ("dashboard", "../dash-home"),
    ):
        response = await ask(browser, {**HANDOFF, "kind": kind, "key": key})
        assert response["error"]["code"] == "not_found", (kind, key)


async def test_changed_mapping(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """An entity rename must invalidate a link to the previous address."""
    browser = await hass_ws_client(hass)
    redeem = await _issue(browser, "script")
    er.async_get(hass).async_update_entity(
        "script.hall", new_entity_id="script.renamed"
    )
    editor = await hass_ws_client(hass)
    await ask(editor, CHECK)
    assert (await ask(editor, redeem))["error"]["code"] == "not_found"


async def test_expiry(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> None:
    """A ticket is valid for less than a minute."""
    browser = await hass_ws_client(hass)
    editor = await hass_ws_client(hass)
    await ask(editor, CHECK)
    with patch.object(handoff, "monotonic") as clock:
        clock.return_value = 100
        first = await _issue(browser)
        second = await _issue(browser)
        clock.return_value = 159
        assert (await ask(editor, first))["success"]
        clock.return_value = 160
        assert (await ask(editor, second))["error"]["code"] == "not_found"


async def test_ticket_limit(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Evict the oldest outstanding ticket once the home has 64."""
    browser = await hass_ws_client(hass)
    editor = await hass_ws_client(hass)
    await ask(editor, CHECK)
    tickets = [await _issue(browser) for _ in range(65)]
    assert (await ask(editor, tickets[0]))["error"]["code"] == "not_found"
    assert (await ask(editor, tickets[1]))["success"]
    assert (await ask(editor, tickets[-1]))["success"]


async def test_template(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """A template that is saved nowhere comes back as it was, once."""
    browser = await hass_ws_client(hass)
    editor = await hass_ws_client(hass)
    await ask(editor, CHECK)

    for template in ("{{ states('sun.sun') }}\n", ""):
        issued = await ask(browser, {**TEMPLATE, "template": template})
        assert issued["result"].keys() == {"ticket"}
        redeem = {"type": "spook/editor/redeem", **issued["result"]}

        assert (await ask(editor, redeem))["result"] == {
            "kind": "template",
            "template": template,
        }
        assert (await ask(editor, redeem))["error"]["code"] == "not_found"


async def test_template_expiry(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """A template is there for less than a minute, like the rest."""
    browser = await hass_ws_client(hass)
    editor = await hass_ws_client(hass)
    await ask(editor, CHECK)
    with patch.object(handoff, "monotonic") as clock:
        clock.return_value = 100
        issued = await ask(browser, TEMPLATE)
        clock.return_value = 160
        redeem = {"type": "spook/editor/redeem", **issued["result"]}
        assert (await ask(editor, redeem))["error"]["code"] == "not_found"


async def test_nothing_stays_in_memory(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """A template nobody opened goes by itself, also when Spook goes first."""
    browser = await hass_ws_client(hass)
    await ask(browser, TEMPLATE)
    tickets = hass.data["spook_editor_handoffs"]
    assert len(tickets) == 1

    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=61))
    assert not tickets

    await ask(browser, TEMPLATE)
    assert len(tickets) == 1
    handoff.async_forget_tickets(hass)
    assert not tickets
    assert "spook_editor_handoffs" not in hass.data


async def test_template_refused(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """Only an administrator, and only a template somebody could have written."""
    reader = await hass_ws_client(hass, hass_read_only_access_token)
    assert (await ask(reader, TEMPLATE))["error"]["code"] == "unauthorized"

    browser = await hass_ws_client(hass)
    for template in ("x" * 100_001, 12):
        response = await ask(browser, {**TEMPLATE, "template": template})
        assert response["error"]["code"] == "invalid_format"


def _file_issue(hass: HomeAssistant, issue_id: str, owner: IssueOwner) -> None:
    """File an issue the way a repair does, with what it is about."""
    ir.async_get(hass)
    ir.async_create_issue(
        hass,
        DOMAIN,
        issue_id,
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="mock",
    )
    async_get_issue_owners(hass)[issue_id] = owner


async def test_place_of_a_finding(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """An issue about the document says where to open it, after redeeming."""
    _file_issue(
        hass,
        "gone_hallway",
        IssueOwner("entity", "automation.hallway", ("light.hall",), "entity"),
    )
    browser = await hass_ws_client(hass)
    editor = await hass_ws_client(hass)
    await ask(editor, CHECK)

    redeem = await _issue(browser, issue_id="gone_hallway")

    assert (await ask(editor, redeem))["result"] == {
        "kind": "automation",
        "key": "hall",
        "id": "automation.hallway",
        "place": {"path": ["triggers", 0, "entity_id"], "text": "light.hall"},
    }


async def test_place_in_a_dashboard(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """An issue about a dashboard is filed under its path."""
    saved = LovelaceStorage(hass, {"id": "home", "url_path": "dash-home"})
    await saved.async_save({"views": [{"cards": [{"entity": "light.gone"}]}]})
    hass.data["lovelace"] = SimpleNamespace(dashboards={"dash-home": saved})
    _file_issue(
        hass,
        "gone_dash",
        IssueOwner("dashboard", "dash-home", ("light.gone",), "entity"),
    )
    browser = await hass_ws_client(hass)
    editor = await hass_ws_client(hass)
    await ask(editor, CHECK)

    redeem = await _issue(browser, "dashboard", "dash-home", issue_id="gone_dash")

    assert (await ask(editor, redeem))["result"]["place"] == {
        "path": ["views", 0, "cards", 0, "entity"],
        "text": "light.gone",
    }


@pytest.mark.parametrize(
    "owner",
    [
        # About another document.
        IssueOwner("entity", "script.hall", ("light.hall",), "entity"),
        IssueOwner("dashboard", "automation.hallway", ("light.hall",), "entity"),
        # Not written anywhere in this one.
        IssueOwner("entity", "automation.hallway", ("light.gone",), "entity"),
        # About the thing itself.
        IssueOwner("entity", "automation.hallway"),
        # Taken down since the page was read.
        None,
    ],
)
async def test_no_place(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, owner: IssueOwner | None
) -> None:
    """Without a certain place the document still opens, and nothing is claimed."""
    if owner:
        _file_issue(hass, "mock_issue", owner)
    else:
        async_get_issue_owners(hass)["mock_issue"] = IssueOwner(
            "entity", "automation.hallway", ("light.hall",), "entity"
        )
    browser = await hass_ws_client(hass)
    editor = await hass_ws_client(hass)
    await ask(editor, CHECK)

    result: dict[str, Any] = (
        await ask(editor, await _issue(browser, issue_id="mock_issue"))
    )["result"]

    assert result == {
        "kind": "automation",
        "key": "hall",
        "id": "automation.hallway",
    }
