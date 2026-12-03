"""Spook - Your homie."""

from __future__ import annotations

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


def _check(hass: HomeAssistant, given: list[str]) -> dict[str, Path]:
    """Return where each path is, once all of them are files it may delete.

    A link is refused, whether it points in or out of an allowed folder.
    Deleting the link would leave what it points at, deleting that would
    reach past the name that was given. Neither is what a cleanup expects.

    This runs in the executor.
    """
    config_folder = ConfigFolder.of(hass)
    checked: dict[str, Path] = {}
    for each in given:
        path = resolve(hass, config_folder, each, follow=False)

        try:
            mode = path.lstat().st_mode
        except OSError:
            # Not there: the delete says so, and it is no error.
            checked[each] = path
            continue

        if S_ISLNK(mode):
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="file_is_a_link",
                translation_placeholders={"path": each},
            )

        if not S_ISREG(mode):
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="file_not_a_file",
                translation_placeholders={"path": each},
            )

        checked[each] = path

    return checked


def _delete(checked: dict[str, Path]) -> tuple[list[str], list[str], dict[str, str]]:
    """Delete the files, and return which went, were not there, or stayed.

    An unlink never takes a folder, nor what is in one: one that turned into
    a folder since the check fails, it is not emptied.

    This runs in the executor.
    """
    deleted: list[str] = []
    not_found: list[str] = []
    failed: dict[str, str] = {}
    for given, path in checked.items():
        try:
            path.unlink()
        except FileNotFoundError, NotADirectoryError:
            not_found.append(given)
        # A file it cannot take away leaves the rest to go.
        except OSError as err:
            failed[given] = err.strerror or str(err) or type(err).__name__
        else:
            deleted.append(given)

    return deleted, not_found, failed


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
        checked = await self.hass.async_add_executor_job(
            _check, self.hass, list(dict.fromkeys(call.data["path"]))
        )
        deleted, not_found, failed = await self.hass.async_add_executor_job(
            _delete, checked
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
