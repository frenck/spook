"""Example editor requests shared by access checks and command tests."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from custom_components.spook.writing import config_writing

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import MockHAClientWebSocket

CHECK = {
    "type": "spook/editor/compatibility",
    "version": "6.1.1",
    "protocol_min": 1,
    "protocol_max": 1,
}
CREATE_AUTOMATION = {
    "type": "spook/editor/create_automation",
    "config": {"alias": "My copy", "triggers": [], "conditions": [], "actions": []},
}
CREATE_SCRIPT = {
    "type": "spook/editor/create_script",
    "config": {"alias": "My copy", "sequence": []},
}
ADDRESSES = {"type": "spook/editor/addresses"}
VALIDATE = {
    "type": "spook/editor/validate",
    "kind": "automation",
    "key": "hall",
    "config": CREATE_AUTOMATION["config"],
}
AUDIT = {"type": "spook/editor/audit"}
SEARCH = {"type": "spook/editor/search", "query": "light.hall"}
CATEGORY_OPTIONS = {
    "type": "spook/editor/category_options",
    "entity_id": "automation.hallway",
}
DASHBOARD_ICON = {
    "type": "spook/editor/dashboard_icon",
    "key": "hall-dashboard",
    "revision": "old",
    "icon": "mdi:lamp",
}
EDIT_CATEGORY = {
    "type": "spook/editor/edit_category",
    "scope": "automation",
    "category_id": "test",
    "name": "Hall",
    "icon": None,
    "change": "rename",
    "value": "Hallway",
}
CHANGE_CATEGORY = {
    "type": "spook/editor/change_category",
    "entity_id": "automation.hallway",
    "key": "hall",
    "revision": "old",
    "registry_id": "old",
    "current": None,
    "category": None,
}
ICON_OPTIONS = {
    "type": "spook/editor/icon_options",
    "entity_id": "automation.hallway",
}
CHANGE_ICON = {
    "type": "spook/editor/change_icon",
    "entity_id": "automation.hallway",
    "key": "hall",
    "revision": "old",
    "registry_id": "old",
    "current": None,
    "icon": "mdi:lamp",
}
LABEL_OPTIONS = {
    "type": "spook/editor/label_options",
    "entity_id": "automation.hallway",
}
CHANGE_LABELS = {
    "type": "spook/editor/change_labels",
    "entity_id": "automation.hallway",
    "key": "hall",
    "revision": "old",
    "registry_id": "old",
    "current": [],
    "labels": [],
}
IGNORED = {
    "type": "spook/editor/ignored",
    "items": [{"kind": "automation", "key": "hall"}],
}
CHANGE_IGNORED = {
    "type": "spook/editor/change_ignored",
    "issue_id": "automation_unknown_entity_references_automation.hallway",
    "findings": [],
    "ignored": True,
}
CREATE_HELPER = {
    "type": "spook/editor/create_helper",
    "entity_id": "input_boolean.guests",
    "helper": {"name": "Guests"},
}
FILL_IN_BLUEPRINT = {
    "type": "spook/editor/fill_in_blueprint",
    "kind": "automation",
    "config": {"use_blueprint": {"path": "motion.yaml", "input": {}}},
}
HELPER_HINTS = {
    "type": "spook/editor/helper_hints",
    "kind": "automation",
    "text": "alias: Hallway",
}
DOCUMENT_CATEGORIES = {"type": "spook/editor/document_categories"}
FILES = {"type": "spook/editor/files"}
OWNERSHIP = {"type": "spook/editor/ownership"}
OPEN_AUTOMATION = {
    "type": "spook/editor/open_automation",
    "entity_id": "automation.hallway",
}
SAVE_AUTOMATION = {
    "type": "spook/editor/save_automation",
    "key": "hall",
    "revision": "old",
    "config": {},
}
OPEN_SCRIPT = {"type": "spook/editor/open_script", "entity_id": "script.hall"}
SAVE_SCRIPT = {**SAVE_AUTOMATION, "type": "spook/editor/save_script"}
OPEN_DASHBOARD = {"type": "spook/editor/open_dashboard", "url_path": "dash-home"}
LINKED_RUNS = {
    "type": "spook/editor/linked_runs",
    "domain": "script",
    "item_id": "hall",
    "run_id": "absent",
}
ENTITY_RUNS = {"type": "spook/editor/entity_runs", "entity_id": "light.hall"}
RECENT_RUNS = {"type": "spook/editor/recent_runs"}
RUN_ENDING = {
    "type": "spook/editor/run_ending",
    "domain": "script",
    "item_id": "hall",
    "run_id": "absent",
}
WHY = {"type": "spook/editor/why", "entity_id": "light.hall"}
WHY_NOT = {"type": "spook/editor/why_not", "entity_id": "automation.hallway"}
DRY_RUN = {"type": "spook/editor/dry_run", "kind": "automation", "key": "hall"}
RUN_NOW = {
    "type": "spook/editor/run_now",
    "kind": "automation",
    "key": "hall",
    "revision": "not this one",
}
TARGET_REGISTRY = {"type": "spook/editor/target_registry"}
STRUCTURE = {"type": "spook/editor/structure"}
PLATFORM_SCHEMA = {"type": "spook/editor/platform_schema", "kind": "trigger"}
ACTION_SCHEMA = {"type": "spook/editor/action_schema", "action": "test.hall"}
FUNCTIONS = {"type": "spook/editor/template_functions"}
ICONS = {"type": "spook/editor/mdi_paths", "names": ["lamp"]}
NOTES = {
    "type": "spook/editor/notes",
    "things": [{"kind": "entity", "id": "light.hall"}],
}
SAVE_DASHBOARD = {
    **SAVE_AUTOMATION,
    "type": "spook/editor/save_dashboard",
    "key": "dash-home",
}

# A step of every shape Home Assistant takes, each with a note of its own.
# That is what the editor turns a comment into, so all of them must come
# back from a save the way they went in.
NOTED_CONDITION = {
    "note": "Only when it matters\nand somebody is home.",
    "condition": "state",
    "entity_id": "light.hall",
    "state": "on",
}
NOTED_STEPS = [
    {
        "note": "Reads like a template: {{ states('light.hall') }}",
        "action": "light.turn_on",
        "target": {"entity_id": "light.hall"},
    },
    {"note": "Give it a moment.", "delay": {"seconds": 1}},
    {"note": "Until it is there.", "wait_template": "{{ true }}"},
    {
        "note": "Until it changes.",
        "wait_for_trigger": [
            {"note": "The lamp.", "trigger": "state", "entity_id": "light.hall"}
        ],
    },
    {
        "note": "A few times over.",
        "repeat": {"count": 2, "sequence": [{"note": "Slowly.", "delay": 1}]},
    },
    {
        "note": "Day or night.",
        "if": [NOTED_CONDITION],
        "then": [{"note": "Day.", "event": "day"}],
        "else": [{"note": "Night.", "event": "night"}],
    },
    {
        "note": "One of these.",
        "choose": [
            {
                "note": "The usual one.",
                "conditions": [NOTED_CONDITION],
                "sequence": [{"note": "Say so.", "event": "chosen"}],
            }
        ],
    },
    {"note": "All at once.", "parallel": [{"note": "First.", "event": "first"}]},
    {"note": "In a row.", "sequence": [{"note": "Second.", "event": "second"}]},
    {"note": "Kept for later.", "variables": {"level": 1}},
    {**NOTED_CONDITION, "note": "Checked halfway."},
    {"note": "Either will do.", "or": [NOTED_CONDITION]},
    {"note": "The evening.", "scene": "scene.evening"},
    {"note": "Nothing left to do.", "stop": "Done"},
]


async def ask(client: MockHAClientWebSocket, command: dict[str, Any]) -> dict[str, Any]:
    """Send one editor request and read its response."""
    await client.send_json_auto_id(command.copy())
    return await client.receive_json()


async def refusal(client: MockHAClientWebSocket, command: dict[str, Any]) -> str:
    """Send one editor request that is refused, and return the code of why."""
    return (await ask(client, command))["error"]["code"]


async def recorded(
    client: MockHAClientWebSocket, request: dict[str, Any], result: dict[str, Any]
) -> dict[str, Any]:
    """Return the run of what was asked for. No other item has a run with this ID."""
    answer = await ask(
        client,
        {
            "type": "trace/get",
            "domain": request["kind"],
            "item_id": request["key"],
            "run_id": result["run_id"],
        },
    )
    return answer["result"]


async def save_while_losing_access(
    client: MockHAClientWebSocket,
    user: MockUser,
    opener: dict[str, Any],
    save: dict[str, Any],
) -> None:
    """Prove that a save writes nothing when access is lost while it validates."""
    revision = (await ask(client, opener))["result"]["revision"]

    async def demote(*_args: Any) -> None:
        user.groups.clear()
        user.invalidate_cache()

    with (
        patch.object(config_writing, "async_validate", demote),
        patch.object(config_writing, "async_write") as write,
    ):
        assert await refusal(client, {**save, "revision": revision}) == "unauthorized"
        write.assert_not_called()
