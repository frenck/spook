"""Spook - Your homie. The Z-Wave links Z-Wave JS knows of.

Read from the models of `zwave-js-server-python` that Home Assistant's
Z-Wave JS integration keeps on its client while its entry is loaded
(`components/zwave_js/models.py`, `ZwaveJSData.client`): the driver, its
controller, and each node's statistics.

What Z-Wave JS knows, and what it does not:

- Each node's statistics keep a last working route (`lwr`). Despite its
  name, it is the route of the last message Home Assistant *tried* to send
  it: Z-Wave JS rewrites it from every transmit report the stick gives,
  delivered or not (`Driver.ts`, `Node.updateRouteStatistics`). The
  repeaters are counted from the stick out. The node acknowledges back
  along that same route, and each repeater, and the stick, says how well
  it heard that acknowledgement: every hop has a number, measured in the
  direction home.
- Whether that message got through is not in the route. It is in which
  counter moved with it: sent (`commandsTX`) or dropped
  (`commandsDroppedTX`). X-ray reads that from the statistics it sees
  arrive. Before it saw any, the node's status says it: Z-Wave JS marks a
  node dead when a message to it did not get through. Not airtight: a
  message may be sent with orders to leave the status alone, like a ping
  of a health check. A node that is alive or asleep counts as reached.
- A route that got through is the node's route, as the report gave it.
  The two nodes the stick names as its last failed link
  (`routeFailedBetween`) are then from an attempt before the one that
  worked: a link of their own, `tried`, with strength `none`. When they
  are a hop of the route that worked, that route is the newer word.
- A message that did not get through leaves no route: nobody knows one
  that works. Every hop of the route last tried is a `tried` link, without
  a number: without an acknowledgement, Z-Wave JS keeps the stick's number
  of the route before. Where it broke gets strength `none`: the link the
  stick names, or the one hop of a try straight to the stick.
- One thing the route does not tell: when the stick reports no number for
  an acknowledgement that did arrive, Z-Wave JS keeps the number of the
  route before too, and that looks the same as a new one. Rare on 700 and
  800 series sticks.
- The route before that one (`nlwr`) worked once, or was tried once. Only
  a hop a repeater heard the acknowledgement over is sure to have carried
  one: those hear each other, as of then. Never a route.
- Z-Wave JS sends the statistics as they change, at most four times a
  second. A route is measured exactly when X-ray saw the message that set
  it go out. Before that, a route that got through is at least as old as
  the node's last word, which Z-Wave JS sets on every message to or from
  it that arrives. One that did not get through is newer than that, by
  nobody knows how much.
- A Long Range node talks straight to the stick. Z-Wave JS gives it that
  route from the start, so it is one hop, and nothing here treats it apart.
- Who hears whom is in the neighbour tables, and reading those turns the
  stick's radio off for a moment. Never read here: it stays unknown.

Spook does not import `zwave-js-server-python`, which is only there while
Z-Wave JS is. Statistics are read the way the server sends them, by key,
not through the library's properties: those raise on a repeater that left
the network, and on an RSSI that is no number.

Nothing here sends a command, pings a node, or wakes one.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr
from homeassistant.util import dt as dt_util

from .link import (
    KNOWN_HEARING,
    KNOWN_ROUTE_TABLE,
    KNOWN_TRIED,
    NONE,
    PROBLEM_COULD_NOT_READ,
    PROTOCOL_ZWAVE,
    UNKNOWN,
    CouldNotReadError,
    Found,
    Link,
    LinkReader,
    Measured,
    Signal,
    Strengths,
)

if TYPE_CHECKING:
    from collections.abc import Callable
    from datetime import datetime

ZWAVE_JS: Final = "zwave_js"

#: How well an acknowledgement was heard, in dBm, in words.
ZWAVE_RSSI: Final = Strengths(
    unit="dBm",
    strong_above=-73,
    medium_above=-83,
    weak_above=-129,
    source=(
        "Z-Wave JS's own troubleshooting guide: the background noise of a "
        "healthy stick sits near -90 dBm on a 500 series, -100 dBm on a 700 "
        "series and -110 dBm on an 800 series, and its health check wants a "
        "signal at least 17 dB above the noise (`computeRating`). Above -73 "
        "is 17 dB over the noise of a 500 series: good on every stick. Above "
        "-83 is 17 dB over a 700 series. Below that, the margin is short "
        "unless the stick is an 800 series. Anything heard at all is at "
        "least weak: -128 is the lowest a radio reports. The noise at a "
        "repeater is nobody's to know, so a word is a hint, not a measurement."
    ),
)

# What the server sends for an RSSI that is no number: 127 not available,
# 126 the receiver was saturated, 125 no signal (`RssiError` in Z-Wave JS).
# Never a number, never a word.
_RSSI_MARKERS: Final = frozenset({125, 126, 127})

# A node Z-Wave JS presumes dead (`NodeStatus` in Z-Wave JS).
_DEAD: Final = 3

# The keys of a node's statistics, the way the server sends them
# (`NodeStatistics.ts` in Z-Wave JS).
_LAST_ROUTE: Final = "lwr"
_ROUTE_BEFORE: Final = "nlwr"
_SENT: Final = "commandsTX"
_NOT_SENT: Final = "commandsDroppedTX"
_NODE_RSSI: Final = "rssi"
# And of a route in them (`RouteStatistics`).
_REPEATERS: Final = "repeaters"
_RSSI: Final = "rssi"
_REPEATER_RSSI: Final = "repeaterRSSI"
_FAILED_BETWEEN: Final = "routeFailedBetween"

_STATISTICS_UPDATED: Final = "statistics updated"
# A node's status, which says whether its last message got through when
# the counters do not: it changes without new statistics.
_STATUS_CHANGED: Final = ("alive", "dead", "sleep", "wake up")
_NODE_ADDED: Final = "node added"
_NODE_REMOVED: Final = "node removed"


def _rssi(value: Any) -> float | None:
    """Return an RSSI as a number, None for none or for a marker."""
    if not isinstance(value, int | float) or value in _RSSI_MARKERS:
        return None
    return value


def _statistics(node: Any) -> Mapping[str, Any]:
    """Return a node's statistics, the way the server sent them."""
    data = getattr(node.statistics, "data", None)
    return data if isinstance(data, Mapping) else {}


