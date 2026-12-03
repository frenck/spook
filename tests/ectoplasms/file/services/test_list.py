"""Tests for the file.list action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import datetime, timedelta
import os
import threading
from typing import TYPE_CHECKING, Any

from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
import pytest

from custom_components.spook.ectoplasms.file.services import list as list_

from .conftest import CHANGED, async_call, async_set_up, put

if TYPE_CHECKING:
    from pathlib import Path

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import Folders


def at(days: float) -> datetime:
    """Return the time so many days after the files were last changed."""
    return CHANGED + timedelta(days=days)


def paths(response: object, folder: Path) -> list[str]:
    """Return the paths of the files in a response, from a folder, in order."""
    assert isinstance(response, dict)
    return [os.path.relpath(listed["path"], folder) for listed in response["files"]]


async def test_lists_a_folder_oldest_first(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """Each file, oldest first, with its full path, ready for the delete."""
    exports = folders.allowed / "nvr-exports"
    put(exports, "front.mp4", changed=at(3), size=1024)
    put(exports, "notes.txt", changed=at(5), size=2048)
    put(exports, "back.jpg", changed=at(1), size=10)
    # A folder is not a file, and what is in it is not asked for.
    put(exports / "older", "old.mp4", changed=at(0))

    response = await async_call(hass, "list", hass_admin_user, path=str(exports))

    assert response == {
        "files": [
            {
                "path": str(exports / "back.jpg"),
                "name": "back.jpg",
                "size": 10,
                "modified": "2026-11-02T12:00:00+00:00",
            },
            {
                "path": str(exports / "front.mp4"),
                "name": "front.mp4",
                "size": 1024,
                "modified": "2026-11-04T12:00:00+00:00",
            },
            {
                "path": str(exports / "notes.txt"),
                "name": "notes.txt",
                "size": 2048,
                "modified": "2026-11-06T12:00:00+00:00",
            },
        ]
    }


async def test_recursive_lists_the_folders_inside(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """All the way down, but past nothing hidden."""
    allowed = folders.allowed
    put(allowed, "top.mp4", changed=at(4))
    put(allowed / "front", "one.mp4", changed=at(2))
    put(allowed / "front" / "2026", "two.mp4", changed=at(3))
    put(allowed / ".stversions", "one.mp4", changed=at(1))
    put(allowed / "front", ".stignore", changed=at(1))

    flat = await async_call(hass, "list", hass_admin_user, path=str(allowed))
    recursive = await async_call(
        hass, "list", hass_admin_user, path=str(allowed), recursive=True
    )

    assert paths(flat, allowed) == ["top.mp4"]
    assert paths(recursive, allowed) == [
        "front/one.mp4",
        "front/2026/two.mp4",
        "top.mp4",
    ]


async def test_pattern(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """Only the names that fit, in any case, also in the folders inside."""
    allowed = folders.allowed
    put(allowed, "front.mp4", changed=at(1))
    put(allowed, "BACK.MP4", changed=at(2))
    put(allowed, "front.jpg", changed=at(3))
    put(allowed / "2026", "garden.mp4", changed=at(4))
    put(allowed / "clips.mp4", "inside.txt", changed=at(5))

    response = await async_call(
        hass,
        "list",
        hass_admin_user,
        path=str(allowed),
        pattern="*.mp4",
        recursive=True,
    )

    assert paths(response, allowed) == ["front.mp4", "BACK.MP4", "2026/garden.mp4"]


async def test_older_than(
    hass: HomeAssistant,
    folders: Folders,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
) -> None:
    """Only what last changed longer ago than that."""
    freezer.move_to(at(40))
    put(folders.allowed, "old.mp4", changed=at(0))
    put(folders.allowed, "two_weeks.mp4", changed=at(26))
    put(folders.allowed, "new.mp4", changed=at(35))

    response = await async_call(
        hass,
        "list",
        hass_admin_user,
        path=str(folders.allowed),
        older_than={"days": 14},
    )

    assert paths(response, folders.allowed) == ["old.mp4"]


async def test_links_are_not_listed(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """Not to a file, nor to a folder, in or out: the delete refuses them."""
    allowed = folders.allowed
    inside = put(allowed / "real", "kept.mp4")
    (allowed / "linked.mp4").symlink_to(inside)
    (allowed / "secret.mp4").symlink_to(put(folders.outside, "secret.mp4"))
    (allowed / "elsewhere").symlink_to(folders.outside, target_is_directory=True)
    (allowed / "dead.mp4").symlink_to(allowed / "nothing.mp4")

    response = await async_call(
        hass, "list", hass_admin_user, path=str(allowed), recursive=True
    )

    assert paths(response, allowed) == ["real/kept.mp4"]


async def test_a_link_to_a_folder_inside_is_that_folder(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """Named, a link to an allowed folder lists that folder, where it is."""
    real = folders.allowed / "nvr" / "2026"
    put(real, "front.mp4")
    (folders.allowed / "current").symlink_to(real, target_is_directory=True)

    response = await async_call(
        hass, "list", hass_admin_user, path=str(folders.allowed / "current")
    )

    assert isinstance(response, dict)
    assert [listed["path"] for listed in response["files"]] == [str(real / "front.mp4")]


@pytest.mark.parametrize(
    ("path", "translation_key"),
    [
        ("outside", "file_path_not_allowed"),
        ("allowed/../outside", "file_path_not_allowed"),
        ("allowed/escape", "file_path_not_allowed"),
        ("allowed/escape/inner", "file_path_not_allowed"),
        ("relative", "file_path_not_absolute"),
    ],
    ids=["outside", "climbing out", "a link out", "through a link out", "relative"],
)
async def test_outside_the_allowed_folders_is_refused(
    hass: HomeAssistant,
    folders: Folders,
    path: str,
    translation_key: str,
    hass_admin_user: MockUser,
) -> None:
    """Home Assistant's own check, links and `..` followed to where they lead."""
    put(folders.outside / "inner", "secret.mp4")
    (folders.allowed / "escape").symlink_to(folders.outside, target_is_directory=True)
    given = "allowed" if path == "relative" else str(folders.allowed.parent / path)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "list", hass_admin_user, path=given)

    assert raised.value.translation_key == translation_key
    assert raised.value.translation_placeholders == {"path": given}


