"""Spook - Your homie."""

from __future__ import annotations

from collections import defaultdict, deque
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools import READ_ONLY, AbstractSpookTool, error
from ....xray import async_get_xray
from ....xray_links import async_get_links
from ....xray_links.link import (
    KNOWN_TRIED,
    NONE,
    PROBLEM_COULD_NOT_READ,
    PROBLEM_LINK_QUALITY_OFF,
    PROBLEM_NOT_LISTENING,
    PROBLEM_NOT_LOADED,
    PROBLEM_SERVER_TOO_OLD,
    PROTOCOLS,
    WEAK,
    next_node_of,
    node_of,
)
from ....xray_tools import (
    KNOWN_DESCRIPTION,
    MEASURED_DESCRIPTION,
    NETWORKS_DESCRIPTION,
    NODE_DESCRIPTION,
    device_row,
    link_row,
    signal_row,
)

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....xray import Model
    from ....xray_links.link import Link

_DEFAULT_LIMIT: Final = 10
_MAX_LIMIT: Final = 50
# How many devices behind one link are named. The rest are counted.
_NAMED_BEHIND: Final = 10

# Weakest first.
_RANK: Final = {NONE: 0, WEAK: 1}

# The same as the panel says them (`config_panel.xray.links.problems`).
_PROBLEMS: Final = {
    PROBLEM_NOT_LOADED: "Its integration is set up, but not loaded right now.",
    PROBLEM_COULD_NOT_READ: (
        "Its integration is loaded, but Spook could not read its links. An "
        "update of Home Assistant may have moved them. Updating Spook may help."
    ),
    PROBLEM_LINK_QUALITY_OFF: (
        "Its Zigbee2MQTT devices have their Link quality entity turned off, "
        "so how well their messages arrive is not known. Turn it on in the "
        "device's entity settings. For when, turn on last seen in "
        "Zigbee2MQTT (advanced.last_seen), then the device's Last seen "
        "entity: it is off by default too."
    ),
    PROBLEM_SERVER_TOO_OLD: (
        "Its integration is loaded, but its server is too old to know its "
        "links. Updating the server will help."
    ),
    PROBLEM_NOT_LISTENING: (
        "Its integration is loaded, but its radio cannot hear right now, like "
        "a Bluetooth proxy that is offline."
    ),
}


def _behind(links: Iterable[Link]) -> dict[tuple[str, str], list[Link]]:
    """Return, per node of a network, the routes that end at it.

    The next hops all nodes share. A route of one node's own is no way on
    for another's.
    """
    behind: dict[tuple[str, str], list[Link]] = defaultdict(list)
    for link in links:
        if link.uses and link.route_for is None:
            behind[next_node_of(link)].append(link)
    return behind


def _carries(link: Link) -> bool:
    """Return whether a link carries messages: a route, or one tried over it."""
    return link.uses or link.known_from == KNOWN_TRIED


def _pair(link: Link) -> tuple[Any, ...]:
    """Return a hop by its network and its two nodes, whosever route it is on.

    A route apart from what was only tried over the same two nodes.
    """
    return (link.entry_id, link.from_node, link.to_node, link.uses)


def _crossing(links: Iterable[Link]) -> dict[tuple[Any, ...], list[Link]]:
    """Return, per hop, the first hop of every node whose own route crosses it.

    In a network that routes by source, a hop carries the node whose route
    it is on, and nobody else. Its first hop says which device that is. A
    link a message was tried over carries the node it was for: by the first
    hop of its route, or of what was tried when none arrived.
    """
    first: dict[tuple[str, str], Link] = {}
    owned: list[Link] = []
    for link in links:
        if link.route_for is None or not _carries(link):
            continue
        owned.append(link)
        owner = (link.entry_id, link.route_for)
        if link.from_node == link.route_for and (owner not in first or link.uses):
            first[owner] = link

    crossing: dict[tuple[Any, ...], list[Link]] = defaultdict(list)
    for link in owned:
        if (start := first.get((link.entry_id, link.route_for))) is not None:
            crossing[_pair(link)].append(start)
    return crossing


def _weakest(links: Iterable[Link]) -> list[Link]:
    """Return the weak hops, weakest first: a hop on many routes once.

    Of a hop on the routes of several nodes, the weakest reading.
    """

    def rank(link: Link) -> tuple[int, bool, float, str]:
        return (
            _RANK[link.strength or WEAK],
            # Of the same word, where a try broke first: no number to compare.
            link.known_from != KNOWN_TRIED,
            link.value if link.value is not None else 0,
            link.from_node,
        )

    weakest: dict[tuple[Any, ...], Link] = {}
    for link in links:
        if not _carries(link) or link.strength not in _RANK:
            continue
        key = _pair(link) if link.route_for is not None else (link,)
        if (known := weakest.get(key)) is None or rank(link) < rank(known):
            weakest[key] = link

    return sorted(weakest.values(), key=rank)


