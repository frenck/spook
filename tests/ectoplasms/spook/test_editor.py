"""The editor negotiates, reads and writes over Home Assistant's WebSocket."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import probatio
import pytest
from pytest_homeassistant.common import async_mock_service

from homeassistant.components.lovelace.dashboard import LovelaceStorage, LovelaceYAML
from homeassistant.config import async_hass_config_yaml
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)
from homeassistant.setup import async_setup_component

from custom_components.spook.writing import config_writing

from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

CHECK = {
    "type": "spook/editor/compatibility",
    "version": "6.1.1",
    "protocol_min": 1,
    "protocol_max": 1,
}
OPEN = {"type": "spook/editor/open_automation", "entity_id": "automation.hallway"}
SAVE = {
    "type": "spook/editor/save_automation",
    "key": "hall",
    "revision": "old",
    "config": {},
}
OPEN_SCRIPT = {"type": "spook/editor/open_script", "entity_id": "script.hall"}
SAVE_SCRIPT = {**SAVE, "type": "spook/editor/save_script"}
OPEN_DASHBOARD = {"type": "spook/editor/open_dashboard", "url_path": "dash-home"}
SCENARIOS = {
    "type": "spook/editor/scenarios",
    "domain": "automation",
    "item_id": "hall",
    "operation": "list",
}
DRY_RUN = {
    "type": "spook/editor/dry_run",
    "entity_id": "automation.hallway",
    "config": {},
}
LINKED_RUNS = {
    "type": "spook/editor/linked_runs",
    "domain": "script",
    "item_id": "hall",
    "run_id": "absent",
}
ENTITY_RUNS = {"type": "spook/editor/entity_runs", "entity_id": "light.hall"}
TARGET_REGISTRY = {"type": "spook/editor/target_registry"}
STRUCTURE = {"type": "spook/editor/structure"}
PLATFORM_SCHEMA = {"type": "spook/editor/platform_schema", "kind": "trigger"}
ACTION_SCHEMA = {"type": "spook/editor/action_schema", "action": "test.hall"}
FUNCTIONS = {"type": "spook/editor/template_functions"}
ICONS = {"type": "spook/editor/mdi_paths", "names": ["lamp"]}
SAVE_DASHBOARD = {**SAVE, "type": "spook/editor/save_dashboard", "key": "dash-home"}


@pytest.fixture
def hass_config_dir(tmp_path: Path) -> str:
    """Provide editor files alongside a hand-written script."""
    (tmp_path / "configuration.yaml").write_text("""
automation: !include automations.yaml
script: !include scripts.yaml
script manual:
  handmade:
    sequence: []
""")
    (tmp_path / "automations.yaml").write_text("""
- id: hall
  alias: Hallway
  triggers:
    - trigger: state
      entity_id: light.hall
  actions:
    - action: light.turn_on
      target:
        entity_id: light.hall
      data:
        brightness_pct: 100
""")
    (tmp_path / "scripts.yaml").write_text("""
hall: &hallway
  alias: Hallway
  sequence:
    - action: light.turn_on
      target:
        entity_id: light.hall
      data:
        brightness_pct: 100
other: *hallway
caller:
  sequence:
    - action: script.hall
