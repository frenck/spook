"""What an editor can use here, and the commands of Spook that takes."""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

if TYPE_CHECKING:
    from collections.abc import Container

ADDRESSES: Final = "spook/editor/addresses"
VALIDATE: Final = "spook/editor/validate"
AUDIT: Final = "spook/editor/audit"
SEARCH: Final = "spook/editor/search"
CATEGORY_OPTIONS: Final = "spook/editor/category_options"
EDIT_CATEGORY: Final = "spook/editor/edit_category"
CHANGE_CATEGORY: Final = "spook/editor/change_category"
ICON_OPTIONS: Final = "spook/editor/icon_options"
CHANGE_ICON: Final = "spook/editor/change_icon"
LABEL_OPTIONS: Final = "spook/editor/label_options"
CHANGE_LABELS: Final = "spook/editor/change_labels"
IGNORED: Final = "spook/editor/ignored"
CHANGE_IGNORED: Final = "spook/editor/change_ignored"
CREATE_HELPER: Final = "spook/editor/create_helper"
FILL_IN_BLUEPRINT: Final = "spook/editor/fill_in_blueprint"
HELPER_HINTS: Final = "spook/editor/helper_hints"
DOCUMENT_CATEGORIES: Final = "spook/editor/document_categories"
FILES: Final = "spook/editor/files"
WEB_LISTEN: Final = "spook/editor/web_listen"
WEB_SEND: Final = "spook/editor/web_send"
STUDIO_SEND: Final = "spook/editor/studio_send"
HANDOFF: Final = "spook/editor/handoff"
HANDOFF_TEMPLATE: Final = "spook/editor/handoff_template"
REDEEM: Final = "spook/editor/redeem"
FOLDER_LIST: Final = "spook/editor/folder_list"
FOLDER_LOOK: Final = "spook/editor/folder_look"
FOLDER_READ: Final = "spook/editor/folder_read"
FOLDER_WRITE: Final = "spook/editor/folder_write"
FOLDER_UPLOAD: Final = "spook/editor/folder_upload"
FOLDER_CHANGE: Final = "spook/editor/folder_change"
FOLDER_SEARCH: Final = "spook/editor/folder_search"
LOG_LIST: Final = "spook/editor/log_list"
LOG_READ: Final = "spook/editor/log_read"
OWNERSHIP: Final = "spook/editor/ownership"
OPEN_AUTOMATION: Final = "spook/editor/open_automation"
CREATE_AUTOMATION: Final = "spook/editor/create_automation"
SAVE_AUTOMATION: Final = "spook/editor/save_automation"
DELETE_AUTOMATION: Final = "spook/editor/delete_automation"
OPEN_SCRIPT: Final = "spook/editor/open_script"
CREATE_SCRIPT: Final = "spook/editor/create_script"
SAVE_SCRIPT: Final = "spook/editor/save_script"
DELETE_SCRIPT: Final = "spook/editor/delete_script"
OPEN_SCENE: Final = "spook/editor/open_scene"
CREATE_SCENE: Final = "spook/editor/create_scene"
SAVE_SCENE: Final = "spook/editor/save_scene"
DELETE_SCENE: Final = "spook/editor/delete_scene"
OPEN_DASHBOARD: Final = "spook/editor/open_dashboard"
DASHBOARD_ROUTES: Final = "spook/editor/dashboard_routes"
DASHBOARD_SOURCES: Final = "spook/editor/dashboard_sources"
CREATE_DASHBOARD: Final = "spook/editor/create_dashboard"
SAVE_DASHBOARD: Final = "spook/editor/save_dashboard"
DASHBOARD_ICON: Final = "spook/editor/dashboard_icon"
RENAME_DASHBOARD: Final = "spook/editor/rename_dashboard"
DELETE_DASHBOARD: Final = "spook/editor/delete_dashboard"
LINKED_RUNS: Final = "spook/editor/linked_runs"
ENTITY_RUNS: Final = "spook/editor/entity_runs"
RECENT_RUNS: Final = "spook/editor/recent_runs"
RUN_ENDING: Final = "spook/editor/run_ending"
WHY: Final = "spook/editor/why"
WHY_NOT: Final = "spook/editor/why_not"
DRY_RUN: Final = "spook/editor/dry_run"
RUN_NOW: Final = "spook/editor/run_now"
FIND_HOME: Final = "spook/editor/find"
ESPHOME_NODES: Final = "spook/editor/esphome_nodes"
DEBUG_SCOPE: Final = "spook/editor/debug_scope"
TARGET_REGISTRY: Final = "spook/editor/target_registry"
STRUCTURE: Final = "spook/editor/structure"
PLATFORM_SCHEMA: Final = "spook/editor/platform_schema"
ACTION_SCHEMA: Final = "spook/editor/action_schema"
TEMPLATE_FUNCTIONS: Final = "spook/editor/template_functions"
ICONS: Final = "spook/editor/icons"
MDI_PATHS: Final = "spook/editor/mdi_paths"
NOTES: Final = "spook/editor/notes"
INSPECT: Final = "spook/editor/inspect"
POINT: Final = "spook/editor/point"
PREVIEW_SEND: Final = "spook/editor/preview_send"

