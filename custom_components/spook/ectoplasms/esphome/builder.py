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

from homeassistant.components.diagnostics import REDACTED
from homeassistant.core import callback

from ...house.integration_diagnostics import is_secret_key, text_without_secrets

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

# A line of YAML that is a key, maybe as an item of a list: where it
# starts, the key, and its value up to a comment. Only a plain key: a
# quoted one is left to `text_without_secrets`.
_KEY_LINE: Final = re.compile(
    r"(?P<lead>\s*(?:-\s+)*)(?P<key>[\w.-]+):(?:\s+(?P<value>[^#]*?))?\s*(?:#.*)?"
)

# A key, quoted or not, maybe as an item of a list: to know when a line is
# under `substitutions`, or the `vars` of a package, which are the same.
_SECTION_LINE: Final = re.compile(
    r"""(?P<indent>[ \t]*(?:-[ \t]+)*)(?P<quote>["']?)(?P<key>[\w.-]+)(?P=quote)"""
    r"""[ \t]*:.*"""
)
_SUBSTITUTION_SECTIONS: Final = frozenset({"substitutions", "vars"})

# A value that refers to secrets.yaml says nothing secret: kept as written.
_SECRET_REFERENCE: Final = re.compile(r"!secret\s+\S+")

# A value that goes on below, on lines of its own: `|`, `>-` and the like.
_BLOCK_SCALAR: Final = re.compile(r"[|>][-+0-9]*")

# A substitution a value uses, `${name}` or `$name`.
_SUBSTITUTION: Final = re.compile(r"\$\{?(\w+)\}?")

# In ESPHome, a pin is mostly a GPIO: `pin: GPIO4`, `tx_pin: 17`, `D2`,
# `P0.13`. Where a device is wired is no secret, and often what is wrong
# with it. Only a key named like a pin, with a value that looks like a GPIO:
# `door_pin: "1234"` is a PIN code all the same, and `password: 12` a
# password.
_PIN_KEY: Final = re.compile(r"(?:[a-z0-9]+_)*pin", re.IGNORECASE)
_GPIO: Final = re.compile(
    r"""(["']?)(?:GPIO\d{1,2}|[DA]\d{1,2}|P\d\.\d{1,2}|\d{1,2})\1""",
    re.IGNORECASE,
)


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


def _is_pin_key(name: str) -> bool:
    """Return whether a key names a pin, and nothing that is a secret.

    What comes before the pin decides: `tx_pin` is wiring, `pwd_pin` and
    `api_key_pin` are not.
    """
    if not _PIN_KEY.fullmatch(name):
        return False
    before_pin = name[: -len("pin")]
    return not (before_pin and is_secret_key(before_pin))


def _hidden_substitutions(lines: list[str]) -> set[str]:
    """Return the substitutions a secret is put in with, like `key: ${api_key}`.

    Its value is written under `substitutions`, by a name that need not
    say it is a secret.
    """
    hidden: set[str] = set()
    for line in lines:
        found = _KEY_LINE.fullmatch(line)
        if found is not None and found["value"] and is_secret_key(found["key"]):
            hidden.update(_SUBSTITUTION.findall(found["value"]))
    return hidden


def _substitution_lines(lines: list[str]) -> set[int]:
    """Return which lines are under `substitutions`, by their index.

    At any depth, like in a package, and the `vars` of an included package
    too: everything below the key, until a key at its column or before.
    """
    under: set[int] = set()
    # The column of the `substitutions` key while in it.
    section: int | None = None
    for index, line in enumerate(lines):
        if (found := _SECTION_LINE.fullmatch(line)) is not None:
            column = len(found["indent"])
            if section is not None and column <= section:
                section = None
            if section is None and found["key"] in _SUBSTITUTION_SECTIONS:
                section = column
        if section is not None:
            under.add(index)
    return under


def _is_gpio(found: re.Match[str], *, hidden: set[str], in_substitutions: bool) -> bool:
    """Return whether a key line is a pin a device is wired to.

    Never under `substitutions`, nor what a secret puts in: a value there
    can end up anywhere, also in a password, through another substitution
    or a form Spook does not read.
    """
    return (
        not in_substitutions
        and found["key"] not in hidden
        and _is_pin_key(found["key"])
        and bool(_GPIO.fullmatch(found["value"] or ""))
    )


def _indent(line: str) -> int:
    """Return how far a line is indented."""
    return len(line) - len(line.lstrip())


def without_secrets(text: str) -> str:
    """Return a YAML configuration without the secrets written in it.

    A value from secrets.yaml stays the reference it is: it tells which
    secret, not what it is, and so does a substitution put in. A password
    written right in the file does not, also when it goes on below its key,
    or is written under substitutions for a secret to use.
    """
    lines = text.splitlines()
    hidden = _hidden_substitutions(lines)

    def _is_secret(name: str) -> bool:
        return is_secret_key(name) or name in hidden

    kept: list[str] = []
    # The column of a secret key whose value goes on below it, while in it.
    below: int | None = None
    substitution_lines = _substitution_lines(lines)
    for index, line in enumerate(lines):
        if below is not None:
            if not line.strip() or _indent(line) > below:
                continue
            below = None

        found = _KEY_LINE.fullmatch(line)
        if found is None:
            kept.append(text_without_secrets(line, _is_secret))
            continue

        # The key is judged here, the rest of the line as any text: the
        # check for text would take `pin: GPIO4` for a PIN code.
        value = found["value"] or ""
        if not _is_secret(found["key"]) or _is_gpio(
            found, hidden=hidden, in_substitutions=index in substitution_lines
        ):
            after_key = found.end("key") + 1
            kept.append(
                line[:after_key] + text_without_secrets(line[after_key:], _is_secret)
            )
            continue

        # Nothing on the line, like `encryption:` above its key, or what
        # only refers to where the secret is.
        if (
            not value
            or _SECRET_REFERENCE.fullmatch(value)
            or _SUBSTITUTION.fullmatch(value.strip("\"'"))
        ):
            kept.append(line)
            continue

        if _BLOCK_SCALAR.fullmatch(value):
            below = len(found["lead"])
        kept.append(f"{found['lead']}{found['key']}: {REDACTED}")

    return "\n".join(kept)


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
            # A name can link to secrets.yaml, in the folder itself.
            if path.name.lower() in _SECRETS_FILES:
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
