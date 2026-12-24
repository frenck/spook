"""Exercise a hallway edit against Home Assistant's running automation engine."""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import async_mock_service

from tests.ectoplasms.spook.websocket.editor.requests import (
    CHECK,
    OPEN_AUTOMATION,
    SAVE_AUTOMATION,
    ask,
)

from tests.tool_helpers import async_call_tool, async_set_up_spook_tools

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockHAClientWebSocket, MockUser
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

_HALLWAY = {**OPEN_AUTOMATION, "entity_id": "automation.hallway_lighting"}


@pytest.fixture
def hass_config_dir(tmp_path: Path) -> str:
    """Start with an enabled, UI-managed motion automation."""
    (tmp_path / "configuration.yaml").write_text(
        "automation: !include automations.yaml\n"
    )
    (tmp_path / "automations.yaml").write_text("""
- id: hallway_lighting
  alias: Hallway lighting
  triggers:
    - trigger: state
      entity_id: binary_sensor.hallway_motion
      from: "off"
      to: "on"
  conditions:
    - condition: numeric_state
      entity_id: sensor.hallway_illuminance
      below: 30
  actions:
    - action: light.turn_on
      target:
        entity_id: light.hallway
      data:
        brightness_pct: "{{ 100 if is_state('input_boolean.sleep_mode', 'on') else 80 }}"
""")
    return str(tmp_path)


@pytest.mark.usefixtures("editor_home")
async def test_live_edit(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Only qualifying motion runs the saved template, never the save itself."""
    assert await async_setup_component(hass, "trace", {})
    calls = async_mock_service(hass, "light", "turn_on")
    hass.states.async_set("input_boolean.sleep_mode", "on")
    hass.states.async_set(
        "sensor.hallway_illuminance", "12", {"unit_of_measurement": "lx"}
    )

    async def motion() -> None:
        hass.states.async_set("binary_sensor.hallway_motion", "off")
        await hass.async_block_till_done()
        hass.states.async_set("binary_sensor.hallway_motion", "on")
        await hass.async_block_till_done()

    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    request = {**OPEN_AUTOMATION, "entity_id": "automation.hallway_lighting"}
    opened = (await ask(client, request))["result"]
    config = opened["config"]
    data = config["actions"][0]["data"]
    data["brightness_pct"] = data["brightness_pct"].replace("100", "10")

    # The draft is still local. The running automation uses the original template.
    await motion()
    original = {"entity_id": ["light.hallway"], "brightness_pct": 100}
    assert [call.data for call in calls] == [original]

    saved = (
        await ask(
            client,
            {
                **SAVE_AUTOMATION,
                "key": opened["key"],
                "revision": opened["revision"],
                "config": config,
            },
        )
    )["result"]
    await hass.async_block_till_done()
    assert saved["loaded"]
    assert len(calls) == 1
    reopened = (await ask(client, request))["result"]
    assert reopened["config"] == config
    assert reopened["revision"] == saved["revision"]

    await motion()
    dimmed = {**original, "brightness_pct": 10}
    assert [call.data for call in calls] == [original, dimmed]

    hass.states.async_set(
        "sensor.hallway_illuminance", "30", {"unit_of_measurement": "lx"}
    )
    await motion()
    assert [call.data for call in calls] == [original, dimmed]

    # The last motion reached the condition. A lost trigger would also leave
    # the light alone, but would never have recorded this failed check.
    traces = await ask(
        client, {"type": "trace/list", "domain": "automation", "item_id": opened["key"]}
    )
    assert sorted(run["script_execution"] for run in traces["result"]) == [
        "failed_conditions",
        "finished",
        "finished",
    ]


@pytest.fixture
async def client(
    hass: HomeAssistant, editor_home: ConfigEntry, hass_ws_client: WebSocketGenerator
) -> MockHAClientWebSocket:
    """Connect VS Code to a home with the tools for agents."""
    _ = editor_home
    await async_set_up_spook_tools(hass)
    connected = await hass_ws_client(hass)
    await ask(connected, CHECK)
    return connected


async def _open(client: MockHAClientWebSocket, request: dict[str, Any]) -> Any:
    """Open an item, the way VS Code does."""
    return (await ask(client, request))["result"]


async def _agent_saves(
    hass: HomeAssistant, user: MockUser, config: dict[str, Any]
) -> None:
    """Change the hallway with the tool agents have for it."""
    result = await async_call_tool(
        hass,
        "spook__save_config",
        user,
        kind="automation",
        entity_id="automation.hallway_lighting",
        config=config,
        save_anyway=True,
    )
    assert not result.error, result.data


def _edit_by_hand(hass: HomeAssistant, old: str, new: str) -> None:
    """Change the file without Spook, like the editor in the browser does."""
    file = Path(hass.config.path("automations.yaml"))
    text = file.read_text(encoding="utf-8")
    file.write_text(text.replace(old, new), encoding="utf-8")


async def test_an_agent_changes_an_automation(
    hass: HomeAssistant, client: MockHAClientWebSocket, hass_admin_user: MockUser
) -> None:
    """Test one or more saves of an agent are known, with what came before."""
    first = await _open(client, _HALLWAY)
    assert "written" not in first

    await _agent_saves(hass, hass_admin_user, {**first["config"], "alias": "Two"})
    second = await _open(client, _HALLWAY)
    assert second["config"]["alias"] == "Two"
    assert second["written"] == {"by": "agent", "since": [first["revision"]]}

    await _agent_saves(hass, hass_admin_user, {**first["config"], "alias": "Three"})
    third = await _open(client, _HALLWAY)
    assert third["written"] == {
        "by": "agent",
        "since": [second["revision"], first["revision"]],
    }


async def test_the_browser_right_after_an_agent(
    hass: HomeAssistant, client: MockHAClientWebSocket, hass_admin_user: MockUser
) -> None:
    """Test the change that came last counts, and Spook does not know its writer."""
    first = await _open(client, _HALLWAY)
    await _agent_saves(hass, hass_admin_user, {**first["config"], "alias": "Two"})
    second = await _open(client, _HALLWAY)

    _edit_by_hand(hass, "alias: Two", "alias: Three")
    third = await _open(client, _HALLWAY)
    assert third["config"]["alias"] == "Three"
    assert "written" not in third

    # The agent goes on from there. That does not make all of it the agent's.
    await _agent_saves(hass, hass_admin_user, {**first["config"], "alias": "Four"})
    fourth = await _open(client, _HALLWAY)
    assert fourth["written"] == {"by": "agent", "since": [third["revision"]]}
    assert second["revision"] not in fourth["written"]["since"]


async def test_a_save_of_vs_code(client: MockHAClientWebSocket) -> None:
    """Test another window hears that it was VS Code, not somewhere outside it."""
    opened = await _open(client, _HALLWAY)
    save = {
        **SAVE_AUTOMATION,
        "key": opened["key"],
        "revision": opened["revision"],
        "config": {**opened["config"], "alias": "Two"},
    }
    assert (await ask(client, save))["success"]
    saved = await _open(client, _HALLWAY)
    assert saved["written"] == {"by": "vscode", "since": [opened["revision"]]}
