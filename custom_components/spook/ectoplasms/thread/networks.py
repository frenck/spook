"""Spook - Your homie. The Thread networks a tool reads, and the routers on them.

The one place Spook's Thread tools reach into Home Assistant's Thread and
OpenThread Border Router integrations: the store Thread keeps its datasets
in, the border routers it read from mDNS, the routes and neighbours its own
diagnostics read from the host, and the REST client the OpenThread Border
Router integration keeps on its config entries. None of it has a public way
in that tells this much. Kept here, so a change in either integration breaks
one module, not each tool.

A dataset is the credentials of a network: its network key and PSKc open
the door to every device on it. Nothing here hands either out, nor the TLV
they are in.
"""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, Final

from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import issue_registry as ir
from homeassistant.util.hass_dict import HassKey

from ...const import LOGGER

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from homeassistant.components.thread.dataset_store import (
        DatasetEntry,
        DatasetStore,
    )
    from homeassistant.components.thread.discovery import ThreadRouterDiscoveryData
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

# By value: importing the Thread integration needs its library, which is
# only there once it is set up. Every tool module is imported when Spook
# sets up, whether Thread is there or not. Its own code is imported in the
# functions below, which only run once it is.
THREAD_DOMAIN: Final = "thread"
OTBR_DOMAIN: Final = "otbr"
# Whose tools tell the Thread role of each Matter device.
MATTER_DOMAIN: Final = "matter"

# Home Assistant's MCP server cancels a tool call that runs past 60
# seconds (TIMEOUT in homeassistant/components/mcp_server/http.py), and
# the assistant then gets nothing at all. Every Thread tool answers within
# this, with room to spare.
TOOL_BUDGET: Final = 45

# One question to the REST API of a border router. It is on the local
# network, and answers right away, or something is wrong.
OTBR_TIMEOUT: Final = 10

# Reading the routes and neighbours of the host. Netlink answers right
# away, or not at all.
ROUTES_TIMEOUT: Final = 10

# The read of the routes of the host still running, if any. One at a time:
# a read Spook stopped waiting for still runs in the executor, and cannot
# be stopped. A host where netlink hangs would otherwise get another stuck
# thread with every call of the tool, until the executor has none left.
# Kept with Home Assistant, not in a global: the task is of its loop.
_DATA_ROUTES_READ: HassKey[asyncio.Task[dict[str, Any]]] = HassKey(
    "spook_thread_routes_read"
)

OUT_OF_TIME: Final = "Not asked: Spook's time for this answer ran out first."

# The states of a neighbour in the host's neighbour cache, by their bit in
# the kernel's NUD state. As `ip neigh` names them.
_NEIGHBOUR_STATES: Final = {
    0x01: "incomplete",
    0x02: "reachable",
    0x04: "stale",
    0x08: "delay",
    0x10: "probe",
    0x20: "failed",
    0x40: "noarp",
    0x80: "permanent",
}


# A clock with one question to answer: how much time is left.
# pylint: disable-next=too-few-public-methods
class Budget:
    """The time a tool has left to answer in, out of TOOL_BUDGET."""

    def __init__(self) -> None:
        """Start the clock."""
        self._loop = asyncio.get_running_loop()
        self._ends = self._loop.time() + TOOL_BUDGET

    def left(self) -> float:
        """Return the seconds left, zero or less once it ran out."""
        return self._ends - self._loop.time()


