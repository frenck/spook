"""Read only YAML files explicitly shared by this home's operator."""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......writing.shared_yaml import list_shared, read_shared
from ......writing.shared_yaml_policy import safe_to_share
from ....editor.session import SHARED_YAML, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


def _read(root: Path, path: str) -> str | None:
    """Check the exact text that will be sent without expanding any YAML."""
    text = read_shared(root, path)
    return text if text is not None and safe_to_share(text) else None


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """List operator-approved paths or read one approved file."""

    command = SHARED_YAML
    admin_only = True
    schema = {vol.Optional("path"): vol.All(str, vol.Length(min=1, max=240))}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Check the administrator session on both sides of the file operation."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            root = Path(hass.config.config_dir)
            if "path" not in msg:
                files = await hass.async_add_executor_job(list_shared, root)
                check()
                connection.send_result(msg["id"], {"files": files})
                return
            text = await hass.async_add_executor_job(_read, root, msg["path"])
            check()
            if text is None:
                connection.send_error(msg["id"], "not_found", "File unavailable.")
                return
            connection.send_result(msg["id"], {"text": text})
