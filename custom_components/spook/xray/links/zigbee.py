"""Spook - Your homie. Who a Zigbee node goes home through, by its network's tables.

The rule, once, for every reader of a Zigbee network. ZHA reads the tables
from zigpy, as its scans left them. Zigbee2MQTT gives them in its network
map, when a person asked it for one. Each hands them over as plain rows,
and both get their links by the same rule:

- An end device is never scanned. Its link is in the table of its parent,
  as a child, and that is its route. One that sleeps said so: what is
  known of it is as old as its parent's table.
- A router's route home is its row for the coordinator in its routing
  table. A router without one, that hears the coordinator directly, sends
  to it directly: that is what a Zigbee router does with a neighbour.
- Anything else two nodes say of each other is that they hear each other,
  and that is all.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from functools import reduce
from typing import TYPE_CHECKING, Final

from .link import (
    KNOWN_CHILD,
    KNOWN_HEARING,
    KNOWN_ROUTE_TABLE,
    PROTOCOL_ZIGBEE,
    UNKNOWN,
    Link,
    Measured,
    Strengths,
    older,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Mapping

#: Zigbee's link quality, 0 to 255, in words.
ZIGBEE_LQI: Final = Strengths(
    unit="lqi",
    strong_above=200,
    medium_above=100,
    weak_above=0,
    source=(
        "Above 200 and above 100: the lines of Home Assistant's own Zigbee map "
        "(frontend, `zha-network-data.ts`, `getLQIWidth`), so the two never "
        "disagree. 0 is not heard at all. Each radio maker scales link "
        "quality its own way, so a word is a hint, not a measurement."
    ),
)

# The coordinator's network address, in every Zigbee network.
COORDINATOR_NWK: Final = 0x0000

# How a node is related to the router whose table it is in, the way the
# Zigbee specification names it (and zigpy, in `zigpy/zdo/types.py`).
PARENT: Final = "Parent"
CHILD: Final = "Child"
SIBLING: Final = "Sibling"
NONE_OF_THE_ABOVE: Final = "NoneOfTheAbove"
PREVIOUS_CHILD: Final = "PreviousChild"

# What a node is, the same way.
COORDINATOR: Final = "Coordinator"
ROUTER: Final = "Router"
END_DEVICE: Final = "EndDevice"
UNKNOWN_TYPE: Final = "Unknown"


@dataclass(frozen=True, slots=True)
class Neighbour:
    """One row of a router's neighbour table: a node it hears, and how well."""

    #: The node's IEEE address, like `00:12:4b:00:00:00:00:01`.
    node: str
    #: Its network address, as the router knows it.
    nwk: int
    #: How it is related to the router, like `CHILD`.
    relationship: str
    #: What it is, like `END_DEVICE`.
    device_type: str
    #: It sleeps: its radio is off while it has nothing to say.
    sleeps: bool
    lqi: int


@dataclass(frozen=True, slots=True)
class Route:
    """One row of a router's routing table."""

    #: The network address it is a route to.
    destination: int
    #: The network address it sends through, on its way there.
    next_hop: int
    #: The route is in use, not being found or given up on.
    active: bool


def _node(nwk: int) -> str:
    """Return a node by its network address, for one nobody knows the IEEE of."""
    return f"0x{nwk:04x}"