async def async_store(hass: HomeAssistant) -> DatasetStore:
    """Return the store Thread keeps the datasets Home Assistant knows in.

    Private: the Thread integration's public helpers hand out one TLV at a
    time, credentials and all, and do not say which is preferred, where it
    came from, or which border router it prefers.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.thread.dataset_store import (  # noqa: PLC0415
        async_get_store,
    )

    return await async_get_store(hass)


def preferred_entry(store: DatasetStore) -> DatasetEntry | None:
    """Return the dataset of the preferred network, or None without one."""
    if (preferred := store.preferred_dataset) is None:
        return None
    return store.datasets.get(preferred)


def network_summary(entry: DatasetEntry) -> JsonObjectType:
    """Return which network a dataset is: no more than tells it apart."""
    return {
        "dataset_id": entry.id,
        "network_name": entry.network_name,
        "channel": entry.channel,
        "extended_pan_id": entry.extended_pan_id,
    }


def network_row(entry: DatasetEntry, preferred_id: str | None) -> JsonObjectType:
    """Return one network Home Assistant knows, without its credentials."""
    # pylint: disable-next=import-outside-toplevel
    from python_otbr_api.tlv_parser import MeshcopTLVType  # noqa: PLC0415

    # Not `entry.pan_id`: that turns a dataset without one into "None".
    pan_id = entry.dataset.get(MeshcopTLVType.PANID)

    return {
        **network_summary(entry),
        "pan_id": str(pan_id) if pan_id is not None else None,
        "preferred": entry.id == preferred_id,
        "preferred_border_agent_id": entry.preferred_border_agent_id,
        "preferred_extended_address": entry.preferred_extended_address,
        "source": entry.source,
        "created": entry.created.isoformat(),
    }


async def async_border_routers(hass: HomeAssistant) -> list[ThreadRouterDiscoveryData]:
    """Return the border routers Home Assistant saw on mDNS, from its cache.

    No traffic: what Home Assistant's zeroconf already heard. Private, the
    reader Thread's own diagnostics use.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components import zeroconf  # noqa: PLC0415

    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.thread.discovery import (  # noqa: PLC0415
        async_read_zeroconf_cache,
    )

    routers = async_read_zeroconf_cache(await zeroconf.async_get_async_instance(hass))
    return sorted(
        routers, key=lambda router: (router.extended_pan_id, router.extended_address)
    )


def border_router_row(router: ThreadRouterDiscoveryData) -> JsonObjectType:
    """Return one border router as it announces itself on mDNS."""
    return {
        "extended_address": router.extended_address,
        "border_agent_id": router.border_agent_id,
        "extended_pan_id": router.extended_pan_id,
        "network_name": router.network_name,
        "vendor_name": router.vendor_name,
        "model_name": router.model_name,
        "brand": router.brand,
        "thread_version": router.thread_version,
        "server": router.server,
        "addresses": sorted(router.addresses),
        "unconfigured": router.unconfigured,
    }


