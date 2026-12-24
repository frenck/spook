"""Asking about, and running, what is written by hand in a YAML file."""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final

import pytest

from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import async_mock_service

from tests.ectoplasms.spook.websocket.editor.requests import (
    CHECK,
    DRY_RUN,
    RUN_NOW,
    ask,
)

if TYPE_CHECKING:
    from pytest_homeassistant.typing import (
        MockHAClientWebSocket,
        WebSocketGenerator,
    )

    from homeassistant.core import HomeAssistant, ServiceCall

# Nothing of these may come out. Each is in another place of the YAML.
SECRETS: Final = {
    "message": "hunter2 message",
    "event": "hunter2_event",
    "stop": "hunter2 stop",
    "variable": "hunter2 variable",
    "template": "{{ 'hunter2 template' | int }}",
    "condition": "{{ states('sensor.hunter2_condition') == 'hunter2' }}",
    "entity": "light.hunter2_entity",
    "default": "hunter2 default",
    "description": "hunter2 description",
    "wait": "{{ is_state('light.hall', 'hunter2 wait') }}",
    "trigger": "hunter2_trigger",
    "item": "hunter2 item",
    "until": "{{ repeat.index == 2 or 'hunter2 until' == repeat.item }}",
    "field": "hunter2 field",
    "script_stop": "hunter2 stop of a script",
    "script_error": "{{ 'hunter2 error of a script' | int }}",
}
PACKAGE: Final = """
automation:
  - id: packaged
    alias: Packaged
    description: !secret description
    triggers:
      - trigger: event
        event_type: !secret trigger
    conditions: !secret condition
    actions:
      - variables:
          code: !secret variable
      - action: lock.unlock
        target:
          entity_id: lock.front
        data:
          code: !secret variable
      - action: light.turn_on
        target:
          entity_id:
            - light.hall
            - !secret entity
      - action: notify.phone
        data:
          message: !secret message
          title: "{{ code }}"
      - action: notify.phone
        continue_on_error: true
        data:
          message: !secret template
      - event: !secret event
        event_data:
          code: !secret variable
      - wait_template: !secret wait
        timeout: 1
      - stop: !secret stop
  - id: plain
    alias: Plain
    triggers: []
    actions:
      - action: light.turn_on
        target:
          entity_id: light.hall
  - id: around
    alias: Around
    triggers: []
    actions:
      - repeat:
          for_each:
            - !secret item
            - !secret variable
          sequence:
            - action: script.inside
              data:
                field: !secret field
                item: "{{ repeat.item }}"
              response_variable: answer
            - delay: 60
      - repeat:
          until: !secret until
          sequence:
            - action: notify.phone
              data:
                message: "{{ answer.who }}"
      - action: script.turn_on
        target:
          entity_id:
            - script.inside
            - script.fails
        data:
          variables:
            field: !secret field
      - action: script.inside
        data: !secret template
  - alias: No ID
    triggers: []
    actions: []
  - id: made
    alias: Made
    use_blueprint:
      path: spook/light.yaml
      input:
        light: light.hall
        text: !secret message
  - id: broken
    alias: Broken
    triggers:
      - trigger: event
        event_type: never
    actions:
      - action: light.turn_on
        hunter2_option: !secret message
script:
  inside:
    variables:
      who: "{{ field }}"
      who_answers:
        who: "{{ field }}"
    sequence:
      - action: lock.unlock
        target:
          entity_id: lock.front
        data:
          code: "{{ who }}"
      - stop: !secret script_stop
        response_variable: who_answers
  fails:
    sequence:
      - variables:
          number: !secret script_error
  packaged:
    alias: Packaged script
    sequence: !include steps.yaml
  needs:
    fields:
      who:
        name: Who to tell
        required: true
        default: !secret default
        selector:
          select:
            options:
              - !secret default
    sequence:
      - action: notify.phone
        data:
          message: "{{ who }}"
"""
STEPS: Final = """
- action: light.turn_on
  target:
    entity_id: light.hall
"""
BLUEPRINT: Final = """
blueprint:
  name: Light
  domain: automation
  input:
    light:
    text:
triggers:
  - trigger: event
    event_type: never
actions:
  - action: light.turn_on
    target:
      entity_id: !input light
  - action: notify.phone
    data:
      message: !input text
"""

