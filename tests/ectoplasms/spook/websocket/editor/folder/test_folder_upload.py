"""A file that takes more than one message: whole, or not there at all."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import timedelta
from hashlib import sha256
import threading
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.auth.const import GROUP_ID_READ_ONLY
from homeassistant.util.dt import utcnow

from custom_components.spook.ectoplasms.spook.websocket.editor.folder import (
    folder_upload,
)
from custom_components.spook.ectoplasms.spook.websocket.editor.folder.folder_upload import (
    MAX_SILENCE,
    MAX_UPLOADS,
)
from custom_components.spook.writing.config_folder_files import MAX_FILE
from pytest_homeassistant.common import async_fire_time_changed
from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask, refusal
from tests.writing.config_folder_home import everything

from .folder_requests import NEW, aside, begin, data, seen, settle, uploading

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

FILE = "www/new.txt"


async def test_upload(client: MockHAClientWebSocket, home: Path) -> None:
    """The file is there after the last step, and not before."""
    key = await begin(client, FILE)
    assert not (home / "www" / "new.txt").exists()
    await ask(client, uploading(add=key, offset=3, data=data("def")))
    result = (await ask(client, uploading(finish=key, expected=NEW)))["result"]
    assert result["hash"] == sha256(b"abcdef").hexdigest()
    assert (home / "www" / "new.txt").read_text("utf-8") == "abcdef"
    assert not aside(home)

    # It is over: nothing can be added or finished again.
    for command in (
        uploading(add=key, offset=6, data=data("x")),
        uploading(finish=key, expected=NEW),
        uploading(stop=key),
    ):
        assert (await ask(client, command))["result"] == {"refused": "gone"}


async def test_upload_over_a_file(client: MockHAClientWebSocket, home: Path) -> None:
    """What changed while a large file was on its way stays."""
    key = await begin(client, "www/floor.svg")
    await ask(client, uploading(add=key, offset=3, data=data("def")))
    (home / "www" / "floor.svg").write_text("<other/>", encoding="utf-8")
    finish = uploading(finish=key, expected=seen("<svg/>"))
    assert (await ask(client, finish))["result"] == {"refused": "changed"}
    assert (home / "www" / "floor.svg").read_text("utf-8") == "<other/>"
    assert not aside(home)


@pytest.mark.parametrize("offset", [0, 4])
async def test_part_missing(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path, offset: int
) -> None:
    """A part that is not the next one ends it."""
    before = everything(home)
    key = await begin(client, FILE)
    command = uploading(add=key, offset=offset, data=data("d"))
    assert (await ask(client, command))["result"] == {"refused": "changed"}
    await settle(hass, home)
    assert everything(home) == before


async def test_half(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path
) -> None:
    """Half a file never becomes one."""
    before = everything(home)
    finish = uploading(finish=await begin(client, FILE), expected=NEW)
    assert (await ask(client, finish))["result"] == {"refused": "changed"}
    await settle(hass, home)
    assert everything(home) == before


async def test_stop(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path
) -> None:
    """Somebody who cancels leaves nothing behind."""
    before = everything(home)
    stop = uploading(stop=await begin(client, FILE))
    assert (await ask(client, stop))["result"] == {"done": True}
    await settle(hass, home)
    assert everything(home) == before


async def test_connection_lost(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path
) -> None:
    """Nor does a connection that goes halfway."""
    before = everything(home)
    await begin(client, FILE)
    assert aside(home)
    await client.close()
    await settle(hass, home)
    assert everything(home) == before


async def test_silence(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path
) -> None:
    """Nor one that stays open without a word."""
    before = everything(home)
    await begin(client, FILE)
    async_fire_time_changed(hass, utcnow() + timedelta(seconds=MAX_SILENCE + 1))
    await settle(hass, home)
    assert everything(home) == before


@pytest.mark.parametrize("nothing", ["", "====", "="])
async def test_empty_part(client: MockHAClientWebSocket, nothing: str) -> None:
    """Sending nothing is no way to keep a place."""
    command = uploading(add=await begin(client, FILE), offset=3, data=nothing)
    answer = await ask(client, command)
    assert not answer["success"] or "refused" in answer["result"]


async def test_no_administrator_any_more(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path
) -> None:
    """Nor one of somebody who is no administrator any more halfway."""
    before = everything(home)
    key = await begin(client, FILE)
    user = next(user for user in await hass.auth.async_get_users() if user.is_admin)
    await hass.auth.async_update_user(user, group_ids=[GROUP_ID_READ_ONLY])

    for command in (
        uploading(add=key, offset=3, data=data("def")),
        uploading(finish=key, expected=NEW),
    ):
        assert await refusal(client, command) == "unauthorized"

    async_fire_time_changed(hass, utcnow() + timedelta(seconds=MAX_SILENCE + 1))
    await settle(hass, home)
    assert everything(home) == before


async def test_spook_unloads(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    editor_home: ConfigEntry,
    home: Path,
) -> None:
    """And so does Spook when it goes."""
    before = everything(home)
    await begin(client, FILE)
    assert await hass.config_entries.async_unload(editor_home.entry_id)
    await settle(hass, home)
    assert everything(home) == before


async def test_somebody_else(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    client: MockHAClientWebSocket,
) -> None:
    """An upload belongs to the connection it started on."""
    key = await begin(client, FILE)
    other = await hass_ws_client(hass)
    await ask(other, CHECK)
    for command in (
        uploading(add=key, offset=3, data=data("x")),
        uploading(finish=key, expected=NEW),
        uploading(stop=key),
    ):
        assert (await ask(other, command))["result"] == {"refused": "gone"}
    command = uploading(add=key, offset=3, data=data("def"))
    assert (await ask(client, command))["result"] == {"written": 6}
    await ask(client, uploading(stop=key))


async def test_limits(client: MockHAClientWebSocket) -> None:
    """A home takes a few files at a time, and none that is too large."""
    command = uploading(start="new.bin", size=MAX_FILE + 1)
    assert (await ask(client, command))["result"] == {"refused": "too_large"}

    keys = [await begin(client, f"new-{number}") for number in range(MAX_UPLOADS)]
    command = uploading(start="one-more", size=1)
    assert (await ask(client, command))["result"] == {"refused": "busy"}
    for key in keys:
        await ask(client, uploading(stop=key))
    result = (await ask(client, command))["result"]
    await ask(client, uploading(stop=result["upload"]))


async def test_limits_at_the_same_moment(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    home: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Uploads that start together do not all take the last place."""
    monkeypatch.setattr(folder_upload, "MAX_UPLOADS", 1)
    for name in ("one", "two"):
        await client.send_json_auto_id(uploading(start=name, size=1))
    results = [(await client.receive_json())["result"] for _ in range(2)]
    assert {"refused": "busy"} in results
    [key] = [result["upload"] for result in results if "upload" in result]
    await ask(client, uploading(stop=key))
    await settle(hass, home)
    assert not aside(home)


async def test_connection_lost_at_the_start(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    home: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A connection that goes while the disk is busy leaves nothing either."""
    begun, release = threading.Event(), threading.Event()
    start = folder_upload.start_draft

    def slowly(*args: Any) -> Any:
        """Start only after the connection is gone."""
        begun.set()
        release.wait(5)
        return start(*args)

    monkeypatch.setattr(folder_upload, "start_draft", slowly)
    before = everything(home)
    await client.send_json_auto_id(uploading(start="new.bin", size=1))
    await hass.async_add_executor_job(begun.wait, 5)
    await client.close()
    release.set()
    await hass.async_block_till_done(wait_background_tasks=True)
    await settle(hass, home)
    assert everything(home) == before
