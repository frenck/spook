"""The newest runs of the home, and why one item has none."""

from __future__ import annotations

from contextlib import suppress
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest
from pytest_homeassistant.common import async_mock_service

from homeassistant.components.trace.const import DATA_TRACE
from homeassistant.components.trace.models import RestoredTrace
from homeassistant.components.trace.util import async_restore_traces
from homeassistant.exceptions import HomeAssistantError
from homeassistant.setup import async_setup_component

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, RECENT_RUNS, ask

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.common import MockHAClientWebSocket
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant, ServiceCall

_LIMIT = "custom_components.spook.runs.editor_traces._LIMIT"


@pytest.fixture
def hass_config_dir(tmp_path: Path) -> str:
    """Provide one item for every way a run can end, and for having none."""
    (tmp_path / "configuration.yaml").write_text("""
automation: !include automations.yaml
script: !include scripts.yaml
""")
    (tmp_path / "automations.yaml").write_text("""
- id: hall
  alias: Hallway
  triggers: []
  actions:
    - action: light.turn_on
- id: dark
  alias: Dark
  triggers: []
  conditions: "{{ false }}"
  actions: []
- id: "off"
  alias: Turned off
  initial_state: false
  triggers: []
  actions: []
- id: broken
  alias: Broken
  triggers: []
  actions:
    - nonsense: true
- id: none_kept
  alias: None kept
  trace:
    stored_traces: 0
  triggers: []
  actions: []
- alias: Without an ID
  triggers: []
  actions: []
""")
    (tmp_path / "scripts.yaml").write_text("""
fails:
  sequence:
    - action: light.explode
stops_with_an_error:
  sequence:
    - stop: Too warm
      error: true
stops_at_a_condition:
  sequence:
    - condition: template
      value_template: "{{ false }}"
keeps_more:
  trace:
    stored_traces: 20
  sequence: []
""")
    return str(tmp_path)


@pytest.fixture(name="client")
async def fixture_client(
    hass: HomeAssistant, editor_home: Any, hass_ws_client: WebSocketGenerator
) -> MockHAClientWebSocket:
    """Connect an editor to a home with a light that can break."""
    _ = editor_home

    async def explode(_call: ServiceCall) -> None:
        message = "The password is hunter2"
        raise HomeAssistantError(message)

    async_mock_service(hass, "light", "turn_on")
    hass.services.async_register("light", "explode", explode)
    assert await async_setup_component(hass, "trace", {})
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    return client


async def _run(hass: HomeAssistant, entity_id: str) -> None:
    """Run one item, however it ends."""
    domain, name = entity_id.split(".")
    if domain == "automation":
        await hass.services.async_call(
            "automation",
            "trigger",
            {"entity_id": entity_id, "skip_condition": False},
            blocking=True,
        )
        return
    with suppress(HomeAssistantError):
        await hass.services.async_call("script", name, {}, blocking=True)


async def test_recent_runs(hass: HomeAssistant, client: MockHAClientWebSocket) -> None:
    """Mix automations and scripts, newest first, without the error itself."""
    assert (await ask(client, RECENT_RUNS))["result"] == {
        "runs": [],
        "limited": False,
        "kept": {},
    }
    for entity_id in ("automation.hallway", "script.fails", "script.keeps_more"):
        await _run(hass, entity_id)
    result = (await ask(client, RECENT_RUNS))["result"]
    assert [run["entity_id"] for run in result["runs"]] == [
        "script.keeps_more",
        "script.fails",
        "automation.hallway",
    ]
    assert [run.get("failed") for run in result["runs"]] == [None, True, None]
    assert all("error" not in run for run in result["runs"])
    assert result["kept"] == {
        "script.keeps_more": 20,
        "script.fails": 5,
        "automation.hallway": 5,
    }


