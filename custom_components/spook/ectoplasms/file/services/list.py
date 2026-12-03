"""Spook - Your homie."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from fnmatch import fnmatchcase
from functools import partial
from stat import S_ISREG
from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.core import SupportsResponse
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.util import dt as dt_util

from ....const import DOMAIN
from ....services import AbstractSpookAdminService
from ..allowed_paths import ConfigFolder, resolve

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse
    from homeassistant.util.json import JsonObjectType


@dataclass(frozen=True, slots=True)
class _File:
    """A file, as the response gives it."""

    path: Path
    size: int
    modified: float

    def as_dict(self) -> JsonObjectType:
        """Return the file the way the response gives it."""
        return {
            "path": str(self.path),
            "name": self.path.name,
            "size": self.size,
            "modified": datetime.fromtimestamp(self.modified, UTC).isoformat(),
        }


@dataclass(frozen=True, slots=True)
class _Wanted:
    """Which files in a folder the list gives."""

    config_folder: ConfigFolder
    pattern: str | None
    modified_before: float | None

    def file(self, path: Path) -> _File | None:
        """Return a file as the list gives it, or None when it is not wanted."""
        # Like the folder watcher of Home Assistant: `*.mp4` also finds
        # `CLIP.MP4`.
        if self.pattern and not fnmatchcase(
            path.name.casefold(), self.pattern.casefold()
        ):
            return None

        try:
            stat = path.lstat()
        except FileNotFoundError:
            # Gone since the folder was read. Anything else, like a folder
            # it may read but not look into, is an error, not a short list.
            return None

        # Not a link, nor anything else that is not a plain file.
        if not S_ISREG(stat.st_mode):
            return None

        # A folder above the configuration folder, listed all the way down,
        # does not list what is in there.
        if self.config_folder.refuses(path):
            return None

        if self.modified_before is not None and stat.st_mtime >= self.modified_before:
            return None

        return _File(path, stat.st_size, stat.st_mtime)


def _raise(err: OSError) -> None:
    """Raise what reading a folder ran into, instead of passing over it."""
    raise err


def _list_files(
    hass: HomeAssistant,
    given: str,
    *,
    recursive: bool,
    pattern: str | None,
    modified_before: float | None,
) -> list[_File]:
    """Return the files in a folder, the oldest first.

    Hidden files and folders, starting with a dot, stay out: in a synced
    folder those are the sync tool's own, and a cleanup that deletes what
    it lists would take them along. Links stay out too, to files and to
    folders: a link is not followed into, and a delete refuses one.

    This runs in the executor.
    """
    config_folder = ConfigFolder.of(hass)
    # A link to a folder in an allowed folder is that folder.
    folder = resolve(hass, config_folder, given, follow=True)
    if not folder.is_dir():
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="file_not_a_folder",
            translation_placeholders={"path": given},
        )

    wanted = _Wanted(config_folder, pattern, modified_before)
    files: list[_File] = []
    # A folder it may not read would otherwise look empty, and a list that
    # is short without a word is worse than an error.
    try:
        for directory, folder_names, file_names in folder.walk(on_error=_raise):
            # Not into what it would not list anyway: a folder it may not
            # read in there would stop the whole list.
            folder_names[:] = (
                [
                    name
                    for name in folder_names
                    if not name.startswith(".")
                    and not config_folder.closes(directory / name)
                ]
                if recursive
                else []
            )

            for name in file_names:
                if name.startswith("."):
                    continue

                if (listed := wanted.file(directory / name)) is not None:
                    files.append(listed)
    except OSError as err:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="file_read_failed",
            translation_placeholders={
                "path": str(err.filename or folder),
                "error": err.strerror or type(err).__name__,
            },
        ) from err

    files.sort(key=lambda each: (each.modified, str(each.path)))
    return files


class SpookService(AbstractSpookAdminService):
    """File service to list the files in a folder.

    Media source's list action sees My media only. Plenty piles up outside
    of it: the exports of a camera recorder, a folder a backup syncs into,
    logs. This lists the files in a folder Home Assistant is allowed to use,
    with their size and when they were last changed.

    Admin only, as Home Assistant's own `file.read_file` is: outside My
    media, nothing in Home Assistant shows a folder to anybody else.
    """

    domain = "file"
    service = "list"
    schema = {
        vol.Required("path"): cv.string,
        vol.Optional("recursive", default=False): cv.boolean,
        vol.Optional("pattern"): cv.string,
        vol.Optional("older_than"): cv.positive_time_period,
    }
    supports_response = SupportsResponse.ONLY

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""
        modified_before = None
        if (older_than := call.data.get("older_than")) is not None:
            modified_before = (dt_util.utcnow() - older_than).timestamp()

        files = await self.hass.async_add_executor_job(
            partial(
                _list_files,
                self.hass,
                call.data["path"],
                recursive=call.data["recursive"],
                pattern=call.data.get("pattern"),
                modified_before=modified_before,
            )
        )
        return {"files": [each.as_dict() for each in files]}
