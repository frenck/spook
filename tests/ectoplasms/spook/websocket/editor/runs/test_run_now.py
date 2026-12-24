"""Running the saved version for real, asked by the editor."""

from __future__ import annotations

import asyncio
from datetime import timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final

import pytest

from homeassistant.const import EVENT_CALL_SERVICE
from homeassistant.core import Event, callback
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
from pytest_homeassistant.common import async_fire_time_changed, async_mock_service

from custom_components.spook.ectoplasms.spook.websocket.editor.runs import run_now
from custom_components.spook.writing import config_writing
from custom_components.spook.writing.managed_editor import AUTOMATIONS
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

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant, ServiceCall

HALL: Final = {
    "action": "light.turn_on",
    "target": {"entity_id": "light.hall"},
}
NEVER: Final = [{"trigger": "event", "event_type": "never"}]


@pytest.fixture(name="calls")
async def fixture_calls(hass: HomeAssistant, editor_home: Any) -> list[ServiceCall]:
    """Give the home a light, and what turns it on."""
    _ = editor_home
    assert await async_setup_component(hass, "trace", {})
    hass.states.async_set("light.hall", "off")
    calls = async_mock_service(hass, "light", "turn_on")
    # The light is what starts the automation, so it ran already.
    await hass.async_block_till_done(wait_background_tasks=True)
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


@pytest.fixture(name="quick")
def fixture_quick(monkeypatch: pytest.MonkeyPatch) -> None:
    """Answer about a run that is not over without waiting for it."""
    monkeypatch.setattr(run_now, "_OVER_WITHIN", 0.05)


async def _saved(
    client: MockHAClientWebSocket, kind: str = "automation", key: str = "hall"
) -> dict[str, Any]:
    """Return the request to run what is saved now."""
    question = {**DRY_RUN, "kind": kind, "key": key}
    revision = (await ask(client, question))["result"]["saved"]["revision"]
    return {**RUN_NOW, "kind": kind, "key": key, "revision": revision}


async def _made(
    client: MockHAClientWebSocket, kind: str, config: dict[str, Any]
) -> dict[str, Any]:
    """Save a new one, and return the request to run it."""
    created = await ask(
        client, {"type": f"spook/editor/create_{kind}", "config": config}
    )
    return await _saved(client, kind, created["result"]["key"])


async def test_it_runs_once_for_who_asked(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    calls: list[ServiceCall],
    hass_admin_user: User,
) -> None:
    """Run the actions, under the name of who asked, and say which run it is."""
    started: list[Event] = []

    @callback
    def _called(event: Event) -> None:
        if event.data["domain"] == "automation":
            started.append(event)

    hass.bus.async_listen(EVENT_CALL_SERVICE, _called)

    result = (await ask(client, await _saved(client)))["result"]
    await hass.async_block_till_done(wait_background_tasks=True)

    assert len(calls) == 1
    assert len(started) == 1
    call = started[0]
    assert call.data["service"] == "trigger"
    assert call.context.user_id == hass_admin_user.id
    assert calls[0].context.parent_id == call.context.id

    assert result["started"] is True
    assert result["running"] is False
    assert result["entity_id"] == "automation.hallway"
    run = await ask(
        client,
        {
            "type": "trace/get",
            "domain": "automation",
            "item_id": "hall",
            "run_id": result["run_id"],
        },
    )
    assert run["result"]["context"]["id"] == calls[0].context.id
    assert run["result"]["timestamp"]["start"] == result["start"]


async def test_the_conditions_at_the_top_are_passed_by(
    client: MockHAClientWebSocket, calls: list[ServiceCall]
) -> None:
    """Do what Run in Home Assistant does: the actions, whatever the conditions say."""
    no = {"condition": "state", "entity_id": "light.hall", "state": "on"}
    request = await _made(
        client,
        "automation",
        {"alias": "No", "triggers": NEVER, "conditions": [no], "actions": [HALL]},
    )

    assert (await ask(client, request))["result"]["started"] is True
    assert len(calls) == 1


async def test_one_that_is_off_runs(
    hass: HomeAssistant, client: MockHAClientWebSocket, calls: list[ServiceCall]
) -> None:
    """Off is only about its triggers."""
    await hass.services.async_call(
        "automation", "turn_off", {"entity_id": "automation.hallway"}, blocking=True
    )

    assert (await ask(client, await _saved(client)))["result"]["started"] is True
    assert len(calls) == 1


async def test_a_script(
    client: MockHAClientWebSocket, calls: list[ServiceCall], hass_admin_user: User
) -> None:
    """Run a script in the context of who asked, and find its run."""
    result = (await ask(client, await _saved(client, "script")))["result"]

    (call,) = calls
    assert call.context.user_id == hass_admin_user.id
    assert result["entity_id"] == "script.hall"
    assert result["run_id"]