async def _allow_the_config_folder(hass: HomeAssistant, folders: Folders) -> None:
    """Allow the configuration folder, and `www` in it, as people do."""
    put(folders.config, "secrets.yaml")
    put(folders.config / ".storage", "core.entity_registry")
    put(folders.config / "www" / "snapshots", "front.jpg")
    await async_set_up(
        hass,
        folders.config,
        folders.allowed,
        folders.config,
        folders.config / "www",
        folders.config / ".storage",
    )


@pytest.mark.parametrize("path", ["", ".storage", "custom_components"])
async def test_the_config_folder_is_refused(
    hass: HomeAssistant, folders: Folders, path: str, hass_admin_user: MockUser
) -> None:
    """Allowed by Home Assistant, still not listed: only `www` by its name."""
    await _allow_the_config_folder(hass, folders)
    (folders.config / "custom_components").mkdir()
    given = str(folders.config / path) if path else str(folders.config)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "list", hass_admin_user, path=given)

    assert raised.value.translation_key == "file_path_in_config"

    www = await async_call(
        hass, "list", hass_admin_user, path=str(folders.config / "www"), recursive=True
    )
    assert paths(www, folders.config) == ["www/snapshots/front.jpg"]


async def test_a_folder_above_the_config_folder_leaves_it_out(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """All the way down from above, only what is allowed in there shows."""
    await _allow_the_config_folder(hass, folders)
    put(folders.config, "configuration.yaml.mp4")
    put(folders.config / "tts", "cached.mp3")
    put(folders.allowed, "export.mp4")
    root = folders.config.parent
    await async_set_up(hass, folders.config, root, folders.config / "www")

    response = await async_call(
        hass, "list", hass_admin_user, path=str(root), recursive=True
    )

    assert sorted(paths(response, root)) == [
        "allowed/export.mp4",
        "config/www/snapshots/front.jpg",
    ]


@pytest.mark.parametrize("path", ["nowhere", "file.mp4"], ids=["missing", "a file"])
async def test_not_a_folder_is_refused(
    hass: HomeAssistant, folders: Folders, path: str, hass_admin_user: MockUser
) -> None:
    """A folder that is not there, or is a file, is said so."""
    put(folders.allowed, "file.mp4")
    given = str(folders.allowed / path)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "list", hass_admin_user, path=given)

    assert raised.value.translation_key == "file_not_a_folder"
    assert raised.value.translation_placeholders == {"path": given}


