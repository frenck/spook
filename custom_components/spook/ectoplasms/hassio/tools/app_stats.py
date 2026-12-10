"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, override

from aiohasupervisor import SupervisorError
from aiohasupervisor.models import AddonState
import probatio

from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import DEFAULT_LIMIT, MAX_LIMIT, READ_ONLY, ToolGroup
from ....system.apps import (
    AbstractSpookAppTool,
    async_installed_apps,
    async_resolve_installed_app,
    human_bytes,
    supervisor_message,
)

if TYPE_CHECKING:
    from aiohasupervisor import SupervisorClient
    from aiohasupervisor.models import AddonsStats, InstalledAddon
    from aiohasupervisor.models.host import DiskUsage

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


# Why the network of an app on the host network has no numbers.
_HOST_NETWORK = (
    "not measured: the app is on the host network, and its traffic is not "
    "counted apart from the machine's"
)
# Why the network of an app has no numbers, when nothing was counted and the
# Supervisor could not say whether the app is on the host network.
_NOT_CHECKED = (
    "not known: nothing was counted, and whether the app is on the host "
    "network could not be checked"
)


# Why the disk reads and writes of an app have no numbers. The Supervisor
# adds up only what Docker labels `Read` and `Write`, the way the first
# control groups of Linux (cgroup v1) put it. A system on cgroup v2 labels
# them `read` and `write`, so it counts nothing, ever (Supervisor,
# `docker/stats.py`). An app that ran for a while has read something.
_DISK_IO_NOT_MEASURED = (
    "not measured: the Supervisor counted no disk reads nor writes at all, "
    "which is what it says on a system where it cannot count them"
)
# The folders of an app the Supervisor counts the size of, in its storage
# breakdown. Both hold a folder per app, named after its slug.
_APP_FOLDERS = ("addons_data", "addons_config")


def _row(
    app: InstalledAddon,
    stats: AddonsStats,
    disk_used: int | str,
    *,
    network_unknown: str | None = None,
) -> JsonObjectType:
    """Return what an app uses, in units people read.

    `disk_used` is the size of its folders, or why that is not known.
    """
    row: JsonObjectType = {
        "slug": app.slug,
        "name": app.name,
        "cpu_percent": round(stats.cpu_percent, 1),
        "memory_used": human_bytes(stats.memory_usage),
        "memory_limit": human_bytes(stats.memory_limit),
        "memory_percent": round(stats.memory_percent, 1),
        "network_received": human_bytes(stats.network_rx),
        "network_sent": human_bytes(stats.network_tx),
        "disk_read": human_bytes(stats.blk_read),
        "disk_written": human_bytes(stats.blk_write),
        "disk_used": None,
    }

    # Zero there is no traffic counted, not no traffic.
    if network_unknown is not None:
        row["network_received"] = None
        row["network_sent"] = None
        row["network_not_measured"] = network_unknown

    if stats.blk_read == 0 and stats.blk_write == 0:
        row["disk_read"] = None
        row["disk_written"] = None
        row["disk_io_not_measured"] = _DISK_IO_NOT_MEASURED

    if isinstance(disk_used, str):
        row["disk_used_not_measured"] = disk_used
    else:
        row["disk_used"] = human_bytes(disk_used)
    return row


def _sizes_by_slug(usage: DiskUsage) -> dict[str, int]:
    """Return the size of the data and config folders of every app, by its slug.

    The Supervisor lists only folders with something in them: an app that
    is not listed has empty folders, or none.
    """
    sizes: dict[str, int] = {}
    for folder in usage.children or ():
        if folder.id not in _APP_FOLDERS:
            continue
        for app_folder in folder.children or ():
            sizes[app_folder.id] = sizes.get(app_folder.id, 0) + app_folder.used_bytes
    return sizes


async def _async_disk_used(client: SupervisorClient) -> dict[str, int] | str:
    """Return how much disk each app takes, or why that is not known.

    One look at the Supervisor's storage breakdown, the one of the storage
    settings page: two levels deep is a folder per app.
    """
    try:
        usage = await client.host.get_disk_usage(max_depth=2)
    except AttributeError:
        # A client of before the storage breakdown, with an older Home
        # Assistant.
        return (
            "not measured: this version of Home Assistant cannot ask the "
            "Supervisor for the size of the app folders"
        )
    except SupervisorError as err:
        return (
            "not measured: the Supervisor could not tell the size of the app "
            f"folders ({supervisor_message(str(err)) or type(err).__name__})"
        )
    return _sizes_by_slug(usage)


