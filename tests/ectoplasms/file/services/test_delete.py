"""Tests for the file.delete action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import os
import threading
from typing import TYPE_CHECKING, Any

from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.file.services import delete

from .conftest import async_call, async_set_up, put

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import Folders


async def test_deletes_a_file(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """Gone from the folder, and the response says so."""
    export = put(folders.allowed / "nvr-exports", "front.mp4")
    kept = put(folders.allowed / "nvr-exports", "back.mp4")

    response = await async_call(hass, "delete", hass_admin_user, path=str(export))

    assert response == {"deleted": [str(export)], "not_found": []}
    assert not export.exists()
    assert kept.exists()


async def test_deletes_several_and_what_is_not_there_is_no_error(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """Each once, in the order given, and the missing ones are told apart."""
    first = put(folders.allowed, "first.mp4")
    second = put(folders.allowed, "second.mp4")
    gone = folders.allowed / "gone.mp4"
    in_no_folder = folders.allowed / "no-folder" / "gone.mp4"

    response = await async_call(
        hass,
        "delete",
        hass_admin_user,
        path=[str(second), str(gone), str(first), str(second), str(in_no_folder)],
    )

    assert response == {
        "deleted": [str(second), str(first)],
        "not_found": [str(gone), str(in_no_folder)],
    }
    assert not first.exists()
    assert not second.exists()


async def test_two_spellings_of_one_file_go_once(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """Deleted by the first spelling, and not also reported as not found."""
    export = put(folders.allowed, "front.mp4")
    (folders.allowed / "sub").mkdir()
    spellings = [
        str(export),
        f"{folders.allowed}/./front.mp4",
        f"{folders.allowed}/sub/../front.mp4",
    ]

    response = await async_call(hass, "delete", hass_admin_user, path=spellings)

    assert response == {"deleted": [str(export)], "not_found": []}
    assert not export.exists()


async def test_hard_links_are_each_their_own_file(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """Two names for the same data are two files: both go."""
    export = put(folders.allowed, "front.mp4")
    second = folders.allowed / "front-copy.mp4"
    second.hardlink_to(export)

    response = await async_call(
        hass, "delete", hass_admin_user, path=[str(export), str(second)]
    )

    assert response == {"deleted": [str(export), str(second)], "not_found": []}
    assert not second.exists()


@pytest.mark.skipif(os.geteuid() == 0, reason="root looks into every folder")
async def test_a_path_it_cannot_check_stops_all_of_it(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """Not knowing whether it is a file, nothing goes: also not the one before."""
    export = put(folders.allowed, "front.mp4")
    locked = folders.allowed / "locked"
    put(locked, "clip.mp4")
    locked.chmod(0o600)
    given = str(locked / "clip.mp4")

    try:
        with pytest.raises(HomeAssistantError) as raised:
            await async_call(hass, "delete", hass_admin_user, path=[str(export), given])
    finally:
        locked.chmod(0o755)

    assert raised.value.translation_key == "file_check_failed"
    assert raised.value.translation_placeholders == {
        "path": given,
        "error": "Permission denied",
    }
    assert export.exists()
    assert (locked / "clip.mp4").exists()


@pytest.mark.skipif(os.geteuid() == 0, reason="root reads every folder")
@pytest.mark.skipif(not hasattr(os, "O_PATH"), reason="holding needs O_PATH")
async def test_a_folder_it_may_not_list_still_deletes(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """Write and search is all a delete needs, not reading the folder."""
    drop = folders.allowed / "drop"
    export = put(drop, "front.mp4")
    drop.chmod(0o300)

    try:
        response = await async_call(hass, "delete", hass_admin_user, path=str(export))
    finally:
        drop.chmod(0o755)

    assert response == {"deleted": [str(export)], "not_found": []}
    assert not export.exists()


async def test_without_a_response(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """Deleted all the same."""
    export = put(folders.allowed, "front.mp4")

    response = await async_call(
        hass, "delete", hass_admin_user, return_response=False, path=str(export)
    )

    assert response is None
    assert not export.exists()


@pytest.mark.parametrize("folder", ["exports", ""], ids=["folder", "allowed folder"])
async def test_a_folder_is_refused_before_anything_goes(
    hass: HomeAssistant, folders: Folders, folder: str, hass_admin_user: MockUser
) -> None:
    """A folder stops all of it, also the file before it in the list."""
    export = put(folders.allowed / "exports", "front.mp4")
    given = str(folders.allowed / folder) if folder else str(folders.allowed)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "delete", hass_admin_user, path=[str(export), given])

    assert raised.value.translation_key == "file_not_a_file"
    assert raised.value.translation_placeholders == {"path": given}
    assert export.exists()


async def test_a_link_inside_is_refused_before_anything_goes(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """Neither the link nor what it points at goes, nor anything else."""
    export = put(folders.allowed, "front.mp4")
    target = put(folders.allowed / "real", "back.mp4")
    link = folders.allowed / "back.mp4"
    link.symlink_to(target)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "delete", hass_admin_user, path=[str(export), str(link)])

    assert raised.value.translation_key == "file_is_a_link"
    assert raised.value.translation_placeholders == {"path": str(link)}
    assert export.exists()
    assert link.is_symlink()
    assert target.exists()


async def test_a_file_through_a_linked_folder_inside_is_that_file(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """A link on the way, to an allowed folder, leads to the file in there."""
    real = folders.allowed / "nvr" / "2026"
    export = put(real, "front.mp4")
    current = folders.allowed / "current"
    current.symlink_to(real, target_is_directory=True)

    response = await async_call(
        hass, "delete", hass_admin_user, path=str(current / "front.mp4")
    )

    assert response == {"deleted": [str(current / "front.mp4")], "not_found": []}
    assert not export.exists()
    assert current.is_symlink()


@pytest.mark.parametrize(
    ("path", "translation_key"),
    [
        ("outside/secret.mp4", "file_path_not_allowed"),
        ("allowed/../outside/secret.mp4", "file_path_not_allowed"),
        ("allowed/secret.mp4", "file_path_not_allowed"),
        ("allowed/escape/secret.mp4", "file_path_not_allowed"),
        ("allowed/dead.mp4", "file_is_a_link"),
        ("relative", "file_path_not_absolute"),
    ],
    ids=[
        "outside",
        "climbing out",
        "a link out",
        "through a link out",
        "a dead link out",
        "relative",
    ],
)
async def test_outside_the_allowed_folders_is_refused_before_anything_goes(
    hass: HomeAssistant,
    folders: Folders,
    path: str,
    translation_key: str,
    hass_admin_user: MockUser,
) -> None:
    """Home Assistant's own check, links and `..` followed to where they lead."""
    export = put(folders.allowed, "front.mp4")
    secret = put(folders.outside, "secret.mp4")
    (folders.allowed / "secret.mp4").symlink_to(secret)
    (folders.allowed / "escape").symlink_to(folders.outside, target_is_directory=True)
    # Home Assistant only checks the folder of a path that is not there.
    (folders.allowed / "dead.mp4").symlink_to(folders.outside / "gone.mp4")
    given = (
        "outside/secret.mp4"
        if path == "relative"
        else str(folders.allowed.parent / path)
    )

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "delete", hass_admin_user, path=[str(export), given])

    assert raised.value.translation_key == translation_key
    assert raised.value.translation_placeholders == {"path": given}
    assert export.exists()
    assert secret.exists()
    assert (folders.allowed / "secret.mp4").is_symlink()
    assert (folders.allowed / "dead.mp4").is_symlink()


