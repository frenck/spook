"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
)
from ..networks import (
    MATTER_DOMAIN,
    THREAD_DOMAIN,
    Budget,
    async_border_router_entries,
    async_border_routers,
    async_read_border_router,
    async_repairs,
    async_routing,
    async_store,
    border_router_row,
    network_row,
    preferred_entry,
    routes_of,
    routing_rows,
)

if TYPE_CHECKING:
    from homeassistant.components.thread.dataset_store import DatasetEntry
    from homeassistant.components.thread.discovery import ThreadRouterDiscoveryData
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_NOTHING = (
    "Nothing to look at: Thread is set up, but Home Assistant knows no "
    "Thread network, sees no border router, and has no border router of its "
    "own."
)


def _problem(code: str, message: str, about: JsonObjectType) -> JsonObjectType:
    """Return one problem, with the same keys every time."""
    return {"code": code, "message": message, "about": about}


def _network_problems(
    datasets: list[DatasetEntry],
    preferred: DatasetEntry | None,
    routers: list[ThreadRouterDiscoveryData],
    told: set[str],
) -> list[JsonObjectType]:
    """Return what is off with the networks Home Assistant knows and sees.

    Not a border router of Home Assistant already told to form no network:
    that is the same router, by its extended address in `told`.
    """
    problems: list[JsonObjectType] = []

    if datasets and preferred is None:
        problems.append(
            _problem(
                "no_preferred_network",
                (
                    f"Home Assistant knows {len(datasets)} Thread networks, and "
                    "none is preferred. New Matter devices have no network to "
                    "be commissioned onto."
                ),
                {"dataset_ids": [entry.id for entry in datasets]},
            )
        )

    if preferred is not None and not any(
        router.extended_pan_id == preferred.extended_pan_id for router in routers
    ):
        problems.append(
            _problem(
                "preferred_network_without_border_router",
                (
                    f"Home Assistant sees no border router on mDNS on the "
                    f"preferred network, {preferred.network_name}. Home Assistant "
                    "reaches the devices on a Thread network through a border "
                    "router on it."
                ),
                {
                    "dataset_id": preferred.id,
                    "extended_pan_id": preferred.extended_pan_id,
                },
            )
        )

    problems.extend(
        _problem(
            "unconfigured_router",
            (
                f"The border router {router.server or router.extended_address} "
                "is not configured: it forms no network."
            ),
            {
                "extended_address": router.extended_address,
                "server": router.server,
            },
        )
        for router in routers
        if router.unconfigured and router.extended_address not in told
    )

    return problems


def _networks_seen(
    datasets: list[DatasetEntry], routers: list[ThreadRouterDiscoveryData]
) -> list[JsonObjectType]:
    """Return the networks the configured border routers on mDNS are on.

    A fact, not a problem: Apple, Google and Home Assistant each forming a
    network of their own is how most homes are. An unconfigured router is
    left out: it announces an extended PAN ID of no network.
    """
    known = {entry.extended_pan_id for entry in datasets}
    seen: dict[str, JsonObjectType] = {}
    for router in routers:
        if router.unconfigured:
            continue
        network = seen.setdefault(
            router.extended_pan_id,
            {
                "extended_pan_id": router.extended_pan_id,
                "network_name": router.network_name,
                "router_count": 0,
                "home_assistant_knows": router.extended_pan_id in known,
            },
        )
        network["router_count"] += 1  # type: ignore[operator]
    return list(seen.values())


def _own_router_problems(
    own: list[JsonObjectType], preferred: DatasetEntry | None
) -> list[JsonObjectType]:
    """Return what is off with the border routers of Home Assistant itself."""
    problems: list[JsonObjectType] = []
    for row in own:
        about = {"entry_id": row["entry_id"], "title": row["title"]}

        if row["has_active_dataset"] is False:
            problems.append(
                _problem(
                    "own_router_without_dataset",
                    (
                        f"The border router {row['title']} has no active "
                        "dataset: it forms no Thread network."
                    ),
                    about,
                )
            )
        elif (
            preferred is not None
            and row["extended_pan_id"] is not None
            and row["extended_pan_id"] != preferred.extended_pan_id
        ):
            problems.append(
                _problem(
                    "own_router_off_preferred_network",
                    (
                        f"The border router {row['title']} is on the network "
                        f"{row['network_name']}, not on the preferred network, "
                        f"{preferred.network_name}."
                    ),
                    {**about, "extended_pan_id": row["extended_pan_id"]},
                )
            )

    return problems


def _routing_problems(
    routing: dict[str, Any] | None, routing_problem: str | None
) -> list[JsonObjectType]:
    """Return the routes nobody should have, or why the routes are not known."""
    if routing_problem is not None:
        return [
            _problem(
                "routes_not_read",
                (
                    f"{routing_problem} The routes and neighbours of the border "
                    "routers are not known."
                ),
                {},
            )
        ]

    return [
        _problem(
            "stray_routes",
            (
                f"The host has routes into the network {network['name']} "
                f"via {', '.join(sorted(network['unexpected_routers']))}, "
                "which no border router on mDNS announces: left over, or "
                "not a border router."
            ),
            {
                "extended_pan_id": extended_pan_id,
                "unexpected_routers": sorted(network["unexpected_routers"]),
            },
        )
        for extended_pan_id, network in sorted((routing or {}).items())
        if network["unexpected_routers"]
    ]