LOADED: Final = {
    **DRY_RUN,
    "loaded": True,
    "trigger": {"by_hand": True},
    "skip_conditions": True,
}


@pytest.fixture
def hass_config_dir(tmp_path: Path) -> str:
    """Provide a home where everything is written by hand."""
    blueprint = tmp_path / "blueprints/automation/spook/light.yaml"
    blueprint.parent.mkdir(parents=True)
    blueprint.write_text(BLUEPRINT)
    (tmp_path / "packages").mkdir()
    (tmp_path / "packages/hall.yaml").write_text(PACKAGE)
    (tmp_path / "packages/steps.yaml").write_text(STEPS)
    (tmp_path / "configuration.yaml").write_text(
        "homeassistant:\n  packages:\n    hall: !include packages/hall.yaml\n"
    )
    (tmp_path / "secrets.yaml").write_text(
        "".join(f"{name}: {json.dumps(said)}\n" for name, said in SECRETS.items())
    )
    return str(tmp_path)


@pytest.fixture(name="client")
async def fixture_client(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    calls: dict[str, list[ServiceCall]],
    editor_home: Any,
) -> MockHAClientWebSocket:
    """Return an editor that agreed on a protocol, with a home to ask about."""
    _ = calls, editor_home
    assert await async_setup_component(hass, "trace", {})
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    return client


@pytest.fixture(name="calls")
def fixture_calls(hass: HomeAssistant) -> dict[str, list[ServiceCall]]:
    """Give the home a light, a lock and a phone."""
    hass.states.async_set("light.hall", "off", {"friendly_name": "Hall"})
    hass.states.async_set("lock.front", "locked", {"friendly_name": "Front door"})
    return {
        action: async_mock_service(hass, *action.split("."))
        for action in ("light.turn_on", "lock.unlock", "notify.phone")
    }


async def _asked(
    client: MockHAClientWebSocket, key: str, kind: str = "automation", **more: Any
) -> dict[str, Any]:
    """Return what the loaded one would do."""
    return (await ask(client, {**LOADED, "kind": kind, "key": key, **more}))["result"]


def _to_run(answer: dict[str, Any]) -> dict[str, Any]:
    """Return the request to run what an answer was about."""
    return {
        **RUN_NOW,
        "kind": answer["kind"],
        "key": answer["key"],
        "revision": answer["loaded"]["revision"],
        "loaded": True,
    }


async def _change(hass: HomeAssistant, before: str, after: str) -> None:
    """Change the package, and leave what is loaded as it is."""
    file = Path(hass.config.path("packages/hall.yaml"))

    def _write() -> None:
        text = file.read_text(encoding="utf-8")
        assert before in text
        file.write_text(text.replace(before, after), encoding="utf-8")

    await hass.async_add_executor_job(_write)


async def test_it_walks_what_is_loaded(
    client: MockHAClientWebSocket, calls: dict[str, list[ServiceCall]]
) -> None:
    """Tell what one in a package does, the lock by its name."""
    answer = await _asked(client, "packaged")

    assert answer["entity_id"] == "automation.packaged"
    assert [(door["entity_id"], door["action"]) for door in answer["run"]["doors"]] == [
        ("lock.front", "lock.unlock")
    ]
    assert answer["entities"]["lock.front"]["name"] == "Front door"
    called = [step["call"] for step in answer["run"]["steps"] if "call" in step]
    assert called == ["lock.unlock", "light.turn_on", "notify.phone"]
    assert answer["loaded"]["same"] is False
    assert "saved" not in answer
    assert not any(calls.values())


@pytest.mark.parametrize("skip_conditions", [True, False])
@pytest.mark.parametrize(
    ("kind", "key"),
    [
        ("automation", "packaged"),
        ("automation", "around"),
        ("automation", "made"),
        ("automation", "broken"),
        ("script", "packaged"),
        ("script", "needs"),
    ],
)
async def test_no_secret_comes_out(  # noqa: PLR0913  # pylint: disable=too-many-arguments
    client: MockHAClientWebSocket,
    calls: dict[str, list[ServiceCall]],
    caplog: pytest.LogCaptureFixture,
    *,
    kind: str,
    key: str,
    skip_conditions: bool,
) -> None:
    """Keep every text of the configuration out of the answer and the log."""
    _ = calls
    caplog.clear()
    caplog.set_level(logging.DEBUG)

    answer = await ask(
        client,
        {**LOADED, "kind": kind, "key": key, "skip_conditions": skip_conditions},
    )

    assert answer["success"]
    assert "hunter2" not in json.dumps(answer)
    assert "hunter2" not in caplog.text


