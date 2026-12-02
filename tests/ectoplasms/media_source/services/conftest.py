"""My media of a Home Assistant, and the actions that list and delete in it.

Home Assistant's own media source, set up the way a start sets it up, on
media folders of the test's own.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import datetime
import os
from typing import TYPE_CHECKING, Any

from homeassistant.core import Context
from homeassistant.setup import async_setup_component
import pytest

from custom_components.spook.ectoplasms.media_source.services import (
    delete_media,
    list_media,
)

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant, ServiceResponse

# What the files in these tests were last changed, unless a test says else.
CHANGED = datetime.fromisoformat("2026-11-01T12:00:00+00:00")


def media_id(path: str) -> str:
    """Return the media source ID of a path in My media."""
    return f"media-source://media_source/{path}"


def put(folder: Path, name: str, *, changed: datetime = CHANGED, size: int = 3) -> Path:
    """Put a file of this many bytes in a folder, last changed then."""
    path = folder / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x" * size)
    os.utime(path, (changed.timestamp(), changed.timestamp()))
    return path


async def async_set_up(hass: HomeAssistant, media_dirs: dict[str, Path]) -> None:
    """Set up the media source on these media folders, and the actions."""
    hass.config.media_dirs = {
        media_dir: str(path) for media_dir, path in media_dirs.items()
    }
    assert await async_setup_component(hass, "media_source", {})

    assert list_media.SpookService(hass).async_register()
    assert delete_media.SpookService(hass).async_register()


@pytest.fixture
async def media(hass: HomeAssistant, tmp_path: Path) -> Path:
    """Return the one media folder, `local`, with the actions set up."""
    folder = tmp_path / "media"
    folder.mkdir()
    await async_set_up(hass, {"local": folder})
    return folder


async def async_call(
    hass: HomeAssistant,
    service: str,
    user: MockUser,
    *,
    return_response: bool = True,
    **data: Any,
) -> ServiceResponse:
    """Call one of the media source actions as this user."""
    return await hass.services.async_call(
        "media_source",
        service,
        data,
        blocking=True,
        return_response=return_response,
        context=Context(user_id=user.id),
    )