def _things_behind(
    model: Model,
    link: Link,
    behind: dict[tuple[str, str], list[Link]],
    crossing: dict[tuple[Any, ...], list[Link]],
) -> list[str]:
    """Return the devices whose route goes over a link: its own end and more.

    Within the link's own network, as a route never leaves it. Each node
    is visited once, so a loop in what a network reports ends, and each
    physical thing counts once: twins as one. A hop of a node's own route
    carries the nodes whose own routes cross it, and nothing walks on
    from there: a route by source goes by its own hops only.
    """
    things: dict[str, str] = {}
    seen = {node_of(link)}
    waiting = deque(
        crossing.get(_pair(link), []) if link.route_for is not None else [link]
    )
    while waiting:
        step = waiting.popleft()
        if (device_id := step.from_device) is not None and device_id in model.devices:
            things.setdefault(model.devices[device_id].twin_of or device_id, device_id)
        for further in behind.get(node_of(step), ()):
            if (node := node_of(further)) not in seen:
                seen.add(node)
                waiting.append(further)

    # The link's own device first, as the description promises, then by
    # name: the first few are named, the rest only counted.
    return sorted(
        things.values(),
        key=lambda device_id: (
            device_id != link.from_device,
            model.devices[device_id].name.casefold(),
        ),
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show the weakest real links of the home, and what hangs behind each."""

    domain = DOMAIN
    name = "spook__xray_weak_links"
    title = "The weakest links of the home"
    description = (
        "Show the weakest links over the air: the routes devices really take "
        "to reach Home Assistant whose strength is weak, or none at all, "
        "the way the networks themselves know them, and the hop where a "
        "Z-Wave message that did not get there broke. Each link "
        "goes `from` a device `to` the one nearer Home "
        "Assistant, with its `strength` in words and the number it came "
        "from. `behind` names the devices whose route goes over the link, "
        "the device itself first, as those may drop out with it. "
        f"{NETWORKS_DESCRIPTION} {KNOWN_DESCRIPTION} {MEASURED_DESCRIPTION} "
        f"{NODE_DESCRIPTION} `weak_signals` are "
        "devices whose last message arrived weakly: that says nothing about "
        "the way it came, only how it arrived. A Wi-Fi signal goes the other "
        "way: how well the device hears its access point. `networks` lists every "
        "network that could not be read, and why: those have no links here, "
        "which is not the same as strong links. Use it to answer questions "
        "like 'which devices have a poor connection' or 'why does this "
        "sensor drop out'. A strength is a hint, never a promise: say "
        "'may drop out', not 'broken'."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "protocol",
                description="Only links of this network.",
            ): probatio.In(PROTOCOLS),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of links, and of signals, to show "
                    f"(default: {_DEFAULT_LIMIT}, max: {_MAX_LIMIT})."
                ),
                default=_DEFAULT_LIMIT,
            ): probatio.All(
                probatio.Coerce(int), probatio.Range(min=1, max=_MAX_LIMIT)
            ),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the links, and line up the weakest routes."""
        if (readers := async_get_links(hass)) is None:
            return error("Spook is not loaded right now.")

        limit: int = args["limit"]
        model = await async_get_xray(hass).async_index()
        found = await readers.async_read(args.get("protocol"))

        weak = _weakest(found.links)
        weak_signals = sorted(
            (signal for signal in found.signals if signal.strength in _RANK),
            key=lambda signal: (
                _RANK[signal.strength or WEAK],
                signal.value if signal.value is not None else 0,
                signal.node,
            ),
        )

        behind = _behind(found.links)
        crossing = _crossing(found.links)
        rows: list[JsonObjectType] = []
        for link in weak[:limit]:
            things = _things_behind(model, link, behind, crossing)
            rows.append(
                {
                    **link_row(model, link),
                    "behind": [
                        device_row(model, device_id)
                        for device_id in things[:_NAMED_BEHIND]
                    ],
                    "behind_total": len(things),
                }
            )

        return ToolResult(
            data={
                "total": len(weak),
                "links": rows,
                "weak_signals_total": len(weak_signals),
                "weak_signals": [
                    signal_row(model, signal) for signal in weak_signals[:limit]
                ],
                "networks": [
                    {
                        "protocol": source.protocol,
                        "integration": source.integration,
                        "title": source.title,
                        "problem": _PROBLEMS.get(source.problem, source.problem),
                    }
                    for source in found.sources
                    if source.problem is not None
                ],
                "networks_read": [
                    source.title for source in found.sources if source.problem is None
                ],
            }
        )
