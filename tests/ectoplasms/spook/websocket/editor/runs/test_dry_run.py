"""What a draft would do now, asked by the editor."""

from __future__ import annotations

import json
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final

import pytest

from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import async_mock_service

from tests.ectoplasms.spook.websocket.editor.requests import (
    CHECK,
    DRY_RUN,
    OPEN_AUTOMATION,
    ask,
)

if TYPE_CHECKING:
    from pytest_homeassistant.typing import (
        MockHAClientWebSocket,
        WebSocketGenerator,
    )

    from homeassistant.core import HomeAssistant, ServiceCall

SCRIPT: Final = {"type": "spook/editor/dry_run", "kind": "script"}
STEP: Final = {
    "action": "light.turn_on",
    "target": {"entity_id": "light.hall"},
    "data": {"brightness_pct": 100},
}
SAVED: Final = {
    "alias": "Hallway",
    "triggers": [{"trigger": "state", "entity_id": "light.hall"}],
    "actions": [STEP],
}


@pytest.fixture(name="calls")
async def fixture_calls(hass: HomeAssistant, editor_home: Any) -> list[ServiceCall]:
    """Give the home a light, and what turns it on."""
    _ = editor_home
    assert await async_setup_component(hass, "trace", {})
    hass.states.async_set("light.hall", "off", {"friendly_name": "Hall"})
    hass.states.async_set("switch.fan", "off")
    async_mock_service(hass, "switch", "turn_on")
    calls = async_mock_service(hass, "light", "turn_on")
    # The light is what starts the automation, so it ran already.
    await hass.async_block_till_done()
    calls.clear()
    return calls


@pytest.fixture(name="client")
async def fixture_client(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, calls: list[ServiceCall]
) -> MockHAClientWebSocket:
    """Return an editor that agreed on a protocol."""
    _ = calls
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    return client


async def test_the_saved_version(
    hass: HomeAssistant, client: MockHAClientWebSocket, calls: list[ServiceCall]
) -> None:
    """Walk what is saved, and say which revision that was."""
    opened = (await ask(client, OPEN_AUTOMATION))["result"]

    result = (await ask(client, DRY_RUN))["result"]
    await hass.async_block_till_done()

    (step,) = result["run"]["steps"]
    assert step["call"] == "light.turn_on"
    assert result["entity_id"] == "automation.hallway"
    assert result["name"] == "Hallway"
    assert result["entities"]["light.hall"]["name"] == "Hall"
    assert result["key"] == "hall"
    assert result["saved"] == {
        "revision": opened["revision"],
        "same": True,
        "loaded": True,
    }
    assert "compared" not in result
    # And nothing was called.
    assert not calls


async def test_a_draft_next_to_the_saved_version(
    client: MockHAClientWebSocket,
) -> None:
    """Walk the text as it is, and compare only when asked."""
    fan = {"action": "switch.turn_on", "target": {"entity_id": "switch.fan"}}
    draft = {**DRY_RUN, "config": {**SAVED, "actions": [fan, STEP]}}

    result = (await ask(client, draft))["result"]
    assert result["saved"]["same"] is False
    assert "compared" not in result

    result = (await ask(client, {**draft, "compare": True}))["result"]
    assert result["compared"]["differences"] == [
        {"what": "only", "in": "draft", "draft": "action/0"}
    ]
    assert len(result["saved_run"]["steps"]) == 1

    # The same text is the same version, however it was laid out.
    result = (await ask(client, {**DRY_RUN, "config": SAVED, "compare": True}))[
        "result"
    ]
    assert result["saved"]["same"] is True
    assert result["compared"]["identical"] is True


async def test_a_draft_that_was_never_saved(client: MockHAClientWebSocket) -> None:
    """Walk it without a saved version, and say there is none when asked."""
    draft = {**SCRIPT, "config": {"sequence": [STEP]}}

    result = (await ask(client, draft))["result"]
    assert result["run"]["end"] == {"how": "finished"}
    assert "saved" not in result

    result = (await ask(client, {**draft, "key": "gone", "compare": True}))["result"]
    assert result["saved"]["problem"]["code"] == "not_saved"
    assert result["compared"]["problem"]["code"] == "not_saved"
    assert "run" in result

    result = (await ask(client, {**SCRIPT, "key": "gone"}))["result"]
    assert result["problem"]["code"] == "not_saved"
    # The extension reads no answer without these.
    assert {"asked_at", "time_zone", "entities"} <= set(result)


