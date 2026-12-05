"""Folders a Home Assistant is allowed to use, and the actions on them.

Home Assistant's own file integration, set up the way a start sets it up,
with an allowlist and a configuration folder of the test's own.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
import os
from typing import TYPE_CHECKING, Any

from homeassistant.core import Context
from homeassistant.setup import async_setup_component
import pytest

from custom_components.spook.ectoplasms.file.services import delete, list as list_

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant, ServiceResponse

# What the files in these tests were last changed, unless a test says else.
CHANGED = datetime.fromisoformat("2026-11-01T12:00:00+00:00")


@dataclass(frozen=True, slots=True)
class Folders:
    """The folders of a test: what is allowed, what is not, and the config."""

    allowed: Path
    outside: Path
    config: Path


def put(folder: Path, name: str, *, changed: datetime = CHANGED, size: int = 3) -> Path:
    """Put a file of this many bytes in a folder, last changed then."""
    path = folder / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x" * size)
    os.utime(path, (changed.timestamp(), changed.timestamp()))
    return path


async def async_set_up(hass: HomeAssistant, config: Path, *allowed: Path) -> None:
    """Allow these folders, and set up the file integration and the actions."""
    hass.config.config_dir = str(config)
    hass.config.allowlist_external_dirs = {str(folder) for folder in allowed}
    assert await async_setup_component(hass, "file", {})

    assert list_.SpookService(hass).async_register()
    assert delete.SpookService(hass).async_register()


def make_folders(tmp_path: Path) -> Folders:
    """Make an allowed folder, one next to it that is not, and the config."""
    # Followed to where it really is, as Home Assistant compares them.
    root = tmp_path.resolve()
    made = Folders(root / "allowed", root / "outside", root / "config")
    for folder in (made.allowed, made.outside, made.config):
        folder.mkdir()

    return made


@pytest.fixture
async def folders(hass: HomeAssistant, tmp_path: Path) -> Folders:
    """Return the folders of a test, with only the allowed one allowed."""
    made = make_folders(tmp_path)
    await async_set_up(hass, made.config, made.allowed)
    return made


async def async_call(
    hass: HomeAssistant,
    service: str,
    user: MockUser,
    *,
    return_response: bool = True,
    **data: Any,
) -> ServiceResponse:
    """Call one of the file actions as this user."""
    return await hass.services.async_call(
        "file",
        service,
        data,
        blocking=True,
        return_response=return_response,
        context=Context(user_id=user.id),
    )
