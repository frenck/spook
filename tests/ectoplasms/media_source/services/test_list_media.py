"""Tests for the media_source.list_media action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import datetime, timedelta
import os
import threading
from typing import TYPE_CHECKING

from homeassistant.components.media_source.const import DATA_LOCAL_SOURCE
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
import pytest

from custom_components.spook.ectoplasms.media_source.services import list_media

from .conftest import CHANGED, async_call, async_set_up, media_id, put

if TYPE_CHECKING:
    from collections.abc import Iterator
    from pathlib import Path

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant


def at(days: float) -> datetime:
    """Return the time so many days after the files were last changed."""
    return CHANGED + timedelta(days=days)


def names(response: object) -> list[str]:
    """Return the paths of the files in a response, in its order."""
    assert isinstance(response, dict)
    return [media_file["path"] for media_file in response["files"]]


async def test_lists_a_folder_oldest_first(
    hass: HomeAssistant, media: Path, hass_admin_user: MockUser
) -> None:
    """Each media file, oldest first, as the media browser classifies it."""
    snapshots = media / "snapshots"
    put(snapshots, "front.jpg", changed=at(3), size=1024)
    put(snapshots, "doorbell.mp4", changed=at(5), size=2048)
    put(snapshots, "chime.mp3", changed=at(1), size=10)
    # Not media, so the media browser does not show it.
    put(snapshots, "notes.txt", changed=at(0))
    # A folder is not a file, and what is in it is not asked for.
    put(snapshots / "older", "old.jpg", changed=at(0))

    response = await async_call(
        hass,
        "list_media",
        hass_admin_user,
        media_content_id=media_id("local/snapshots"),
    )

    assert response == {
        "files": [
            {
                "media_content_id": media_id("local/snapshots/chime.mp3"),
                "name": "chime.mp3",
                "path": "snapshots/chime.mp3",
                "size": 10,
                "modified": "2026-11-02T12:00:00+00:00",
                "media_class": "music",
                "mime_type": "audio/mpeg",
            },
            {
                "media_content_id": media_id("local/snapshots/front.jpg"),
                "name": "front.jpg",
                "path": "snapshots/front.jpg",
                "size": 1024,
                "modified": "2026-11-04T12:00:00+00:00",
                "media_class": "image",
                "mime_type": "image/jpeg",
            },
            {
                "media_content_id": media_id("local/snapshots/doorbell.mp4"),
                "name": "doorbell.mp4",
                "path": "snapshots/doorbell.mp4",
                "size": 2048,
                "modified": "2026-11-06T12:00:00+00:00",
                "media_class": "video",
                "mime_type": "video/mp4",
            },
        ]
    }


async def test_recursive_lists_the_folders_inside(
    hass: HomeAssistant, media: Path, hass_admin_user: MockUser
) -> None:
    """All the way down, but past nothing hidden, as the media browser."""
    put(media, "top.jpg", changed=at(4))
    put(media / "front", "one.jpg", changed=at(2))
    put(media / "front" / "2026", "two.jpg", changed=at(3))
    put(media / "front" / ".thumbnails", "one.jpg", changed=at(1))
    put(media / ".trash", "gone.jpg", changed=at(1))
    put(media / "front", ".hidden.jpg", changed=at(1))

    flat = await async_call(hass, "list_media", hass_admin_user)
    recursive = await async_call(hass, "list_media", hass_admin_user, recursive=True)

    assert names(flat) == ["top.jpg"]
    assert names(recursive) == ["front/one.jpg", "front/2026/two.jpg", "top.jpg"]


async def test_a_hidden_file_is_not_listed(
    hass: HomeAssistant, media: Path, hass_admin_user: MockUser
) -> None:
    """A file starting with a dot stays out, also in the folder listed."""
    put(media, ".DS_Store.jpg")
    put(media, "shown.jpg")

    response = await async_call(hass, "list_media", hass_admin_user)

    assert names(response) == ["shown.jpg"]


async def test_a_name_the_media_source_refuses_is_not_listed(
    hass: HomeAssistant, media: Path, hass_admin_user: MockUser
) -> None:
    """A name with `~` or `..` has no ID the media source takes.

    Listed, it would stop a delete of everything listed with it.
    """
    put(media, "clip~1.jpg")
    put(media, "take..two.jpg")
    put(media / "old~stuff", "inside.jpg")
    put(media, "shown.jpg")

    response = await async_call(hass, "list_media", hass_admin_user, recursive=True)

    assert names(response) == ["shown.jpg"]


@pytest.mark.skipif(os.geteuid() == 0, reason="root reads every folder")
@pytest.mark.parametrize(
    ("unreadable", "listed", "folder"),
    [
        ("", "", "local"),
        ("front", "", "local/front"),
        ("front/2026", "front", "local/front/2026"),
    ],
)
async def test_a_folder_it_may_not_read_is_an_error(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    media: Path,
    hass_admin_user: MockUser,
    unreadable: str,
    listed: str,
    folder: str,
) -> None:
    """Not a list that is short without a word: the folder is named."""
    put(media / "front" / "2026", "one.jpg")
    locked = media / unreadable
    locked.chmod(0)

    try:
        with pytest.raises(HomeAssistantError) as error:
            await async_call(
                hass,
                "list_media",
                hass_admin_user,
                media_content_id=media_id(f"local/{listed}".rstrip("/")),
                recursive=True,
            )
    finally:
        locked.chmod(0o755)

    assert error.value.translation_key == "media_source_read_failed"
    assert error.value.translation_placeholders["folder"] == folder


async def test_links(
    hass: HomeAssistant, media: Path, hass_admin_user: MockUser
) -> None:
    """A link to a file is that file, a link to a folder or nothing is none."""
    target = put(media.parent / "elsewhere", "kept.jpg")
    (media / "linked.jpg").symlink_to(target)
    (media / "album.jpg").symlink_to(target.parent, target_is_directory=True)
    (media / "dead.jpg").symlink_to(media / "nothing.jpg")

    response = await async_call(hass, "list_media", hass_admin_user, recursive=True)

    assert names(response) == ["linked.jpg"]


async def test_older_than(
    hass: HomeAssistant,
    media: Path,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
) -> None:
    """Only what last changed longer ago than that."""
    freezer.move_to(at(40))
    put(media, "old.jpg", changed=at(0))
    put(media, "a_month.jpg", changed=at(10))
    put(media, "new.jpg", changed=at(35))

    response = await async_call(
        hass, "list_media", hass_admin_user, older_than={"days": 30}
    )

    assert names(response) == ["old.jpg"]


async def test_the_root_of_one_media_folder(
    hass: HomeAssistant, media: Path, hass_admin_user: MockUser
) -> None:
    """Left out, or named, the root is the media folder."""
    put(media, "here.jpg")

    left_out = await async_call(hass, "list_media", hass_admin_user)
    named = await async_call(
        hass,
        "list_media",
        hass_admin_user,
        media_content_id="media-source://media_source",
    )

    assert names(left_out) == names(named) == ["here.jpg"]
    assert isinstance(left_out, dict)
    assert left_out["files"][0]["media_content_id"] == media_id("local/here.jpg")


async def test_the_root_of_more_media_folders(
    hass: HomeAssistant, tmp_path: Path, hass_admin_user: MockUser
) -> None:
    """Every media folder. One that is not there yet has nothing in it."""
    local = tmp_path / "local"
    recordings = tmp_path / "recordings"
    put(local, "snapshot.jpg", changed=at(2))
    put(recordings, "clip.mp4", changed=at(1))
    await async_set_up(
        hass,
        {"local": local, "recordings": recordings, "nas": tmp_path / "missing"},
    )

    response = await async_call(hass, "list_media", hass_admin_user)

    assert isinstance(response, dict)
    assert [media_file["media_content_id"] for media_file in response["files"]] == [
        media_id("recordings/clip.mp4"),
        media_id("local/snapshot.jpg"),
    ]
    assert names(response) == ["clip.mp4", "snapshot.jpg"]


@pytest.mark.parametrize(
    "path", ["local/nowhere", "local/file.jpg"], ids=["missing", "a file"]
)
async def test_not_a_folder_is_refused(
    hass: HomeAssistant, media: Path, path: str, hass_admin_user: MockUser
) -> None:
    """A folder that is not there, or is a file, is said so."""
    put(media, "file.jpg")

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(
            hass, "list_media", hass_admin_user, media_content_id=media_id(path)
        )

    assert raised.value.translation_key == "media_source_not_a_folder"
    assert raised.value.translation_placeholders == {"media_content_id": media_id(path)}


@pytest.mark.parametrize(
    "media_content_id",
    ["media-source://camera/camera.front_door", "media-source://", "/media/local"],
    ids=["another source", "every source", "not an id"],
)
@pytest.mark.usefixtures("media")
async def test_not_my_media_is_refused(
    hass: HomeAssistant, media_content_id: str, hass_admin_user: MockUser
) -> None:
    """Only the local media of Home Assistant is listed."""
    with pytest.raises(ServiceValidationError) as raised:
        await async_call(
            hass, "list_media", hass_admin_user, media_content_id=media_content_id
        )

    assert raised.value.translation_key == "media_source_not_local"
    assert raised.value.translation_placeholders == {
        "media_content_id": media_content_id
    }


@pytest.mark.parametrize(
    "path", ["local/../secrets", "elsewhere/snapshots"], ids=["escaping", "unknown"]
)
async def test_outside_the_media_folders_is_refused(
    hass: HomeAssistant, media: Path, path: str, hass_admin_user: MockUser
) -> None:
    """A path out of its media folder, or a media folder that is not there."""
    put(media.parent / "secrets", "key.jpg")

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(
            hass, "list_media", hass_admin_user, media_content_id=media_id(path)
        )

    assert raised.value.translation_key == "media_source_invalid_id"
    assert raised.value.translation_placeholders == {
        "media_content_id": media_id(path),
        "media_dirs": "local",
    }


async def test_reads_the_folders_off_the_event_loop(
    hass: HomeAssistant,
    media: Path,
    monkeypatch: pytest.MonkeyPatch,
    hass_admin_user: MockUser,
) -> None:
    """A big folder read on the event loop would stall all of Home Assistant."""
    put(media / "snapshots", "front.jpg")
    loop_thread = threading.get_ident()
    scandir = os.scandir

    def _scandir(path: str) -> Iterator[os.DirEntry[str]]:
        assert threading.get_ident() != loop_thread, "read on the event loop"
        return scandir(path)

    monkeypatch.setattr(os, "scandir", _scandir)

    response = await async_call(hass, "list_media", hass_admin_user, recursive=True)

    assert names(response) == ["snapshots/front.jpg"]


async def test_allowed_for_a_non_admin(
    hass: HomeAssistant, media: Path, hass_read_only_user: MockUser
) -> None:
    """The media browser shows everybody the files, so this does too."""
    put(media, "shown.jpg")

    response = await async_call(hass, "list_media", hass_read_only_user)

    assert names(response) == ["shown.jpg"]


async def test_waits_for_the_media_source(hass: HomeAssistant) -> None:
    """Without the media source, there is no action yet."""
    assert not list_media.SpookService(hass).async_register()
    assert not hass.services.has_service("media_source", "list_media")


@pytest.mark.usefixtures("media")
async def test_without_the_local_source(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """The local source not being there is said so, not a crash."""
    hass.data.pop(DATA_LOCAL_SOURCE)

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "list_media", hass_admin_user)

    assert raised.value.translation_key == "media_source_not_ready"
