"""Shared WebSocket operations for revisioned editor documents."""

from __future__ import annotations

from dataclasses import asdict
from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ....base.websocket import AbstractSpookWebSocketCommand
from .session import editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

    from ....dashboards.editor import DashboardEditor
    from ....writing.managed_editor import ManagedEditor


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
