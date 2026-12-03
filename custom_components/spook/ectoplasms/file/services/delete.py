"""Spook - Your homie."""

from __future__ import annotations

import os
from stat import S_ISLNK, S_ISREG
from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.core import SupportsResponse
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN
from ....services import AbstractSpookAdminService
from ..allowed_paths import ConfigFolder, resolve

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse


# Holding a folder, not reading it: on Linux, a folder Home Assistant may
# write in and search, but not list, can still be held.
_HOLD_FOLDER = getattr(os, "O_PATH", os.O_RDONLY) | os.O_DIRECTORY


def _check(hass: HomeAssistant, given: list[str]) -> dict[str, Path]:
    """Return where each path is, once all of them are files it may delete.

    A link is refused, whether it points in or out of an allowed folder.
    Deleting the link would leave what it points at, deleting that would
    reach past the name that was given. Neither is what a cleanup expects.

    Two spellings of one file, like `/share/clip.mp4` and
    `/share/./clip.mp4`, are both checked, and deleted once, by the first.

    This runs in the executor.
    """
    config_folder = ConfigFolder.of(hass)
    checked: dict[str, Path] = {}
    seen: set[Path] = set()
    for each in given:
        path = resolve(hass, config_folder, each, follow=False)

        try:
            mode = path.lstat().st_mode
        except FileNotFoundError, NotADirectoryError:
            # Not there: the delete says so, and it is no error.
            mode = None
        # Not knowing what it is, it could be a folder or a link: nothing
        # goes, as for any other path it refuses.
        except OSError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="file_check_failed",
                translation_placeholders={
                    "path": each,
                    "error": err.strerror or type(err).__name__,
                },
            ) from err

        if mode is not None and S_ISLNK(mode):
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="file_is_a_link",
                translation_placeholders={"path": each},
            )

        if mode is not None and not S_ISREG(mode):
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="file_not_a_file",
                translation_placeholders={"path": each},
            )

        # One file, spelled twice, goes once: by the first spelling.
        if path not in seen:
            seen.add(path)
            checked[each] = path

    return checked


def _delete_one(hass: HomeAssistant, config_folder: ConfigFolder, path: Path) -> None:
    """Delete one file, through the folder it is in right now, or raise.

    Between the check and the delete, a folder on the way can be swapped for
    a link that leads out of the allowed folders. So the folder is opened
    and held, checked again where it really is, and the file goes through
    that held folder: whatever happens to the path after, it cannot point
    the delete anywhere else.

    This runs in the executor.
    """
    folder = os.open(path.parent, _HOLD_FOLDER)
    try:
        parent = path.parent.resolve()
        if (
            not hass.config.is_allowed_path(str(parent))
            or config_folder.refuses(parent / path.name)
            or not os.path.samestat(os.fstat(folder), parent.stat())
        ):
            msg = "its folder changed since the check"
            raise PermissionError(msg)

        # Not a link, nor a folder: one that became either since the check
        # stays. An unlink would not empty a folder, and a link is refused.
        if not S_ISREG(os.lstat(path.name, dir_fd=folder).st_mode):
            msg = "no longer a file"
            raise PermissionError(msg)

        os.unlink(path.name, dir_fd=folder)
    finally:
        os.close(folder)


def _delete(
    hass: HomeAssistant, checked: dict[str, Path]
) -> tuple[list[str], list[str], dict[str, str]]:
    """Delete the files, and return which went, were not there, or stayed.

    This runs in the executor.
    """
    config_folder = ConfigFolder.of(hass)
    deleted: list[str] = []
    not_found: list[str] = []
    failed: dict[str, str] = {}
    for given, path in checked.items():
        try:
            _delete_one(hass, config_folder, path)
        except FileNotFoundError, NotADirectoryError:
            not_found.append(given)
        # A file it cannot take away leaves the rest to go.
        except OSError as err:
            failed[given] = err.strerror or str(err) or type(err).__name__
        else:
            deleted.append(given)

    return deleted, not_found, failed


def _check_and_delete(
    hass: HomeAssistant, given: list[str]
) -> tuple[list[str], list[str], dict[str, str]]:
    """Check every path, then delete them, in one go in the executor.

    The check refuses all of it for one wrong path. The delete checks each
    file once more, right as it goes.
    """
    return _delete(hass, _check(hass, given))


class SpookService(AbstractSpookAdminService):
    """File service to delete files.

    The companion of the list action: delete the camera recorder exports, the
    old synced backups or the logs it found, from a folder Home Assistant is
    allowed to use. Files only: never a folder, never what is in one.
    """

    domain = "file"
    service = "delete"
    schema = {
        vol.Required("path"): vol.All(cv.ensure_list, [cv.string], vol.Length(min=1)),
    }
    supports_response = SupportsResponse.OPTIONAL

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call.

        Every path is checked before the first file goes: a wrong one stops
        all of it, not half of it.
        """
        deleted, not_found, failed = await self.hass.async_add_executor_job(
            _check_and_delete, self.hass, list(dict.fromkeys(call.data["path"]))
        )

        if failed:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="file_delete_failed",
                translation_placeholders={
                    "failures": ", ".join(
                        f"{path} ({error})" for path, error in failed.items()
                    )
                },
            )

        if not call.return_response:
            return None

        return {"deleted": deleted, "not_found": not_found}
