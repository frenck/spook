"""Shared WebSocket operations for revisioned editor documents."""

from __future__ import annotations

from dataclasses import asdict
from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.helpers import entity_registry as er

from ....base.websocket import AbstractSpookWebSocketCommand
from ....writing import config_writing
from ....writing.last_writes import Writer, last_write, writing_as
from ....writing.managed_editor import AUTOMATIONS, SCRIPTS, NotEditableError
from .session import editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

    from ....dashboards.editor import DashboardEditor
    from ....writing.managed_editor import ManagedEditor


def document_editor(entity_id: str) -> ManagedEditor:
    """Only managed automations and scripts have editable registry assignments."""
    for editor in (AUTOMATIONS, SCRIPTS):
        if entity_id.startswith(editor.kind.domain + "."):
            return editor
    raise NotEditableError(entity_id)


async def document_entry(
    hass: HomeAssistant, entity_id: str
) -> tuple[dict[str, str], er.RegistryEntry]:
    """Bind registry assignments to the managed document and its revision."""
    document = await document_editor(entity_id).async_open(hass, entity_id)
    entry = er.async_get(hass).async_get(entity_id)
    if entry is None or entry.unique_id != document.key:
        raise config_writing.ConfigConflictError
    return {
        "entity_id": entity_id,
        "key": document.key,
        "revision": document.revision,
        "registry_id": entry.id,
    }, entry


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
            answer = {**asdict(document), "ownership": "managed"}
            if (written := last_write(hass, document.revision)) is not None:
                answer["written"] = asdict(written)
            connection.send_result(msg["id"], answer)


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
            with writing_as(Writer.VSCODE):
                result = await self.editor.async_save(
                    hass,
                    msg["key"],
                    msg["revision"],
                    msg["config"],
                    connection.context(msg),
                    check_access=check,
                )
            connection.send_result(msg["id"], asdict(result))


# pylint: disable-next=too-few-public-methods
class CreateCommand(AbstractSpookWebSocketCommand):
    """Create one UI-managed document with a server-assigned identity."""

    editor: ManagedEditor
    schema = {vol.Required("config"): dict}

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
            result = await self.editor.async_create(
                hass, msg["config"], connection.context(msg), check_access=check
            )
            connection.send_result(msg["id"], asdict(result))


# pylint: disable-next=too-few-public-methods
class DeleteCommand(AbstractSpookWebSocketCommand):
    """Delete only the stored revision the editor confirmed."""

    editor: ManagedEditor | DashboardEditor
    schema = {
        vol.Required("key"): vol.All(str, vol.Length(min=1)),
        vol.Required("revision"): vol.All(str, vol.Length(min=1)),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Check the editor session before and during the write."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            result = await self.editor.async_delete(
                hass, msg["key"], msg["revision"], check_access=check
            )
            connection.send_result(msg["id"], asdict(result))
