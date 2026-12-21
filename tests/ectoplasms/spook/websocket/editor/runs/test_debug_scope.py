"""Current variables at a native Home Assistant script breakpoint."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

import pytest

from homeassistant.helpers import script, trace
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.script_variables import ScriptRunVariables
from homeassistant.setup import async_setup_component

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

SUBSCRIBE = {"type": "spook/editor/debug_scope", "domain": "script", "item_id": "hall"}
NATIVE = {"type": "trace/debug/breakpoint/subscribe"}
KEY = "script.hall"
NODE = "sequence/0/repeat/sequence/0/then/0"


async def _pause(hass: HomeAssistant, run_id: str, index: int) -> None:
    trace.trace_clear()
    trace.trace_id_set((KEY, run_id))
    trace.trace_path_push(NODE)
    values = {
        "lux": 12,
        "sleeping": False,
        "secret_code": 89123,
        "context": {"user_id": "private"},
        "note": "private",
        "samples": [{"level": 42, "private label": "private"}],
        "repeat": {"index": index, "first": True},
        "trigger": {"platform": "time_pattern", "payload": "private"},
        "this": {
            "entity_id": "script.hall",
            "state": "on",
            "attributes": {"secret": "private"},
        },
    }
    async with script.trace_action(hass, None, hass.loop.create_future(), values):
        pass


@pytest.mark.parametrize("native_first", [True, False])
@pytest.mark.usefixtures("editor_home")
async def test_last_listener(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, *, native_first: bool
) -> None:
    """Both disconnect orders leave the remaining debugger in control."""
    assert await async_setup_component(hass, "trace", {})
    scoped = await hass_ws_client(hass)
    native = await hass_ws_client(hass)
    await ask(scoped, CHECK)
    assert (await ask(scoped, SUBSCRIBE))["success"]
    assert (await ask(native, NATIVE))["success"]
    script.breakpoint_set(hass, KEY, "*", NODE)
    async with asyncio.timeout(5):
        async with asyncio.TaskGroup() as group:
            for index in (1, 2):
                run = str(index)
                group.create_task(_pause(hass, run, index))
                event = (await scoped.receive_json())["event"]
                assert event["run_id"] == run
                rows = {row["name"]: row for row in event["scope"]}
                assert rows["repeat"]["children"][0]["value"] == run
                assert rows["lux"]["value"] == "12"
                assert rows["sleeping"]["value"] == "false"
                assert rows["samples"]["children"][0]["children"][0]["value"] == "42"
                assert rows["trigger"]["children"] == [
                    {"name": "platform", "value": "time_pattern"}
                ]
                assert rows["this"]["children"][0]["value"] == "script.hall"
                assert "context" not in rows
                assert "private" not in str(rows)
                assert "secret_code" not in str(rows)
                assert "89123" not in str(rows)
                assert "scope" not in (await native.receive_json())["event"]
            first, last = (native, scoped) if native_first else (scoped, native)
            await first.close()
            await hass.async_block_till_done()
            assert script.breakpoint_list(hass)
            await last.close()
    assert not script.breakpoint_list(hass)


@pytest.mark.usefixtures("editor_home")
async def test_cancel(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> None:
    """Unsubscribe drops the listener and releases a paused script."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    subscription = await ask(client, SUBSCRIBE)
    script.breakpoint_set(hass, KEY, "*", NODE)
    async with asyncio.timeout(5), asyncio.TaskGroup() as group:
        group.create_task(_pause(hass, "first", 1))
        await client.receive_json()
        assert (
            await ask(
                client,
                {"type": "unsubscribe_events", "subscription": subscription["id"]},
            )
        )["success"]
    assert not script.breakpoint_list(hass)


