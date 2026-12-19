"""Read only YAML files explicitly shared by this home's operator."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.util.hass_dict import HassKey

from ......base.websocket import AbstractSpookWebSocketCommand
from ......writing.shared_yaml import list_shared, read_shared
from ......writing.shared_yaml_policy import safe_to_share
from ....editor.session import SHARED_YAML, editor_request

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

# Each read or listing takes a thread of the executor. A few at a time per
# home is plenty for an editor, and keeps a busy socket from taking them all.
SHARED_YAML_AT_A_TIME = 2
DATA_SHARED_YAML_TURNS: HassKey[asyncio.Semaphore] = HassKey(
    "spook_editor_shared_yaml_turns"
)


def _read(root: Path, path: str) -> str | None:
    """Check the exact text that will be sent without expanding any YAML."""
    text = read_shared(root, path)
    return text if text is not None and safe_to_share(text) else None


async def _in_turn[ResultT](
    hass: HomeAssistant,
    check: Callable[[], None],
    job: Callable[..., ResultT],
    *args: Any,
) -> ResultT:
    """Run a job in the executor once this home has a turn free for it."""
    turns = hass.data.setdefault(
        DATA_SHARED_YAML_TURNS, asyncio.Semaphore(SHARED_YAML_AT_A_TIME)
    )
    async with turns:
        # The session may have ended while this request waited its turn.
        check()
        result = await hass.async_add_executor_job(job, *args)

    check()
    return result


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
                files = await _in_turn(hass, check, list_shared, root)
                connection.send_result(msg["id"], {"files": files})
                return

            text = await _in_turn(hass, check, _read, root, msg["path"])
            if text is None:
                connection.send_error(msg["id"], "not_found", "File unavailable.")
                return
            connection.send_result(msg["id"], {"text": text})