async def _async_own_rows(
    hass: HomeAssistant, budget: Budget, preferred: DatasetEntry | None
) -> list[JsonObjectType]:
    """Return the border routers of Home Assistant, and whether they are on the preferred network.

    One after the other: they share the budget of the tool.
    """
    own = [
        await async_read_border_router(entry, budget)
        for entry in async_border_router_entries(hass)
    ]
    for row in own:
        row["on_preferred_network"] = (
            row["extended_pan_id"] == preferred.extended_pan_id
            if preferred is not None and row["extended_pan_id"] is not None
            else None
        )
    return own


def _router_rows(
    routers: list[ThreadRouterDiscoveryData],
    preferred: DatasetEntry | None,
    routing: dict[str, Any] | None,
) -> list[JsonObjectType]:
    """Return the border routers seen on mDNS, with the routes the host has to them."""
    rows = []
    for router in routers:
        row = border_router_row(router)
        row["on_preferred_network"] = (
            router.extended_pan_id == preferred.extended_pan_id
            if preferred is not None
            else None
        )
        if routing is None:
            row["routes"] = row["neighbours"] = None
        else:
            row["routes"], row["neighbours"] = routes_of(routing, router)
        rows.append(row)
    return rows


def _next(
    problems: list[JsonObjectType],
    offset: int,
    shown: int,
    total: int,
    *,
    matter: bool,
) -> str:
    """Return what to call now: the rest of the routers, then what the problems ask."""
    if offset and offset >= total:
        return (
            f"The offset {offset} is past the end: there are {total} border "
            "routers. Ask again with a lower offset."
        )

    steps = []
    after = offset + shown
    if total > after:
        steps.append(
            f"spook__thread_network with an offset of {after} for the rest of "
            f"the {total} border routers"
        )
    codes = {problem["code"] for problem in problems}
    if codes & {
        "no_preferred_network",
        "preferred_network_without_border_router",
        "own_router_off_preferred_network",
    }:
        steps.append(
            "spook__thread_set_preferred_network with the dataset_id of the "
            "network the border routers are on, once a person agreed"
        )
    if matter:
        steps.append(
            "spook__matter_network with filter 'thread' for the Thread role "
            "of each Matter device"
        )
    if not steps:
        return "Nothing more to look at."
    return "; ".join(steps) + "."


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell how the Thread networks are doing, and their border routers."""

    domain = THREAD_DOMAIN
    name = "spook__thread_network"
    group = ToolGroup.TROUBLESHOOTING
    icon = "spook:thread"
    title = "Thread network"
    description = (
        "How the Thread networks are doing. "
        "Use it when someone asks whether their Thread network is ok, which "
        "border routers they have, like an Apple TV, HomePod or Nest Hub, "
        "or why Thread devices drop out. "
        "The networks Home Assistant "
        "knows, with their dataset_id, name, channel, PAN ID and extended "
        "PAN ID, and which is preferred: new Matter devices join that one. "
        "Never their credentials. The border routers Home Assistant sees on "
        "mDNS, with their network, vendor, model, Thread version and "
        "addresses, and the routes and neighbours the host has to them. "
        "Home Assistant's own OpenThread Border Routers, with the network "
        "they are on. Then the problems found, the routes nobody announces, "
        "and the open repairs of Thread. Call it first when a Thread or "
        "Matter-over-Thread device is unavailable or slow."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of border routers seen on mDNS (default: "
                    f"{DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
            probatio.Optional(
                "offset",
                description=(
                    "How many border routers to skip, for the next page (default: 0)."
                ),
                default=0,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=0)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the networks and the border routers, and find what is off."""
        budget = Budget()
        offset: int = args["offset"]

        store = await async_store(hass)
        datasets = sorted(store.datasets.values(), key=lambda entry: entry.created)
        preferred = preferred_entry(store)

        routing, routing_problem = await async_routing(hass, budget)
        routers = await async_border_routers(hass)

        own = await _async_own_rows(hass, budget, preferred)
        # Only the border routers on mDNS come in pages: in a building full
        # of speakers there can be many. The networks Home Assistant knows
        # and its own border routers are a handful, by nature.
        rows = _router_rows(
            routers[offset : offset + args["limit"]], preferred, routing
        )

        problems = [
            *_network_problems(
                datasets,
                preferred,
                routers,
                {
                    row["extended_address"]
                    for row in own
                    if row["has_active_dataset"] is False
                },
            ),
            *_own_router_problems(own, preferred),
            *_routing_problems(routing, routing_problem),
        ]

        return ToolResult(
            data={
                "networks": [
                    network_row(entry, store.preferred_dataset) for entry in datasets
                ],
                "networks_seen": _networks_seen(datasets, routers),
                "border_router_total": len(routers),
                "border_routers": rows,
                "home_assistant_border_routers": own,
                "routing": routing_rows(routing) if routing is not None else None,
                "problems": problems,
                "repairs": async_repairs(hass),
                "next": (
                    _next(
                        problems,
                        offset,
                        len(rows),
                        len(routers),
                        # Only offered while Matter is loaded.
                        matter=MATTER_DOMAIN in hass.config.components,
                    )
                    if datasets or routers or own
                    else _NOTHING
                ),
            }
        )