def _route_in(node: Any, key: str) -> Mapping[str, Any] | None:
    """Return a route of a node's statistics, None without one that reads.

    A route of something else than node IDs is one nobody can follow: left
    out, never the whole network with it.
    """
    route = _statistics(node).get(key)
    if not isinstance(route, Mapping) or not route:
        return None
    repeaters = route.get(_REPEATERS) or []
    if not isinstance(repeaters, list) or not all(
        isinstance(repeater, int) for repeater in repeaters
    ):
        return None
    return route


@dataclass(frozen=True, slots=True)
class _Hop:
    """One hop of a route, by node ID, toward the stick."""

    from_id: int
    to_id: int
    rssi: float | None
    #: Heard by a repeater, not by the stick.
    by_repeater: bool
    #: Where a message that did not get through broke.
    failed: bool = False

    @property
    def pair(self) -> frozenset[int]:
        """Return its two nodes, either way round."""
        return frozenset((self.from_id, self.to_id))


def _hops(route: Mapping[str, Any], node_id: int, stick: int) -> list[_Hop]:
    """Return the hops of a route, from the node to the stick.

    The repeaters are counted from the stick out. The stick heard the first
    repeater, each repeater the one after it, the last repeater the node.
    """
    repeaters = [int(repeater) for repeater in route.get(_REPEATERS) or ()]
    heard = route.get(_REPEATER_RSSI)
    heard = heard if isinstance(heard, list) else []

    path = [stick, *repeaters, node_id]
    hops: list[_Hop] = []
    for index in range(len(path) - 1, 0, -1):
        # Heard by `to`: the stick, or the repeater at index - 2 of them.
        by_repeater = index > 1
        value = _at(heard, index - 2) if by_repeater else route.get(_RSSI)
        hops.append(
            _Hop(
                from_id=path[index],
                to_id=path[index - 1],
                rssi=_rssi(value),
                by_repeater=by_repeater,
            )
        )

    return hops


def _at(values: list[Any], index: int) -> Any:
    """Return a value of a list, None when it is shorter."""
    return values[index] if index < len(values) else None