@pytest.mark.skipif(os.geteuid() == 0, reason="root reads every folder")
async def test_a_folder_it_may_not_read_is_an_error(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """Not a list that is short without a word: the folder is named."""
    locked = folders.allowed / "front"
    put(locked / "2026", "one.mp4")
    locked.chmod(0)

    try:
        with pytest.raises(HomeAssistantError) as raised:
            await async_call(
                hass, "list", hass_admin_user, path=str(folders.allowed), recursive=True
            )
    finally:
        locked.chmod(0o755)

    assert raised.value.translation_key == "file_read_failed"
    assert raised.value.translation_placeholders["path"] == str(locked)


@pytest.mark.skipif(os.geteuid() == 0, reason="root looks into every folder")
async def test_a_folder_it_may_read_but_not_look_into_is_an_error(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """Its names can be read, its files not: an error, not an empty list."""
    locked = folders.allowed / "front"
    put(locked, "one.mp4")
    locked.chmod(0o444)

    try:
        with pytest.raises(HomeAssistantError) as raised:
            await async_call(
                hass, "list", hass_admin_user, path=str(folders.allowed), recursive=True
            )
    finally:
        locked.chmod(0o755)

    assert raised.value.translation_key == "file_read_failed"
    assert raised.value.translation_placeholders["path"] == str(locked / "one.mp4")


@pytest.mark.skipif(os.geteuid() == 0, reason="root reads every folder")
async def test_does_not_go_into_the_config_folder(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """A folder in there it may not read is not its business: `www` still lists."""
    root = folders.config.parent
    put(folders.config / "www" / "snapshots", "front.jpg")
    locked = folders.config / "custom_components" / "locked"
    put(locked, "secret.mp4")
    locked.chmod(0)
    await async_set_up(hass, folders.config, root, folders.config / "www")

    try:
        response = await async_call(
            hass, "list", hass_admin_user, path=str(root), recursive=True
        )
    finally:
        locked.chmod(0o755)

    assert paths(response, root) == ["config/www/snapshots/front.jpg"]


async def test_storage_moved_out_with_a_link_is_not_listed(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """`.storage` on another disk, with everything above it allowed: still not."""
    root = folders.config.parent
    registry = put(root / "ha-storage", "core.entity_registry")
    (folders.config / ".storage").symlink_to(registry.parent, target_is_directory=True)
    put(folders.allowed, "export.mp4")
    await async_set_up(hass, folders.config, root)

    response = await async_call(
        hass, "list", hass_admin_user, path=str(root), recursive=True
    )

    assert paths(response, root) == ["allowed/export.mp4"]

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "list", hass_admin_user, path=str(root / "ha-storage"))

    assert raised.value.translation_key == "file_path_in_config"


@pytest.mark.skipif(os.geteuid() == 0, reason="root reads every folder")
async def test_an_allowed_folder_in_storage_opens_nothing(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """`.storage` moved to a folder that is not hidden, one in it allowed.

    The walk still does not go in there: the folder in it it may not read
    does not stop the list, and nothing in there is listed.
    """
    root = folders.config.parent
    storage = folders.config / "storage-real"
    put(storage, "core.entity_registry")
    locked = storage / "sub"
    put(locked, "secret.mp4")
    (folders.config / ".storage").symlink_to(storage, target_is_directory=True)
    put(folders.config / "www", "front.jpg")
    locked.chmod(0)
    await async_set_up(hass, folders.config, root, folders.config / "www", locked)

    try:
        response = await async_call(
            hass, "list", hass_admin_user, path=str(root), recursive=True
        )
    finally:
        locked.chmod(0o755)

    assert paths(response, root) == ["config/www/front.jpg"]


async def test_touches_the_disk_off_the_event_loop(
    hass: HomeAssistant,
    folders: Folders,
    monkeypatch: pytest.MonkeyPatch,
    hass_admin_user: MockUser,
) -> None:
    """A big folder read on the event loop would stall all of Home Assistant."""
    put(folders.allowed / "front", "one.mp4")
    loop_thread = threading.get_ident()
    # Only the test's own folders: coverage and the like look around too.
    root = str(folders.allowed.parent)

    def off_the_loop(name: str) -> None:
        original = getattr(os, name)

        def _checked(path: Any, *args: Any, **kwargs: Any) -> Any:
            if str(path).startswith(root):
                assert threading.get_ident() != loop_thread, f"{name} on the loop"
            return original(path, *args, **kwargs)

        monkeypatch.setattr(os, name, _checked)

    for name in ("scandir", "stat", "lstat"):
        off_the_loop(name)

    response = await async_call(
        hass, "list", hass_admin_user, path=str(folders.allowed), recursive=True
    )

    assert paths(response, folders.allowed) == ["front/one.mp4"]


async def test_refused_for_a_non_admin(
    hass: HomeAssistant, folders: Folders, hass_read_only_user: MockUser
) -> None:
    """Outside My media, Home Assistant shows a file to admins only."""
    put(folders.allowed, "export.mp4")

    with pytest.raises(Unauthorized):
        await async_call(hass, "list", hass_read_only_user, path=str(folders.allowed))


async def test_waits_for_the_file_integration(hass: HomeAssistant) -> None:
    """Without the file integration, there is no action yet."""
    assert not list_.SpookService(hass).async_register()
    assert not hass.services.has_service("file", "list")