async def test_another_version_is_saved_by_now(
    client: MockHAClientWebSocket, calls: list[ServiceCall]
) -> None:
    """Run only what somebody was asked about."""
    request = await _saved(client)
    saved = await ask(
        client,
        {
            "type": "spook/editor/save_automation",
            "key": "hall",
            "revision": request["revision"],
            "config": {"alias": "Hallway", "triggers": NEVER, "actions": [HALL, HALL]},
        },
    )
    assert saved["success"]

    result = (await ask(client, request))["result"]
    assert result == {"started": False, "because": "changed"}
    assert not calls


async def test_what_is_saved_is_not_what_is_loaded(
    hass: HomeAssistant, client: MockHAClientWebSocket, calls: list[ServiceCall]
) -> None:
    """Do not run the one that is loaded in the place of the one that is saved."""
    file = Path(hass.config.path("automations.yaml"))

    def _change() -> None:
        text = file.read_text(encoding="utf-8")
        file.write_text(text.replace("100", "40"), encoding="utf-8")

    await hass.async_add_executor_job(_change)

    result = (await ask(client, await _saved(client)))["result"]
    assert result == {"started": False, "because": "not_loaded"}
    assert not calls


async def test_it_is_loaded_again_while_that_is_checked(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    calls: list[ServiceCall],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Look once more after the last wait: a reload takes no lock."""
    is_loaded = run_now.async_is_loaded

    async def _and_reload(*args: Any) -> bool:
        loaded = await is_loaded(*args)
        file = Path(hass.config.path("automations.yaml"))
        text = await hass.async_add_executor_job(file.read_text)
        await hass.async_add_executor_job(file.write_text, text.replace("100", "40"))
        await hass.services.async_call("automation", "reload", blocking=True)
        return loaded

    request = await _saved(client)
    monkeypatch.setattr(run_now, "async_is_loaded", _and_reload)

    result = (await ask(client, request))["result"]
    assert result == {"started": False, "because": "not_loaded"}
    assert not calls


async def test_one_that_was_deleted(
    client: MockHAClientWebSocket, calls: list[ServiceCall]
) -> None:
    """Say that it is gone."""
    request = await _saved(client)
    deleting = {
        "type": "spook/editor/delete_automation",
        "key": "hall",
        "revision": request["revision"],
    }
    assert (await ask(client, deleting))["success"]

    result = (await ask(client, request))["result"]
    assert result == {"started": False, "because": "not_saved"}
    assert not calls


async def test_one_written_by_hand(client: MockHAClientWebSocket) -> None:
    """Leave one in another file alone: there is no saved version to hold it to."""
    result = (await ask(client, {**RUN_NOW, "kind": "script", "key": "handmade"}))[
        "result"
    ]

    assert result == {"started": False, "because": "not_managed"}


async def test_a_blueprint(
    hass: HomeAssistant, client: MockHAClientWebSocket, calls: list[ServiceCall]
) -> None:
    """Run one made from a blueprint, until the blueprint is another one."""
    blueprint = Path(hass.config.path("blueprints/automation/spook/light.yaml"))
    text = (
        "blueprint:\n  name: Light\n  domain: automation\n"
        "  input:\n    light:\n"
        "triggers:\n  - trigger: event\n    event_type: never\n"
        "actions:\n  - action: light.turn_on\n    target:\n"
        "      entity_id: !input light\n"
    )

    def _write(said: str) -> None:
        blueprint.parent.mkdir(parents=True, exist_ok=True)
        blueprint.write_text(said, encoding="utf-8")

    await hass.async_add_executor_job(_write, text)
    path = {"path": "spook/light.yaml", "input": {"light": "light.hall"}}
    request = await _made(
        client, "automation", {"alias": "Made", "use_blueprint": path}
    )

    assert (await ask(client, request))["result"]["started"] is True
    assert len(calls) == 1

    # Nothing of the automation itself changes when its blueprint does.
    await hass.async_add_executor_job(_write, text.replace("turn_on", "toggle"))
    await hass.data["blueprint"]["automation"].async_reset_cache()
    result = (await ask(client, request))["result"]
    assert result == {"started": False, "because": "not_loaded"}
    assert len(calls) == 1


async def test_a_script_that_needs_fields(
    client: MockHAClientWebSocket, calls: list[ServiceCall]
) -> None:
    """Do not run a script without what it cannot do without."""
    fields = {"level": {"required": True}, "room": {}}
    request = await _made(
        client, "script", {"alias": "Asks", "fields": fields, "sequence": [HALL]}
    )

    for given in ({}, {"variables": {"room": "Hall"}}):
        result = (await ask(client, {**request, **given}))["result"]
        assert result == {"started": False, "because": "needs_fields"}
    assert not calls


async def test_a_script_gets_what_was_filled_in(
    client: MockHAClientWebSocket, calls: list[ServiceCall]
) -> None:
    """Run a script with these values, and with no other ones."""
    fields = {
        "level": {"required": True},
        "null": {},
        "room": {"default": "Attic"},
    }
    data = {"brightness": "{{ level }}", "flash": "{{ room is defined }}"}
    request = await _made(
        client,
        "script",
        {
            "alias": "Asks",
            "fields": fields,
            "sequence": [{**HALL, "data": data}],
        },
    )

    # A template in a value is a text. Home Assistant does not work it out.
    for level in (40, "{{ 1 + 1 }}"):
        given = {"level": level, "null": "yes"}
        result = (await ask(client, {**request, "variables": given}))["result"]
        assert result["started"] is True
        assert calls.pop().data == {
            "entity_id": ["light.hall"],
            "brightness": level,
            "flash": False,
        }


async def test_an_automation_takes_no_values(
    client: MockHAClientWebSocket, calls: list[ServiceCall]
) -> None:
    """Leave alone what an automation is started with."""
    request = await _saved(client)

    given = {"variables": {"entity_id": "automation.other"}}
    result = (await ask(client, {**request, **given}))["result"]
    assert result["started"] is True
    assert result["entity_id"] == "automation.hallway"
    assert len(calls) == 1


async def test_no_runs_are_kept(
    client: MockHAClientWebSocket, calls: list[ServiceCall]
) -> None:
    """Say that it ran, and that there is no run to go to."""
    request = await _made(
        client,
        "automation",
        {
            "alias": "Forgets",
            "triggers": NEVER,
            "actions": [HALL],
            "trace": {"stored_traces": 0},
        },
    )

    result = (await ask(client, request))["result"]
    assert result["started"] is True
    assert result["run_id"] is None
    assert result["keeps_runs"] is False
    assert len(calls) == 1


@pytest.mark.usefixtures("quick")
@pytest.mark.parametrize(
    ("kind", "steps"), [("automation", "actions"), ("script", "sequence")]
)
async def test_one_that_is_still_going(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    calls: list[ServiceCall],
    kind: str,
    steps: str,
) -> None:
    """Answer in time with its run, and leave it to go on."""
    config: dict[str, Any] = {"alias": "Slow", steps: [{"delay": 60}, HALL]}
    if kind == "automation":
        config["triggers"] = NEVER
    request = await _made(client, kind, config)

    first = (await ask(client, request))["result"]
    assert first["started"] is True
    assert first["running"] is True
    assert first["run_id"]
    assert not calls

    # In single mode, a second one is dropped. That is a run of its own.
    second = (await ask(client, request))["result"]
    assert second["started"] is True
    assert second["running"] is False
    assert second["run_id"] not in {None, first["run_id"]}

    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=61))
    await hass.async_block_till_done(wait_background_tasks=True)
    assert len(calls) == 1


async def test_one_that_goes_wrong(
    client: MockHAClientWebSocket, calls: list[ServiceCall]
) -> None:
    """Answer with its run: that is where it says what went wrong."""
    wrong = {"action": "light.turn_on", "data": {"brightness": "{{ 1 / 0 }}"}}
    request = await _made(client, "script", {"alias": "Wrong", "sequence": [wrong]})

    result = (await ask(client, request))["result"]
    assert result["started"] is True
    assert result["run_id"]
    assert not calls


async def test_it_does_not_start_long_after(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    calls: list[ServiceCall],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Give up while something else is being saved, and never start after that."""
    monkeypatch.setattr(run_now, "_STARTS_WITHIN", 0.05)
    request = await _saved(client)

    async with config_writing.mutation_lock(hass, AUTOMATIONS.kind):
        result = (await ask(client, request))["result"]
    await hass.async_block_till_done(wait_background_tasks=True)

    assert result == {"started": False, "because": "too_slow"}
    assert not calls


async def test_the_connection_is_gone_before_it_starts(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    calls: list[ServiceCall],
) -> None:
    """Start nothing for somebody who is not there any more."""
    request = await _saved(client)

    async with config_writing.mutation_lock(hass, AUTOMATIONS.kind):
        await client.send_json_auto_id(request)
        await asyncio.sleep(0.05)
        await client.close()
    await asyncio.sleep(0.05)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert not calls


async def test_the_connection_is_gone_right_after_it_starts(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    calls: list[ServiceCall],
) -> None:
    """Let a run that started go on, and run it no second time."""
    request = await _made(
        client,
        "automation",
        {"alias": "Slow", "triggers": NEVER, "actions": [{"delay": 60}, HALL]},
    )

    await client.send_json_auto_id(request)
    await asyncio.sleep(0.1)
    await client.close()
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=61))
    await hass.async_block_till_done(wait_background_tasks=True)

    assert len(calls) == 1


@pytest.mark.parametrize(
    "wrong", [{"kind": "scene"}, {"key": ""}, {"revision": ""}, {"variables": []}]
)
async def test_what_it_does_not_take(
    client: MockHAClientWebSocket, calls: list[ServiceCall], wrong: dict[str, Any]
) -> None:
    """Refuse anything else before it looks at the home."""
    answer = await ask(client, {**RUN_NOW, **wrong})

    assert answer["error"]["code"] == "invalid_format"
    assert not calls


async def test_it_needs_a_revision(client: MockHAClientWebSocket) -> None:
    """Run nothing when nobody says which version it is about."""
    request = {key: value for key, value in RUN_NOW.items() if key != "revision"}

    assert (await ask(client, request))["error"]["code"] == "invalid_format"
