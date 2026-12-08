"""Spook - Your homie. What leans on a link: the devices whose way home crosses it.

One rule for everything that asks: the tool for AI agents names them, the
Connections lens counts them on its lines. Within one network, as a route
never leaves it. Each node is visited once, so a loop in what a network
reports ends, and each physical thing counts once: twins as one.
"""

from __future__ import annotations

from collections import defaultdict, deque
from typing import TYPE_CHECKING, Any

from .link import KNOWN_TRIED, next_node_of, node_of

if TYPE_CHECKING:
    from collections.abc import Iterable

    from ..model import Model
    from .link import Link, Links


def carries(link: Link) -> bool:
    """Return whether a link carries messages: a route, or one tried over it."""
    return link.uses or link.known_from == KNOWN_TRIED


def pair(link: Link) -> tuple[Any, ...]:
    """Return a hop by its network and its two nodes, whosever route it is on.

    A route apart from what was only tried over the same two nodes.
    """
    return (link.entry_id, link.from_node, link.to_node, link.uses)


def routes_ending_at(links: Iterable[Link]) -> dict[tuple[str, str], list[Link]]:
    """Return, per node of a network, the routes that end at it.

    The next hops all nodes share. A route of one node's own is no way on
    for another's.
    """
    ending_at: dict[tuple[str, str], list[Link]] = defaultdict(list)
    for link in links:
        if link.uses and link.route_for is None:
            ending_at[next_node_of(link)].append(link)
    return ending_at


def crossing(links: Iterable[Link]) -> dict[tuple[Any, ...], list[Link]]:
    """Return, per hop, the first hop of every node whose own route crosses it.

    In a network that routes by source, a hop carries the node whose route
    it is on, and nobody else. Its first hop says which device that is. A
    link a message was tried over carries the node it was for: by the first
    hop of its route, or of what was tried when none arrived.
    """
    first: dict[tuple[str, str], Link] = {}
    owned: list[Link] = []
    for link in links:
        if link.route_for is None or not carries(link):
            continue
        owned.append(link)
        owner = (link.entry_id, link.route_for)
        if link.from_node == link.route_for and (owner not in first or link.uses):
            first[owner] = link

    crossing_hop: dict[tuple[Any, ...], list[Link]] = defaultdict(list)
    for link in owned:
        if (start := first.get((link.entry_id, link.route_for))) is not None:
            crossing_hop[pair(link)].append(start)
    return crossing_hop


def things_behind(
    model: Model,
    link: Link,
    ending_at: dict[tuple[str, str], list[Link]],
    crossing_hop: dict[tuple[Any, ...], list[Link]],
) -> list[str]:
    """Return the devices whose route goes over a link: its own end and more.

    One device per physical thing. A hop of a node's own route carries the
    nodes whose own routes cross it, and nothing walks on from there: a
    route by source goes by its own hops only.
    """
    things: dict[str, str] = {}
    seen = {node_of(link)}
    waiting = deque(
        crossing_hop.get(pair(link), []) if link.route_for is not None else [link]
    )
    while waiting:
        step = waiting.popleft()
        if (device_id := step.from_device) is not None and device_id in model.devices:
            things.setdefault(model.devices[device_id].twin_of or device_id, device_id)
        for further in ending_at.get(node_of(step), ()):
            if (node := node_of(further)) not in seen:
                seen.add(node)
                waiting.append(further)

    # The link's own device first, then by name: the same order every time.
    return sorted(
        things.values(),
        key=lambda device_id: (
            device_id != link.from_device,
            model.devices[device_id].name.casefold(),
        ),
    )


def links_answer(model: Model, found: Links) -> dict[str, Any]:
    """Return the links the way `spook/xray/links` answers them.

    Each link with `behind`: the devices whose route goes over it, empty for
    a link that carries nothing, like two nodes that only hear each other.
    """
    ending_at = routes_ending_at(found.links)
    crossing_hop = crossing(found.links)
    answer = found.as_dict()
    for row, link in zip(answer["links"], found.links, strict=True):
        row["behind"] = (
            things_behind(model, link, ending_at, crossing_hop) if carries(link) else []
        )
    return answer
