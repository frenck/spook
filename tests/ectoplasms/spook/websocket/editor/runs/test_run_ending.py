"""How one run ended, safe to show."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.exceptions import HomeAssistantError
from homeassistant.setup import async_setup_component

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, RUN_ENDING, ask

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.common import MockHAClientWebSocket
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant, ServiceCall


@pytest.fixture
def hass_config_dir(tmp_path: Path) -> str:
    """Provide scripts that fail, call and replace each other."""
    (tmp_path / "configuration.yaml").write_text("""
automation: !include automations.yaml
script: !include scripts.yaml
""")
    (tmp_path / "automations.yaml").write_text("""
- id: caller
  alias: Caller
  triggers: []
  actions:
    - action: script.hall
""")
    (tmp_path / "scripts.yaml").write_text("""
hall:
  sequence: []
fails:
  sequence:
    - action: light.explode
restarts:
  mode: restart
  sequence:
    - delay: "01:00:00"
    - action: light.explode
""")
    return str(tmp_path)


@pytest.fixture(name="client")
async def fixture_client(
    hass: HomeAssistant, editor_home: Any, hass_ws_client: WebSocketGenerator
) -> MockHAClientWebSocket:
    """Connect an editor to a home with a light that can break."""
    _ = editor_home

    async def explode(_call: ServiceCall) -> None:
        message = "Could not reach https://frenck:hunter2@example.com/"
        raise HomeAssistantError(message)

    hass.services.async_register("light", "explode", explode)
    assert await async_setup_component(hass, "trace", {})
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    return client


async def _traces(
    client: MockHAClientWebSocket, domain: str, item_id: str
) -> list[dict[str, Any]]:
    """Return the runs Home Assistant keeps of one item, oldest first."""
    request = {"type": "trace/list", "domain": domain, "item_id": item_id}
    runs = (await ask(client, request))["result"]
    return sorted(runs, key=lambda run: run["timestamp"]["start"])


async def _ending(client: MockHAClientWebSocket, run: dict[str, Any]) -> dict[str, Any]:
    """Ask how one run ended."""
    identity = {field: run[field] for field in ("domain", "item_id", "run_id")}
    return (await ask(client, {**RUN_ENDING, **identity}))["result"]


async def test_run_that_is_gone(client: MockHAClientWebSocket) -> None:
    """A run Home Assistant does not keep any more is not an empty answer."""
    answer = await ask(client, RUN_ENDING)
    assert answer["error"]["code"] == "not_found"


async def test_errors_are_clean(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Point at the step with an error that is safe to show."""
    with pytest.raises(HomeAssistantError):
        await hass.services.async_call("script", "fails", {}, blocking=True)
    (run,) = await _traces(client, "script", "fails")
    ending = await _ending(client, run)
    assert ending["failed"] is True
    (error,) = ending["errors"]
    assert error["path"] == "sequence/0"
    assert error["step_time"]
    assert "Could not reach" in error["error"]
    assert "Could not reach" in ending["error"]
    assert "hunter2" not in str(ending)
    assert "hunter2" in run["error"]


async def test_called_by(hass: HomeAssistant, client: MockHAClientWebSocket) -> None:
    """Name the automation that called the script."""
    await hass.services.async_call(
        "automation", "trigger", {"entity_id": "automation.caller"}, blocking=True
    )
    (called,) = await _traces(client, "script", "hall")
    assert await _ending(client, called) == {
        "errors": [],
        "called_by": "automation.caller",
    }
    await hass.services.async_call("script", "hall", {}, blocking=True)
    _, alone = await _traces(client, "script", "hall")
    assert await _ending(client, alone) == {"errors": []}


async def test_replaced_by_the_next(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Tell a run its own successor stopped from one somebody stopped."""
    first = hass.async_create_task(
        hass.services.async_call("script", "restarts", {}, blocking=True)
    )
    await asyncio.sleep(0)
    second = hass.async_create_task(
        hass.services.async_call("script", "restarts", {}, blocking=True)
    )
    await first
    await hass.services.async_call(
        "script", "turn_off", {"entity_id": "script.restarts"}, blocking=True
    )
    await second
    replaced, stopped = await _traces(client, "script", "restarts")
    assert replaced["script_execution"] == "cancelled"
    assert stopped["script_execution"] == "cancelled"
    assert (await _ending(client, replaced))["replaced"] is True
    assert "replaced" not in await _ending(client, stopped)