async def _async_network_unknown(
    client: SupervisorClient, read: list[tuple[InstalledAddon, AddonsStats]]
) -> dict[str, str]:
    """Return why the network numbers of an app mean nothing, by its slug.

    Only apps with nothing counted are asked about: an app with traffic
    counted is on a network of its own. One on the host network is not
    measured. One the Supervisor could not tell about might be, so its
    zeros are not known to be zeros either.
    """
    silent = [
        app.slug
        for app, stats in read
        if stats.network_rx == 0 and stats.network_tx == 0
    ]
    infos = await asyncio.gather(
        *(client.addons.addon_info(slug) for slug in silent),
        return_exceptions=True,
    )
    unknown: dict[str, str] = {}
    for slug, info in zip(silent, infos, strict=True):
        if isinstance(info, SupervisorError):
            unknown[slug] = _NOT_CHECKED
            continue
        if isinstance(info, BaseException):
            raise info
        if info.host_network:
            unknown[slug] = _HOST_NETWORK
    return unknown


async def _async_rows(
    client: SupervisorClient, page: list[tuple[InstalledAddon, AddonsStats]]
) -> list[JsonObjectType]:
    """Return the rows of a page of apps, numbers only where measured."""
    unknown, disk_used = await asyncio.gather(
        _async_network_unknown(client, page), _async_disk_used(client)
    )
    return [
        _row(
            app,
            stats,
            disk_used if isinstance(disk_used, str) else disk_used.get(app.slug, 0),
            network_unknown=unknown.get(app.slug),
        )
        for app, stats in page
    ]


def _unreadable(app: InstalledAddon, err: SupervisorError) -> JsonObjectType:
    """Return the row of an app the Supervisor could not read the use of."""
    return {
        "slug": app.slug,
        "name": app.name,
        "error": (
            f"could not read: {supervisor_message(str(err)) or type(err).__name__}"
        ),
    }


def _next(after: int, total: int) -> str:
    """Return what to call now for the rest of the apps, if any are left."""
    if total <= after:
        return "That is all of them."
    return (
        f"spook__app_stats with the same limit and an offset of {after} for "
        f"the rest of the {total} apps."
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookAppTool):
    """Tell what the running apps use of the machine."""

    name = "spook__app_stats"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:memory"
    title = "Show what apps use"
    description = (
        "What the running Home Assistant apps (formerly add-ons) use of the "
        "machine right now: CPU, memory used against its limit, network "
        "received and sent, disk read and written since the app started, and "
        "disk space used by its data and config folders (disk_used). "
        "Use it when someone asks which app or add-on uses so much memory, CPU "
        "or network, or why the machine is slow or busy. The heaviest on "
        "memory first. For every running app, or one named. An app on the host "
        "network has no network numbers, nor has one that might be but could "
        "not be checked: those are null, with `network_not_measured` saying "
        "why. Never read that as no traffic. Disk read and written are null "
        "with `disk_io_not_measured` when the Supervisor counted nothing, "
        "which is what it says on systems where it cannot count them; "
        "disk_used is null with `disk_used_not_measured` when the Supervisor "
        "could not tell. An app the Supervisor could not read is listed as "
        "such."
    )
    annotations = READ_ONLY
    doing = "read what the apps use"
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "app",
                description=(
                    "Only this app, by its slug like 'core_mosquitto', or by "
                    "its name. Leave out for every running app."
                ),
            ): str,
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of apps to return "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
            probatio.Optional(
                "offset",
                description="How many apps to skip, for the next page (default: 0).",
                default=0,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=0)),
        }
    )

    @override
    async def _async_run_with(
        self,
        hass: HomeAssistant,
        client: SupervisorClient,
        args: dict[str, Any],
        llm_context: LLMContext,
    ) -> ToolResult:
        """Ask the Supervisor for every app at once, and sort what came back."""
        if reference := args.get("app"):
            app = await async_resolve_installed_app(client, reference)
            if app.state != AddonState.STARTED:
                return ToolResult(
                    data={
                        "total": 0,
                        "apps": [],
                        "hint": (
                            f"{app.name} ({app.slug}) is {app.state}, not "
                            "running, so it uses nothing to read."
                        ),
                    }
                )
            running = [app]
        else:
            running = [
                app
                for app in await async_installed_apps(client)
                if app.state == AddonState.STARTED
            ]

        if not running:
            return ToolResult(
                data={"total": 0, "apps": [], "hint": "No app is running."}
            )

        results = await asyncio.gather(
            *(client.addons.addon_stats(app.slug) for app in running),
            return_exceptions=True,
        )

        read: list[tuple[InstalledAddon, AddonsStats]] = []
        unreadable: list[JsonObjectType] = []
        for app, result in zip(running, results, strict=True):
            if isinstance(result, SupervisorError):
                unreadable.append(_unreadable(app, result))
            elif isinstance(result, BaseException):
                # Not the Supervisor saying no: a fault, and not hidden.
                raise result
            else:
                read.append((app, result))

        read.sort(key=lambda pair: (-pair[1].memory_usage, pair[0].slug))
        offset: int = args["offset"]
        page = read[offset : offset + args["limit"]]
        data: JsonObjectType = {
            "total": len(running),
            "apps": await _async_rows(client, page),
            "next": _next(offset + len(page), len(read)),
        }
        # Never cut by the limit: an app that could not be read is not one
        # that uses nothing.
        if unreadable:
            data["could_not_read"] = unreadable
        return ToolResult(data=data)