def _failed_link(route: Mapping[str, Any]) -> _Hop | None:
    """Return the link the stick says a message broke at, None without one.

    The last node that passed it on, and the first that did not: the one
    further from the stick is `from`, the way every hop goes.
    """
    failed = route.get(_FAILED_BETWEEN)
    if (
        not isinstance(failed, list)
        or len(failed) != 2  # noqa: PLR2004
        or not all(isinstance(node, int) for node in failed)
    ):
        return None

    passed, did_not = (int(node) for node in failed)
    return _Hop(
        from_id=did_not, to_id=passed, rssi=None, by_repeater=False, failed=True
    )


@dataclass(frozen=True, slots=True)
class _Reading:
    """What a node's last route says, once it is known whether it got through."""

    #: The route the message arrived by: none when it did not arrive.
    hops: tuple[_Hop, ...]
    #: The links a message was tried over, and is no route by.
    tried: tuple[_Hop, ...]


def _read_route(
    route: Mapping[str, Any], node_id: int, stick: int, *, delivered: bool
) -> _Reading:
    """Return the route a node's last message arrived by, and what was tried."""
    hops = _hops(route, node_id, stick)
    failed = _failed_link(route)
    on_route = failed is not None and any(hop.pair == failed.pair for hop in hops)
    off_route = (failed,) if failed is not None and not on_route else ()

    if delivered:
        # It got through, so a failed link is from an attempt before. On a
        # hop of this route, the route that worked over the same two nodes
        # is the newer word: the failure is dropped, the number kept.
        return _Reading(tuple(hops), off_route)

    # Not through: no route, every hop only tried, and no number its own.
    # Where it broke, when the stick says, or the one hop of a try straight
    # to the stick: the only place it can have broken.
    straight = failed is None and len(hops) == 1
    return _Reading(
        (),
        (
            *(
                replace(
                    hop,
                    rssi=None,
                    failed=straight or (failed is not None and hop.pair == failed.pair),
                )
                for hop in hops
            ),
            *off_route,
        ),
    )


def _delivered_by_status(node: Any) -> bool:
    """Return whether a node's last message got through, by its status.

    Z-Wave JS marks a node that did not answer dead, or asleep when it
    sleeps. Alive, asleep or unknown counts as reached.
    """
    return int(node.data.get("status", 0)) != _DEAD


def _measured_by_last_word(node: Any, *, delivered: bool) -> Measured:
    """Return how old a route is, without X-ray having seen it set.

    One that got through is at least as old as the node's last word. One
    that did not is newer, by nobody knows how much.
    """
    if not delivered or (last_seen := node.last_seen) is None:
        return UNKNOWN
    return Measured(last_seen, exact=False)


def _heard_before(node: Any, stick: int) -> list[_Hop]:
    """Return the hops of the route before a node's last that surely heard.

    Only a hop a repeater heard the acknowledgement over carried a number
    of that route: the stick's may be one it kept. Never where a try failed.
    """
    if (route := _route_in(node, _ROUTE_BEFORE)) is None:
        return []

    failed = _failed_link(route)
    return [
        hop
        for hop in _hops(route, int(node.node_id), stick)
        if hop.by_repeater
        and hop.rssi is not None
        and (failed is None or hop.pair != failed.pair)
    ]


def _words(node: Any, stick: int, *, delivered: bool) -> tuple[Any, ...]:
    """Return what a change of a node is judged by: its route, and words.

    Its route's nodes and the word of each hop, the same of what was only
    tried and of what the route before heard, and the word of its signal.
    No number: a signal that wobbles is no change.
    """
    statistics = _statistics(node)
    reading = _Reading((), ())
    if (route := _route_in(node, _LAST_ROUTE)) is not None:
        reading = _read_route(route, int(node.node_id), stick, delivered=delivered)

    def words(hops: tuple[_Hop, ...]) -> tuple[Any, ...]:
        return tuple(
            (hop.from_id, hop.to_id, NONE if hop.failed else ZWAVE_RSSI.word(hop.rssi))
            for hop in hops
        )

    return (
        words(reading.hops),
        words(reading.tried),
        words(tuple(_heard_before(node, stick))),
        ZWAVE_RSSI.word(_rssi(statistics.get(_NODE_RSSI))),
    )


