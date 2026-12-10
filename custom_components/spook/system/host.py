"""Spook - Your homie. What the machine tells about itself, without the Supervisor.

Memory, processor, temperature, uptime and disk come from the kernel, read
with psutil the way Home Assistant's own hardware and system monitor
integrations read them. Home Assistant ships psutil itself, so it is there
on every installation. The serial ports come from Home Assistant's own USB
integration, the list its serial port picker shows.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Final

import psutil

from homeassistant.util import dt as dt_util

from .serial_port_apps import async_apps_that_may_use, may_be_used_by

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.components.usb.models import SerialPortConsumer
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

USB_DOMAIN: Final = "usb"
NETWORK_DOMAIN: Final = "network"

# Why a part only the Supervisor knows is not known.
WITHOUT_SUPERVISOR: Final = (
    "Home Assistant runs without the Supervisor here, and only the "
    "Supervisor knows this."
)

# How long the processor is watched to say how busy it is. Asked without
# one, psutil compares with its previous call, and answers 0.0 the first
# time: a quiet machine it never measured.
CPU_SAMPLE_SECONDS: Final = 0.5

# Sensors that measure the processor, by the name of their kernel driver.
# A board sensor like `acpitz` or a disk's `nvme` is not the processor.
_CPU_SENSORS: Final = frozenset(
    {
        "coretemp",
        "cpu-thermal",
        "cpu_thermal",
        "k10temp",
        "soc-thermal",
        "soc_thermal",
        "zenpower",
    }
)

_MEBI: Final = 1024**2
_GIBI: Final = 1024**3

_BY_ID: Final = "/dev/serial/by-id/"


@dataclass(slots=True)
class Reading:
    """What the kernel told, and why a part of it is not there."""

    booted_at: datetime | None = None
    memory: JsonObjectType | None = None
    cpu: JsonObjectType | None = None
    cpu_temperature: JsonObjectType | None = None
    disk: JsonObjectType | None = None
    not_known: dict[str, str] = field(default_factory=dict)


def _memory() -> JsonObjectType:
    """Return the memory, counted as Home Assistant's hardware page counts it.

    Used is what is not available: the cache the kernel gives back when it
    is asked for is free, as it should be.
    """
    memory = psutil.virtual_memory()
    return {
        "total_mb": round(memory.total / _MEBI, 1),
        "used_mb": round((memory.total - memory.available) / _MEBI, 1),
        "free_mb": round(memory.available / _MEBI, 1),
        "used_percent": memory.percent,
    }


def _cpu() -> JsonObjectType:
    """Return how busy the processor is, measured, not guessed."""
    data: JsonObjectType = {
        "used_percent": psutil.cpu_percent(interval=CPU_SAMPLE_SECONDS),
        "measured_over_seconds": CPU_SAMPLE_SECONDS,
        "cores": psutil.cpu_count(),
    }

    # Not every system counts a load average, and it is no less busy for it.
    try:
        data["load_average"] = [round(load, 2) for load in psutil.getloadavg()]
    except OSError:
        data["load_average"] = None
    return data


def _cpu_temperature() -> tuple[JsonObjectType | None, str | None]:
    """Return the hottest reading of the processor, or why there is none."""
    if not hasattr(psutil, "sensors_temperatures"):
        return None, "This operating system does not tell temperatures."

    readings = [
        (reading.current, sensor, reading.label or None)
        for sensor, sensor_readings in psutil.sensors_temperatures().items()
        if sensor in _CPU_SENSORS or "cpu" in sensor
        for reading in sensor_readings
        if reading.current is not None
    ]
    if not readings:
        return None, (
            "The machine has no processor temperature sensor Home Assistant "
            "can read. A virtual machine or a container on another operating "
            "system often has none."
        )

    celsius, sensor, label = max(readings, key=lambda reading: reading[0])
    return {"celsius": round(celsius, 1), "sensor": sensor, "label": label}, None


def _disk(path: str) -> JsonObjectType:
    """Return the use of the disk a path is on, in GB as the Supervisor counts."""
    usage = psutil.disk_usage(path)
    return {
        "total_gb": round(usage.total / _GIBI, 1),
        "used_gb": round(usage.used / _GIBI, 1),
        "free_gb": round(usage.free / _GIBI, 1),
        "used_percent": usage.percent,
        "measured_at": path,
    }


def read_machine(config_dir: str) -> Reading:
    """Return what the kernel tells about the machine. Blocks: run it in the executor.

    It watches the processor for a moment, which is why. Each part that
    fails is said to have failed, the others are still read.
    """
    reading = Reading()

    try:
        reading.booted_at = dt_util.utc_from_timestamp(psutil.boot_time())
    except OSError as err:
        reading.not_known["uptime"] = f"The kernel did not tell: {err}"

    try:
        reading.memory = _memory()
    except OSError as err:
        reading.not_known["memory"] = f"The kernel did not tell: {err}"

    try:
        reading.cpu = _cpu()
    except OSError as err:
        reading.not_known["cpu"] = f"The kernel did not tell: {err}"

    try:
        reading.cpu_temperature, reason = _cpu_temperature()
    except OSError as err:
        reason = f"The kernel did not tell: {err}"
    if reason is not None:
        reading.not_known["cpu_temperature"] = reason

    try:
        reading.disk = _disk(config_dir)
    except OSError as err:
        reading.not_known["disk"] = f"The kernel did not tell: {err}"

    return reading


def uptime(booted_at: datetime) -> JsonObjectType:
    """Return when the machine booted, and how long ago, in words too."""
    seconds = max(0, int((dt_util.utcnow() - booted_at).total_seconds()))
    days, rest = divmod(seconds, 86400)
    hours, rest = divmod(rest, 3600)
    minutes = rest // 60

    parts = [
        f"{count} {unit}{'' if count == 1 else 's'}"
        for count, unit in ((days, "day"), (hours, "hour"), (minutes, "minute"))
        if count
    ]
    return {
        "booted_at": booted_at.isoformat(),
        "up_seconds": seconds,
        "up_for": ", ".join(parts[:2]) or "less than a minute",
    }


async def async_network_adapters(
    hass: HomeAssistant,
) -> tuple[JsonObjectType | None, str | None]:
    """Return the network adapters Home Assistant uses, or why not known.

    The list of its network settings: an enabled adapter is one Home
    Assistant listens and announces itself on for discovery, like mDNS and
    SSDP; the default one has the default route. Without a choice made,
    Home Assistant picks them itself (`auto`).
    """
    if NETWORK_DOMAIN not in hass.config.components:
        return None, (
            "Home Assistant's network integration is not loaded, so which "
            "network adapters it uses is not known."
        )

    # Imported here: only used once the network integration is loaded,
    # and then it already is.
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components import network  # noqa: PLC0415

    try:
        adapters = await network.async_get_adapters(hass)
        rows = [
            {
                "name": adapter["name"],
                "enabled": adapter["enabled"],
                "default": adapter["default"],
                "auto": adapter["auto"],
                "ipv4": [
                    f"{address['address']}/{address['network_prefix']}"
                    for address in adapter["ipv4"]
                ],
                "ipv6": [
                    f"{address['address']}/{address['network_prefix']}"
                    for address in adapter["ipv6"]
                ],
            }
            for adapter in adapters
        ]
    except (AttributeError, KeyError, TypeError) as err:
        return None, (
            "Spook could not read the network adapters from Home Assistant: "
            f"{type(err).__name__}."
        )

    # Enabled first, the default one first of those.
    rows.sort(key=lambda row: (not row["enabled"], not row["default"], row["name"]))
    return {
        "only_default_enabled": not any(
            row["enabled"] and not row["default"] for row in rows
        ),
        "adapters": rows,
    }, None


async def async_serial_ports(
    hass: HomeAssistant,
) -> tuple[list[JsonObjectType] | None, str | None]:
    """Return the serial ports and what uses each, or why they are not known.

    The stable path under `/dev/serial/by-id/` comes first: a USB stick can
    be `/dev/ttyUSB0` today and `/dev/ttyUSB1` after a reboot, its by-id
    path stays. The integrations and apps using a port are the ones Home
    Assistant itself attributes it to, from their configuration.
    """
    if USB_DOMAIN not in hass.config.components:
        return None, (
            "Home Assistant's USB integration is not loaded, so the serial "
            "ports are not scanned."
        )

    # Imported here: it is only ever used once the USB integration is
    # loaded, and then it already is. A test swaps what is on the module.
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components import usb  # noqa: PLC0415

    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.usb.consumers import (  # noqa: PLC0415
        UNSCANNABLE_PORT_SCHEMES,
    )

    try:
        ports = await usb.async_scan_serial_ports(hass)
    except OSError as err:
        return None, f"Scanning the serial ports failed: {err}"

    consumers = await usb.async_get_serial_port_consumers(hass, ports)

    rows = [
        {
            "by_id_path": port.device if port.device.startswith(_BY_ID) else None,
            "device": port.resolved_device or port.device,
            "found": True,
            "vid": getattr(port, "vid", None),
            "pid": getattr(port, "pid", None),
            "serial_number": port.serial_number,
            "manufacturer": port.manufacturer,
            "description": port.description,
            "used_by": _used_by(consumers.get(port.device, [])),
        }
        for port in ports
    ]

    # Set up on a port the scan did not find: unplugged, or plugged into
    # something else. Keyed by the path it was set up with, the case
    # somebody asks about when a stick stopped working. A radio on the
    # network (socket://, esphome:// and the like) is never in a scan:
    # found while it is set up, as Home Assistant itself has it.
    scanned = {port.device for port in ports}
    rows.extend(
        {
            "by_id_path": path if path.startswith(_BY_ID) else None,
            "device": path,
            "found": path.startswith(UNSCANNABLE_PORT_SCHEMES),
            "vid": None,
            "pid": None,
            "serial_number": None,
            "manufacturer": None,
            "description": None,
            "used_by": _used_by(path_consumers),
        }
        for path, path_consumers in consumers.items()
        if path not in scanned
    )

    await _async_add_apps_that_may_use(hass, rows)

    # What is missing first, then a USB stick, the ports built into the
    # board last.
    rows.sort(key=lambda row: (row["found"], row["vid"] is None, row["device"]))
    return rows, None


async def _async_add_apps_that_may_use(
    hass: HomeAssistant, rows: list[JsonObjectType]
) -> None:
    """Say who may use a port nothing is attributed to, never that nobody does.

    Only a port of this machine: a radio on the network is no app's to map.
    `used_by` turns null, `used_by_unknown` says why, and `may_be_used_by`
    names the running apps that can reach it.
    """
    unclaimed = [
        row
        for row in rows
        if not row["used_by"] and row["found"] and str(row["device"]).startswith("/")
    ]
    if not unclaimed:
        return

    apps = await async_apps_that_may_use(hass)
    if apps is None:
        return

    for row in unclaimed:
        if isinstance(apps, str):
            row["used_by"] = None
            row["used_by_unknown"] = apps
            continue

        if not (maybe := may_be_used_by(row, apps)):
            continue

        names = ", ".join(str(app["title"]) for app in maybe)
        row["used_by"] = None
        row["used_by_unknown"] = (
            f"No integration or app names this port, but {names} can reach "
            "it and may pick it in its own settings, like Z-Wave JS UI does. "
            "Whether it uses it is not known."
        )
        row["may_be_used_by"] = maybe


def _used_by(consumers: list[SerialPortConsumer]) -> list[JsonObjectType]:
    """Return what uses a serial port, the integrations and apps."""
    return [
        {
            "kind": consumer.kind,
            "title": consumer.title,
            "integration": consumer.domain,
            "config_entry_id": consumer.config_entry_id,
            "app": consumer.slug,
            "active": consumer.active,
        }
        for consumer in consumers
    ]
