"""Exercise a hallway edit against Home Assistant's running automation engine."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import async_mock_service

from tests.ectoplasms.spook.websocket.editor.requests import (
    CHECK,
    OPEN_AUTOMATION,
    SAVE_AUTOMATION,
    ask,
)

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant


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
