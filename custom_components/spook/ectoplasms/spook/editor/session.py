"""One editor negotiation belongs to one connection and one load of Spook."""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Final

from homeassistant.exceptions import Unauthorized

from ....base.websocket import DATA_WEBSOCKET_COMMANDS
from ....writing.config_writing import ConfigConflictError, ConfigStorageError
from ....writing.managed_editor import (
    InvalidDraftError,
    NotEditableError,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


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
OWNERSHIP: Final = "spook/editor/ownership"
AUTOMATION_CATEGORIES: Final = "spook/editor/automation_categories"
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
_SESSION: Final = object()


@dataclass(slots=True)
class _Session:
    """Home Assistant removes connection subscriptions on disconnect or revocation."""

    commands: object
    protocol: int
    debug_stops: set[Callable[[], None]] = field(default_factory=set)

    def __call__(self) -> None:
        """Nothing else needs releasing when the connection drops this session."""


def _end_debug_subscriptions(connection: ActiveConnection) -> None:
    """Release listeners when a new handshake replaces their agreement."""
    previous = connection.subscriptions.pop(_SESSION, None)
    if isinstance(previous, _Session):
        for stop in tuple(previous.debug_stops):
            stop()


def negotiate(
    hass: HomeAssistant, connection: ActiveConnection, protocol: int | None
) -> list[str]:
    """Replace any previous negotiation, even if the new one failed."""
    _end_debug_subscriptions(connection)
    if protocol is None:
        return []
    commands = hass.data[DATA_WEBSOCKET_COMMANDS]
    connection.subscriptions[_SESSION] = _Session(commands, protocol)
    capabilities = [
        capability
        for command, capability in (
            (DOCUMENT_CATEGORIES, "editor.categories"),
            (FILES, "editor.files"),
            (OWNERSHIP, "editor.ownership"),
            (SEARCH, "editor.search"),
            (AUDIT, "editor.audit"),
            (VALIDATE, "editor.validate"),
            (AUTOMATION_CATEGORIES, "automation.categories"),
            (OPEN_AUTOMATION, "automation.open"),
            (CREATE_AUTOMATION, "automation.create"),
            (SAVE_AUTOMATION, "automation.save"),
            (DELETE_AUTOMATION, "automation.delete"),
            (OPEN_SCRIPT, "script.open"),
            (CREATE_SCRIPT, "script.create"),
            (SAVE_SCRIPT, "script.save"),
            (DELETE_SCRIPT, "script.delete"),
            (OPEN_SCENE, "scene.open"),
            (CREATE_SCENE, "scene.create"),
            (SAVE_SCENE, "scene.save"),
            (DELETE_SCENE, "scene.delete"),
            (OPEN_DASHBOARD, "dashboard.open"),
            (DASHBOARD_ROUTES, "dashboard.routes"),
            (DASHBOARD_SOURCES, "dashboard.sources"),
            (CREATE_DASHBOARD, "dashboard.create"),
            (SAVE_DASHBOARD, "dashboard.save"),
            (RENAME_DASHBOARD, "dashboard.rename"),
            (DASHBOARD_ICON, "dashboard.icon"),
            (EDIT_CATEGORY, "editor.edit_category"),
            (DELETE_DASHBOARD, "dashboard.delete"),
            (MDI_PATHS, "mdi.paths"),
            ("spook/template/check", "template.check"),
            ("spook/template/format", "template.format"),
            (TEMPLATE_FUNCTIONS, "template.functions"),
            (ACTION_SCHEMA, "action.schema"),
            (PLATFORM_SCHEMA, "platform.schema"),
            (STRUCTURE, "yaml.structure"),
            (ENTITY_RUNS, "entity.runs"),
            (LINKED_RUNS, "linked.runs"),
            (LINKED_RUNS, "linked.run_summary"),
            (RECENT_RUNS, "recent.runs"),
            (RUN_ENDING, "run.ending"),
            (WHY, "entity.why"),
            (WHY_NOT, "automation.why_not"),
            (DRY_RUN, "editor.dry_run"),
            (RUN_NOW, "editor.run_now"),
            (FIND_HOME, "editor.find"),
            (ESPHOME_NODES, "editor.esphome"),
            (DEBUG_SCOPE, "debug.scope"),
            (TARGET_REGISTRY, "target.registry"),
            (ICONS, "icons.catalog"),
            (NOTES, "editor.notes"),
            (CREATE_HELPER, "editor.create_helper"),
            (HELPER_HINTS, "editor.helper_hints"),
            (FILL_IN_BLUEPRINT, "editor.fill_in_blueprint"),
            (ADDRESSES, "editor.addresses"),
        )
        if command in commands
    ]
    if HANDOFF in commands and REDEEM in commands:
        capabilities.append("editor.handoff")
        if WEB_LISTEN in commands and WEB_SEND in commands:
            capabilities.append("editor.web_handoff")
    for first, second, capability in (
        (SEARCH, OPEN_SCENE, "editor.search_scenes"),
        (CATEGORY_OPTIONS, CHANGE_CATEGORY, "editor.change_category"),
        (ICON_OPTIONS, CHANGE_ICON, "editor.change_icon"),
        (LABEL_OPTIONS, CHANGE_LABELS, "editor.change_labels"),
        (IGNORED, CHANGE_IGNORED, "editor.ignored"),
        ("spook/xray/impact", "spook/xray/reach", "xray.browse"),
    ):
        if first in commands and second in commands:
            capabilities.append(capability)
    if all(
        command in commands
        for command in (
            FOLDER_LIST,
            FOLDER_LOOK,
            FOLDER_READ,
            FOLDER_WRITE,
            FOLDER_UPLOAD,
            FOLDER_CHANGE,
            FOLDER_SEARCH,
        )
    ):
        capabilities.append("editor.folder")
    if "spook/editor/inspect" in commands and "spook/editor/point" in commands:
        capabilities.extend(("editor.inspect", "editor.reveal"))
        if OPEN_SCRIPT in commands:
            capabilities.append("script.inspect")
        if "spook/editor/preview_send" in commands:
            capabilities.append("editor.preview_dashboard")
    return capabilities


class _NegotiationRequiredError(Exception):
    """The editor and this load of Spook have no agreement."""


def current_session(
    hass: HomeAssistant, connection: ActiveConnection
) -> _Session | None:
    """Identify this connection's agreement with the current load of Spook."""
    session = connection.subscriptions.get(_SESSION)
    if isinstance(session, _Session) and session.commands is hass.data.get(
        DATA_WEBSOCKET_COMMANDS
    ):
        return session
    return None


@contextmanager
def editor_request(
    hass: HomeAssistant, connection: ActiveConnection, msg_id: int
) -> Iterator[Callable[[], None]]:
    """Check access now and again at the point of use after waiting."""
    session = current_session(hass, connection)

    def check() -> None:
        if not connection.user.is_admin:
            raise Unauthorized
        if session is None or current_session(hass, connection) is not session:
            raise _NegotiationRequiredError

    try:
        yield check
    except _NegotiationRequiredError:
        connection.send_error(
            msg_id, "negotiation_required", "Check editor compatibility again."
        )
    except ConfigConflictError:
        connection.send_error(
            msg_id, "conflict", "This document has changed since it was opened."
        )
    except InvalidDraftError as err:
        connection.send_error(msg_id, "invalid_config", str(err))
    except NotEditableError as err:
        connection.send_error(msg_id, "not_editable", str(err))
    except ConfigStorageError as err:
        connection.send_error(msg_id, "storage_error", str(err))
