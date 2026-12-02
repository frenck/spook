"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.media_source import DOMAIN as MEDIA_SOURCE_DOMAIN
from homeassistant.components.media_source.local_source import PathNotSupportedError
from homeassistant.core import SupportsResponse
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN
from ....services import AbstractSpookAdminService
from ..local_media import async_resolve, get_local_source

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse

    from ..local_media import LocalMedia


def _folders(media: list[LocalMedia]) -> list[str]:
    """Return the IDs of the ones that are folders, not files.

    The root of My media is every media folder, so a folder too.

    This runs in the executor.
    """
    return [
        each.media_content_id
        for each in media
        if each.path is None or each.path.is_dir()
    ]


class SpookService(AbstractSpookAdminService):
    """Media source service to delete files from My media.

    The media browser deletes a file at a time, by hand. Camera snapshots
    and recordings pile up in there, and an automation has no way to clean
    them up. An admin action, as the delete of the media browser is.
    """

    domain = MEDIA_SOURCE_DOMAIN
    service = "delete_media"
    schema = {
        vol.Required("media_content_id"): vol.All(
            cv.ensure_list, [cv.string], vol.Length(min=1)
        ),
    }
    supports_response = SupportsResponse.OPTIONAL

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call.

        Every ID is checked before the first file goes: a wrong one stops
        all of it, not half of it. Each file is deleted by Home Assistant's
        own local source, with its own checks.
        """
        source = get_local_source(self.hass)
        media = [
            async_resolve(self.hass, source, media_content_id)
            for media_content_id in dict.fromkeys(call.data["media_content_id"])
        ]

        if folders := await self.hass.async_add_executor_job(_folders, media):
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="media_source_not_a_file",
                translation_placeholders={"media_content_ids": ", ".join(folders)},
            )

        deleted: list[str] = []
        not_found: list[str] = []
        failed: dict[str, str] = {}
        for each in media:
            try:
                await source.async_delete_media(each.item)
            except FileNotFoundError:
                not_found.append(each.media_content_id)
            # One that turned into a folder since the check, or a file it
            # cannot take away, leaves the rest to go.
            except (OSError, PathNotSupportedError) as err:
                failed[each.media_content_id] = str(err) or type(err).__name__
            else:
                deleted.append(each.media_content_id)

        if failed:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="media_source_delete_failed",
                translation_placeholders={
                    "failures": ", ".join(
                        f"{media_content_id} ({error})"
                        for media_content_id, error in failed.items()
                    )
                },
            )

        if not call.return_response:
            return None

        return {"deleted": deleted, "not_found": not_found}