@pytest.mark.parametrize(
    "path",
    [
        "secrets.yaml",
        ".storage/core.entity_registry",
        "www/../secrets.yaml",
        "custom_components/spook/__init__.py",
    ],
    ids=["config folder", "storage", "climbing out of www", "a folder in it"],
)
async def test_the_config_folder_is_refused(
    hass: HomeAssistant, folders: Folders, path: str, hass_admin_user: MockUser
) -> None:
    """Allowed by Home Assistant, still not deleted: only `www` by its name.

    Not even with `.storage` itself in the allowlist.
    """
    config = folders.config
    put(config, "secrets.yaml")
    put(config / ".storage", "core.entity_registry")
    put(config / "custom_components" / "spook", "__init__.py")
    snapshot = put(config / "www" / "snapshots", "front.jpg")
    await async_set_up(
        hass, config, folders.allowed, config, config / "www", config / ".storage"
    )
    given = str(config / path)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "delete", hass_admin_user, path=[str(snapshot), given])

    assert raised.value.translation_key == "file_path_in_config"
    assert raised.value.translation_placeholders == {"path": given}
    assert (config / path).exists()
    assert snapshot.exists()

    response = await async_call(hass, "delete", hass_admin_user, path=str(snapshot))

    assert response == {"deleted": [str(snapshot)], "not_found": []}


