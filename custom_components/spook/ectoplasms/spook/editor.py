"""One editor negotiation belongs to one connection and one load of Spook."""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import asdict, dataclass
from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from homeassistant.exceptions import Unauthorized
from homeassistant.helpers import config_validation as cv

from ...base.websocket import DATA_WEBSOCKET_COMMANDS, AbstractSpookWebSocketCommand
from ...writing.config_writing import (
    ConfigConflictError,
    ConfigStorageError,
)
from ...writing.managed_editor import (
    InvalidDraftError,
    ManagedEditor,
    NotEditableError,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

    from ...dashboards.editor import DashboardEditor

OPEN: Final = "spook/editor/open_automation"
SAVE: Final = "spook/editor/save_automation"
OPEN_SCRIPT: Final = "spook/editor/open_script"
SAVE_SCRIPT: Final = "spook/editor/save_script"
OPEN_DASHBOARD: Final = "spook/editor/open_dashboard"
SAVE_DASHBOARD: Final = "spook/editor/save_dashboard"
SCENARIOS: Final = "spook/editor/scenarios"
DRY_RUN: Final = "spook/editor/dry_run"
LINKED_RUNS: Final = "spook/editor/linked_runs"
ENTITY_RUNS: Final = "spook/editor/entity_runs"
TARGET_REGISTRY: Final = "spook/editor/target_registry"
STRUCTURE: Final = "spook/editor/structure"
PLATFORM_SCHEMA: Final = "spook/editor/platform_schema"
ACTION_SCHEMA: Final = "spook/editor/action_schema"
TEMPLATE_FUNCTIONS: Final = "spook/editor/template_functions"
ICONS: Final = "spook/editor/icons"
MDI_PATHS: Final = "spook/editor/mdi_paths"
_SESSION: Final = object()

EXPECTATION_SCHEMA: Final = vol.Any(
    {vol.Required("no_actions"): vol.All(bool, vol.In((True,)))},
    {
        vol.Required("action"): cv.entity_id,
        vol.Optional("target"): {vol.Required("entity_id"): cv.entity_id},
        vol.Optional("data"): {cv.slug: vol.Any(int, float, bool)},
    },
)


@dataclass(slots=True)
class _Session:
    """Home Assistant removes connection subscriptions on disconnect or revocation."""

    commands: object
    protocol: int

    def __call__(self) -> None:
        """Nothing else needs releasing when the connection drops this session."""


def negotiate(
    hass: HomeAssistant, connection: ActiveConnection, protocol: int | None
) -> list[str]:
    """Replace any previous negotiation, even if the new one failed."""
    connection.subscriptions.pop(_SESSION, None)
    if protocol is None:
        return []
    commands = hass.data[DATA_WEBSOCKET_COMMANDS]
    connection.subscriptions[_SESSION] = _Session(commands, protocol)
    capabilities = [
        capability
        for command, capability in (
            (OPEN, "automation.open"),
            (SAVE, "automation.save"),
            (OPEN_SCRIPT, "script.open"),
            (SAVE_SCRIPT, "script.save"),
            (OPEN_DASHBOARD, "dashboard.open"),
            (SAVE_DASHBOARD, "dashboard.save"),
            (MDI_PATHS, "mdi.paths"),
            ("spook/template/check", "template.check"),
            ("spook/template/format", "template.format"),
            (TEMPLATE_FUNCTIONS, "template.functions"),
            (ACTION_SCHEMA, "action.schema"),
            (PLATFORM_SCHEMA, "platform.schema"),
            (STRUCTURE, "yaml.structure"),
            (ENTITY_RUNS, "entity.runs"),
            (DRY_RUN, "dry.run"),
            (DRY_RUN, "dry.expect"),
            (SCENARIOS, "dry.scenarios"),
            (LINKED_RUNS, "linked.runs"),
            (TARGET_REGISTRY, "target.registry"),
            (ICONS, "icons.catalog"),
        )
        if command in commands
    ]
    if "spook/editor/inspect" in commands and "spook/editor/point" in commands:
        capabilities.extend(("editor.inspect", "editor.reveal"))
        if OPEN_SCRIPT in commands:
            capabilities.append("script.inspect")
        if "spook/editor/preview_card" in commands:
            capabilities.append("editor.preview_card")
    return capabilities


class _NegotiationRequiredError(Exception):
    """The editor and this load of Spook have no agreement."""


@contextmanager
def editor_request(
    hass: HomeAssistant, connection: ActiveConnection, msg_id: int
) -> Iterator[Callable[[], None]]:
    """Check access now and again at the point of use after waiting."""
    session = connection.subscriptions.get(_SESSION)

    def check() -> None:
        if not connection.user.is_admin:
            raise Unauthorized
        if (
            not isinstance(session, _Session)
            or connection.subscriptions.get(_SESSION) is not session
            or session.commands is not hass.data.get(DATA_WEBSOCKET_COMMANDS)
        ):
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


# pylint: disable-next=too-few-public-methods
class OpenCommand(AbstractSpookWebSocketCommand):
    """Open one existing UI-managed document."""

    editor: ManagedEditor | DashboardEditor
    identifier = "entity_id"
    schema = {
        vol.Required(identifier): vol.All(str, vol.Length(min=1)),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Require a compatible editor on the authenticated connection."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            document = await self.editor.async_open(hass, msg[self.identifier])
            check()
            connection.send_result(
                msg["id"], {**asdict(document), "ownership": "managed"}
            )


# pylint: disable-next=too-few-public-methods
class SaveCommand(AbstractSpookWebSocketCommand):
    """Save one existing UI-managed document."""

    editor: ManagedEditor | DashboardEditor
    schema = {
        vol.Required("key"): vol.All(str, vol.Length(min=1)),
        vol.Required("revision"): vol.All(str, vol.Length(min=1)),
        vol.Required("config"): dict,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Require a compatible editor on the authenticated connection."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            result = await self.editor.async_save(
                hass,
                msg["key"],
                msg["revision"],
                msg["config"],
                connection.context(msg),
                check_access=check,
            )
            connection.send_result(msg["id"], asdict(result))
