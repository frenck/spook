"""Read or update YAML files explicitly shared by this home's operator."""

from __future__ import annotations

import asyncio
from functools import partial
from hashlib import sha256
from pathlib import Path
from threading import Lock
from typing import TYPE_CHECKING, Any, override

from lru import LRU
import voluptuous as vol

from homeassistant.util.hass_dict import HassKey

from ......base.websocket import AbstractSpookWebSocketCommand
from ......writing.config_writing import kind_of, mutation_lock, writing
from ......writing.shared_yaml import (
    list_shared,
    manage_workspace,
    read_shared,
    save_workspace,
    workspace_grants,
)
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

# The watcher and editor often read identical content. Keep only successful
# policy decisions, keyed by the exact bytes and both policy switches. The
# lock protects the LRU across executor threads without serializing parsing.
_APPROVED: LRU = LRU(256)
_APPROVED_LOCK = Lock()


def _read(root: Path, path: str, *, workspace: bool = False) -> str | None:
    """Check the exact text that will be sent without expanding any YAML."""
    text = read_shared(root, path, workspace=workspace)
    if text is None:
        return None
    jinja = path.endswith(".jinja")
    key = (sha256(text.encode()).digest(), workspace, jinja)
    with _APPROVED_LOCK:
        if _APPROVED.get(key):
            return text
    if not safe_to_share(text, workspace=workspace, jinja=jinja):
        return None
    with _APPROVED_LOCK:
        _APPROVED[key] = True
    return text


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
    """List, read or update individually approved files."""

    command = SHARED_YAML
    admin_only = True
    schema = {
        vol.Optional("workspace"): bool,
        vol.Optional("include_revisions"): bool,
        vol.Exclusive("change", "mutation"): vol.Any(
            {vol.Required("mkdir"): True},
            {
                vol.Required("rmdir"): True,
                vol.Required("revision"): vol.All(str, vol.Match(r"^[0-9a-f]{64}$")),
            },
            {vol.Required("create"): vol.All(str, vol.Length(max=524288))},
            {
                vol.Required("revision"): vol.All(str, vol.Match(r"^[0-9a-f]{64}$")),
                vol.Required("delete"): True,
            },
            {
                vol.Required("revision"): vol.All(str, vol.Match(r"^[0-9a-f]{64}$")),
                vol.Required("rename"): vol.All(str, vol.Length(min=1, max=240)),
            },
        ),
        vol.Exclusive("save", "mutation"): {
            vol.Required("revision"): vol.All(str, vol.Match(r"^[0-9a-f]{64}$")),
            vol.Required("text"): vol.All(str, vol.Length(max=524288)),
        },
        vol.Optional("path"): vol.All(str, vol.Length(min=1, max=240)),
    }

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
            workspace = msg.get("workspace", False)
            if "save" in msg or "change" in msg:
                if not workspace or "path" not in msg:
                    connection.send_error(
                        msg["id"], "invalid_format", "Select a workspace file."
                    )
                    return
                path = msg["path"]
                kind = next(
                    (
                        k
                        for k in map(kind_of, ("automation", "scene", "script"))
                        if k.file == path
                    ),
                    None,
                )
                lock = mutation_lock(hass, kind) if kind else writing(hass)
                try:
                    async with lock:
                        if "change" in msg:
                            revision = await _in_turn(
                                hass,
                                check,
                                manage_workspace,
                                root,
                                path,
                                msg["change"],
                                check,
                            )
                        else:
                            revision = await _in_turn(
                                hass,
                                check,
                                save_workspace,
                                root,
                                path,
                                msg["save"]["revision"],
                                msg["save"]["text"],
                                check,
                            )
                except ValueError:
                    connection.send_error(
                        msg["id"],
                        "not_editable",
                        "Check the file's write permission and file content.",
                    )
                    return
                connection.send_result(msg["id"], {"revision": revision})
                return
            if workspace and "path" not in msg:
                connection.send_result(
                    msg["id"],
                    await _in_turn(
                        hass,
                        check,
                        partial(
                            workspace_grants,
                            include_revisions=msg.get("include_revisions", False),
                        ),
                        root,
                    ),
                )
                return
            if "path" not in msg:
                files = await _in_turn(
                    hass,
                    check,
                    list_shared,
                    root,
                )
                connection.send_result(msg["id"], {"files": files})
                return

            text = await _in_turn(
                hass,
                check,
                partial(_read, workspace=True) if workspace else _read,
                root,
                msg["path"],
            )
            if text is None:
                connection.send_error(msg["id"], "not_found", "File unavailable.")
                return
            connection.send_result(msg["id"], {"text": text})
