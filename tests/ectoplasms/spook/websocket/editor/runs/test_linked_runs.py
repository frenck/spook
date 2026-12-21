"""Links between recorded runs."""

from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest
from pytest_homeassistant.common import async_mock_service

from homeassistant.components.trace.const import DATA_TRACE
from homeassistant.setup import async_setup_component

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, LINKED_RUNS, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


async def test_linked_runs(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Follow a nested script and return to the exact calling run and visit."""
    assert await async_setup_component(hass, "trace", {})
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    assert (await ask(client, LINKED_RUNS))["result"] == {"runs": [], "limited": True}
    async_mock_service(hass, "light", "turn_on")
    await hass.services.async_call("script", "caller", {}, blocking=True)
    (source,) = (
        await ask(
            client, {"type": "trace/list", "domain": "script", "item_id": "caller"}
        )
    )["result"]
    parent = {**LINKED_RUNS, "item_id": "caller", "run_id": source["run_id"]}
    result = (await ask(client, parent))["result"]
    assert not result["limited"]
    (child,) = result["runs"]
    assert child["relation"] == "child"
    assert child["entity_id"] == "script.hall"
    assert child["path"] == "sequence/0"
    assert child["step_time"]
    assert "config" not in child
    reverse = (await ask(client, {**LINKED_RUNS, "run_id": child["run_id"]}))["result"]
    assert not reverse["limited"]
    (caller,) = reverse["runs"]
    assert caller["relation"] == "caller"
    assert caller["entity_id"] == "script.caller"
    assert caller["run_id"] == source["run_id"]
    assert caller["step_time"] == child["step_time"]
    assert caller["path"] == child["path"]

    # Direct child links remain available outside the caller search window.
    with patch("custom_components.spook.runs.editor_traces._LIMIT", 0):
        assert (await ask(client, parent))["result"] == {
            "runs": [child],
            "limited": True,
        }

    # The same run ID under another script must never match.
    unrelated = {**LINKED_RUNS, "run_id": child["run_id"], "item_id": "other"}
    assert (await ask(client, unrelated))["result"] == {"runs": [], "limited": True}

    # The caller survives eviction of its child without inventing a replacement.
    module = (
        "custom_components.spook.ectoplasms.spook.websocket.editor.runs.linked_runs"
    )
    with patch(
        module + ".async_get_trace",
        side_effect=[
            {
                "trace": {
                    "sequence/0": [
                        {
                            "timestamp": child["step_time"],
                            "child_id": {
                                "domain": "script",
                                "item_id": "hall",
                                "run_id": "expired",
                            },
                        }
                    ]
                }
            },
            KeyError,
        ],
    ):
        assert (await ask(client, parent))["result"] == {"runs": [], "limited": True}


async def test_retained_child(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """An open step can still follow its child after the parent expires."""
    assert await async_setup_component(hass, "trace", {})
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    async_mock_service(hass, "light", "turn_on")
    await hass.services.async_call("script", "caller", {}, blocking=True)
    (child,) = (
        await ask(client, {"type": "trace/list", "domain": "script", "item_id": "hall"})
    )["result"]
    hass.data[DATA_TRACE]["script.caller"].runs.clear()
    request = {**LINKED_RUNS, "run_id": child["run_id"], "summary_only": True}
    with patch(
        "custom_components.spook.ectoplasms.spook.websocket.editor.runs.linked_runs.async_search"
    ) as search:
        result = (await ask(client, request))["result"]
        search.assert_not_called()
    assert not result["limited"]
    (run,) = result["runs"]
    assert run["run_id"] == child["run_id"]
    assert run["entity_id"] == "script.hall"
    assert "config" not in run
    assert (await ask(client, {**request, "item_id": "caller"}))["result"] == {
        "runs": [],
        "limited": True,
    }
