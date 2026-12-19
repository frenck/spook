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
        "visits": [{"path": "sequence/0", "step_time": run["step_time"]}],
        "visits_limited": False,
        "shared_context": False,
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


@pytest.mark.parametrize(("count", "limited"), [(25, False), (26, True)])
async def test_ordered_target_visits(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    count: int,
    *,
    limited: bool,
) -> None:
    """Bound visits across paths, retaining shared context but no private data."""
    assert await async_setup_component(hass, "trace", {})
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    hass.states.async_set("light.hall", "off")
    context = hass.states.get("light.hall").context
    summary = {
        "domain": "automation",
        "item_id": "hall",
        "run_id": "first",
        "timestamp": {"start": "2026-01-01T00:00:00+00:00"},
    }
    params = {
        "target": {"entity_id": ["light.hall", "light.private"]},
        "service_data": {"entity_id": "light.hall", "message": "private"},
    }
    call = {"result": {"params": params}, "changed_variables": {"private": 1}}
    steps = {
        "action/0/repeat/sequence/0": [
            {**call, "timestamp": f"2026-01-01T00:00:{second:02d}+00:00"}
            for second in range(1, count)
        ],
        "action/1": [
            {**call, "timestamp": stamp}
            for stamp in (
                None,
                {"private": 1},
                "2026-02-31T00:00:00Z",
                "2026-01-01T00:00:00",
                "2026-01-01T01:00:00+01:00",
            )
        ],
        "action/0/private": [{**call, "timestamp": "2026-01-01T00:00:00Z"}],
    }
    module = "custom_components.spook.runs.editor_traces"
    with (
        patch(module + ".async_list_traces", side_effect=[[summary], []]),
        patch(
            module + ".async_get_trace",
            return_value={"context": context, "trace": steps},
        ),
    ):
        result = (await ask(client, ENTITY_RUNS))["result"]
    (run,) = result["runs"]
    assert run["shared_context"] is True
    assert run["visits_limited"] is limited
    assert result["limited"] is False
    assert run["path"] == "action/1"
    assert run["step_time"] == "2026-01-01T01:00:00+01:00"
    assert run["visits"] == [
        {"path": run["path"], "step_time": run["step_time"]},
        *[
            {
                "path": "action/0/repeat/sequence/0",
                "step_time": f"2026-01-01T00:00:{second:02d}+00:00",
            }
            for second in range(1, 25)
        ],
    ]
    assert "private" not in str(result)