@pytest.mark.parametrize(
    "path", ["config/.storage/core.entity_registry", "ha-storage/core.entity_registry"]
)
async def test_storage_moved_out_with_a_link_is_refused(
    hass: HomeAssistant, folders: Folders, path: str, hass_admin_user: MockUser
) -> None:
    """`.storage` on another disk, with everything above it allowed: still not."""
    root = folders.config.parent
    registry = put(root / "ha-storage", "core.entity_registry")
    (folders.config / ".storage").symlink_to(registry.parent, target_is_directory=True)
    await async_set_up(hass, folders.config, root)
    given = str(root / path)

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "delete", hass_admin_user, path=given)

    assert raised.value.translation_key == "file_path_in_config"
    assert registry.exists()


async def test_a_failure_leaves_the_rest_to_go(
    hass: HomeAssistant,
    folders: Folders,
    monkeypatch: pytest.MonkeyPatch,
    hass_admin_user: MockUser,
) -> None:
    """Every file is tried, and the error names the ones that stayed."""
    stuck = put(folders.allowed, "stuck.mp4")
    first = put(folders.allowed, "first.mp4")
    last = put(folders.allowed, "last.mp4")
    unlink = os.unlink

    def _unlink(path: str, *, dir_fd: int | None = None) -> None:
        if path == stuck.name:
            msg = "Permission denied"
            raise PermissionError(msg)
        unlink(path, dir_fd=dir_fd)

    monkeypatch.setattr(os, "unlink", _unlink)

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(
            hass, "delete", hass_admin_user, path=[str(first), str(stuck), str(last)]
        )

    assert raised.value.translation_key == "file_delete_failed"
    assert raised.value.translation_placeholders == {
        "failures": f"{stuck} (Permission denied)"
    }
    assert stuck.exists()
    assert not first.exists()
    assert not last.exists()


@pytest.mark.parametrize("became", ["folder", "link"])
async def test_a_file_that_is_no_longer_one_at_the_delete_stays(
    hass: HomeAssistant,
    folders: Folders,
    became: str,
    monkeypatch: pytest.MonkeyPatch,
    hass_admin_user: MockUser,
) -> None:
    """Turned into a folder or a link after the check: nothing in it, nor it, goes."""
    swapped = put(folders.allowed, "swapped.mp4")
    target = put(folders.allowed / "real", "kept.mp4")
    check = delete._check  # noqa: SLF001  # pylint: disable=protected-access

    def _check_then_swap(hass: HomeAssistant, given: list[str]) -> dict[str, Path]:
        checked = check(hass, given)
        swapped.unlink()
        if became == "folder":
            put(swapped, "inside.mp4")
        else:
            swapped.symlink_to(target)
        return checked

    monkeypatch.setattr(delete, "_check", _check_then_swap)

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "delete", hass_admin_user, path=str(swapped))

    assert raised.value.translation_key == "file_delete_failed"
    assert raised.value.translation_placeholders == {
        "failures": f"{swapped} (no longer a file)"
    }
    assert target.exists()
    if became == "folder":
        assert (swapped / "inside.mp4").exists()
    else:
        assert swapped.is_symlink()


def _swap_for_a_link(folder: Path, target: Path) -> Path:
    """Move a folder aside, and put a link to the target in its place."""
    aside = folder.with_name(f"{folder.name}-aside")
    folder.rename(aside)
    folder.symlink_to(target, target_is_directory=True)
    return aside