async def async_routing(
    hass: HomeAssistant, budget: Budget
) -> tuple[dict[str, Any] | None, str | None]:
    """Return the routes and neighbours Thread's diagnostics read, or why not.

    By extended PAN ID, with the routers in it by their server name, as
    the diagnostics write them. They read the host's route table and
    neighbour cache with pyroute2, which needs netlink: a host without it
    has none to tell.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.thread.diagnostics import (  # noqa: PLC0415
        async_get_config_entry_diagnostics,
    )

    if not (entries := hass.config_entries.async_entries(THREAD_DOMAIN)):
        return None, "Thread has no config entry to read its diagnostics of."

    wait = min(ROUTES_TIMEOUT, budget.left())
    if wait <= 0:
        return None, OUT_OF_TIME

    if (read := hass.data.get(_DATA_ROUTES_READ)) is None or read.done():
        read = hass.async_create_background_task(
            async_get_config_entry_diagnostics(hass, entries[0]),
            "Spook reads the routes of the Thread networks",
        )
        # Whoever stopped waiting for it does not ask how it ended.
        read.add_done_callback(_retrieve)
        hass.data[_DATA_ROUTES_READ] = read

    try:
        async with asyncio.timeout(wait):
            # Shielded: running out of time stops the wait, not the read,
            # which the next call joins.
            diagnostics = await asyncio.shield(read)
    except TimeoutError:
        # The read in the executor is not stopped by this, and ends by itself.
        if wait < ROUTES_TIMEOUT:
            reason = (
                f"Spook's time for the whole answer, {TOOL_BUDGET} seconds, "
                "ran out before the routes of the host were read."
            )
        else:
            reason = (
                "Reading the routes of the host did not finish within "
                f"{ROUTES_TIMEOUT} seconds."
            )
        return None, reason
    # A host where netlink is not there, or not allowed.
    except OSError as err:
        return None, f"Reading the routes of the host failed: {err}"
    # pyroute2 can fail in any way on a host it does not know, and the rest
    # of what the tool tells still stands.
    # pylint: disable-next=broad-exception-caught
    except Exception as err:  # noqa: BLE001
        LOGGER.exception("Reading the routes of the Thread networks failed")
        return None, (
            f"Reading the routes of the host failed: {err or type(err).__name__}"
        )

    return diagnostics["networks"], None


def _retrieve(read: asyncio.Task[dict[str, Any]]) -> None:
    """Take how a read of the routes ended, so it is not logged as never retrieved.

    The call that waited for it tells it. One that stopped waiting has
    nothing to tell it to.
    """
    if not read.cancelled():
        read.exception()


def routes_of(
    routing: dict[str, Any], router: ThreadRouterDiscoveryData
) -> tuple[list[JsonObjectType] | None, list[JsonObjectType] | None]:
    """Return the routes a border router announces to the host, and its neighbours.

    None for both when they were not read for it: Thread's diagnostics skip
    a router without a server name, and only know the routers that were in
    the cache when they read it. Not the same as a router without routes.
    """
    found = (
        routing.get(router.extended_pan_id, {}).get("routers", {}).get(router.server)
        if router.server
        else None
    )
    if found is None:
        return None, None

    routes = [
        {"prefix": prefix, **route} for prefix, route in sorted(found["routes"].items())
    ]
    neighbours = [
        {
            "address": address,
            "link_layer_address": neighbour["lladdr"],
            "state": _neighbour_state(neighbour["state"]),
            "probes": neighbour["probes"],
        }
        for address, neighbour in sorted(found["neighbours"].items())
    ]
    return routes, neighbours


def _neighbour_state(state: int) -> str:
    """Return the state of a neighbour by name, as `ip neigh` writes it."""
    names = [name for bit, name in _NEIGHBOUR_STATES.items() if state & bit]
    return " ".join(names) or "none"


def routing_rows(routing: dict[str, Any]) -> list[JsonObjectType]:
    """Return the prefixes of each network, and the routers no one announced."""
    return [
        {
            "extended_pan_id": extended_pan_id,
            "network_name": network["name"],
            "prefixes": sorted(network["prefixes"]),
            "unexpected_routers": sorted(network["unexpected_routers"]),
        }
        for extended_pan_id, network in sorted(routing.items())
    ]


@callback
def async_border_router_entries(hass: HomeAssistant) -> list[ConfigEntry[Any]]:
    """Return the config entries of the OpenThread Border Router, loaded or not.

    One that failed to set up is a border router nobody can ask, which is
    worth telling. Disabled and ignored ones are not.
    """
    return hass.config_entries.async_entries(
        OTBR_DOMAIN, include_ignore=False, include_disabled=False
    )


def _reason(err: Exception) -> str:
    """Return why a call to a border router failed, from what is under it.

    The OpenThread Border Router integration wraps what went wrong in an
    error of its own, which only says the API failed.
    """
    cause = err.__cause__ or err
    return str(cause) or str(err) or type(cause).__name__


async def _async_call[T](
    budget: Budget, call: Callable[[], Awaitable[T]]
) -> tuple[T | None, str | None]:
    """Ask a border router one thing, bounded in time, and return it or why not."""
    wait = min(OTBR_TIMEOUT, budget.left())
    if wait <= 0:
        return None, OUT_OF_TIME

    try:
        async with asyncio.timeout(wait):
            return await call(), None
    except TimeoutError:
        if wait < OTBR_TIMEOUT:
            return None, (
                f"Spook's time for the whole answer, {TOOL_BUDGET} seconds, "
                "ran out before the border router answered."
            )
        return None, f"The border router did not answer within {OTBR_TIMEOUT} seconds."
    except HomeAssistantError as err:
        return None, f"The border router failed to answer: {_reason(err)}"
    # The border router can fail in any way, and the rest of what the tool
    # tells still stands.
    # pylint: disable-next=broad-exception-caught
    except Exception as err:  # noqa: BLE001
        LOGGER.exception("Asking an OpenThread Border Router failed")
        return None, f"Asking the border router failed: {_reason(err)}"


def _empty_border_router(entry: ConfigEntry[Any]) -> JsonObjectType:
    """Return a border router of Home Assistant before anything is read from it."""
    return {
        "entry_id": entry.entry_id,
        "title": entry.title,
        "state": entry.state.value,
        "url": entry.data.get("url"),
        "extended_address": None,
        "border_agent_id": None,
        "has_active_dataset": None,
        "channel": None,
        "extended_pan_id": None,
        "network_name": None,
        "coprocessor_version": None,
        "errors": {},
    }


def _dataset_fields(tlvs: bytes) -> JsonObjectType:
    """Return which network an active dataset is of, and nothing else in it.

    The network key is in there too, so only the fields that tell the
    network apart are read off it. Parsed here, and not by the integration:
    what that makes of a dataset differs per version of Home Assistant.
    """
    # pylint: disable-next=import-outside-toplevel
    from python_otbr_api import tlv_parser  # noqa: PLC0415

    try:
        dataset = tlv_parser.parse_tlv(tlvs.hex())
    except tlv_parser.TLVError:
        # Not what was wrong with it: that can have a part of it in it.
        message = "The border router has a dataset that Spook cannot read."
        raise ValueError(message) from None

    channel = dataset.get(tlv_parser.MeshcopTLVType.CHANNEL)
    network_name = dataset.get(tlv_parser.MeshcopTLVType.NETWORKNAME)
    extended_pan_id = dataset.get(tlv_parser.MeshcopTLVType.EXTPANID)

    return {
        "channel": channel.channel if channel else None,
        "network_name": network_name.name if network_name else None,
        "extended_pan_id": extended_pan_id.data.hex() if extended_pan_id else None,
    }


async def async_read_border_router(
    entry: ConfigEntry[Any], budget: Budget
) -> JsonObjectType:
    """Return what a border router of Home Assistant says about itself.

    Read over its REST API, one question at a time, each bounded in time.
    A question that fails is told next to the others that did not.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.config_entries import ConfigEntryState  # noqa: PLC0415

    errors: dict[str, str] = {}
    row = {**_empty_border_router(entry), "errors": errors}

    if entry.state is not ConfigEntryState.LOADED:
        errors["config_entry"] = (
            f"The OpenThread Border Router integration has not loaded this "
            f"border router ({entry.state.value}): Spook cannot ask it anything."
        )
        return row

    # Private: the REST client the OpenThread Border Router integration
    # keeps on its config entry, an `OTBRData`.
    data = entry.runtime_data

    # The addresses come as bytes, written as hex everywhere else.
    for field, call in (
        ("extended_address", data.get_extended_address),
        ("border_agent_id", data.get_border_agent_id),
    ):
        value, problem = await _async_call(budget, call)
        if problem is not None:
            errors[field] = problem
        else:
            row[field] = value.hex()

    tlvs, problem = await _async_call(budget, data.get_active_dataset_tlvs)
    if problem is not None:
        errors["active_dataset"] = problem
    else:
        row["has_active_dataset"] = tlvs is not None
        if tlvs is not None:
            try:
                row.update(_dataset_fields(tlvs))
            except ValueError as err:
                errors["active_dataset"] = str(err)

    version, problem = await _async_call(budget, data.get_coprocessor_version)
    if problem is not None:
        errors["coprocessor_version"] = problem
    else:
        row["coprocessor_version"] = version

    return row


@callback
def async_repairs(hass: HomeAssistant) -> list[JsonObjectType]:
    """Return the open repair issues of Thread and the OpenThread Border Router.

    The ones Home Assistant raises itself, like a border router that holds
    a different channel than Zigbee on a shared radio, or a network with
    the well-known default key. Not the ones a person ignored.
    """
    return [
        {
            "issue_id": issue.issue_id,
            "domain": issue.domain,
            "translation_key": issue.translation_key,
            "severity": issue.severity.value if issue.severity else None,
            "placeholders": dict(issue.translation_placeholders or {}),
        }
        for issue in ir.async_get(hass).issues.values()
        if issue.domain in (THREAD_DOMAIN, OTBR_DOMAIN)
        and issue.active
        and issue.dismissed_version is None
    ]
