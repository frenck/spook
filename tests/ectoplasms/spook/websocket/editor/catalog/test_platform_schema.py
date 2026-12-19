"""Trigger and condition schemas."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, PLATFORM_SCHEMA, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


async def test_platform_schema(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Request classic names and a single platform's fields after negotiation."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    for kind in ("trigger", "condition"):
        request = {**PLATFORM_SCHEMA, "kind": kind}
        catalog = (await ask(client, request))["result"]
        assert {"alias", "enabled"} <= catalog["base"]["properties"].keys()
        names = catalog["platforms"]
        assert {"state", "numeric_state", "time"} <= set(names)
        assert not any("." in name for name in names)
        response = await ask(client, {**request, "platform": "state"})
        assert response["result"]["schema"]["additionalProperties"] is False
        fields = response["result"]["schema"]["properties"]
        assert "entity_id" in fields
        assert ("from" if kind == "trigger" else "state") in fields
    for changes in ({"platform": "../state"}, {"kind": "service"}):
        assert not (await ask(client, {**PLATFORM_SCHEMA, **changes}))["success"]


async def test_spook_platform_options(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Spook's own class validators are discoverable without running them."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    for kind, key, field in (
        ("trigger", "spook.flapping", "changes"),
        ("trigger", "spook.cron", "schedule"),
        ("condition", "spook.chance", "percentage"),
    ):
        result = await ask(client, {**PLATFORM_SCHEMA, "kind": kind, "platform": key})
        assert result["result"]["schema"]["additionalProperties"] is False
        assert field in result["result"]["schema"]["properties"]