async def test_filters(hass: HomeAssistant, client: MockHAClientWebSocket) -> None:
    """Tell an error from a condition, also when both ended a run as aborted."""
    for entity_id in (
        "script.fails",
        "script.stops_with_an_error",
        "script.stops_at_a_condition",
        "automation.dark",
        "script.keeps_more",
    ):
        await _run(hass, entity_id)

    # The filter goes over every run, so a limit never hides the last error.
    with patch(_LIMIT, 2):
        errors = (await ask(client, {**RECENT_RUNS, "only": "errors"}))["result"]
        conditions = (await ask(client, {**RECENT_RUNS, "only": "conditions"}))[
            "result"
        ]
        everything = (await ask(client, RECENT_RUNS))["result"]
    assert [run["entity_id"] for run in errors["runs"]] == [
        "script.stops_with_an_error",
        "script.fails",
    ]
    assert not errors["limited"]
    assert [run["entity_id"] for run in conditions["runs"]] == [
        "automation.dark",
        "script.stops_at_a_condition",
    ]
    assert [run["entity_id"] for run in everything["runs"]] == [
        "script.keeps_more",
        "automation.dark",
    ]
    assert everything["limited"]


async def test_runs_of_one_item(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Only the runs of the item that was asked for."""
    await _run(hass, "automation.hallway")
    await _run(hass, "script.keeps_more")
    request = {**RECENT_RUNS, "entity_id": "automation.hallway"}
    result = (await ask(client, request))["result"]
    assert [run["entity_id"] for run in result["runs"]] == ["automation.hallway"]
    assert result["kept"] == {"automation.hallway": 5}
    assert "why" not in result

    # The key it is stored under finds it too, after a rename as well.
    stored = {**RECENT_RUNS, "domain": "automation", "item_id": "hall"}
    assert (await ask(client, stored))["result"] == result
    gone = await ask(client, {**stored, "item_id": "gone"})
    assert gone["error"]["code"] == "not_found"


@pytest.mark.parametrize(
    ("entity_id", "why"),
    [
        ("automation.turned_off", "off"),
        ("automation.broken", "not_loaded"),
        ("automation.without_an_id", "no_id"),
        ("automation.none_kept", "keeps_none"),
        ("automation.hallway", "not_since_start"),
        ("script.keeps_more", "not_since_start"),
        ("automation.gone", "unknown"),
    ],
)
async def test_why_there_are_none(
    client: MockHAClientWebSocket, entity_id: str, why: str
) -> None:
    """Only say what is known for sure."""
    result = (await ask(client, {**RECENT_RUNS, "entity_id": entity_id}))["result"]
    assert result["runs"] == []
    assert result["why"] == why
    assert ("load_error" in result) is (why == "not_loaded")


async def test_a_trigger_that_did_not_fire(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """That is not a run of the home, but it does tell about its automation."""
    await _run(hass, "automation.hallway")
    (trace,) = hass.data[DATA_TRACE]["automation.hall"].runs.values()
    trace.not_triggered = True
    assert (await ask(client, RECENT_RUNS))["result"]["runs"] == []
    request = {**RECENT_RUNS, "entity_id": "automation.hallway"}
    assert len((await ask(client, request))["result"]["runs"]) == 1


async def test_runs_that_were_thrown_away(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Runs that are gone are not the same as no runs."""
    await _run(hass, "automation.hallway")
    hass.data[DATA_TRACE]["automation.hall"].runs.clear()
    result = await ask(client, {**RECENT_RUNS, "entity_id": "automation.hallway"})
    assert result["result"]["why"] == "unknown"


async def test_a_run_that_home_assistant_cut_off(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """A run from disk that still says it is running does not run any more."""
    await async_restore_traces(hass)
    await _run(hass, "script.keeps_more")
    bucket = hass.data[DATA_TRACE]["script.keeps_more"]
    (trace,) = bucket.runs.values()
    short = {**trace.as_short_dict(), "state": "running", "script_execution": None}
    bucket.runs[trace.run_id] = RestoredTrace(
        {
            "short_dict": short,
            "extended_dict": {
                **trace.as_extended_dict(),
                **short,
                "context": trace.context.as_dict(),
            },
        }
    )
    (run,) = (await ask(client, RECENT_RUNS))["result"]["runs"]
    assert run["state"] == "running"
    assert run["cut_off"] is True