# Not only for an editor: the panel uses these too.
TEMPLATE_CHECK: Final = "spook/template/check"
TEMPLATE_FORMAT: Final = "spook/template/format"
XRAY_IMPACT: Final = "spook/xray/impact"
XRAY_REACH: Final = "spook/xray/reach"

# A command that fails to load is not there, and takes along what needs it.
_NEEDS: Final[dict[str, tuple[str, ...]]] = {
    "editor.categories": (DOCUMENT_CATEGORIES,),
    "editor.files": (FILES,),
    "editor.ownership": (OWNERSHIP,),
    "editor.search": (SEARCH,),
    "editor.audit": (AUDIT,),
    "editor.validate": (VALIDATE,),
    "automation.open": (OPEN_AUTOMATION,),
    "automation.create": (CREATE_AUTOMATION,),
    "automation.save": (SAVE_AUTOMATION,),
    "automation.delete": (DELETE_AUTOMATION,),
    "script.open": (OPEN_SCRIPT,),
    "script.create": (CREATE_SCRIPT,),
    "script.save": (SAVE_SCRIPT,),
    "script.delete": (DELETE_SCRIPT,),
    "scene.open": (OPEN_SCENE,),
    "scene.create": (CREATE_SCENE,),
    "scene.save": (SAVE_SCENE,),
    "scene.delete": (DELETE_SCENE,),
    "dashboard.open": (OPEN_DASHBOARD,),
    "dashboard.routes": (DASHBOARD_ROUTES,),
    "dashboard.sources": (DASHBOARD_SOURCES,),
    "dashboard.create": (CREATE_DASHBOARD,),
    "dashboard.save": (SAVE_DASHBOARD,),
    "dashboard.rename": (RENAME_DASHBOARD,),
    "dashboard.icon": (DASHBOARD_ICON,),
    "editor.edit_category": (EDIT_CATEGORY,),
    "dashboard.delete": (DELETE_DASHBOARD,),
    "mdi.paths": (MDI_PATHS,),
    "template.check": (TEMPLATE_CHECK,),
    "template.format": (TEMPLATE_FORMAT,),
    "template.functions": (TEMPLATE_FUNCTIONS,),
    "action.schema": (ACTION_SCHEMA,),
    "platform.schema": (PLATFORM_SCHEMA,),
    "yaml.structure": (STRUCTURE,),
    "entity.runs": (ENTITY_RUNS,),
    "linked.runs": (LINKED_RUNS,),
    "recent.runs": (RECENT_RUNS,),
    "run.ending": (RUN_ENDING,),
    "entity.why": (WHY,),
    "automation.why_not": (WHY_NOT,),
    "editor.dry_run": (DRY_RUN,),
    "editor.run_now": (RUN_NOW,),
    "editor.find": (FIND_HOME,),
    "editor.esphome": (ESPHOME_NODES,),
    "debug.scope": (DEBUG_SCOPE,),
    "target.registry": (TARGET_REGISTRY,),
    "icons.catalog": (ICONS,),
    "editor.notes": (NOTES,),
    "editor.create_helper": (CREATE_HELPER,),
    "editor.helper_hints": (HELPER_HINTS,),
    "editor.fill_in_blueprint": (FILL_IN_BLUEPRINT,),
    "editor.addresses": (ADDRESSES,),
    "editor.handoff": (HANDOFF, REDEEM),
    "editor.web_handoff": (HANDOFF, REDEEM, WEB_LISTEN, WEB_SEND),
    "editor.studio_handoff": (HANDOFF, REDEEM, WEB_LISTEN, STUDIO_SEND),
    "editor.search_scenes": (SEARCH, OPEN_SCENE),
    "editor.change_category": (CATEGORY_OPTIONS, CHANGE_CATEGORY),
    "editor.change_icon": (ICON_OPTIONS, CHANGE_ICON),
    "editor.change_labels": (LABEL_OPTIONS, CHANGE_LABELS),
    "editor.ignored": (IGNORED, CHANGE_IGNORED),
    "xray.browse": (XRAY_IMPACT, XRAY_REACH),
    "editor.folder": (
        FOLDER_LIST,
        FOLDER_LOOK,
        FOLDER_READ,
        FOLDER_WRITE,
        FOLDER_UPLOAD,
        FOLDER_CHANGE,
        FOLDER_SEARCH,
    ),
    "editor.logs": (LOG_LIST, LOG_READ),
    "editor.inspect": (INSPECT, POINT),
    "script.inspect": (INSPECT, POINT, OPEN_SCRIPT),
    "editor.preview_dashboard": (INSPECT, POINT, PREVIEW_SEND),
}


def capabilities(commands: Container[str]) -> list[str]:
    """Return what an editor can use with these commands."""
    return [
        capability
        for capability, needed in _NEEDS.items()
        if all(command in commands for command in needed)
    ]
