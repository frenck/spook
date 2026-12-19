"""Recorded runs for an entity."""

from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest
from pytest_homeassistant.common import async_mock_service

from homeassistant.setup import async_setup_component

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ENTITY_RUNS, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


async def test_entity_runs(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Find explicit targets from actual live traces, omitting service payloads."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    assert (await ask(client, ENTITY_RUNS))["result"] == {"runs": [], "limited": False}
    assert await async_setup_component(hass, "trace", {})
    async_mock_service(hass, "light", "turn_on")
    await hass.services.async_call("script", "hall", {}, blocking=True)
    result = (await ask(client, ENTITY_RUNS))["result"]
    assert not result["limited"]
    (run,) = result["runs"]
    assert run == {
        "entity_id": "script.hall",
        "domain": "script",
        "item_id": "hall",
        "run_id": run["run_id"],
        "state": "stopped",
        "timestamp": run["timestamp"],
        "script_execution": "finished",
        "evidence": "target",
        "path": "sequence/0",
        "step_time": run["step_time"],
    }
    assert run["step_time"]
    assert run["timestamp"]["start"]


async def test_entity_run_evidence(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Distinguish a shared context from a configured but unreached action."""
    assert await async_setup_component(hass, "trace", {})
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    hass.states.async_set("light.hall", "on")
    context = hass.states.get("light.hall").context.id
    summaries = [
        {
            "domain": "automation",
            "item_id": "hall",
            "run_id": str(index),
            "timestamp": {"start": f"2026-01-01T00:00:0{index}+00:00"},
            "script_execution": "failed_conditions",
            "error": "private",
        }
        for index in range(5)
    ]
    match = {
        "config": {
            "actions": [
                {
                    "choose": [
                        {
                            "sequence": [
                                {
                                    "action": "light.turn_on",
                                    "target": {"entity_id": ["light.hall"]},
                                }
                            ]
                        }
                    ]
                }
            ]
        }
    }
    traces = {
        "4": match,
        "1": {
            "trace": {
                "action/0/repeat/sequence/0": [
                    {
                        "timestamp": f"2026-01-01T00:00:0{index}+00:00",
                        "result": {"params": {"target": {"entity_id": target}}},
                    }
                    for index, target in enumerate(("light.other", "light.hall"))
                ],
            },
        },
        "3": {**match, "context": {"id": context}},
        "2": {
            "config": {
                "triggers": [{"entity_id": "light.hall"}],
                "actions": [{"variables": {"target": {"entity_id": "light.hall"}}}],
            }
        },
    }
    module = "custom_components.spook.runs.editor_traces"
    with (
        patch(module + "._LIMIT", 4),
        patch(module + ".async_list_traces", side_effect=[summaries, []]),
        patch(
            module + ".async_get_trace",
            side_effect=lambda _hass, _key, run: traces[run],
        ),
    ):
        result = (await ask(client, ENTITY_RUNS))["result"]
    assert result["limited"]
    assert [(run["run_id"], run["evidence"]) for run in result["runs"]] == [
        ("4", "configured"),
        ("3", "context"),
        ("1", "target"),
    ]
    assert result["runs"][-1]["step_time"] == "2026-01-01T00:00:01+00:00"
    assert all("error" not in run for run in result["runs"])