""")
    return str(tmp_path)


@pytest.fixture(name="entry", autouse=True)
async def fixture_entry(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, skip_dependency_setup: None
) -> ConfigEntry:
    """Load Spook, with no background inspections."""
    _ = skip_dependency_setup
    config = await async_hass_config_yaml(hass)
    for domain in ("homeassistant", "automation", "script"):
        assert await async_setup_component(hass, domain, config)
    return await bare_spook(hass, monkeypatch)()


async def _ask(
    client: MockHAClientWebSocket, command: dict[str, Any]
) -> dict[str, Any]:
    await client.send_json_auto_id(command.copy())
    return await client.receive_json()


@pytest.mark.parametrize(
    "command",
    [
        OPEN,
        SAVE,
        OPEN_SCRIPT,
        SAVE_SCRIPT,
        OPEN_DASHBOARD,
        SAVE_DASHBOARD,
        ICONS,
        {"type": "spook/editor/icons"},
        FUNCTIONS,
        ACTION_SCHEMA,
        PLATFORM_SCHEMA,
        STRUCTURE,
        ENTITY_RUNS,
        DRY_RUN,
        SCENARIOS,
        LINKED_RUNS,
        TARGET_REGISTRY,
    ],
)
async def test_access(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    command: dict[str, Any],
    entry: ConfigEntry,
) -> None:
    """Even a second socket of the same administrator must negotiate for itself."""
    other = await hass_ws_client(hass, hass_read_only_access_token)
    assert (await _ask(other, command))["error"]["code"] == "unauthorized"
    client = await hass_ws_client(hass)
    assert (await _ask(client, CHECK))["success"]
    assert (await _ask(await hass_ws_client(hass), command))["error"][
        "code"
    ] == "negotiation_required"
    await _ask(client, {**CHECK, "protocol_min": 2, "protocol_max": 2})
    assert (await _ask(client, command))["error"]["code"] == "negotiation_required"
    await _ask(client, CHECK)
    await _ask(client, {**CHECK, "version": ""})
    assert (await _ask(client, command))["error"]["code"] == "negotiation_required"
    await _ask(client, CHECK)
    assert await hass.config_entries.async_unload(entry.entry_id)
    assert (await _ask(client, command))["error"]["code"] == "not_loaded"
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert (await _ask(client, command))["error"]["code"] == "negotiation_required"


async def test_round_trip(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """The wire preserves identity and revision and rejects a stale second save."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    opened = (await _ask(client, OPEN))["result"]
    assert opened["key"] == "hall"
    assert opened["ownership"] == "managed"
    assert opened["config"]["actions"][0]["data"] == {"brightness_pct": 100}
    opened["config"]["actions"][0]["data"]["brightness_pct"] = 10
    save = {**SAVE, "config": opened["config"], "revision": opened["revision"]}
    saved = (await _ask(client, save))["result"]
    assert saved["loaded"]
    assert saved["load_error"] is None
    assert saved["revision"] != opened["revision"]
    assert (await _ask(client, OPEN))["result"] == {
        **opened,
        "revision": saved["revision"],
    }
    assert (await _ask(client, save))["error"]["code"] == "conflict"