class ZigbeeTables:
    """What a Zigbee network's tables say at one moment, by IEEE address."""

    def __init__(  # noqa: PLR0913 # pylint: disable=too-many-arguments
        self,
        *,
        heard: Mapping[str, Mapping[str, Neighbour]],
        routes: Mapping[str, Iterable[Route]],
        ieee_of: Mapping[int, str],
        coordinator: str,
        heard_at: Callable[[str], Measured],
        routed_at: Callable[[str], Measured],
    ) -> None:
        """Take the tables, by router.

        `ieee_of` names the nodes the network knows by their network
        address. Who the routers hear is added to it, and the coordinator.
        `heard_at` and `routed_at` say when a router's neighbour and routing
        tables were read.
        """
        self.coordinator = coordinator
        self.heard_at = heard_at
        self.routed_at = routed_at
        #: Who each router hears, and how well.
        self.heard: dict[str, dict[str, Neighbour]] = {
            router: dict(rows) for router, rows in heard.items()
        }
        self.routes: dict[str, list[Route]] = {
            router: list(rows) for router, rows in routes.items()
        }
        self._ieee_of = dict(ieee_of)
        for rows in self.heard.values():
            for node, row in rows.items():
                self._ieee_of.setdefault(row.nwk, node)
        self._ieee_of[COORDINATOR_NWK] = coordinator

    def row(self, router: str, node: str) -> Neighbour | None:
        """Return how a router hears a node, None when it does not.

        Not a former child: that one left, and its row is an old one.
        """
        row = self.heard.get(router, {}).get(node)
        if row is None or row.relationship == PREVIOUS_CHILD:
            return None
        return row

    def end_devices(self) -> set[str]:
        """Return the nodes some router hears as an end device."""
        return {
            node
            for rows in self.heard.values()
            for node, row in rows.items()
            if row.device_type == END_DEVICE
        }

    def parents(self) -> dict[str, tuple[str, Neighbour]]:
        """Return the parent of each end device, with the row it is a child in.

        An end device that moved to another parent can still be a child in
        the table of its old one, until that is read again. The table read
        last wins, then the one that hears it better.
        """
        parents: dict[str, tuple[str, Neighbour]] = {}

        def rank(router: str, row: Neighbour) -> tuple[bool, datetime, int]:
            when = self.heard_at(router)
            lowest = datetime.min.replace(tzinfo=UTC)
            return (when.exact, when.at or lowest, row.lqi)

        for router, rows in self.heard.items():
            for node, row in rows.items():
                if row.relationship != CHILD:
                    continue
                if row.device_type != END_DEVICE:
                    continue
                known = parents.get(node)
                if known is None or rank(router, row) > rank(*known):
                    parents[node] = (router, row)

        return parents

    def next_hop(self, router: str) -> tuple[str | None, bool]:
        """Return the node a router sends to on its way home, and if by its table.

        By its route to the coordinator. Without one, the coordinator itself
        when the two hear each other: a router sends to a neighbour directly.
        Not when the coordinator only remembers it as a child it had: that
        one left. None when nobody can tell.
        """
        for route in self.routes.get(router, ()):
            if route.destination == COORDINATOR_NWK and route.active:
                return self._ieee_of.get(route.next_hop, _node(route.next_hop)), True

        coordinator = self.coordinator
        if (
            self.row(router, coordinator) is not None
            or self.row(coordinator, router) is not None
        ):
            return coordinator, False
        return None, False

    def hearing(self, taken: Iterable[tuple[str, str]]) -> Iterable[tuple[str, str]]:
        """Return the nodes that only hear each other, as node and who heard it.

        Once per pair, the better heard way round, the way Home Assistant's
        Matter integration does too. Not a former child: that one left. Not
        an end device that is a child: that is its route, or the old claim
        of a parent it left.
        """
        skip = {frozenset(pair) for pair in taken}
        best: dict[frozenset[str], tuple[str, str]] = {}
        for router, rows in self.heard.items():
            for node, row in rows.items():
                pair = frozenset((node, router))
                if len(pair) == 1 or pair in skip:
                    continue
                if row.relationship == PREVIOUS_CHILD:
                    continue
                # A child is its parent's: a route, or an old claim.
                if row.relationship == CHILD and row.device_type == END_DEVICE:
                    continue
                known = best.get(pair)
                if known is None or row.lqi > self.heard[known[1]][known[0]].lqi:
                    best[pair] = (node, router)

        return best.values()