class _Sent:
    """Hears the statistics Z-Wave JS sends, to know when a route was tried.

    One message out moves a counter and sets the route, in the same
    statistics or the next ones a quarter of a second later: either is the
    moment the route was measured, and the counter says if it got through.
    """

    def __init__(self, driver: Any, changed: Callable[[], None]) -> None:
        """Follow every node there is now, and every one to come."""
        self.driver = driver
        self.stick = int(driver.controller.own_node_id)
        #: When the route of a node was measured, with the node it was of,
        #: and whether it got through: None when the counters do not say.
        self.seen: dict[int, tuple[Any, datetime, bool | None]] = {}
        self._changed = changed
        # What each node's statistics said last: what moves when a message
        # goes out, the words of its route, and whether its last message
        # got through, as far as the counters said. That last one also
        # before its first route: the two come in separate updates.
        self._known: dict[
            int, tuple[tuple[Any, ...], tuple[Any, ...], bool | None]
        ] = {}
        self._unsubscribe: dict[int, list[Callable[[], None]]] = {}

        controller = driver.controller
        self._controller_unsubscribe = [
            controller.on(_NODE_ADDED, self._node_added),
            controller.on(_NODE_REMOVED, self._node_removed),
        ]
        for node in list(controller.nodes.values()):
            self._follow(node)

    def stop(self) -> None:
        """Stop following every node, and the controller."""
        for unsubscribe in (
            *self._controller_unsubscribe,
            *(
                unsubscribe
                for node in self._unsubscribe.values()
                for unsubscribe in node
            ),
        ):
            unsubscribe()
        self._controller_unsubscribe = []
        self._unsubscribe.clear()

    def delivered(self, node: Any) -> bool:
        """Return whether the last message to a node got through.

        By the counter that moved with it when X-ray saw it, also when the
        route did not move with it. Else by its status.
        """
        known = self._known.get(int(node.node_id))
        return self._delivered(node, last=known[2] if known is not None else None)

    def _delivered(self, node: Any, *, last: bool | None) -> bool:
        """Return whether the last message to a node got through, `last` said."""
        seen = self.seen.get(int(node.node_id))
        if seen is not None and seen[0] is node and seen[2] is not None:
            return seen[2]
        if last is not None:
            return last
        return _delivered_by_status(node)

    def measured(self, node: Any) -> Measured:
        """Return when a node's last route was measured.

        Exactly, when X-ray saw it. Else by the node's last word.
        """
        seen = self.seen.get(int(node.node_id))
        if seen is not None and seen[0] is node:
            return Measured(seen[1], exact=True)
        return _measured_by_last_word(node, delivered=self.delivered(node))

    def _follow(self, node: Any) -> None:
        """Follow one node's statistics, and its status."""
        node_id = int(node.node_id)
        self._forget(node_id)
        self._known[node_id] = (
            self._fingerprint(node),
            _words(node, self.stick, delivered=self.delivered(node)),
            None,
        )
        self._unsubscribe[node_id] = [
            node.on(_STATISTICS_UPDATED, self._updated),
            *(node.on(status, self._status_changed) for status in _STATUS_CHANGED),
        ]

    def _forget(self, node_id: int) -> None:
        """Stop following a node, and forget what it said."""
        for unsubscribe in self._unsubscribe.pop(node_id, ()):
            unsubscribe()
        self.seen.pop(node_id, None)
        self._known.pop(node_id, None)

    @staticmethod
    def _fingerprint(node: Any) -> tuple[Any, ...]:
        """Return what moves when a message went out: its counters and route."""
        statistics = _statistics(node)
        return (
            statistics.get(_SENT),
            statistics.get(_NOT_SENT),
            statistics.get(_LAST_ROUTE),
        )

    def _updated(self, event: dict[str, Any]) -> None:
        """Note a route tried now, and tell when its words changed."""
        node = event["node"]
        node_id = int(node.node_id)
        fingerprint = self._fingerprint(node)
        known = self._known.get(node_id)
        outcome = known[2] if known is not None else None
        if known is not None and fingerprint != known[0]:
            outcome = self._outcome(node, known[0], last=outcome)
            route_moved = fingerprint[2] != known[0][2]
            if fingerprint[2] and (route_moved or outcome is not False):
                self.seen[node_id] = (node, dt_util.utcnow(), outcome)
            elif outcome is False:
                # A failure the route did not move with: maybe never tried
                # over it at all. No new measurement of the old one.
                self.seen.pop(node_id, None)

        words = _words(node, self.stick, delivered=self._delivered(node, last=outcome))
        self._known[node_id] = (fingerprint, words, outcome)
        if known is None or words != known[1]:
            self._changed()

    def _status_changed(self, event: dict[str, Any]) -> None:
        """Tell when a node's new status changed the words of its route."""
        node = event["node"]
        node_id = int(node.node_id)
        if (known := self._known.get(node_id)) is None:
            return

        words = _words(node, self.stick, delivered=self.delivered(node))
        if words != known[1]:
            self._known[node_id] = (known[0], words, known[2])
            self._changed()

    @staticmethod
    def _outcome(
        node: Any, before: tuple[Any, ...], *, last: bool | None
    ) -> bool | None:
        """Return whether the message that set a route got through.

        The counter that moved says. When only the route moved, the counter
        moved in the statistics just before, for the same message: `last`.
        """
        statistics = _statistics(node)
        sent = statistics.get(_SENT) != before[0]
        dropped = statistics.get(_NOT_SENT) != before[1]
        if sent != dropped:
            return sent
        if sent:
            # Both moved: more than one message, and which was last is
            # not said.
            return None

        return last

    def _node_added(self, event: dict[str, Any]) -> None:
        """Follow a node that joined."""
        self._follow(event["node"])
        self._changed()

    def _node_removed(self, event: dict[str, Any]) -> None:
        """Stop following a node that left."""
        self._forget(int(event["node"].node_id))
        self._changed()