async def test_one_written_by_hand(client: MockHAClientWebSocket) -> None:
    """Walk the text of a script in another file, as the script it is."""
    result = (
        await ask(
            client,
            {**SCRIPT, "key": "handmade", "config": {"sequence": [STEP]}},
        )
    )["result"]

    assert result["entity_id"] == "script.handmade"
    assert result["saved"]["problem"]["code"] == "not_managed"
    assert "run" in result


async def test_what_is_saved_is_not_what_is_loaded(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Say so when the file changed and nobody reloaded it."""
    file = Path(hass.config.path("automations.yaml"))

    def _change() -> None:
        text = file.read_text(encoding="utf-8")
        file.write_text(text.replace("100", "40"), encoding="utf-8")

    await hass.async_add_executor_job(_change)

    result = (await ask(client, DRY_RUN))["result"]

    assert result["run"]["steps"][0]["data"]["value"] == {"brightness_pct": 40}
    assert result["saved"]["loaded"] is False


async def test_a_blueprint_that_changed_is_not_what_is_loaded(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Fill in the blueprint as it is now, and hold it against what runs."""
    blueprint = Path(hass.config.path("blueprints/automation/spook/light.yaml"))
    text = (
        "blueprint:\n  name: Light\n  domain: automation\n"
        "  input:\n    light:\n"
        "triggers:\n  - trigger: state\n    entity_id: switch.fan\n"
        "actions:\n  - action: light.turn_on\n    target:\n"
        "      entity_id: !input light\n"
    )

    def _write(said: str) -> None:
        blueprint.parent.mkdir(parents=True, exist_ok=True)
        blueprint.write_text(said, encoding="utf-8")

    await hass.async_add_executor_job(_write, text)
    created = (
        await ask(
            client,
            {
                "type": "spook/editor/create_automation",
                "config": {
                    "alias": "Made",
                    "use_blueprint": {
                        "path": "spook/light.yaml",
                        "input": {"light": "light.hall"},
                    },
                },
            },
        )
    )["result"]
    question = {**DRY_RUN, "key": created["key"]}

    result = (await ask(client, question))["result"]
    assert result["blueprint"] == "spook/light.yaml"
    assert result["saved"]["loaded"] is True

    # Home Assistant keeps a blueprint it read, until somebody reloads.
    await hass.async_add_executor_job(_write, text.replace("turn_on", "toggle"))
    await hass.data["blueprint"]["automation"].async_reset_cache()
    result = (await ask(client, question))["result"]
    assert result["saved"]["loaded"] is False


async def test_everything_it_can_be_asked_with(client: MockHAClientWebSocket) -> None:
    """Take a trigger, variables, values and a time, and use each of them."""
    result = (
        await ask(
            client,
            {
                **DRY_RUN,
                "config": {
                    **SAVED,
                    "conditions": [
                        {"condition": "time", "after": "22:00", "before": "23:59"}
                    ],
                    "actions": [
                        {"variables": {"x": "{{ trigger.to_state.state }} {{ y }}"}},
                        {
                            "condition": "state",
                            "entity_id": "switch.fan",
                            "state": "on",
                        },
                    ],
                },
                "trigger": {"index": 0, "data": {"to_state": "blue"}},
                "variables": {"y": "boo"},
                "assume": {"switch.fan": "on"},
                "at": "2026-07-01T23:00:00",
                "check_devices": ["hue"],
            },
        )
    )["result"]

    assert result["run"]["steps"][0]["variables"]["value"]["x"] == "blue boo"
    assert result["run"]["end"] == {"how": "finished"}
    assert result["at"].startswith("2026-07-01T23:00:00")

    result = (
        await ask(
            client,
            {
                **DRY_RUN,
                "config": {
                    **SAVED,
                    "conditions": [
                        {
                            "condition": "state",
                            "entity_id": "light.hall",
                            "state": "on",
                        }
                    ],
                },
                "skip_conditions": True,
            },
        )
    )["result"]
    assert result["run"]["conditions"] == {"skipped": True}


@pytest.mark.parametrize(
    "wrong",
    [
        {"kind": "scene"},
        {"key": ""},
        {"trigger": {"index": -1}},
        {"trigger": 0},
        {"at": "tonight"},
        {"assume": {f"light.x{number}": "on" for number in range(201)}},
        {"compare": "yes"},
        {"check_devices": True},
        {"run": True},
    ],
)
async def test_what_it_does_not_take(
    client: MockHAClientWebSocket, wrong: dict[str, Any]
) -> None:
    """Refuse anything else before it looks at the home."""
    answer = await ask(client, {**DRY_RUN, **wrong})

    assert answer["error"]["code"] == "invalid_format"


async def test_an_empty_draft_is_not_the_saved_version(
    client: MockHAClientWebSocket,
) -> None:
    """Say what is wrong with it, rather than walk something else."""
    result = (await ask(client, {**DRY_RUN, "config": {}}))["result"]

    assert result["problem"]["code"] == "invalid"
    assert "run" not in result


async def test_nothing_is_written_down(
    client: MockHAClientWebSocket, caplog: pytest.LogCaptureFixture
) -> None:
    """Keep what a home and a draft say out of the log and the traces."""
    caplog.clear()

    await ask(
        client,
        {
            **DRY_RUN,
            "config": {
                **SAVED,
                "actions": [
                    {"variables": {"x": "{{ 'hunter2' }} {{ nobody.said }}"}},
                    {"action": "light.hunter2"},
                ],
            },
        },
    )
    await ask(client, {**DRY_RUN, "config": {"alias": "hunter2"}})

    assert "hunter2" not in caplog.text


@pytest.mark.parametrize(
    "step",
    [
        {"action": "script.handmade"},
        {"action": "script.turn_on", "target": {"entity_id": "script.handmade"}},
    ],
)
async def test_a_secret_of_a_script_written_by_hand_stays_home(
    hass: HomeAssistant, client: MockHAClientWebSocket, step: dict[str, Any]
) -> None:
    """Do not walk into a script that can have a secret filled in."""

    def _write() -> None:
        home = Path(hass.config.config_dir)
        (home / "secrets.yaml").write_text("pin: hunter2\n", encoding="utf-8")
        configuration = home / "configuration.yaml"
        text = configuration.read_text(encoding="utf-8")
        by_hand = "\n      - stop: !secret pin\n"
        configuration.write_text(text.replace(" []\n", by_hand), encoding="utf-8")

    await hass.async_add_executor_job(_write)
    await hass.services.async_call("script", "reload", blocking=True)
    loaded = hass.data["entity_components"]["script"].get_entity("script.handmade")
    assert loaded.raw_config["sequence"] == [{"stop": "hunter2"}]

    result = (await ask(client, {**SCRIPT, "config": {"sequence": [step]}}))["result"]

    assert "hunter2" not in json.dumps(result)
    (called,) = result["run"]["steps"][0]["runs"]
    assert called["end"]["why"]["code"] == "script_not_opened"
    assert result["run"]["may_reach"][0]["any"] is True


async def test_a_script_the_editor_can_open(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Walk into one that is saved, for as long as that is what runs."""
    question = {**SCRIPT, "key": "caller"}

    run = (await ask(client, question))["result"]["run"]

    assert run["end"] == {"how": "finished"}
    assert run["steps"][1]["path"] == "sequence/0/script.hall/sequence/0"
    assert run["steps"][1]["data"]["value"] == {"brightness_pct": 100}

    file = Path(hass.config.path("scripts.yaml"))
    text = await hass.async_add_executor_job(file.read_text, "utf-8")
    await hass.async_add_executor_job(file.write_text, text.replace("100", "40"))
    run = (await ask(client, question))["result"]["run"]
    assert run["end"]["why"]["code"] == "script_not_opened"
