"""Spook - Your homie. The apps that may use a serial port, when nothing says so.

Home Assistant attributes a serial port to an app only when the app's
options name it (`components/usb/consumers.py`). Plenty of apps pick their
port in their own settings instead, like Z-Wave JS UI: their options name
no port at all, and the port looks unused while the app holds it.

What the Supervisor does say is which devices an app can reach: every
serial port with `uart`, every USB device with `usb`, all of the host with
`full_access`, and the devices mapped into it by name in `devices`. An app
that can reach a port, runs, and names no port in its options may well be
the one using it. That is a maybe, said as one: whether it uses it is not
known, never "no users".
"""

from __future__ import annotations

from collections.abc import Mapping
import os
from typing import TYPE_CHECKING, Any, Final

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

# The Supervisor's state of an app that runs.
_STARTED: Final = "started"

# What lets an app reach a serial port, the way the Supervisor names it.
_ACCESS: Final = ("uart", "usb", "full_access")


def _names_a_device(value: Any) -> bool:
    """Return whether options name a device anywhere, the way Home Assistant looks."""
    if isinstance(value, str):
        return value.startswith("/dev/")
    if isinstance(value, Mapping):
        return any(_names_a_device(item) for item in value.values())
    if isinstance(value, list):
        return any(_names_a_device(item) for item in value)
    return False


def _resolved(paths: set[str]) -> dict[str, str]:
    """Return where each device path leads. Runs in the executor."""
    return {path: os.path.realpath(path) for path in paths}


async def async_apps_that_may_use(
    hass: HomeAssistant,
) -> list[tuple[JsonObjectType, set[str]]] | str | None:
    """Return the running apps that can reach serial ports, or why not known.

    Each with the device paths mapped into it by name, resolved. None on a
    system without apps.
    """
    # Imported here: only asked on a system with the Supervisor.
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components import hassio  # noqa: PLC0415

    if hassio.DOMAIN not in hass.config.components:
        return None

    try:
        apps = hassio.get_addons_info(hass)
    except hassio.HassioNotReadyError:
        return (
            "Home Assistant has not read the apps yet, so whether an app uses "
            "it is not known."
        )
    except (AttributeError, KeyError, TypeError) as err:
        return (
            "Spook could not read the apps from Home Assistant, so whether an "
            f"app uses it is not known: {type(err).__name__}."
        )

    candidates: list[tuple[JsonObjectType, list[str]]] = []
    for slug, info in apps.items():
        if not isinstance(info, Mapping) or info.get("state") != _STARTED:
            continue
        # Home Assistant already counts an app that names its port.
        if _names_a_device(info.get("options")):
            continue

        access = [name for name in _ACCESS if info.get(name)]
        mapped = [
            device
            for device in info.get("devices") or ()
            if isinstance(device, str) and device.startswith("/dev/")
        ]
        if not access and not mapped:
            continue

        candidates.append(
            (
                {
                    "app": slug,
                    "title": info.get("name") or slug,
                    "active": True,
                    "can_reach": access,
                },
                mapped,
            )
        )

    resolved = await hass.async_add_executor_job(
        _resolved, {device for _app, mapped in candidates for device in mapped}
    )
    return [
        (app, {*mapped, *(resolved[device] for device in mapped)})
        for app, mapped in candidates
    ]


def may_be_used_by(
    row: JsonObjectType, apps: list[tuple[JsonObjectType, set[str]]]
) -> list[JsonObjectType]:
    """Return the apps that may use the port of a row, the ones mapping it first."""
    paths = {row["device"], row["by_id_path"]}
    mapping = [{**app, "mapped": True} for app, mapped in apps if paths & mapped]
    reaching = [
        {**app, "mapped": False}
        for app, mapped in apps
        if not paths & mapped and _reaches(app["can_reach"], usb=row["vid"] is not None)
    ]
    return [*mapping, *reaching]


def _reaches(access: list[str], *, usb: bool) -> bool:
    """Return whether an app's access reaches a port: USB access only a USB one."""
    return "uart" in access or "full_access" in access or (usb and "usb" in access)