@dataclass(frozen=True, slots=True)
class ZigbeeNetwork:
    """Which network the links are of, and how its nodes find their devices."""

    #: The integration it was read from, like zha.
    source: str
    entry_id: str
    #: The device Home Assistant has for a node, None when it has none.
    device_of: Callable[[str], str | None]


def zigbee_links(
    network: ZigbeeNetwork,
    tables: ZigbeeTables,
    is_router: Mapping[str, bool | None],
) -> list[Link]:
    """Return the links a Zigbee network's tables say.

    `is_router` says, per node the integration knows, whether it is a
    router: True, False, or None when it cannot tell.
    """
    links: dict[tuple[str, str], Link] = {}
    parents = tables.parents()
    for end_device, (parent, row) in parents.items():
        links[end_device, parent] = _link(
            network,
            tables,
            end_device,
            parent,
            uses=True,
            known_from=KNOWN_CHILD,
            row=row,
            heard_by="to",
            measured=tables.heard_at(parent),
            sleeps=row.sleeps,
        )

    # A router by what the integration knows of it, or by a table of its
    # own that was read. Not one it knows is no router, nor one a router
    # hears as an end device.
    routers = {node for node, router in is_router.items() if router}
    routers.update(node for node, rows in tables.heard.items() if rows)
    routers.update(node for node, rows in tables.routes.items() if rows)
    routers.difference_update(
        parents,
        {tables.coordinator},
        (node for node, router in is_router.items() if router is False),
        (node for node in tables.end_devices() if not is_router.get(node)),
    )
    for router in routers:
        if (route := _route_home(network, tables, router)) is not None:
            links[route.from_node, route.to_node] = route

    for node, router in tables.hearing(links):
        links[node, router] = _link(
            network,
            tables,
            node,
            router,
            uses=False,
            known_from=KNOWN_HEARING,
            row=tables.row(router, node),
            heard_by="to",
            measured=tables.heard_at(router),
        )

    return list(links.values())


def _route_home(
    network: ZigbeeNetwork, tables: ZigbeeTables, router: str
) -> Link | None:
    """Return the first hop of a router's route home, None when unknown.

    How well, by how the end nearer home hears the other, as that is the
    way a message goes. Else the other way round. Without a route in its
    table, worked out from who hears whom, and said so: the likely way.
    """
    next_hop, by_table = tables.next_hop(router)
    if next_hop is None:
        return None

    heard_by, row = "to", tables.row(next_hop, router)
    if row is None:
        heard_by, row = "from", tables.row(router, next_hop)

    # As old as the oldest of what it rests on.
    measured = [tables.routed_at(router)] if by_table else []
    if row is not None:
        measured.append(tables.heard_at(next_hop if heard_by == "to" else router))

    return _link(
        network,
        tables,
        router,
        next_hop,
        uses=True,
        known_from=KNOWN_ROUTE_TABLE if by_table else KNOWN_HEARING,
        row=row,
        heard_by=heard_by if row is not None else None,
        measured=reduce(older, measured) if measured else UNKNOWN,
    )


def _link(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    network: ZigbeeNetwork,
    tables: ZigbeeTables,
    from_node: str,
    to_node: str,
    *,
    row: Neighbour | None,
    uses: bool,
    known_from: str,
    heard_by: str | None,
    measured: Measured,
    sleeps: bool = False,
) -> Link:
    """Return a link of this network, how well by the row that says."""
    lqi = row.lqi if row is not None else None
    return Link(
        protocol=PROTOCOL_ZIGBEE,
        source=network.source,
        entry_id=network.entry_id,
        from_node=from_node,
        to_node=to_node,
        from_device=network.device_of(from_node),
        to_device=network.device_of(to_node),
        uses=uses,
        known_from=known_from,
        strength=ZIGBEE_LQI.word(lqi),
        value=lqi,
        unit=ZIGBEE_LQI.unit if lqi is not None else None,
        heard_by=heard_by,
        measured=measured,
        to_home=to_node == tables.coordinator,
        sleeps=sleeps,
    )