class ZwaveJsLinks(LinkReader):
    """The Z-Wave links of one Z-Wave JS network."""

    domain = ZWAVE_JS
    protocol = PROTOCOL_ZWAVE

    _sent: _Sent | None = None

    def _driver(self) -> Any:
        """Return the driver of this entry's client, ready or not there.

        Kept on the entry's runtime data while it is loaded
        (`components/zwave_js/__init__.py`, `ZwaveJSData`).
        """
        runtime_data = getattr(self.entry, "runtime_data", None)
        driver = getattr(getattr(runtime_data, "client", None), "driver", None)
        if driver is None or driver.controller.own_node_id is None:
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
        return driver

    @override
    @callback
    def async_start(self) -> None:
        """Follow the statistics Z-Wave JS sends by itself. Asks for none."""
        self._sent = _Sent(self._driver(), self.changed)

    @override
    @callback
    def async_stop(self) -> None:
        """Stop following."""
        if self._sent is not None:
            self._sent.stop()
            self._sent = None

    @override
    async def async_read(self) -> Found:
        """Return the links and signals Z-Wave JS knows right now.

        Read from memory in one go: nothing in here waits or sends.
        """
        driver = self._driver()
        # Not following this driver, like after a failed start: the routes
        # are there, and their outcome and age by the nodes' status.
        sent = (
            self._sent
            if self._sent is not None and self._sent.driver is driver
            else None
        )
        network = _Network(self, driver.controller)

        # Each node's own route, every hop of it: the same two nodes on the
        # routes of two nodes are two links, each measured with its own.
        routes: list[Link] = []
        before: list[Link] = []
        signals: list[Signal] = []
        for node in list(driver.controller.nodes.values()):
            if int(node.node_id) == network.stick:
                continue

            if sent is not None:
                delivered, measured = sent.delivered(node), sent.measured(node)
            else:
                delivered = _delivered_by_status(node)
                measured = _measured_by_last_word(node, delivered=delivered)
            routes.extend(self._route(network, node, measured, delivered=delivered))
            before.extend(self._route_before(network, node, measured))
            if (signal := self._signal(network, node)) is not None:
                signals.append(signal)

        # The routes before only hear: once per pair, and not a pair a route
        # already has, nor one a message was tried over.
        heard: dict[frozenset[str], Link] = {
            frozenset((link.from_node, link.to_node)): link for link in routes
        }
        for link in before:
            heard.setdefault(frozenset((link.from_node, link.to_node)), link)

        hearing = [link for link in heard.values() if link.known_from == KNOWN_HEARING]
        return Found(links=(*routes, *hearing), signals=tuple(signals))

    def _route(
        self, network: _Network, node: Any, measured: Measured, *, delivered: bool
    ) -> list[Link]:
        """Return the route a node's last message arrived by, and what was tried."""
        node_id = int(node.node_id)
        if (route := _route_in(node, _LAST_ROUTE)) is None:
            return []

        reading = _read_route(route, node_id, network.stick, delivered=delivered)
        sleeps = bool(node.can_sleep)
        return [
            *(
                self._link(
                    network,
                    hop,
                    uses=True,
                    known_from=KNOWN_ROUTE_TABLE,
                    measured=measured,
                    sleeps=sleeps and hop.from_id == node_id,
                    route_for=str(node_id),
                )
                for hop in reading.hops
            ),
            *(
                self._link(
                    network,
                    hop,
                    uses=False,
                    known_from=KNOWN_TRIED,
                    measured=measured,
                    sleeps=sleeps and hop.from_id == node_id,
                    route_for=str(node_id),
                )
                for hop in reading.tried
            ),
        ]

    def _route_before(
        self, network: _Network, node: Any, measured: Measured
    ) -> list[Link]:
        """Return the hops of the route before a node's last that surely heard.

        Got through or not, nobody can say any more. As old as the last route
        at least.
        """
        before = Measured(measured.at, exact=False) if measured.at else UNKNOWN
        node_id, sleeps = int(node.node_id), bool(node.can_sleep)
        return [
            self._link(
                network,
                hop,
                uses=False,
                known_from=KNOWN_HEARING,
                measured=before,
                sleeps=sleeps and hop.from_id == node_id,
            )
            for hop in _heard_before(node, network.stick)
        ]

    def _link(self, network: _Network, hop: _Hop, **kwargs: Any) -> Link:
        """Return a hop as a link of this network, heard by the end nearer home."""
        value = None if hop.failed else hop.rssi
        return Link(
            protocol=PROTOCOL_ZWAVE,
            source=ZWAVE_JS,
            entry_id=self.entry.entry_id,
            from_node=str(hop.from_id),
            to_node=str(hop.to_id),
            from_device=network.device_of(hop.from_id),
            to_device=network.device_of(hop.to_id),
            strength=NONE if hop.failed else ZWAVE_RSSI.word(value),
            value=value,
            unit=ZWAVE_RSSI.unit if value is not None else None,
            heard_by="to" if value is not None else None,
            to_home=hop.to_id == network.stick,
            **kwargs,
        )

    def _signal(self, network: _Network, node: Any) -> Signal | None:
        """Return how well a node's acknowledgements arrived at the stick.

        Z-Wave JS keeps a running average of them, not the last one alone:
        at least as old as the node's last word.
        """
        if (rssi := _rssi(_statistics(node).get(_NODE_RSSI))) is None:
            return None

        node_id = int(node.node_id)
        return Signal(
            protocol=PROTOCOL_ZWAVE,
            source=ZWAVE_JS,
            entry_id=self.entry.entry_id,
            node=str(node_id),
            device=network.device_of(node_id),
            strength=ZWAVE_RSSI.word(rssi),
            value=rssi,
            unit=ZWAVE_RSSI.unit,
            rssi=rssi,
            measured=_measured_by_last_word(node, delivered=True),
        )


class _Network:  # pylint: disable=too-few-public-methods
    """One Z-Wave network at the moment it is read: its stick, and its devices."""

    def __init__(self, reader: ZwaveJsLinks, controller: Any) -> None:
        """Get ready to look the devices up, by the network's home ID."""
        self.stick = int(controller.own_node_id)
        self._home_id = controller.home_id
        self._registry = dr.async_get(reader.hass)
        self._entry_id = reader.entry.entry_id
        self._devices: dict[int, str | None] = {}

    def device_of(self, node_id: int) -> str | None:
        """Return the device of a node, None when Home Assistant has none.

        By the identifier Z-Wave JS gives a node's own device
        (`components/zwave_js/helpers.py`, `get_device_id`). Its endpoints
        have devices of their own, with longer identifiers: the node is the
        main one.
        """
        if node_id not in self._devices:
            device = self._registry.async_get_device_by_identifier(
                (ZWAVE_JS, f"{self._home_id}-{node_id}"), self._entry_id
            )
            self._devices[node_id] = device.id if device is not None else None
        return self._devices[node_id]