@pytest.mark.parametrize("into", ["outside", "config"])
async def test_a_folder_swapped_for_a_link_out_after_the_check(
    hass: HomeAssistant,
    folders: Folders,
    into: str,
    monkeypatch: pytest.MonkeyPatch,
    hass_admin_user: MockUser,
) -> None:
    """Checked again at the delete: what the link leads to stays.

    Out of the allowed folders, or into the configuration folder that the
    allowlist holds but Spook keeps out of.
    """
    exports = folders.allowed / "exports"
    export = put(exports, "front.mp4")
    target = getattr(folders, into)
    secret = put(target, "front.mp4")
    await async_set_up(hass, folders.config, folders.allowed, folders.config)
    check = delete._check  # noqa: SLF001  # pylint: disable=protected-access

    def _check_then_swap(hass: HomeAssistant, given: list[str]) -> dict[str, Path]:
        checked = check(hass, given)
        _swap_for_a_link(exports, target)
        return checked

    monkeypatch.setattr(delete, "_check", _check_then_swap)

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "delete", hass_admin_user, path=str(export))

    assert raised.value.translation_key == "file_delete_failed"
    assert raised.value.translation_placeholders == {
        "failures": f"{export} (its folder changed since the check)"
    }
    assert secret.exists()


async def test_a_folder_swapped_back_after_it_was_opened(
    hass: HomeAssistant,
    folders: Folders,
    monkeypatch: pytest.MonkeyPatch,
    hass_admin_user: MockUser,
) -> None:
    """The folder held is the folder checked: not one that was there a moment ago.

    Opened while it was a link out, it is put back before the second check.
    That check passes on the path, the held folder is still the one outside.
    """
    exports = folders.allowed / "exports"
    export = put(exports, "front.mp4")
    secret = put(folders.outside, "front.mp4")
    check = delete._check  # noqa: SLF001  # pylint: disable=protected-access
    aside: list[Path] = []

    def _check_then_swap(hass: HomeAssistant, given: list[str]) -> dict[str, Path]:
        checked = check(hass, given)
        aside.append(_swap_for_a_link(exports, folders.outside))
        return checked

    open_ = os.open

    def _open_then_swap_back(path: Any, flags: int, *args: Any, **kwargs: Any) -> int:
        opened = open_(path, flags, *args, **kwargs)
        if str(path) == str(exports) and aside:
            exports.unlink()
            aside.pop().rename(exports)
        return opened

    monkeypatch.setattr(delete, "_check", _check_then_swap)
    monkeypatch.setattr(os, "open", _open_then_swap_back)

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "delete", hass_admin_user, path=str(export))

    assert raised.value.translation_key == "file_delete_failed"
    assert secret.exists()
    assert export.exists()


async def test_needs_a_file(
    hass: HomeAssistant, folders: Folders, hass_admin_user: MockUser
) -> None:
    """An empty list deletes nothing, and says so."""
    put(folders.allowed, "front.mp4")

    with pytest.raises(vol.Invalid):
        await async_call(hass, "delete", hass_admin_user, path=[])


async def test_touches_the_disk_off_the_event_loop(
    hass: HomeAssistant,
    folders: Folders,
    monkeypatch: pytest.MonkeyPatch,
    hass_admin_user: MockUser,
) -> None:
    """The checks and the delete run in the executor, never on the event loop."""
    export = put(folders.allowed, "front.mp4")
    loop_thread = threading.get_ident()
    # Only the test's own folders: coverage and the like look around too.
    root = str(folders.allowed.parent)

    def off_the_loop(name: str) -> None:
        original = getattr(os, name)

        def _checked(path: Any, *args: Any, **kwargs: Any) -> Any:
            if str(path).startswith(root) or "dir_fd" in kwargs:
                assert threading.get_ident() != loop_thread, f"{name} on the loop"
            return original(path, *args, **kwargs)

        monkeypatch.setattr(os, name, _checked)

    for name in ("open", "stat", "lstat", "unlink"):
        off_the_loop(name)

    response = await async_call(hass, "delete", hass_admin_user, path=str(export))

    assert response == {"deleted": [str(export)], "not_found": []}


async def test_refused_for_a_non_admin(
    hass: HomeAssistant, folders: Folders, hass_read_only_user: MockUser
) -> None:
    """Deleting files is for admins only."""
    export = put(folders.allowed, "front.mp4")

    with pytest.raises(Unauthorized):
        await async_call(hass, "delete", hass_read_only_user, path=str(export))

    assert export.exists()


async def test_waits_for_the_file_integration(hass: HomeAssistant) -> None:
    """Without the file integration, there is no action yet."""
    assert not delete.SpookService(hass).async_register()
    assert not hass.services.has_service("file", "delete")