async def test_errors(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> None:
    """A user can tell a bad draft from a failure of the store."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    assert (await _ask(client, {**OPEN, "entity_id": "automation.absent"}))["error"][
        "code"
    ] == "not_editable"
    revision = (await _ask(client, OPEN))["result"]["revision"]
    assert (await _ask(client, {**SAVE, "revision": revision}))["error"][
        "code"
    ] == "invalid_config"
    with patch.object(config_writing, "async_write", side_effect=OSError):
        draft = (await _ask(client, OPEN))["result"]["config"]
        draft["alias"] = "Changed"
        assert (await _ask(client, {**SAVE, "revision": revision, "config": draft}))[
            "error"
        ]["code"] == "storage_error"


async def test_demoted_during_validation(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, hass_admin_user: MockUser
) -> None:
    """Losing administrator access while validation waits prevents a write."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    opened = (await _ask(client, OPEN))["result"]

    async def demote(*_args: Any) -> None:
        hass_admin_user.groups.clear()
        hass_admin_user.invalidate_cache()

    with (
        patch.object(config_writing, "async_validate", demote),
        patch.object(config_writing, "async_write") as write,
    ):
        response = await _ask(client, {**SAVE, "revision": opened["revision"]})
        assert response["error"]["code"] == "unauthorized"
        write.assert_not_called()


async def test_script_round_trip(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Scripts use the mapping key even when two scripts have identical contents."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    opened = (await _ask(client, OPEN_SCRIPT))["result"]
    other = {**OPEN_SCRIPT, "entity_id": "script.other"}
    sibling = (await _ask(client, other))["result"]
    assert opened["key"] == "hall"
    assert opened["ownership"] == "managed"
    assert opened["config"] == sibling["config"]
    assert opened["revision"] != sibling["revision"]
    opened["config"]["sequence"][0]["data"]["brightness_pct"] = 10
    save = {**SAVE_SCRIPT, "config": opened["config"], "revision": opened["revision"]}
    for key in ("other", "absent"):
        assert (await _ask(client, {**save, "key": key}))["error"]["code"] == "conflict"
    for draft in ({"sequence": "bad"}, {"id": "hall", "sequence": []}):
        assert (await _ask(client, {**save, "config": draft}))["error"][
            "code"
        ] == "invalid_config"
    saved = (await _ask(client, save))["result"]
    assert saved["loaded"]
    assert saved["load_error"] is None
    assert (await _ask(client, OPEN_SCRIPT))["result"] == {
        **opened,
        "revision": saved["revision"],
    }
    assert (await _ask(client, other))["result"] == sibling
    assert (await _ask(client, save))["error"]["code"] == "conflict"


@pytest.mark.parametrize(
    "entity_id", ["script.handmade", "automation.hallway", "script.absent"]
)
async def test_script_ownership(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, entity_id: str
) -> None:
    """Only UI-managed scripts can be opened through the script command."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    result = await _ask(client, {**OPEN_SCRIPT, "entity_id": entity_id})
    assert result["error"]["code"] == "not_editable"


async def test_dashboard_round_trip(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Preserve unfamiliar content and detect native edits and reused paths."""
    dashboard = LovelaceStorage(hass, {"id": "home", "url_path": "dash-home"})
    hass.data["lovelace"] = SimpleNamespace(dashboards={"dash-home": dashboard})
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    assert (await _ask(client, OPEN_DASHBOARD))["error"]["code"] == "not_editable"
    card = {"type": "custom:unknown", "payload": [False, None, {"color": "#fff"}]}
    await dashboard.async_save(
        {"views": [{"title": "Room", "cards": [card]}, {"path": "two"}]}
    )
    opened = (await _ask(client, OPEN_DASHBOARD))["result"]
    assert opened["key"] == "dash-home"
    assert opened["ownership"] == "managed"
    opened["config"]["views"][0]["title"] = "Kitchen"
    save = {
        **SAVE_DASHBOARD,
        "config": opened["config"],
        "revision": opened["revision"],
    }
    for invalid in [{}, {"views": [False]}, {"views": [], "value": 2**53}]:
        assert (await _ask(client, {**save, "config": invalid}))["error"][
            "code"
        ] == "invalid_config"
    result = (await _ask(client, save))["result"]
    assert result["loaded"]
    assert await dashboard.async_load(force=False) == {
        "views": [{"title": "Kitchen", "cards": [card]}, {"path": "two"}]
    }
    assert (await _ask(client, OPEN_DASHBOARD))["result"] == {
        **opened,
        "revision": result["revision"],
    }
    assert (await _ask(client, save))["error"]["code"] == "conflict"
    save["revision"] = result["revision"]
    await dashboard.async_save({"views": []})
    assert (await _ask(client, save))["error"]["code"] == "conflict"
    assert await dashboard.async_load(force=False) == {"views": []}
    replacement = LovelaceStorage(hass, {"id": "replacement", "url_path": "dash-home"})
    await replacement.async_save(opened["config"])
    hass.data["lovelace"].dashboards["dash-home"] = replacement
    assert (await _ask(client, save))["error"]["code"] == "conflict"


async def test_dashboard_ownership(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Never expand YAML secrets or silently round unsafe numbers."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    yaml = LovelaceYAML(hass, "dash-home", {"filename": "private.yaml"})
    hass.data["lovelace"] = SimpleNamespace(dashboards={"dash-home": yaml})
    with patch.object(yaml, "async_load") as load:
        assert (await _ask(client, OPEN_DASHBOARD))["error"]["code"] == "not_editable"
        load.assert_not_called()
    dashboard = LovelaceStorage(hass, {"id": "home", "url_path": "dash-home"})
    hass.data["lovelace"].dashboards["dash-home"] = dashboard
    await dashboard.async_save({"views": [{"unknown": 2**53}]})
    assert (await _ask(client, OPEN_DASHBOARD))["error"]["code"] == "invalid_config"


async def test_icon_preview(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Only ask for named icons and tolerate unavailable drawings."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    with patch(
        "custom_components.spook.ectoplasms.spook.websocket.editor_mdi_paths.read_mdi_paths",
        return_value={"lamp": "M0 0Z"},
    ) as read:
        result = await _ask(client, {**ICONS, "names": ["lamp", "missing"]})
        assert result["result"] == {"lamp": "M0 0Z"}
        for names in ([], ["../lamp"], ["lamp"] * 65):
            assert not (await _ask(client, {**ICONS, "names": names}))["success"]
        read.assert_called_once_with(["lamp", "missing"])


async def test_editor_icons(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Separate names from drawings and bound each drawing request."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    command = {"type": "spook/editor/icons"}
    hass.states.async_set("sensor.lamp", "on", {"icon": "custom:lamp"})
    result = await _ask(client, command)
    assert result["result"]["custom:lamp"] == []
    assert "mdi:home-assistant" in result["result"]
    with patch(
        "custom_components.spook.icons.editor_icons.read_mdi_paths",
        return_value={"lamp": "M0 0Z"},
    ) as read:
        result = await _ask(client, {**command, "names": ["mdi:lamp", "custom:lamp"]})
        assert result["result"] == {"mdi:lamp": {"path": "M0 0Z"}}
        for names in ([], ["lamp"], ["bad:../lamp"], ["mdi:lamp"] * 65):
            assert not (await _ask(client, {**command, "names": names}))["success"]
        read.assert_called_once_with(["lamp"])


async def test_functions(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Ask the connected home for the functions it actually exposes."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    functions = (await _ask(client, FUNCTIONS))["result"]
    now = next(
        item
        for item in functions
        if item["kind"] == "function" and item["name"] == "now"
    )
    assert now["parameters"] == []


async def test_action_schema(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Follow action registration and removal without calling the action."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    assert (await _ask(client, ACTION_SCHEMA))["result"] == {"schema": None}
    hass.services.async_register(
        "test",
        "hall",
        lambda _call: pytest.fail("Action called"),
        schema=probatio.Schema(
            {probatio.Required("mode"): probatio.In(["day", "night"])}
        ),
    )
    assert (await _ask(client, ACTION_SCHEMA))["result"] == {
        "schema": {
            "type": "object",
            "required": ["mode"],
            "properties": {"mode": {"enum": ["day", "night"]}},
        }
    }
    hass.services.async_remove("test", "hall")
    assert (await _ask(client, ACTION_SCHEMA))["result"] == {"schema": None}
    invalid = await _ask(client, {**ACTION_SCHEMA, "action": "test.hall.other"})
    assert not invalid["success"]


async def test_platform_schema(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Request classic names and a single platform's fields after negotiation."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    for kind in ("trigger", "condition"):
        request = {**PLATFORM_SCHEMA, "kind": kind}
        catalog = (await _ask(client, request))["result"]
        assert {"alias", "enabled"} <= catalog["base"]["properties"].keys()
        names = catalog["platforms"]
        assert {"state", "numeric_state", "time"} <= set(names)
        assert not any("." in name for name in names)
        response = await _ask(client, {**request, "platform": "state"})
        fields = response["result"]["schema"]["properties"]
        assert "entity_id" in fields
        assert ("from" if kind == "trigger" else "state") in fields
    for changes in ({"platform": "../state"}, {"kind": "service"}):
        assert not (await _ask(client, {**PLATFORM_SCHEMA, **changes}))["success"]


async def test_spook_platform_options(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Spook's own class validators are discoverable without running them."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    for kind, key, field in (
        ("trigger", "spook.flapping", "changes"),
        ("trigger", "spook.cron", "schedule"),
        ("condition", "spook.chance", "percentage"),
    ):
        result = await _ask(client, {**PLATFORM_SCHEMA, "kind": kind, "platform": key})
        assert field in result["result"]["schema"]["properties"]


async def test_structure(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Expose the supported YAML forms after negotiating an editor session."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    result = (await _ask(client, STRUCTURE))["result"]
    assert "triggers" in result["automation"]
    assert "sequence" in result["script"]
    assert "then" in result["actions"]["if"]
    assert "queued" in result["modes"]


async def test_target_registry(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, entry: ConfigEntry
) -> None:
    """Expose names and links, including disabled entities, without private fields."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    floor = fr.async_get(hass).async_create("Ground", aliases={"Downstairs"})
    label = lr.async_get(hass).async_create("Reading", description="private")
    area = ar.async_get(hass).async_create(
        "Library", aliases={"Study"}, floor_id=floor.floor_id, labels={label.label_id}
    )
    devices = dr.async_get(hass)
    device = devices.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("spook", "private")},
        name="Lamp",
        serial_number="private",
    )
    devices.async_update_device(
        device.id, name_by_user="Desk light", area_id=area.id, labels={label.label_id}
    )
    entities = er.async_get(hass)
    entity = entities.async_get_or_create(
        "light",
        "spook",
        "private",
        device_id=device.id,
        config_entry=entry,
        original_name="Bulb",
        suggested_object_id="desk",
    )
    entities.async_update_entity(
        entity.entity_id,
        aliases=["Book light"],
        labels={label.label_id},
        disabled_by=er.RegistryEntryDisabler.USER,
    )

    result = (await _ask(client, TARGET_REGISTRY))["result"]
    assert "private" not in str(result)
    assert {
        "id": floor.floor_id,
        "name": "Ground",
        "aliases": ["Downstairs"],
    } in result["floors"]
    assert {"id": label.label_id, "name": "Reading"} in result["labels"]
    assert {
        "id": area.id,
        "name": "Library",
        "aliases": ["Study"],
        "floor_id": floor.floor_id,
        "labels": [label.label_id],
    } in result["areas"]
    assert {
        "id": device.id,
        "name": "Desk light",
        "area_id": area.id,
        "labels": [label.label_id],
    } in result["devices"]
    assert {
        "id": entity.entity_id,
        "name": "Desk light Bulb",
        "device_id": device.id,
        "aliases": ["Book light"],
        "labels": [label.label_id],
        "disabled": True,
    } in result["entities"]
    entities.async_update_entity(entity.entity_id, area_id=area.id, disabled_by=None)
    refreshed = (await _ask(client, TARGET_REGISTRY))["result"]["entities"]
    updated = next(item for item in refreshed if item["id"] == entity.entity_id)
    assert updated["area_id"] == area.id
    assert "disabled" not in updated


async def test_entity_runs(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Find explicit targets from actual live traces, omitting service payloads."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    assert (await _ask(client, ENTITY_RUNS))["result"] == {"runs": [], "limited": False}
    assert await async_setup_component(hass, "trace", {})
    async_mock_service(hass, "light", "turn_on")
    await hass.services.async_call("script", "hall", {}, blocking=True)
    result = (await _ask(client, ENTITY_RUNS))["result"]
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
    await _ask(client, CHECK)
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
        result = (await _ask(client, ENTITY_RUNS))["result"]
    assert result["limited"]
    assert [(run["run_id"], run["evidence"]) for run in result["runs"]] == [
        ("4", "configured"),
        ("3", "context"),
        ("1", "target"),
    ]
    assert result["runs"][-1]["step_time"] == "2026-01-01T00:00:01+00:00"
    assert all("error" not in run for run in result["runs"])


async def test_linked_runs(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Follow a nested script and return to the exact calling run and visit."""
    assert await async_setup_component(hass, "trace", {})
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    assert (await _ask(client, LINKED_RUNS))["result"] == {"runs": [], "limited": True}
    async_mock_service(hass, "light", "turn_on")
    await hass.services.async_call("script", "caller", {}, blocking=True)
    (source,) = (
        await _ask(
            client, {"type": "trace/list", "domain": "script", "item_id": "caller"}
        )
    )["result"]
    parent = {**LINKED_RUNS, "item_id": "caller", "run_id": source["run_id"]}
    result = (await _ask(client, parent))["result"]
    assert not result["limited"]
    (child,) = result["runs"]
    assert child["relation"] == "child"
    assert child["entity_id"] == "script.hall"
    assert child["path"] == "sequence/0"
    assert child["step_time"]
    assert "config" not in child
    reverse = (await _ask(client, {**LINKED_RUNS, "run_id": child["run_id"]}))["result"]
    assert not reverse["limited"]
    (caller,) = reverse["runs"]
    assert caller["relation"] == "caller"
    assert caller["entity_id"] == "script.caller"
    assert caller["run_id"] == source["run_id"]
    assert caller["step_time"] == child["step_time"]
    assert caller["path"] == child["path"]

    # Direct child links remain available outside the caller search window.
    with patch("custom_components.spook.runs.editor_traces._LIMIT", 0):
        assert (await _ask(client, parent))["result"] == {
            "runs": [child],
            "limited": True,
        }

    # The same run ID under another script must never match.
    unrelated = {**LINKED_RUNS, "run_id": child["run_id"], "item_id": "other"}
    assert (await _ask(client, unrelated))["result"] == {"runs": [], "limited": True}

    # The caller survives eviction of its child without inventing a replacement.
    module = "custom_components.spook.ectoplasms.spook.websocket.editor_linked_runs"
    with patch(
        module + ".async_get_trace",
        side_effect=[
            {
                "trace": {
                    "sequence/0": [
                        {
                            "timestamp": child["step_time"],
                            "child_id": {
                                "domain": "script",
                                "item_id": "hall",
                                "run_id": "expired",
                            },
                        }
                    ]
                }
            },
            KeyError,
        ],
    ):
        assert (await _ask(client, parent))["result"] == {"runs": [], "limited": True}


async def test_dry_run_draft(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Preview a hallway draft under two assumptions without acting on the home."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    calls = async_mock_service(hass, "light", "turn_on")
    hass.states.async_set("sensor.lux", "80")
    hass.states.async_set("input_boolean.sleep_mode", "off")
    hass.states.async_set("light.output", "off")
    config = (await _ask(client, OPEN))["result"]["config"]
    config["actions"][0]["target"] = {"entity_id": "light.output"}
    config["conditions"] = [
        {"condition": "numeric_state", "entity_id": "sensor.lux", "below": 20}
    ]
    config["actions"][0]["data"]["brightness_pct"] = (
        "{{ 10 if is_state('input_boolean.sleep_mode', 'on') else 80 }}"
    )
    message = {
        **DRY_RUN,
        "config": config,
        "trigger": {"index": 0, "data": {"to_state": "on"}},
    }
    night = await _ask(
        client,
        {**message, "assume": {"sensor.lux": "12", "input_boolean.sleep_mode": "on"}},
    )
    assert night["success"], night
    answer = night["result"]
    assert answer["ends"] == "finished"
    assert answer["steps"][0]["data"] == {"brightness_pct": 10}
    assert answer["assume"]["read"] == ["input_boolean.sleep_mode", "sensor.lux"]
    day = (await _ask(client, message))["result"]
    assert day["ends"] == "condition_failed"
    assert day["steps"] == []
    expectation = {
        "action": "light.turn_on",
        "target": {"entity_id": "light.output"},
        "data": {"brightness_pct": 10},
    }
    example = {
        **message,
        "expect": expectation,
        "assume": {"sensor.lux": "12", "input_boolean.sleep_mode": "on"},
    }
    checked = (await _ask(client, example))["result"]["expectation"]
    assert checked["status"] == "passed"
    assert checked["path"] == "action/0"
    example["assume"]["input_boolean.sleep_mode"] = "off"
    mismatch = (await _ask(client, example))["result"]["expectation"]
    assert mismatch["status"] == "failed"
    assert "predicted 80" in mismatch["message"]
    quiet = await _ask(client, {**message, "expect": {"no_actions": True}})
    assert quiet["result"]["expectation"]["status"] == "passed"
    for invalid in (
        {"no_actions": 1},
        {"no_actions": True, **expectation},
        {"action": "light.turn_on", "data": {"key": "text"}},
    ):
        assert not (await _ask(client, {**message, "expect": invalid}))["success"]
    assert not calls
    assert hass.states.is_state("sensor.lux", "80")
    assert hass.states.is_state("input_boolean.sleep_mode", "off")
    assert hass.states.is_state("light.output", "off")
    assert (await _ask(client, OPEN))["result"]["config"]["actions"][0]["data"] == {
        "brightness_pct": 100
    }


async def test_dry_run_script(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Script fields render in the unsaved draft only."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    calls = async_mock_service(hass, "light", "turn_on")
    config = (await _ask(client, OPEN_SCRIPT))["result"]["config"]
    config["sequence"][0]["data"]["brightness_pct"] = "{{ level }}"
    message = {
        **DRY_RUN,
        "config": config,
        "entity_id": "script.hall",
        "variables": {"level": 12},
    }
    answer = (await _ask(client, message))["result"]
    assert answer["steps"][0]["data"] == {"brightness_pct": 12}
    for invalid in (
        {"trigger": {"index": 0}},
        {"config": {"id": "other"}},
        {"config": {}},
        {"entity_id": "light.hall"},
    ):
        assert (await _ask(client, {**message, **invalid}))["error"][
            "code"
        ] == "invalid_draft"
    assert not calls


async def test_named_scenarios(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Save inputs only and prevent one editor from overwriting another's edit."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    inputs = {
        "name": "Night",
        "assume": {"sensor.lux": "80"},
        "expect": {"no_actions": True},
        "trigger": "a" * 64,
    }
    create = {**SCENARIOS, "operation": "create", "scenario": inputs}
    reply = await _ask(client, create)
    assert reply["success"], reply
    (saved,) = reply["result"]["scenarios"]
    assert saved == {**inputs, "id": saved["id"], "revision": saved["revision"]}
    assert (await _ask(client, SCENARIOS))["result"] == reply["result"]
    other = {**SCENARIOS, "domain": "script"}
    assert (await _ask(client, other))["result"]["scenarios"] == []
    change = {**SCENARIOS, "scenario_id": saved["id"], "revision": saved["revision"]}
    delete = {**change, "operation": "delete"}
    assert (await _ask(client, {**delete, "domain": "script"}))["error"][
        "code"
    ] == "conflict"
    edit = {**change, "operation": "update", "scenario": {**inputs, "name": "Day"}}
    (updated,) = (await _ask(client, edit))["result"]["scenarios"]
    assert updated["name"] == "Day"
    assert updated["id"] == saved["id"]
    assert updated["revision"] != saved["revision"]
    for stale in (edit, delete):
        assert (await _ask(client, stale))["error"]["code"] == "conflict"
    removed = await _ask(client, {**delete, "revision": updated["revision"]})
    assert removed["result"]["scenarios"] == []
    assert (await _ask(client, SCENARIOS))["result"]["scenarios"] == []


async def test_scenario_fields(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Deny extra fields, invalid inputs and incomplete requests."""
    client = await hass_ws_client(hass)
    await _ask(client, CHECK)
    scenario = {"name": "Night", "assume": {}, "expect": {"action": "light.turn_on"}}
    create = {**SCENARIOS, "operation": "create", "domain": "script"}
    for change in (
        {"trigger": "b" * 64},
        {"name": " "},
        {"name": "a" * 101},
        {"config": {}},
        {"expect": {"no_actions": False}},
        {"assume": {"sensor.lux": 12}},
    ):
        result = await _ask(client, {**create, "scenario": {**scenario, **change}})
        assert not result["success"], result
    for change in (
        {"operation": "delete"},
        {"operation": "list", "scenario": scenario},
        {"operation": "update", "scenario": scenario},
        {"domain": "automation", "scenario": scenario},
    ):
        assert not (await _ask(client, {**create, **change}))["success"]
    assert (await _ask(client, {**create, "scenario": scenario}))["success"]
