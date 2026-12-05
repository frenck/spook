"""Spook - Your homie. What the media source actions share.

Both work on My media, the local media of Home Assistant: the folders in
`media_dirs`, by their media source ID. Which folder an ID points at, and
whether it stays inside it, is what Home Assistant's own local source says.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, cast

from homeassistant.components.media_source import (
    DOMAIN as MEDIA_SOURCE_DOMAIN,
    MediaSourceItem,
    Unresolvable,
)
from homeassistant.components.media_source.const import DATA_LOCAL_SOURCE
from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from ...const import DOMAIN

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.components.media_source.local_source import LocalSource
    from homeassistant.core import HomeAssistant


@dataclass(frozen=True, slots=True)
class LocalMedia:
    """A media source ID, resolved to where it is in My media.

    Without a media folder, it is the root of My media: every media folder
    at once, and no path of its own.
    """

    media_content_id: str
    item: MediaSourceItem
    media_dir: str | None
    location: str
    path: Path | None


def get_local_source(hass: HomeAssistant) -> LocalSource:
    """Return the local source of Home Assistant, or say there is none yet."""
    if (source := hass.data.get(DATA_LOCAL_SOURCE)) is None:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="media_source_not_ready",
        )

    return cast("LocalSource", source)


@callback
def async_resolve(
    hass: HomeAssistant, source: LocalSource, media_content_id: str
) -> LocalMedia:
    """Return where a media source ID is in My media, or refuse it.

    Parsed and checked by the local source itself, the way it does before it
    shows or deletes anything. An ID of another media source, like a camera,
    is not a file or folder in My media.
    """
    try:
        item = MediaSourceItem.from_uri(hass, media_content_id, None)
    except ValueError:
        item = None

    if item is None or item.domain != MEDIA_SOURCE_DOMAIN:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="media_source_not_local",
            translation_placeholders={"media_content_id": media_content_id},
        )

    if not item.identifier:
        return LocalMedia(media_content_id, item, None, "", None)

    try:
        media_dir, location = source.async_parse_identifier(item)
    except Unresolvable as err:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="media_source_invalid_id",
            translation_placeholders={
                "media_content_id": media_content_id,
                "media_dirs": ", ".join(source.media_dirs),
            },
        ) from err

    return LocalMedia(
        media_content_id,
        item,
        media_dir,
        location,
        source.async_full_path(media_dir, location),
    )
