"""Spook - Your homie."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from functools import partial
import mimetypes
from pathlib import Path
from stat import S_ISREG
from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.media_player import MediaClass
from homeassistant.components.media_source import (
    DOMAIN as MEDIA_SOURCE_DOMAIN,
    MEDIA_CLASS_MAP,
    MEDIA_MIME_TYPES,
    generate_media_source_id,
)
from homeassistant.core import SupportsResponse
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.util import dt as dt_util, raise_if_invalid_path

from ....const import DOMAIN
from ....services import AbstractSpookService
from ..local_media import async_resolve, get_local_source

if TYPE_CHECKING:
    from homeassistant.components.media_source.local_source import LocalSource
    from homeassistant.core import ServiceCall, ServiceResponse
    from homeassistant.util.json import JsonObjectType


@dataclass(frozen=True, slots=True)
class _Folder:
    """A folder to list, in the media folder it is in.

    Without a media content ID, it is a media folder listed for the root of
    My media, which nobody named.
    """

    media_dir: str
    base: Path
    path: Path
    media_content_id: str | None


@dataclass(frozen=True, slots=True)
class _MediaFile:
    """A media file, as the response gives it."""

    media_content_id: str
    name: str
    path: str
    size: int
    modified: float
    media_class: str
    mime_type: str

    def as_dict(self) -> JsonObjectType:
        """Return the file the way the response gives it."""
        return {
            "media_content_id": self.media_content_id,
            "name": self.name,
            "path": self.path,
            "size": self.size,
            "modified": datetime.fromtimestamp(self.modified, UTC).isoformat(),
            "media_class": self.media_class,
            "mime_type": self.mime_type,
        }


def _media_file(
    folder: _Folder, path: Path, modified_before: float | None
) -> _MediaFile | None:
    """Return a file as a media file, or None when it is not one to list.

    A media file is what Home Assistant's media browser shows: a file whose
    type is audio, video or an image, classified the way it does.
    """
    mime_type, _ = mimetypes.guess_type(str(path))
    if not mime_type or mime_type.split("/")[0] not in MEDIA_MIME_TYPES:
        return None

    # Home Assistant's media source refuses a path with `~` or `..` in it,
    # also inside a name. An ID for it could not be deleted, and would stop
    # a delete of the others too.
    relative = path.relative_to(folder.base).as_posix()
    try:
        raise_if_invalid_path(relative)
    except ValueError:
        return None

    try:
        stat = path.stat()
    except OSError:
        # Gone since the folder was read, or a link to nothing. The media
        # browser passes over those too.
        return None

    # A link to a folder is a folder, not a file.
    if not S_ISREG(stat.st_mode):
        return None

    if modified_before is not None and stat.st_mtime >= modified_before:
        return None

    return _MediaFile(
        media_content_id=generate_media_source_id(
            MEDIA_SOURCE_DOMAIN, f"{folder.media_dir}/{relative}"
        ),
        name=path.name,
        path=relative,
        size=stat.st_size,
        modified=stat.st_mtime,
        media_class=MEDIA_CLASS_MAP.get(mime_type.split("/")[0], MediaClass.DIRECTORY),
        mime_type=mime_type,
    )


def _raise(err: OSError) -> None:
    """Raise what reading a folder ran into, instead of passing over it."""
    raise err


def _list_media(
    folders: list[_Folder], *, recursive: bool, modified_before: float | None
) -> list[_MediaFile]:
    """Return the media files in these folders, the oldest first.

    Hidden files and folders, starting with a dot, stay out, as the media
    browser leaves them out. Links to folders are not followed into: one
    that points back up would never end.

    This runs in the executor.
    """
    files: list[_MediaFile] = []
    for folder in folders:
        if not folder.path.is_dir():
            # A media folder nobody named, that is not there yet, has no
            # files: nothing to refuse.
            if folder.media_content_id is None:
                continue

            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="media_source_not_a_folder",
                translation_placeholders={"media_content_id": folder.media_content_id},
            )

        # A folder it may not read would otherwise look empty, and a list
        # that is short without a word is worse than an error.
        try:
            for directory, folder_names, file_names in folder.path.walk(
                on_error=_raise
            ):
                folder_names[:] = (
                    [name for name in folder_names if not name.startswith(".")]
                    if recursive
                    else []
                )

                for name in file_names:
                    if name.startswith("."):
                        continue

                    if media_file := _media_file(
                        folder, directory / name, modified_before
                    ):
                        files.append(media_file)
        except OSError as err:
            relative = (
                Path(err.filename or folder.path).relative_to(folder.base).as_posix()
            )
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="media_source_read_failed",
                translation_placeholders={
                    "folder": folder.media_dir
                    if relative == "."
                    else f"{folder.media_dir}/{relative}",
                    "error": err.strerror or type(err).__name__,
                },
            ) from err

    files.sort(
        key=lambda media_file: (media_file.modified, media_file.media_content_id)
    )
    return files


class SpookService(AbstractSpookService):
    """Media source service to list the files in a folder of My media.

    The media browser shows the files, an automation cannot see them: not
    to clean up the camera snapshots that pile up, nor to pick one to show.
    This lists them, with their size and when they were last changed. Not
    only for admins, as Home Assistant's media browser is not.
    """

    domain = MEDIA_SOURCE_DOMAIN
    service = "list_media"
    schema = {
        vol.Optional("media_content_id"): cv.string,
        vol.Optional("recursive", default=False): cv.boolean,
        vol.Optional("older_than"): cv.positive_time_period,
    }
    supports_response = SupportsResponse.ONLY

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""
        source = get_local_source(self.hass)
        folders = self._folders(source, call.data.get("media_content_id"))

        modified_before = None
        if (older_than := call.data.get("older_than")) is not None:
            modified_before = (dt_util.utcnow() - older_than).timestamp()

        files = await self.hass.async_add_executor_job(
            partial(
                _list_media,
                folders,
                recursive=call.data["recursive"],
                modified_before=modified_before,
            )
        )
        return {"files": [media_file.as_dict() for media_file in files]}

    def _folders(
        self, source: LocalSource, media_content_id: str | None
    ) -> list[_Folder]:
        """Return the folders to list for a media content ID.

        The root of My media is every media folder, as the media browser
        shows each one there.
        """
        media = (
            None
            if media_content_id is None
            else async_resolve(self.hass, source, media_content_id)
        )

        if media is None or media.media_dir is None or media.path is None:
            return [
                _Folder(
                    media_dir,
                    source.async_full_path(media_dir, ""),
                    source.async_full_path(media_dir, ""),
                    None,
                )
                for media_dir in source.media_dirs
            ]

        return [
            _Folder(
                media.media_dir,
                source.async_full_path(media.media_dir, ""),
                media.path,
                media.media_content_id,
            )
        ]
