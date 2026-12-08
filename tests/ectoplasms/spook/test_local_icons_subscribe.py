"""Tests for spook/local_icons/subscribe.

A dashboard that is open follows the `my:` icons through it, so a rename
in the panel, or a file dropped in the folder, draws without a reload.
"""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import async_fire_time_changed

from homeassistant.config_entries import ConfigEntryState
from homeassistant.util import dt as dt_util

from custom_components.spook.ectoplasms.spook.websocket.local_icons_subscribe import (
    SEND_AFTER,
)
from custom_components.spook.icons.local_icon_writing import (
    LocalIconChange,
    async_change_local_icon,
    async_delete_local_icon,
)

from tests.bare_spook_helpers import bare_spook
from tests.base.websocket_helpers import next_event, nothing_sent, subscribe_to_events

if TYPE_CHECKING:
    from pathlib import Path
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

SUBSCRIBE = "spook/local_icons/subscribe"

_BOAT = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M2 20h20l-3-6H5z"/></svg>'
_SHED = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M1 1z"/></svg>'
_BALL = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle r="1"/></svg>'
)

_BOAT_ICON = {"name": "boat", "path": "M2 20h20l-3-6H5z", "viewBox": "0 0 24 24"}
_SHED_ICON = {"name": "shed", "path": "M1 1z", "viewBox": "0 0 24 24"}


@pytest.fixture(name="folder")
def fixture_folder(hass: HomeAssistant, tmp_path: Path) -> Path:
    """Give the configuration a folder with a boat and a shed."""
    hass.config.config_dir = str(tmp_path)
    folder = tmp_path / "spook" / "icons"
    folder.mkdir(parents=True)
    (folder / "boat.svg").write_text(_BOAT, encoding="utf-8")
    (folder / "shed.svg").write_text(_SHED, encoding="utf-8")
    return folder


@pytest.fixture(name="set_up_spook")
def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
    folder: Path,
) -> Any:
    """Return what sets Spook up bare, with the folder in place."""
    _ = skip_dependency_setup, folder
    return bare_spook(hass, monkeypatch)


async def _wait_out(hass: HomeAssistant, seconds: float) -> None:
    """Let this much time go by, and what it set off run.

    The look at the folder every minute runs as a background task, which
    is only waited for when asked.
    """
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=seconds))
    await hass.async_block_till_done(wait_background_tasks=True)


async def test_every_user_follows_a_rename(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test a user without admin rights gets the set, and a rename after.

    A dashboard is seen by everybody. The old name comes along, so an icon
    with it keeps drawing.
    """
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)
    msg_id = await subscribe_to_events(client, SUBSCRIBE)

    assert await next_event(client, msg_id) == {"icons": [_BOAT_ICON, _SHED_ICON]}

    await async_change_local_icon(hass, "boat", LocalIconChange(new_name="sailboat"))
    await hass.async_block_till_done()

    # Not yet: a change waits a moment for the next one.
    assert await nothing_sent(client)

    await _wait_out(hass, SEND_AFTER)

    assert await next_event(client, msg_id) == {
        "icons": [
            {**_BOAT_ICON, "name": "sailboat", "aliases": ["boat"]},
            _SHED_ICON,
        ]
    }
    assert await nothing_sent(client)


async def test_changes_close_together_are_one_event(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a few writes in a row send the set once, as it is after them."""
    await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await subscribe_to_events(client, SUBSCRIBE)
    await next_event(client, msg_id)

    await async_change_local_icon(hass, "boat", LocalIconChange(keywords=("sea",)))
    await async_delete_local_icon(hass, "shed")
    await hass.async_block_till_done()
    await _wait_out(hass, SEND_AFTER)

    assert await next_event(client, msg_id) == {
        "icons": [{**_BOAT_ICON, "keywords": ["sea"]}]
    }
    assert await nothing_sent(client)


async def test_a_file_dropped_in_the_folder_is_sent(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    folder: Path,
) -> None:
    """Test a file put there by hand is sent after the next look.

    One that cannot be used changes nothing a page draws, and sends
    nothing.
    """
    await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await subscribe_to_events(client, SUBSCRIBE)
    await next_event(client, msg_id)

    await hass.async_add_executor_job((folder / "ball.svg").write_text, _BALL, "utf-8")
    await _wait_out(hass, timedelta(minutes=1).total_seconds())
    await _wait_out(hass, timedelta(minutes=1).total_seconds() + SEND_AFTER)

    assert await nothing_sent(client)

    await hass.async_add_executor_job(
        (folder / "anchor.svg").write_text,
        _BOAT.replace("M2 20", "M3 21"),
        "utf-8",
    )
    await _wait_out(hass, timedelta(minutes=2).total_seconds())
    await _wait_out(hass, timedelta(minutes=2).total_seconds() + SEND_AFTER)

    assert await next_event(client, msg_id) == {
        "icons": [
            {**_BOAT_ICON, "name": "anchor", "path": "M3 21h20l-3-6H5z"},
            _BOAT_ICON,
            _SHED_ICON,
        ]
    }


async def test_an_unload_ends_it_and_says_so(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test unloading Spook sends a last event, and the subscription ends.

    Set up again, a new subscription gets the whole set, the way a page
    that subscribes again does.
    """
    entry = await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await subscribe_to_events(client, SUBSCRIBE)
    await next_event(client, msg_id)

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.NOT_LOADED

    assert await next_event(client, msg_id) == {"not_loaded": True}

    await client.send_json_auto_id({"type": SUBSCRIBE})
    response = await client.receive_json()
    assert response["error"]["code"] == "not_loaded"

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    new_id = await subscribe_to_events(client, SUBSCRIBE)

    assert await next_event(client, new_id) == {"icons": [_BOAT_ICON, _SHED_ICON]}
    assert await nothing_sent(client)
