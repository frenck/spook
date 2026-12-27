"""Trigger and condition schemas."""

from __future__ import annotations

from typing import TYPE_CHECKING

from tests.ectoplasms.spook.websocket.editor.requests import PLATFORM_SCHEMA, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket


async def test_platform_schema(client: MockHAClientWebSocket) -> None:
    """Request classic names and a single platform's fields after negotiation."""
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


async def test_spook_platform_options(client: MockHAClientWebSocket) -> None:
    """Spook's own class validators are discoverable without running them."""
    for kind, key, field in (
        ("trigger", "spook.flapping", "changes"),
        ("trigger", "spook.cron", "schedule"),
        ("condition", "spook.chance", "percentage"),
    ):
        result = await ask(client, {**PLATFORM_SCHEMA, "kind": kind, "platform": key})
        assert result["result"]["schema"]["additionalProperties"] is False
        assert field in result["result"]["schema"]["properties"]
