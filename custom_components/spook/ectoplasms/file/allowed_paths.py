"""Spook - Your homie. What the file actions share.

Both work on files outside My media: in the folders Home Assistant is
allowed to use, its `allowlist_external_dirs`. Whether a path is in one of
them is what Home Assistant's own check says, the same one its
`file.read_file` action asks.

Everything in here touches the disk, so it runs in the executor.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

from homeassistant.exceptions import ServiceValidationError

from ...const import DOMAIN

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# Where Home Assistant keeps its registries and everything set up in the
# UI. Never Spook's to touch, whatever the allowlist says.
STORAGE_FOLDER = ".storage"


@dataclass(frozen=True, slots=True)
class ConfigFolder:
    """The configuration folder of Home Assistant, and what in it is open.

    An allowlist with the configuration folder in it, or a folder above it
    like `/`, would open up `configuration.yaml`, `secrets.yaml`, the
    database and `.storage`. Home Assistant's own check allows all of that.
    Spook does not: in there, only a folder that is in the allowlist by its
    own name counts, like `www`. And `.storage` never does.

    `.storage` is kept where it really is: moved to another disk with a
    link in its place, it is just as much off limits over there.
    """

    path: Path
    storage: Path
    allowed_inside: tuple[Path, ...]

    @classmethod
    def of(cls, hass: HomeAssistant) -> ConfigFolder:
        """Return the configuration folder of this Home Assistant."""
        config = Path(hass.config.config_dir).resolve()
        storage = (config / STORAGE_FOLDER).resolve()
        allowed = (
            Path(folder).resolve() for folder in hass.config.allowlist_external_dirs
        )
        # A folder in `.storage` on the allowlist opens nothing: not itself,
        # and not the way down to it either.
        return cls(
            config,
            storage,
            tuple(
                folder
                for folder in allowed
                if folder != config
                and folder.is_relative_to(config)
                and not folder.is_relative_to(storage)
            ),
        )

    def refuses(self, path: Path) -> bool:
        """Return whether a path, followed to where it is, is off limits."""
        if path.is_relative_to(self.storage):
            return True

        if not path.is_relative_to(self.path):
            return False

        return not any(path.is_relative_to(folder) for folder in self.allowed_inside)

    def closes(self, folder: Path) -> bool:
        """Return whether nothing in a folder, all the way down, is open.

        A folder that is refused, but on the way to one that is open, like
        the configuration folder itself on the way to `www`, is not closed.
        """
        return self.refuses(folder) and not any(
            allowed.is_relative_to(folder) for allowed in self.allowed_inside
        )


def resolve(
    hass: HomeAssistant, config_folder: ConfigFolder, given: str, *, follow: bool
) -> Path:
    """Return where a path really is, or refuse it.

    A full path only: a relative one would depend on the folder Home
    Assistant happens to run from. Home Assistant's own check follows links
    and `..` to where they lead, so a link in an allowed folder that points
    out of it is refused, and so is a `..` that climbs out.

    The folders on the way are always followed. The last name only when
    asked: without it, a link is the link itself, not what it points at.
    """
    path = Path(given)
    if not path.is_absolute():
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="file_path_not_absolute",
            translation_placeholders={"path": given},
        )

    if not hass.config.is_allowed_path(given):
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="file_path_not_allowed",
            translation_placeholders={"path": given},
        )

    # `..` or the root have no name of their own to keep: they are folders,
    # never a link.
    path = (
        path.resolve()
        if follow or path.name in {"", ".."}
        else path.parent.resolve() / path.name
    )

    if config_folder.refuses(path):
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="file_path_in_config",
            translation_placeholders={"path": given},
        )

    return path
