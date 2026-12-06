"""Spook - Your homie. Turning an uploaded SVG file into one of your icons.

What the panel's upload and the clean up of a file Spook cannot use share:
where the file comes from, cleaning it in the executor, how a result is
described to the panel, and saving it. Saving always cleans again: what a
browser sends back is never taken as cleaned.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

from .icon_cleaning import (
    MAX_UPLOAD_SIZE,
    CleanedIcon,
    IconCleaningError,
    clean_icon,
)
from .local_icon_files import IconFileError, folder_file, write_icon_file
from .local_icons import (
    DATA_LOCAL_ICONS,
    LOCAL_ICONS_FOLDER,
    LOCAL_PREFIX,
    MAX_ICONS,
    async_get_local_icons,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


@dataclass(frozen=True, slots=True)
class IconSource:
    """An SVG file to clean: sent along, or one in the folder already."""

    content: bytes
    # The name of the file it came as, for the name it gets.
    file_name: str | None
    # The file in the folder it is, for the clean up of one.
    folder_file: str | None = None


def _folder(hass: HomeAssistant) -> Path:
    """Return the folder of your icons."""
    return Path(hass.config.path(LOCAL_ICONS_FOLDER))


def _read_folder_file(folder: Path, file_name: str) -> bytes:
    """Read a file in the folder, never more than an upload can be."""
    file = folder_file(folder, file_name)
    if file.is_symlink() or not file.is_file():
        msg = f"`{file_name}` is not in the folder anymore"
        raise IconFileError(msg, "not_found")
    with file.open("rb") as handle:
        return handle.read(MAX_UPLOAD_SIZE + 1)


async def async_icon_source(
    hass: HomeAssistant,
    *,
    content: str | None = None,
    file_name: str | None = None,
    folder_file_name: str | None = None,
) -> IconSource:
    """Return the file to clean: the text sent along, or one in the folder."""
    if folder_file_name is not None:
        data = await hass.async_add_executor_job(
            _read_folder_file, _folder(hass), folder_file_name
        )
        return IconSource(data, folder_file_name, folder_file_name)
    return IconSource((content or "").encode(), file_name)


async def async_clean(
    hass: HomeAssistant, source: IconSource, *, fit: bool | None
) -> CleanedIcon:
    """Clean a file in the executor, or say why it cannot be."""
    return await hass.async_add_executor_job(
        lambda: clean_icon(source.content, fit=fit)
    )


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
    """Return whether a file of that name is in the folder already."""
    file = _folder(hass) / f"{name}.svg"
    return await hass.async_add_executor_job(file.exists)


class IconSaveError(Exception):
    """Why an icon was not saved, by a code the panel knows."""

    def __init__(self, message: str, code: str) -> None:
        """Initialize the error."""
        super().__init__(message)
        self.code = code


async def async_save_icon(
    hass: HomeAssistant,
    source: IconSource,
    name: str,
    *,
    fit: bool | None,
    replace: bool,
) -> str:
    """Clean a file again, write it as one of your icons, and return its name.

    Like `my:garden-shed`. Refused when the name is taken and `replace` is
    off, when the folder holds as many icons as it can, or when it cannot be
    cleaned. The reader looks at the folder right after, so the repairs and
    the picker know.
    """
    try:
        cleaned = await async_clean(hass, source, fit=fit)
    except IconCleaningError as err:
        raise IconSaveError(str(err), err.code) from err

    found = await async_get_local_icons(hass)
    replaces_own_file = source.folder_file == f"{name}.svg"
    if (
        name not in found.icons
        and not replaces_own_file
        and len(found.icons) >= MAX_ICONS
    ):
        msg = f"there are {MAX_ICONS} icons in the folder, as many as it can hold"
        raise IconSaveError(msg, "too_many")

    try:
        await hass.async_add_executor_job(
            lambda: write_icon_file(
                _folder(hass),
                name,
                cleaned.content,
                replace=replace,
                replaces_file=source.folder_file,
            )
        )
    except IconFileError as err:
        raise IconSaveError(str(err), err.code) from err
    except OSError as err:
        msg = f"the file could not be written: {err.strerror}"
        raise IconSaveError(msg, "not_written") from err

    # Started without a folder, there is no reader yet to tell. The next
    # start reads it.
    if DATA_LOCAL_ICONS in hass.data:
        found = await async_get_local_icons(hass)
        if name not in found.icons:
            msg = "the file is written, and Spook cannot read it back as an icon"
            raise IconSaveError(msg, "unreadable")
    return f"{LOCAL_PREFIX}:{name}"
