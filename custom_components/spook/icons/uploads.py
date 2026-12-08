"""Spook - Your homie. Turning an uploaded file into one of your icons.

What the panel's upload and the clean up of a file Spook cannot use share:
where the file comes from, cleaning it in the executor, how a result is
described to the panel, and saving it. Saving always cleans again: what a
browser sends back is never taken as cleaned.

A picture, like a PNG, is traced first, and the drawing that makes is
cleaned like any SVG file. Saving traces it again, with the settings asked.
"""

from __future__ import annotations

import base64
import binascii
import dataclasses
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

from .icon_cleaning import (
    MAX_UPLOAD_SIZE,
    CleanedIcon,
    IconCleaningError,
    clean_icon,
)
from .local_icon_writing import (
    NOT_FOUND,
    LocalIconWriteError,
    async_create_local_icon,
    folder_file,
    with_words,
)
from .local_icons import (
    LOCAL_ICONS_FOLDER,
    LOCAL_PREFIX,
    IconOrigin,
    async_get_local_icons,
)
from .picture_tracing import MAX_PICTURE_SIZE, TraceSettings, trace_picture

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.core import HomeAssistant


@dataclass(frozen=True, slots=True)
class IconSource:
    """A file to clean: sent along, or one in the folder already."""

    content: bytes
    # The name of the file it came as, for the name it gets.
    file_name: str | None
    # The file in the folder it is, for the clean up of one.
    folder_file: str | None = None
    # A picture to trace, like a PNG, not an SVG file.
    picture: bool = False


# How long a picture is, at most, written out in base64.
MAX_PICTURE_TEXT = (MAX_PICTURE_SIZE + 2) // 3 * 4


def picture_content(text: str) -> bytes:
    """Return a picture sent as base64, or raise `ValueError` for one that is not."""
    try:
        return base64.b64decode(text, validate=True)
    except binascii.Error as err:
        msg = "the picture is not written in base64"
        raise ValueError(msg) from err


def _folder(hass: HomeAssistant) -> Path:
    """Return the folder of your icons."""
    return Path(hass.config.path(LOCAL_ICONS_FOLDER))


def _read_folder_file(folder: Path, file_name: str) -> bytes:
    """Read a file in the folder, never more than an upload can be."""
    file = folder_file(folder, file_name)
    if file.is_symlink() or not file.is_file():
        msg = f"{file_name} is not in {LOCAL_ICONS_FOLDER} anymore."
        raise LocalIconWriteError(NOT_FOUND, msg)
    with file.open("rb") as handle:
        return handle.read(MAX_UPLOAD_SIZE + 1)


async def async_icon_source(
    hass: HomeAssistant,
    *,
    content: str | None = None,
    file_name: str | None = None,
    folder_file_name: str | None = None,
    picture: bytes | None = None,
) -> IconSource:
    """Return the file to clean: the text or picture sent along, or one in the folder."""
    if picture is not None:
        return IconSource(picture, file_name, picture=True)
    if folder_file_name is not None:
        data = await hass.async_add_executor_job(
            _read_folder_file, _folder(hass), folder_file_name
        )
        return IconSource(data, folder_file_name, folder_file_name)
    return IconSource((content or "").encode(), file_name)


def _clean_picture(
    content: bytes, *, fit: bool | None, trace: TraceSettings | None
) -> CleanedIcon:
    """Trace a picture, and clean the drawing that makes, or say why not."""
    traced = trace_picture(content, trace)
    try:
        cleaned = clean_icon(traced.svg, fit=fit)
    except IconCleaningError as err:
        # Said for a picture: there is no editor to join shapes in.
        if err.code == "came_out_wrong":
            err.code = "picture_came_out_wrong"
        err.traced = traced.settings
        raise

    # The canvas it was scaled from is the tracer's, not the picture's.
    notes = traced.notes + tuple(
        note for note in cleaned.notes if note.code not in {"fitted", "scaled"}
    )
    # The browser has the picture itself to show next to it.
    return dataclasses.replace(
        cleaned, notes=notes, original=(), traced=traced.settings
    )


async def async_clean(
    hass: HomeAssistant,
    source: IconSource,
    *,
    fit: bool | None,
    trace: TraceSettings | None = None,
) -> CleanedIcon:
    """Clean a file in the executor, a picture traced first, or say why it cannot be."""
    if source.picture:
        return await hass.async_add_executor_job(
            lambda: _clean_picture(source.content, fit=fit, trace=trace)
        )
    return await hass.async_add_executor_job(
        lambda: clean_icon(source.content, fit=fit)
    )


def describe_trace(settings: TraceSettings) -> dict[str, Any]:
    """Return how a picture was traced, the way the panel's sliders show it."""
    return {
        "threshold": settings.threshold,
        "smoothing": settings.smoothing,
        "invert": settings.invert,
    }


def describe_cleaned(cleaned: CleanedIcon) -> dict[str, Any]:
    """Return a cleaned icon the way the panel shows it."""
    return {
        "path": cleaned.path,
        **({"secondaryPath": cleaned.secondary_path} if cleaned.secondary_path else {}),
        "viewBox": "0 0 24 24",
        "fitted": cleaned.fitted,
        "size": len(cleaned.content),
        "notes": [
            {"code": note.code, "placeholders": note.placeholders}
            for note in cleaned.notes
        ],
        "original": [
            {
                "path": part.path,
                **({"color": part.color} if part.color else {}),
                "opacity": part.opacity,
            }
            for part in cleaned.original
        ],
    }


def describe_refusal(err: IconCleaningError) -> dict[str, Any]:
    """Return why a file cannot be cleaned, the way the panel shows it."""
    return {"code": err.code, "placeholders": err.placeholders, "message": str(err)}


async def async_name_taken(hass: HomeAssistant, name: str) -> bool:
    """Return whether an icon, an old name of one, or a file has that name."""
    found = await async_get_local_icons(hass)
    own_file = f"{name}.svg"
    return (
        name in found.icons
        or name in found.aliases
        or any(file.lower() == own_file for file in found.unusable)
    )


async def async_save_icon(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    source: IconSource,
    name: str,
    *,
    fit: bool | None,
    replace: bool,
    keywords: Iterable[str] = (),
    origin: IconOrigin | None = None,
    trace: TraceSettings | None = None,
) -> str:
    """Clean a file again, write it as one of your icons, and return its name.

    Like `my:garden-shed`. With keywords, and where it came from, for one
    taken from another set. Raises `IconCleaningError` for a file that
    cannot be cleaned, and `LocalIconWriteError` for an icon that is not
    written: a name taken, a full folder. The reader reads the folder right
    after, so the repairs and the picker know.
    """
    cleaned = await async_clean(hass, source, fit=fit, trace=trace)
    content = with_words(cleaned.content, keywords=keywords, aliases=(), origin=origin)
    await async_create_local_icon(
        hass,
        name,
        content,
        overwrite=replace,
        replaces_file=source.folder_file,
    )
    return f"{LOCAL_PREFIX}:{name}"
