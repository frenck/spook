"""Report managed document ownership without exposing their configuration."""

from __future__ import annotations

from contextlib import suppress
from pathlib import PurePosixPath
from typing import TYPE_CHECKING, Any, override

from homeassistant.components.blueprint import CONF_USE_BLUEPRINT
from homeassistant.const import CONF_PATH
from homeassistant.helpers import entity_registry as er, label_registry as lr
from homeassistant.helpers.entity_component import DATA_INSTANCES

from ......base.websocket import AbstractSpookWebSocketCommand
from ......writing.config_writing import ConfigStorageError
from ......writing.managed_editor import AUTOMATIONS, SCENES, SCRIPTS, NotEditableError
from ....editor.session import OWNERSHIP, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

    from ......writing.managed_editor import ManagedEditor


def _row(
    entity_id: str, ownership: str, path: object, key: str | None
) -> dict[str, str]:
    """Only share relative blueprint names, never host paths or inputs."""
    row = {"entity_id": entity_id, "ownership": ownership}
    if (
        isinstance(path, str)
        and path.endswith((".yaml", ".yml"))
        and not path.startswith("/")
        and ".." not in PurePosixPath(path).parts
    ):
        row["blueprint_path"] = path
    if key and entity_id.startswith("script."):
        row["script_key"] = key
    elif key and entity_id.startswith("scene."):
        row["scene_key"] = key
    return row


async def _ownership(
    hass: HomeAssistant, editor: ManagedEditor
) -> list[dict[str, str]]:
    """Match the editor index first, then include loaded hand-written entities."""
    managed, stored_keys = await editor.async_index(hass)
    rows = []
    for entity_id, (key, config) in managed.items():
        blueprint = config.get(CONF_USE_BLUEPRINT)
        path = blueprint.get(CONF_PATH) if isinstance(blueprint, dict) else None
        rows.append(_row(entity_id, "managed", path, key))

    if component := hass.data.get(DATA_INSTANCES, {}).get(editor.kind.domain):
        for entity in component.entities:
            if (
                entity.entity_id in managed
                or entity.unique_id in stored_keys
                or entity.platform.platform_name != editor.kind.platform
            ):
                continue
            if editor is SCENES and getattr(entity, "from_service", True):
                continue
            path = None if editor is SCENES else entity.referenced_blueprint
            rows.append(_row(entity.entity_id, "file", path, entity.unique_id))
    return rows


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """List ownership for a negotiated administrator session."""

    command = OWNERSHIP
    admin_only = True
    schema = {}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Leave ownership unknown when the editor cannot verify its file."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            rows: list[dict[str, Any]] = []
            for editor in (AUTOMATIONS, SCRIPTS, SCENES):
                with suppress(NotEditableError, ConfigStorageError):
                    rows.extend(await _ownership(hass, editor))
            entities = er.async_get(hass)
            labels = lr.async_get(hass)
            for row in rows:
                if entry := entities.async_get(row["entity_id"]):
                    names = sorted(
                        label.name
                        for key in entry.labels
                        if (label := labels.async_get_label(key))
                    )
                    if names:
                        row["labels"] = names
            check()
            connection.send_result(msg["id"], rows)
