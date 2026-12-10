"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....xray.links import async_get_links, async_read_links
from ....xray.links.behind import (
    carries,
    crossing,
    pair,
    routes_ending_at,
    things_behind,
)
from ....xray.links.link import (
    KNOWN_TRIED,
    NONE,
    PROTOCOLS,
    STATUS_ISSUE,
    STATUS_UNREACHABLE,
    WEAK,
)
from ....xray.model import async_get_xray
from ....xray.tools import (
    KNOWN_DESCRIPTION,
    LINK_PROBLEMS,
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

    from ....xray.links.link import Link, Signal
    from ....xray.model import Model

_DEFAULT_LIMIT: Final = 10
_MAX_LIMIT: Final = 50
# How many devices behind one link are named. The rest are counted.
_NAMED_BEHIND: Final = 10

# Weakest first.
_RANK: Final = {NONE: 0, WEAK: 1}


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
        if not carries(link) or link.strength not in _RANK:
            continue
        key = pair(link) if link.route_for is not None else (link,)
        if (known := weakest.get(key)) is None or rank(link) < rank(known):
            weakest[key] = link

    return sorted(weakest.values(), key=rank)


def _rows(
    model: Model, links: tuple[Link, ...], weak: Iterable[Link]
) -> list[JsonObjectType]:
    """Return each weak link, with the devices whose route goes over it."""
    ending_at = routes_ending_at(links)
    crossing_hop = crossing(links)
    rows: list[JsonObjectType] = []
    for link in weak:
        things = things_behind(model, link, ending_at, crossing_hop)
        rows.append(
            {
                **link_row(model, link),
                "behind": [
                    device_row(model, device_id) for device_id in things[:_NAMED_BEHIND]
                ],
                "behind_total": len(things),
            }
        )

    return rows


def _unreachable(signals: Iterable[Signal]) -> list[Signal]:
    """Return what a bridge says it does not reach: off at the wall, or gone.

    Never weak: the bridge cannot tell a lamp switched off from a lost one.
    """
    return sorted(
        (
            signal
            for signal in signals
            if signal.status in (STATUS_ISSUE, STATUS_UNREACHABLE)
        ),
        key=lambda signal: (signal.status or "", signal.node),
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show the weakest real links of the home, and what hangs behind each."""

    domain = DOMAIN
    name = "spook__xray_weak_links"
    group = ToolGroup.XRAY
    icon = "mdi:wifi-strength-1-alert"
    title = "The weakest links of the home"
    description = (
        "Show the weakest links over the air: the routes devices really take "
        "to reach Home Assistant whose strength is weak, or none at all, "
        "the way the networks themselves know them, and the hop where a "
        "Z-Wave message that did not get there broke. Use it when someone "
        "asks which devices have a poor or weak connection, bad signal or "
        "RSSI, why a sensor drops out or goes unavailable, or how healthy "
        "their Zigbee, Z-Wave, Thread or Wi-Fi mesh is. Each link "
        "goes `from` a device `to` the one nearer Home "
        "Assistant, with its `strength` in words and the number it came "
        "from. `behind` names the devices whose route goes over the link, "
        "the device itself first, as those may drop out with it. "
        f"{NETWORKS_DESCRIPTION} {KNOWN_DESCRIPTION} {MEASURED_DESCRIPTION} "
        f"{NODE_DESCRIPTION} `weak_signals` are "
        "devices whose last message arrived weakly: that says nothing about "
        "the way it came, only how it arrived. A Wi-Fi signal goes the other "
        "way: how well the device hears its access point. A signal with a "
        "`status` is the network's own word, with no number, like a Hue "
        "Bridge says: `one_way` (the bridge hears the device, but the device "
        "does not hear the bridge back) is weak. "
        "`unreachable` are devices such a bridge says it does not reach "
        "(`unreachable`) or has trouble reaching (`issue`). A lamp switched "
        "off at the wall and one that is gone look the same to the bridge, "
        "so those are no weak way in: say what the bridge says, never 'a "
        "radio problem'. The same for an io-homecontrol device its box does "
        "not reach. A device behind a hub with no route known has no link "
        "here: its line to the hub in `spook__xray_connections` is "
        "`through_hub`, the hub Home Assistant registers it behind, with "
        "the hops in between not known. An io-homecontrol signal is the box's word for the signal "
        "between it and the device, never a route. `listen_only_total` "
        "counts RTS devices: they only listen, the box sends to them and "
        "hears nothing back, so no signal from them is how RTS works, never "
        "a problem. `networks` lists every "
        "network that could not be read, and why: those have no links here, "
        "which is not the same as strong links. A strength is a hint, never "
        "a promise: say "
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
        if async_get_links(hass) is None:
            return error("Spook is not loaded right now.")

        limit: int = args["limit"]
        model = await async_get_xray(hass).async_index()
        if (found := await async_read_links(hass, args.get("protocol"))) is None:
            return error("Spook is not loaded right now.")

        weak = _weakest(found.links)
        weak_signals = sorted(
            (signal for signal in found.signals if signal.strength in _RANK),
            key=lambda signal: (
                _RANK[signal.strength or WEAK],
                signal.value if signal.value is not None else 0,
                signal.node,
            ),
        )

        unreachable = _unreachable(found.signals)

        return ToolResult(
            data={
                "total": len(weak),
                "links": _rows(model, found.links, weak[:limit]),
                "weak_signals_total": len(weak_signals),
                "weak_signals": [
                    signal_row(model, signal) for signal in weak_signals[:limit]
                ],
                "unreachable_total": len(unreachable),
                "unreachable": [
                    signal_row(model, signal) for signal in unreachable[:limit]
                ],
                "networks": [
                    {
                        "protocol": source.protocol,
                        "integration": source.integration,
                        "title": source.title,
                        "problem": LINK_PROBLEMS.get(source.problem, source.problem),
                    }
                    for source in found.sources
                    if source.problem is not None
                ],
                "networks_read": [
                    source.title for source in found.sources if source.problem is None
                ],
                "listen_only_total": len(
                    {
                        device
                        for source in found.sources
                        for device in source.listen_only
                    }
                ),
            }
        )