async def test_no_secret_comes_out_of_what_is_not_valid_any_more(
    client: MockHAClientWebSocket,
    calls: dict[str, list[ServiceCall]],
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Keep what Home Assistant quotes in an error out of it too."""
    _ = calls
    config = {"triggers": [], "actions": [{"hunter2": "hunter2"}]}
    monkeypatch.setattr(
        "custom_components.spook.ectoplasms.spook.websocket.editor.runs.dry_run"
        ".loaded_config",
        lambda *_: config,
    )
    caplog.clear()

    answer = await _asked(client, "packaged")

    assert answer["problem"] == {"code": "invalid_no_reason", "facts": {}}
    assert "hunter2" not in json.dumps(answer)
    assert "hunter2" not in caplog.text


async def test_a_loop_and_the_scripts_it_calls(
    client: MockHAClientWebSocket, calls: dict[str, list[ServiceCall]]
) -> None:
    """Tell in which round a lock opens, and in which script."""
    _ = calls
    run = (await _asked(client, "around"))["run"]

    inside = "action/0/repeat/sequence/0/script.inside/sequence/0"
    unlocks = [step for step in run["steps"] if step.get("call") == "lock.unlock"]
    assert [
        (step["path"], step.get("rounds"), step.get("background")) for step in unlocks
    ] == [
        (inside, [1], None),
        (inside, [2], None),
        ("action/2/script.inside/sequence/0", None, True),
    ]
    assert [door.get("rounds") for door in run["doors"]] == [[1], None]

    (starts,) = [step for step in run["steps"] if step["path"] == "action/2"]
    assert starts["runs"] == [
        {
            "entity_id": "script.fails",
            "end": {"how": "error", "at": "action/2/script.fails/sequence/0"},
        },
        {
            "entity_id": "script.inside",
            "end": {"how": "stopped", "at": "action/2/script.inside/sequence/1"},
        },
    ]


async def test_the_strange_entity_is_still_counted(
    client: MockHAClientWebSocket, calls: dict[str, list[ServiceCall]]
) -> None:
    """Say that an entity is missing, with another name in its place."""
    _ = calls
    steps = (await _asked(client, "packaged"))["run"]["steps"]
    (light,) = [step for step in steps if step.get("call") == "light.turn_on"]

    assert light["entities"] == [
        {"entity_id": "light.hall", "is": light["entities"][0]["is"]},
        {"entity_id": "missing.entity_1", "is": "missing"},
    ]


async def test_it_runs_what_was_asked_about(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    calls: dict[str, list[ServiceCall]],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Run the loaded one once, whatever the file says by now, and find its run."""
    request = _to_run(await _asked(client, "packaged", "script"))
    await _change(hass, "Packaged script", "Another name")
    caplog.clear()

    result = (await ask(client, request))["result"]

    assert result["started"] is True
    assert result["entity_id"] == "script.packaged"
    assert result["run_id"]
    assert len(calls["light.turn_on"]) == 1
    assert "hunter2" not in json.dumps(result)
    assert "hunter2" not in caplog.text


async def test_an_automation_in_a_package_runs(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    calls: dict[str, list[ServiceCall]],
) -> None:
    """Run it with its secrets, which only the actions get."""
    result = (await ask(client, _to_run(await _asked(client, "packaged"))))["result"]
    await hass.async_block_till_done(wait_background_tasks=True)

    assert result["started"] is True
    assert calls["lock.unlock"][0].data["code"] == SECRETS["variable"]
    assert "hunter2" not in json.dumps(result)


async def test_something_else_is_loaded_by_now(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    calls: dict[str, list[ServiceCall]],
) -> None:
    """Run nothing else than what somebody was asked about."""
    asked = await _asked(client, "packaged")
    await _change(hass, "lock.front\n", "lock.back\n")
    # Changed is not loaded. Nothing reloads it from here.
    assert (await _asked(client, "packaged"))["loaded"] == asked["loaded"]

    await hass.services.async_call("automation", "reload", blocking=True)
    result = (await ask(client, _to_run(asked)))["result"]

    assert result == {"started": False, "because": "changed"}
    assert not any(calls.values())
    assert (await _asked(client, "packaged"))["loaded"] != asked["loaded"]


async def test_another_secret_is_another_version(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    calls: dict[str, list[ServiceCall]],
) -> None:
    """Tell versions apart also where the answer cannot show the difference."""
    asked = await _asked(client, "packaged")
    file = Path(hass.config.path("secrets.yaml"))
    text = await hass.async_add_executor_job(file.read_text)
    changed = text.replace("hunter2 message", "hunter3")
    await hass.async_add_executor_job(file.write_text, changed)
    await hass.services.async_call("automation", "reload", blocking=True)

    result = (await ask(client, _to_run(asked)))["result"]
    assert result == {"started": False, "because": "changed"}
    assert not any(calls.values())


async def test_a_blueprint(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    calls: dict[str, list[ServiceCall]],
) -> None:
    """Walk and run a blueprint as it was loaded, not as its file is now."""
    file = Path(hass.config.path("blueprints/automation/spook/light.yaml"))
    await hass.async_add_executor_job(
        file.write_text, BLUEPRINT.replace("light.turn_on", "light.toggle")
    )
    await hass.data["blueprint"]["automation"].async_reset_cache()

    answer = await _asked(client, "made")
    called = [step["call"] for step in answer["run"]["steps"]]
    assert called == ["light.turn_on", "notify.phone"]

    assert (await ask(client, _to_run(answer)))["result"]["started"] is True
    await hass.async_block_till_done(wait_background_tasks=True)
    assert len(calls["light.turn_on"]) == 1


@pytest.mark.parametrize(
    ("key", "code"), [("broken", "invalid_no_reason"), ("gone", "not_saved")]
)
async def test_one_that_is_not_loaded(
    client: MockHAClientWebSocket,
    calls: dict[str, list[ServiceCall]],
    key: str,
    code: str,
) -> None:
    """Say why there is nothing to run, in both answers."""
    answer = await _asked(client, key)
    assert answer["problem"]["code"] == code
    assert "loaded" not in answer
    assert {"asked_at", "time_zone", "entities"} <= set(answer)

    request = {**RUN_NOW, "key": key, "revision": "any", "loaded": True}
    result = (await ask(client, request))["result"]
    assert result == {"started": False, "because": code}
    assert not any(calls.values())


async def test_a_script_that_needs_fields(
    client: MockHAClientWebSocket, calls: dict[str, list[ServiceCall]]
) -> None:
    """Say which fields, and do not run it without them."""
    answer = await _asked(client, "needs", "script")
    assert answer["fields"] == [
        {"field": "who", "name": "Who to tell", "required": True, "given": False}
    ]

    result = (await ask(client, _to_run(answer)))["result"]
    assert result == {"started": False, "because": "needs_fields"}
    assert not any(calls.values())

    given = {"variables": {"who": "Everyone"}}
    result = (await ask(client, {**_to_run(answer), **given}))["result"]
    assert result["started"] is True
    assert calls["notify.phone"][0].data["message"] == "Everyone"


async def test_the_text_that_is_loaded(
    client: MockHAClientWebSocket, calls: dict[str, list[ServiceCall]]
) -> None:
    """Say that a text is the loaded one only when it is that to the letter."""
    _ = calls
    light = {"action": "light.turn_on", "target": {"entity_id": "light.hall"}}
    text = {"alias": "Packaged script", "sequence": [light]}

    for config, same in (
        (text, True),
        ({**text, "alias": "Another name"}, False),
        ({**text, "sequence": [light, light]}, False),
    ):
        answer = await _asked(client, "packaged", "script", config=config)
        assert answer["loaded"]["same"] is same
        # The text is only held next to it.
        assert len(answer["run"]["steps"]) == 1

    written = {"id": "plain", "alias": "Plain", "triggers": [], "actions": [light]}
    assert (await _asked(client, "plain", config=written))["loaded"]["same"] is True