@pytest.mark.parametrize("unload", [True, False])
async def test_agreement_ends(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    editor_home: ConfigEntry,
    *,
    unload: bool,
) -> None:
    """A replacement handshake or unload releases the subscription immediately."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    subscription = await ask(client, SUBSCRIBE)
    script.breakpoint_set(hass, KEY, "*", NODE)
    async with asyncio.timeout(5):
        if unload:
            assert await hass.config_entries.async_unload(editor_home.entry_id)
        else:
            await client.send_json_auto_id(CHECK.copy())
        closed = await client.receive_json()
        assert closed["id"] == subscription["id"]
        assert closed["event"] == {"ended": True}
        if not unload:
            assert (await client.receive_json())["success"]
        assert not script.breakpoint_list(hass)


@pytest.mark.usefixtures("editor_home")
async def test_scope_bounds(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Bound even cyclic data. A hit outside the action context gets no scope."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    await ask(client, SUBSCRIBE)
    async_dispatcher_send(
        hass, script.SCRIPT_BREAKPOINT_HIT, "script.other", "ignored", NODE
    )
    async_dispatcher_send(
        hass, script.SCRIPT_BREAKPOINT_HIT, KEY, "out_of_context", NODE
    )
    async with asyncio.timeout(5):
        event = (await client.receive_json())["event"]
        assert event["run_id"] == "out_of_context"
        assert "scope" not in event
        trace.trace_clear()
        trace.trace_id_set((KEY, "match"))
        trace.trace_path_push(NODE)
        cycle = []
        cycle.append(cycle)
        trace.variables_cv.set(
            {"loop": cycle, "samples": [[42] * 60] * 100, "extra": True}
        )
        async_dispatcher_send(hass, script.SCRIPT_BREAKPOINT_HIT, KEY, "match", NODE)
        scope = (await client.receive_json())["event"]["scope"]
        assert [row["name"] for row in scope] == ["loop", "samples"]
        collection_limit = 50
        snapshot_limit = 500
        assert len(scope[1]["children"][0]["children"]) == collection_limit
        assert str(scope).count("'name':") == snapshot_limit
        assert "42" not in [row["value"] for row in scope[1]["children"][0]["children"]]


@pytest.mark.usefixtures("editor_home")
async def test_serial_scope(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Verify which live bindings the adapter can share with enclosing actions."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    await ask(client, SUBSCRIBE)
    trace.trace_clear()
    trace.trace_id_set((KEY, "serial"))
    trace.trace_path_push(NODE)
    root = ScriptRunVariables.create_top_level({"level": 1})
    loop = root.enter_scope()
    loop.define_local("repeat", {"index": 2})
    child = loop.enter_scope().enter_scope()
    child.update({"level": 42, "done": True, "secret_code": 734821})
    async with script.trace_action(
        hass, None, hass.loop.create_future(), child.non_parallel_scope
    ):
        async_dispatcher_send(hass, script.SCRIPT_BREAKPOINT_HIT, KEY, "serial", NODE)
        event = (await client.receive_json())["event"]
    rows = {row["name"]: row for row in event["scope"]}
    assert "secret_code" not in rows
    assert rows["level"]["value"] == str(root["level"]) == "42"
    assert rows["done"]["value"] == "true"
    assert root["done"] is True
    assert rows["repeat"]["children"] == [{"name": "index", "value": "2"}]
    assert "repeat" not in root


@pytest.mark.usefixtures("editor_home")
async def test_unverified_parallel_scope(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """A trace without the matching live script run must still deliver the hit."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    await ask(client, SUBSCRIBE)
    node = "sequence/0/parallel/0/sequence/0"
    trace.trace_clear()
    trace.trace_id_set((KEY, "parallel"))
    trace.trace_path_push(node)
    async with script.trace_action(hass, None, hass.loop.create_future(), {"lux": 12}):
        async_dispatcher_send(hass, script.SCRIPT_BREAKPOINT_HIT, KEY, "parallel", node)
        event = (await client.receive_json())["event"]
    assert event["node"] == node
    assert "scope" not in event
