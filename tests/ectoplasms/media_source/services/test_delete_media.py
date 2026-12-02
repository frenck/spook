"""Tests for the media_source.delete_media action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING

from homeassistant.components.media_source.const import DATA_LOCAL_SOURCE
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.media_source.services import delete_media

from .conftest import async_call, media_id, put

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant


async def test_deletes_a_file(
    hass: HomeAssistant, media: Path, hass_admin_user: MockUser
) -> None:
    """Gone from the folder, and the response says so."""
    snapshot = put(media / "snapshots", "front.jpg")
    kept = put(media / "snapshots", "back.jpg")

    response = await async_call(
        hass,
        "delete_media",
        hass_admin_user,
        media_content_id=media_id("local/snapshots/front.jpg"),
    )

    assert response == {
        "deleted": [media_id("local/snapshots/front.jpg")],
        "not_found": [],
    }
    assert not snapshot.exists()
    assert kept.exists()


async def test_deletes_several_and_what_is_not_there_is_no_error(
    hass: HomeAssistant, media: Path, hass_admin_user: MockUser
) -> None:
    """Each once, in the order given, and the missing ones are told apart."""
    first = put(media, "first.jpg")
    second = put(media, "second.mp4")

    response = await async_call(
        hass,
        "delete_media",
        hass_admin_user,
        media_content_id=[
            media_id("local/second.mp4"),
            media_id("local/gone.jpg"),
            media_id("local/first.jpg"),
            media_id("local/second.mp4"),
        ],
    )

    assert response == {
        "deleted": [media_id("local/second.mp4"), media_id("local/first.jpg")],
        "not_found": [media_id("local/gone.jpg")],
    }
    assert not first.exists()
    assert not second.exists()


async def test_without_a_response(
    hass: HomeAssistant, media: Path, hass_admin_user: MockUser
) -> None:
    """Deleted all the same."""
    snapshot = put(media, "front.jpg")

    response = await async_call(
        hass,
        "delete_media",
        hass_admin_user,
        return_response=False,
        media_content_id=media_id("local/front.jpg"),
    )

    assert response is None
    assert not snapshot.exists()


@pytest.mark.parametrize(
    "folder",
    [media_id("local/snapshots"), media_id("local"), "media-source://media_source"],
    ids=["folder", "media folder", "root"],
)
async def test_a_folder_is_refused_before_anything_goes(
    hass: HomeAssistant, media: Path, folder: str, hass_admin_user: MockUser
) -> None:
    """A folder stops all of it, also the file before it in the list."""
    snapshot = put(media / "snapshots", "front.jpg")

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(
            hass,
            "delete_media",
            hass_admin_user,
            media_content_id=[media_id("local/snapshots/front.jpg"), folder],
        )

    assert raised.value.translation_key == "media_source_not_a_file"
    assert raised.value.translation_placeholders == {"media_content_ids": folder}
    assert snapshot.exists()


@pytest.mark.parametrize(
    ("media_content_id", "translation_key"),
    [
        ("media-source://camera/camera.front_door", "media_source_not_local"),
        ("/media/local/front.jpg", "media_source_not_local"),
        (media_id("local/../outside.jpg"), "media_source_invalid_id"),
        (media_id("elsewhere/front.jpg"), "media_source_invalid_id"),
    ],
    ids=["another source", "not an id", "escaping", "unknown media folder"],
)
async def test_outside_my_media_is_refused_before_anything_goes(
    hass: HomeAssistant,
    media: Path,
    media_content_id: str,
    translation_key: str,
    hass_admin_user: MockUser,
) -> None:
    """Checked by the local source of Home Assistant, before the first file."""
    snapshot = put(media, "front.jpg")
    outside = put(media.parent, "outside.jpg")

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(
            hass,
            "delete_media",
            hass_admin_user,
            media_content_id=[media_id("local/front.jpg"), media_content_id],
        )

    assert raised.value.translation_key == translation_key
    assert snapshot.exists()
    assert outside.exists()


async def test_a_failure_leaves_the_rest_to_go(
    hass: HomeAssistant,
    media: Path,
    monkeypatch: pytest.MonkeyPatch,
    hass_admin_user: MockUser,
) -> None:
    """Every file is tried, and the error names the ones that stayed."""
    stuck = put(media, "stuck.jpg")
    first = put(media, "first.jpg")
    last = put(media, "last.jpg")
    unlink = Path.unlink

    def _unlink(path: Path, *, missing_ok: bool = False) -> None:
        if path == stuck:
            msg = "Permission denied"
            raise PermissionError(msg)
        unlink(path, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", _unlink)

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(
            hass,
            "delete_media",
            hass_admin_user,
            media_content_id=[
                media_id("local/first.jpg"),
                media_id("local/stuck.jpg"),
                media_id("local/last.jpg"),
            ],
        )

    assert raised.value.translation_key == "media_source_delete_failed"
    assert raised.value.translation_placeholders == {
        "failures": f"{media_id('local/stuck.jpg')} (Permission denied)"
    }
    assert stuck.exists()
    assert not first.exists()
    assert not last.exists()


@pytest.mark.usefixtures("media")
async def test_needs_a_file(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """An empty list deletes nothing, and says so."""
    with pytest.raises(vol.Invalid):
        await async_call(hass, "delete_media", hass_admin_user, media_content_id=[])


async def test_refused_for_a_non_admin(
    hass: HomeAssistant, media: Path, hass_read_only_user: MockUser
) -> None:
    """The media browser only lets an admin delete, so does this."""
    snapshot = put(media, "front.jpg")

    with pytest.raises(Unauthorized):
        await async_call(
            hass,
            "delete_media",
            hass_read_only_user,
            media_content_id=media_id("local/front.jpg"),
        )

    assert snapshot.exists()


async def test_waits_for_the_media_source(hass: HomeAssistant) -> None:
    """Without the media source, there is no action yet."""
    assert not delete_media.SpookService(hass).async_register()
    assert not hass.services.has_service("media_source", "delete_media")


async def test_without_the_local_source(
    hass: HomeAssistant, media: Path, hass_admin_user: MockUser
) -> None:
    """The local source not being there is said so, and nothing goes."""
    snapshot = put(media, "front.jpg")
    hass.data.pop(DATA_LOCAL_SOURCE)

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(
            hass,
            "delete_media",
            hass_admin_user,
            media_content_id=media_id("local/front.jpg"),
        )

    assert raised.value.translation_key == "media_source_not_ready"
    assert snapshot.exists()
