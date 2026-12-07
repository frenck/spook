"""Spook - Your homie. What the ESPHome Device Builder knows of a device.

The Device Builder (the ESPHome dashboard, an app on Home Assistant OS)
keeps the YAML configuration of each device and builds its firmware. Home
Assistant's ESPHome integration talks to it when it found one: that is
where its firmware update entities come from. Spook reads the list of
devices it keeps through that same client, and the YAML from disk, when
it is where Home Assistant can read it.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import re
from typing import TYPE_CHECKING, Any, Final

from homeassistant.core import callback

from ...house_diagnostics import text_without_secrets

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

# Where the Device Builder app keeps its YAML: in the esphome folder of
# Home Assistant's own configuration, as it always did, or in the app's own
# configuration folder, as apps can now. That one is only there for Home
# Assistant when it is shared with it.
ESPHOME_FOLDER: Final = "esphome"
ADDON_CONFIGS: Final = Path("/addon_configs")

# What the Device Builder tells about a device, as Spook names it.
_BUILDER_DEVICE: Final = {
    "configuration": "configuration",
    "address": "address",
    "target_platform": "target_platform",
    # The ESPHome version of the Device Builder itself: what a new build
    # would get.
    "current_version": "builder_version",
    # The ESPHome version of the firmware last built and put on the device.
    "deployed_version": "deployed_version",
    "comment": "comment",
    "loaded_integrations": "components",
}

# A file the Device Builder lists: a name, no folder. secrets.yaml is
# never one, and never read.
_CONFIGURATION_NAME: Final = re.compile(r"[\w.-]+\.ya?ml")
_SECRETS_FILES: Final = frozenset({"secrets.yaml", "secrets.yml"})

# Large enough for any device, small enough to hand a model whole.
MAX_CONFIGURATION_SIZE: Final = 64 * 1024

# A value that refers to secrets.yaml says nothing secret: kept as written.
_SECRET_REFERENCE: Final = re.compile(r":\s*!secret\s")


@dataclass(frozen=True, slots=True)
class Builder:
    """What the Device Builder knows of one device, and where it lives."""

    device: JsonObjectType | None
    addon_slug: str | None
    problem: str | None


@callback
def async_builder(hass: HomeAssistant, name: str | None) -> Builder:
    """Return what the Device Builder tells of a device, and which app it is."""
    # Private: the dashboard client and its coordinator are ESPHome's own.
    # Importing them needs ESPHome's libraries, there once it is set up.
    try:
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.esphome.dashboard import (  # noqa: PLC0415
            async_get_dashboard,
        )

        dashboard = async_get_dashboard(hass)
    except (ImportError, AttributeError, KeyError, TypeError) as err:
        return Builder(
            None, None, f"Spook could not reach ESPHome's Device Builder: {err!r}"
        )

    if dashboard is None:
        return Builder(
            None,
            None,
            "Home Assistant does not know of an ESPHome Device Builder. On "
            "Home Assistant OS, it is the ESPHome Device Builder app.",
        )

    addon_slug = getattr(dashboard, "addon_slug", None)
    devices = getattr(dashboard, "data", None)
    if not isinstance(devices, dict):
        return Builder(
            None,
            addon_slug,
            "Home Assistant has not heard from the ESPHome Device Builder yet.",
        )

    found = devices.get(name) if name else None
    if not isinstance(found, dict):
        return Builder(
            None,
            addon_slug,
            f"The ESPHome Device Builder has no device named {name}: it was "
            "set up somewhere else, or under another name.",
        )

    device: JsonObjectType = {}
    for key, named in _BUILDER_DEVICE.items():
        if (value := found.get(key)) not in (None, ""):
            device[named] = value
    return Builder(device, addon_slug, None)


def configuration_folders(hass: HomeAssistant, addon_slug: str | None) -> list[Path]:
    """Return the folders the Device Builder can keep its YAML in."""
    folders = [Path(hass.config.path(ESPHOME_FOLDER))]
    if addon_slug:
        folders.append(ADDON_CONFIGS / addon_slug)
    return folders


def without_secrets(text: str) -> str:
    """Return a YAML configuration without the secrets written in it.

    A value from secrets.yaml stays the reference it is: it tells which
    secret, not what it is. A password written right in the file does not.
    """
    return "\n".join(
        line if _SECRET_REFERENCE.search(line) else text_without_secrets(line)
        for line in text.splitlines()
    )


def read_configuration(
    folders: list[Path], file_names: list[str]
) -> tuple[JsonObjectType | None, str | None]:
    """Return the YAML of a device, or why there is none. Reads from disk.

    Only a plain file name, in one of the folders, and never secrets.yaml.
    A name that leads anywhere else, with a link, is not read.
    """
    names = [
        name
        for name in dict.fromkeys(file_names)
        if _CONFIGURATION_NAME.fullmatch(name) and name.lower() not in _SECRETS_FILES
    ]
    if not names:
        return None, "Spook has no file name to look for this device's YAML under."

    folders_there = [folder for folder in folders if folder.is_dir()]
    if not folders_there:
        return None, (
            "The ESPHome Device Builder's folder is not where Home Assistant "
            "can read it. Looked in: "
            + ", ".join(str(folder) for folder in folders)
            + "."
        )

    for folder in folders_there:
        root = folder.resolve()
        for name in names:
            path = (folder / name).resolve()
            if not path.is_relative_to(root) or not path.is_file():
                continue
            if path.stat().st_size > MAX_CONFIGURATION_SIZE:
                return None, (
                    f"{path} is larger than {MAX_CONFIGURATION_SIZE // 1024} KB, "
                    "too large to hand over whole."
                )
            text = path.read_text(encoding="utf-8", errors="replace")
            return {"path": str(path), "yaml": without_secrets(text)}, None

    return None, (
        "None of "
        + ", ".join(names)
        + " is in "
        + ", ".join(str(folder) for folder in folders_there)
        + "."
    )


async def async_configuration(
    hass: HomeAssistant, addon_slug: str | None, file_names: list[str]
) -> tuple[JsonObjectType | None, str | None]:
    """Return the YAML of a device, or why there is none."""
    folders = configuration_folders(hass, addon_slug)
    try:
        return await hass.async_add_executor_job(
            read_configuration, folders, file_names
        )
    except OSError as err:
        return None, f"Could not read the device's YAML: {err!r}"


def configuration_file_names(
    builder_device: JsonObjectType | None, name: Any
) -> list[str]:
    """Return the file names a device's YAML can go by, best guess first.

    The Device Builder knows the file. Without it, the Device Builder names
    a new file after the device.
    """
    names: list[str] = []
    if builder_device and isinstance(
        configuration := builder_device.get("configuration"), str
    ):
        names.append(configuration)
    if isinstance(name, str) and name:
        names.extend((f"{name}.yaml", f"{name}.yml"))
    return names
