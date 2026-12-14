"""Spook - Your homie. Zigbee2MQTT's routes, when a person asks for them.

Zigbee2MQTT knows no routes by itself: only how well each device's last
message arrived. Asked for its network map, it reads the neighbour and
routing tables of every router, one after the other, and answers with all
of them (`lib/extension/networkMap.ts`). That takes minutes on a large
network, and keeps the mesh busy while it runs.

So X-ray asks only when a person says so, never by itself. This is the
one place X-ray sends anything to a network: the request, on the press.
It listens for the answer only while a request of its own runs, and keeps
only the answer to its own request, by its transaction.

The answer becomes the rows of Zigbee's own rule once, when it comes or
is loaded after a restart, and the rule turns those into links on every
read: the same rule ZHA's tables go through (`zigbee.py`). Kept with the
moment it came, until the next answer, over a restart too.

What Zigbee2MQTT sends, from 1.35.0 on, the first with a bridge device:

- Asked on `<base topic>/bridge/request/networkmap` with `type` raw and
  `routes`, it answers on `<base topic>/bridge/response/networkmap`, with
  the `transaction` it was asked with (`lib/util/utils.ts`, `getResponse`).
- `nodes`: each device of the network, and which routers did not answer.
- `links`: one per row of a router's neighbour table. `source` is the
  node in the row, `target` the router whose table it is: `lqi` is how
  the router hears it. `routes` are the rows of the router's routing table
  that go through `source`.
- Before 2.7.0 a route row has `nextHop`, and Zigbee2MQTT keeps only the
  active ones. From 2.7.0 on it is `nextHopAddress`, every row is kept,
  and each link says the node's `deviceType` and `rxOnWhenIdle`. Read
  here is only what both have, and those two when they are there.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from functools import partial
import json
from typing import TYPE_CHECKING, Any, Final
from uuid import uuid4

from homeassistant.const import STATE_OFF
from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.dispatcher import (
    async_dispatcher_connect,
    async_dispatcher_send,
)
from homeassistant.helpers.event import async_call_later
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ...const import DOMAIN
from .link import Measured, identifiers_of
from .zigbee import (
    CHILD,
    COORDINATOR,
    END_DEVICE,
    NONE_OF_THE_ABOVE,
    PARENT,
    PREVIOUS_CHILD,
    ROUTER,
    SIBLING,
    UNKNOWN_TYPE,
    Neighbour,
    Route,
    ZigbeeNetwork,
    ZigbeeTables,
    zigbee_links,
)
from .zigbee2mqtt import (
    BRIDGE_PREFIX,
    DATA_XRAY_ZIGBEE2MQTT_ROUTES,
    IEEE,
    MQTT,
    bridges_of,
    ieee_of,
    node_of,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from homeassistant.components.mqtt import ReceiveMessage
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import CALLBACK_TYPE

    from .link import Link

# Sent when a request starts or ends, so a page that shows it asks again.
SIGNAL_XRAY_ZIGBEE2MQTT_ROUTES_CHANGED: Final = "spook_xray_zigbee2mqtt_routes_changed"

STORAGE_KEY: Final = f"{DOMAIN}.xray_zigbee2mqtt_routes"
STORAGE_VERSION: Final = 1
# One write per answer is plenty: an answer comes when a person asks.
_SAVE_DELAY: Final = 10

# Why a request was not sent. Each is a websocket error code, forever.
REFUSED_NOT_FOUND: Final = "not_found"
REFUSED_NOT_CONNECTED: Final = "not_connected"
REFUSED_OFFLINE: Final = "offline"
REFUSED_NO_TOPIC: Final = "no_topic"

# Why a request that was sent gave no routes.
FAILED_TIMEOUT: Final = "timeout"
FAILED_ERROR: Final = "error"
FAILED_UNREADABLE: Final = "unreadable"

# How long to wait for the answer: a router takes a few seconds, one that
# does not answer about a minute. By how many devices the network has, as
# Home Assistant knows nothing of which of them route.
_WAIT_AT_LEAST: Final = 10
_WAIT_PER_DEVICE: Final = 1
_WAIT_AT_MOST: Final = 60

# Seconds the broker gets to confirm X-ray listens, before it asks all the
# same: the deadline is there for an answer that is missed.
_SUBSCRIBED_WITHIN: Final = 10

# What Home Assistant's MQTT says once the broker confirmed subscriptions,
# with each topic and its QoS (`homeassistant/components/mqtt/const.py`).
# Not a promise of Home Assistant: renamed, X-ray waits the seconds above.
_MQTT_PROCESSED_SUBSCRIPTIONS: Final = "mqtt_processed_subscriptions"

# The bridge entities whose unique ID ends in the base topic, the one there
# since Zigbee2MQTT 1.35.0 first: `bridge_<coordinator>_<object ID>_<base
# topic>` (`lib/extension/homeassistant.ts`). Any one does: a person may
# have deleted one.
_CONNECTION_STATE: Final = "connection_state"
_TOPIC_FROM: Final = (_CONNECTION_STATE, "permit_join", "version", "log_level")

# How the Zigbee specification numbers these, the way Zigbee2MQTT passes
# them on as it got them.
_RELATIONSHIP: Final = {
    0: PARENT,
    1: CHILD,
    2: SIBLING,
    3: NONE_OF_THE_ABOVE,
    4: PREVIOUS_CHILD,
}
_DEVICE_TYPE: Final = {0: COORDINATOR, 1: ROUTER, 2: END_DEVICE, 3: UNKNOWN_TYPE}
_RX_OFF_WHEN_IDLE: Final = 0
_ACTIVE: Final = "ACTIVE"
# What Zigbee2MQTT calls each kind of node, in `nodes`.
_NODE_TYPES: Final = frozenset((COORDINATOR, ROUTER, END_DEVICE))
# Whether each kind routes, by the rule's words. Unknown: nobody can tell.
_IS_ROUTER: Final = {COORDINATOR: True, ROUTER: True, END_DEVICE: False}
# An address a radio gives for a node it does not know.
_NOBODY: Final = frozenset(("0x0000000000000000", "0xffffffffffffffff"))


class RefusedError(Exception):
    """A request was not sent, for a reason a person can act on."""

    def __init__(self, reason: str) -> None:
        """Say which reason, one of the `REFUSED_` codes."""
        super().__init__(reason)
        self.reason = reason


class _UnreadableError(Exception):
    """An answer that is not the network map it should be."""


@dataclass(frozen=True, slots=True)
class _Map:  # pylint: disable=too-many-instance-attributes
    """One answer of Zigbee2MQTT, as the rows of Zigbee's rule."""

    #: The coordinator, the way the rule names nodes.
    coordinator: str
    #: When the answer came. Every table was read before.
    taken: datetime
    #: How many routers did not answer.
    unanswered: int
    #: Every node of the map, and those Home Assistant had a device for.
    nodes: frozenset[str]
    had_device: frozenset[str]
    tables: ZigbeeTables
    is_router: dict[str, bool | None]
    #: The rows the way they are kept, over a restart.
    kept: dict[str, Any] = field(repr=False)


@dataclass(slots=True)
class _Asking:
    """A request that runs, and how to stop waiting for it."""

    transaction: str
    since: datetime
    minutes: int
    stops: list[CALLBACK_TYPE]


@dataclass(frozen=True, slots=True)
class _Failure:
    """Why the last request gave no routes."""

    reason: str
    at: datetime
    #: Zigbee2MQTT's own words, as it gave them, for `FAILED_ERROR`.
    error: str | None = None
    #: How long it was waited for, for `FAILED_TIMEOUT`.
    minutes: int | None = None


def _ieee(value: Any) -> str:
    """Return an IEEE address of the answer, refused when it is none."""
    if not isinstance(value, str) or not IEEE.fullmatch(value):
        raise _UnreadableError
    return value


def _number(value: Any) -> int:
    """Return a number of the answer, refused when it is none."""
    if not isinstance(value, int) or isinstance(value, bool):
        raise _UnreadableError
    return value


def _kept(
    value: Any, coordinator: str, taken: datetime, had_device: Iterable[str]
) -> dict[str, Any]:
    """Return what an answer says, trimmed to what is kept.

    Never the answer itself: its device names and models are of no use
    here, and would be kept for nothing. Raises `_UnreadableError` for an
    answer that is no network map.
    """
    try:
        nodes = [
            [
                _ieee(node["ieeeAddr"]),
                _number(node["networkAddress"]),
                node["type"] if node.get("type") in _NODE_TYPES else UNKNOWN_TYPE,
                bool(node.get("failed")),
            ]
            for node in value["nodes"]
        ]
        links = []
        for link in value["links"]:
            source = link["source"]["ieeeAddr"]
            if source in _NOBODY:
                continue
            device_type = link.get("deviceType")
            on_when_idle = link.get("rxOnWhenIdle")
            links.append(
                [
                    _ieee(source),
                    _number(link["source"]["networkAddress"]),
                    _ieee(link["target"]["ieeeAddr"]),
                    _number(link["relationship"]),
                    device_type if isinstance(device_type, int) else None,
                    on_when_idle if isinstance(on_when_idle, int) else None,
                    _number(link["lqi"] if "lqi" in link else link["linkquality"]),
                    [
                        [
                            _number(route["destinationAddress"]),
                            route.get("status") == _ACTIVE,
                        ]
                        for route in link.get("routes") or ()
                    ],
                ]
            )
    except (KeyError, TypeError, AttributeError) as err:
        raise _UnreadableError from err
    if not any(node[0] == coordinator and node[2] == COORDINATOR for node in nodes):
        raise _UnreadableError

    return {
        "coordinator": coordinator,
        "taken": taken.isoformat(),
        "had_device": sorted(had_device),
        "nodes": nodes,
        "links": links,
    }


def _coordinator_of(value: Any) -> str | None:
    """Return the coordinator a network map is of, None when it names none."""
    try:
        return next(
            (
                node["ieeeAddr"]
                for node in value["nodes"]
                if node.get("type") == COORDINATOR
            ),
            None,
        )
    except KeyError, TypeError, AttributeError:
        return None


def _map(kept: dict[str, Any]) -> _Map:
    """Return a kept answer as the rows of Zigbee's rule. Once per answer."""
    taken = dt_util.parse_datetime(kept["taken"])
    if taken is None:
        raise _UnreadableError
    # Each table was read between the ask and the answer: at this moment
    # or before, never exactly then.
    measured = Measured(taken, exact=False)

    types: dict[str, str] = {}
    ieee_of_nwk: dict[int, str] = {}
    unanswered = 0
    for ieee, nwk, kind, failed in kept["nodes"]:
        node = node_of(ieee)
        types[node] = kind
        ieee_of_nwk[nwk] = node
        if failed:
            unanswered += 1

    heard, routes = _rows(kept["links"], types)

    coordinator = node_of(kept["coordinator"])
    return _Map(
        coordinator=coordinator,
        taken=taken,
        unanswered=unanswered,
        # A neighbour of another network, heard by a router, is in no
        # database of this one: it is in `links` alone, and of the map too.
        nodes=frozenset(types).union(*(rows.keys() for rows in heard.values())),
        had_device=frozenset(node_of(ieee) for ieee in kept["had_device"]),
        tables=ZigbeeTables(
            heard=heard,
            routes=routes,
            ieee_of=ieee_of_nwk,
            coordinator=coordinator,
            heard_at=lambda _: measured,
            routed_at=lambda _: measured,
        ),
        is_router={node: _IS_ROUTER.get(kind) for node, kind in types.items()},
        kept=kept,
    )


def _rows(
    links: list[list[Any]], types: dict[str, str]
) -> tuple[dict[str, dict[str, Neighbour]], dict[str, list[Route]]]:
    """Return the neighbour and routing rows of each router, by its node.

    What a node is comes from the link when it says, else from the nodes:
    Zigbee2MQTT before 2.7.0 only says it there.
    """
    heard: dict[str, dict[str, Neighbour]] = {}
    routes: dict[str, list[Route]] = {}
    for (
        source,
        nwk,
        target,
        relationship,
        device_type,
        on_when_idle,
        lqi,
        rows,
    ) in links:
        node, router = node_of(source), node_of(target)
        heard.setdefault(router, {})[node] = Neighbour(
            node=node,
            nwk=nwk,
            relationship=_RELATIONSHIP.get(relationship, NONE_OF_THE_ABOVE),
            device_type=(
                _DEVICE_TYPE.get(device_type, UNKNOWN_TYPE)
                if device_type is not None
                else types.get(node, UNKNOWN_TYPE)
            ),
            sleeps=on_when_idle == _RX_OFF_WHEN_IDLE,
            lqi=lqi,
        )
        routes.setdefault(router, []).extend(
            Route(destination=destination, next_hop=nwk, active=active)
            for destination, active in rows
        )
    return heard, routes


class _Memory:
    """The routes kept, by the coordinator, and where they are written down.

    Kept over a reload of Spook: a reload inside the save delay that read
    the disk again would lose the answer that came just before.
    """

    def __init__(self, store: Store[dict[str, Any]], maps: dict[str, _Map]) -> None:
        """Hold what was loaded."""
        self.store = store
        self.maps = maps

    @callback
    def async_schedule_save(self) -> None:
        """Write it down, soon."""
        self.store.async_delay_save(self._to_keep, _SAVE_DELAY)

    async def async_remove(self) -> None:
        """Remove what is on disk, for Spook being removed."""
        self.maps.clear()

        # A write landing after the remove would put the file back.
        await self.store.async_save(self._to_keep())
        await self.store.async_remove()

    @callback
    def _to_keep(self) -> dict[str, Any]:
        """Return what is kept over a restart: the rows of each answer."""
        return {"maps": {key: found.kept for key, found in self.maps.items()}}


DATA_XRAY_ZIGBEE2MQTT_ROUTES_MEMORY: HassKey[_Memory] = HassKey(
    f"{DOMAIN}_xray_zigbee2mqtt_routes_memory"
)


async def _async_load_memory(hass: HomeAssistant) -> _Memory:
    """Return the routes kept, loaded from disk once per run of Home Assistant."""
    if (memory := hass.data.get(DATA_XRAY_ZIGBEE2MQTT_ROUTES_MEMORY)) is not None:
        return memory

    store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
    maps: dict[str, _Map] = {}
    for key, kept in ((await store.async_load()) or {}).get("maps", {}).items():
        try:
            maps[key] = _map(kept)
        except _UnreadableError, KeyError, TypeError, ValueError:
            continue

    memory = hass.data[DATA_XRAY_ZIGBEE2MQTT_ROUTES_MEMORY] = _Memory(store, maps)
    return memory


class XrayZigbee2MqttRoutes:
    """The routes of every Zigbee2MQTT on the broker, as last asked for.

    By the bridge: two Zigbee2MQTT on one broker share its config entry,
    and are two networks all the same. Kept by the coordinator's IEEE
    address, which stays when the bridge device is made again.
    """

    def __init__(self, hass: HomeAssistant, memory: _Memory) -> None:
        """Get ready, without asking anything yet."""
        self.hass = hass
        self._memory = memory
        self._maps = memory.maps
        self._asking: dict[str, _Asking] = {}
        self._failures: dict[str, _Failure] = {}
        self._listeners: set[Callable[[], None]] = set()
        self._stop_registry: CALLBACK_TYPE | None = None

    @callback
    def async_start(self) -> None:
        """Forget the routes of bridges there are no more, and follow them."""
        bridges = self._bridge_keys()
        if gone := [key for key in self._maps if key not in bridges]:
            # Removed while Spook did not run. Written down too: a bridge
            # made again later would bring the old routes back.
            for key in gone:
                del self._maps[key]
            self._memory.async_schedule_save()

        self._stop_registry = self.hass.bus.async_listen(
            dr.EVENT_DEVICE_REGISTRY_UPDATED,
            self._async_device_removed,
            event_filter=_is_bridge_removed,
        )

    @callback
    def async_stop(self) -> None:
        """Stop waiting for every answer, and listen no more."""
        if self._stop_registry is not None:
            self._stop_registry()
            self._stop_registry = None
        for key in list(self._asking):
            self._async_stop_waiting(key)
        self._listeners.clear()

    @callback
    def async_listen(self, changed: Callable[[], None]) -> CALLBACK_TYPE:
        """Call `changed` when the routes of a network changed."""
        self._listeners.add(changed)
        return lambda: self._listeners.discard(changed)

    def _bridge_keys(self) -> dict[str, dr.DeviceEntry]:
        """Return every Zigbee2MQTT bridge in the registry, by its coordinator."""
        bridges: dict[str, dr.DeviceEntry] = {}
        for device in dr.async_get(self.hass).devices:
            # Of every integration, and not all write the two parts Home
            # Assistant asks for: `identifiers_of` reads those that do not.
            for domain, identifier in identifiers_of(device.identifiers):
                if domain == MQTT and identifier.startswith(BRIDGE_PREFIX):
                    ieee = identifier.removeprefix(BRIDGE_PREFIX)
                    if IEEE.fullmatch(ieee):
                        bridges[ieee] = device
        return bridges

    @callback
    def async_networks(self) -> list[dict[str, Any]]:
        """Return each Zigbee2MQTT network, and how its routes are."""
        return [
            self._row(key, bridge)
            for key, bridge in sorted(
                self._bridge_keys().items(), key=lambda item: item[1].id
            )
            if (
                entry := self.hass.config_entries.async_get_entry(
                    bridge.config_entry_id
                )
            )
            is not None
            and entry.domain == MQTT
        ]

    def _row(self, key: str, bridge: dr.DeviceEntry) -> dict[str, Any]:
        """Return how one network's routes are, the way an answer says it."""
        asking = self._asking.get(key)
        found = self._maps.get(key)
        failure = self._failures.get(key)
        return {
            "bridge": bridge.id,
            "entry_id": bridge.config_entry_id,
            "topic": self._topic(key, bridge),
            # For a page of one device, to find the network it is on: the
            # frontend knows no device's bridge.
            "devices": sorted(self._devices_on(bridge).values()),
            "asking_since": asking.since.isoformat() if asking else None,
            "taken": found.taken.isoformat() if found else None,
            "unanswered": found.unanswered if found else None,
            "failure": (
                {
                    "reason": failure.reason,
                    "at": failure.at.isoformat(),
                    "error": failure.error,
                    "minutes": failure.minutes,
                }
                if failure
                else None
            ),
        }

    def _topic(self, key: str, bridge: dr.DeviceEntry) -> str | None:
        """Return the base topic of a Zigbee2MQTT, by its bridge's entities."""
        entities = er.async_entries_for_device(
            er.async_get(self.hass), bridge.id, include_disabled_entities=True
        )
        for object_id in _TOPIC_FROM:
            prefix = f"bridge_{key}_{object_id}_"
            for entity in entities:
                if (
                    entity.platform == MQTT
                    and entity.unique_id.startswith(prefix)
                    and len(entity.unique_id) > len(prefix)
                ):
                    return entity.unique_id.removeprefix(prefix)
        return None

    def _offline(self, key: str, bridge: dr.DeviceEntry) -> bool:
        """Return whether the bridge says Zigbee2MQTT is offline right now."""
        prefix = f"bridge_{key}_{_CONNECTION_STATE}_"
        for entity in er.async_entries_for_device(er.async_get(self.hass), bridge.id):
            if entity.platform == MQTT and entity.unique_id.startswith(prefix):
                state = self.hass.states.get(entity.entity_id)
                return state is not None and state.state == STATE_OFF
        return False

    async def async_ask(self, bridge_id: str) -> dict[str, Any]:
        """Ask a Zigbee2MQTT for its routes, and return how its routes are now.

        One request per network at a time: asked while one runs, it sends
        nothing, and answers the one that runs. Raises `RefusedError` when
        it cannot ask, before anything is sent.
        """
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components import mqtt  # noqa: PLC0415

        key, bridge = self._bridge(bridge_id)
        if key in self._asking:
            return self._row(key, bridge)

        if not self.hass.config_entries.async_loaded_entries(MQTT) or not (
            mqtt.is_connected(self.hass)
        ):
            raise RefusedError(REFUSED_NOT_CONNECTED)
        if (topic := self._topic(key, bridge)) is None:
            raise RefusedError(REFUSED_NO_TOPIC)
        if self._offline(key, bridge):
            raise RefusedError(REFUSED_OFFLINE)

        transaction = f"spook_xray_{uuid4().hex}"
        devices = self._devices_on(bridge)
        minutes = min(_WAIT_AT_LEAST + _WAIT_PER_DEVICE * len(devices), _WAIT_AT_MOST)
        asking = self._asking[key] = _Asking(
            transaction=transaction, since=dt_util.utcnow(), minutes=minutes, stops=[]
        )

        # Listening first, confirmed by the broker: Home Assistant sends a
        # subscription a moment later, and a small network, or a scan that
        # fails at once, answers faster than that.
        try:
            await self._async_subscribe(
                asking, f"{topic}/bridge/response/networkmap", key, transaction
            )
            if self._asking.get(key) is not asking:
                # Spook went while the broker was asked: send nothing.
                return self._row(key, bridge)
            if self._offline(key, bridge):
                # Gone offline while the broker was asked: nobody to answer.
                self._async_stop_waiting(key)
                self._async_tick()
                raise RefusedError(REFUSED_OFFLINE)

            await mqtt.async_publish(
                self.hass,
                f"{topic}/bridge/request/networkmap",
                json.dumps({"type": "raw", "routes": True, "transaction": transaction}),
                # Now or never: one at QoS 1 the broker client queues while
                # disconnected, and sends after a reconnect, long after the
                # person was told it was not. A lost one, the deadline covers.
                qos=0,
            )
        except HomeAssistantError as err:
            if self._asking.get(key) is asking:
                # Somebody may have seen it run, while it was being sent.
                self._async_stop_waiting(key)
                self._async_tick()
            raise RefusedError(REFUSED_NOT_CONNECTED) from err

        if self._asking.get(key) is not asking:
            # Answered, or Spook went, while it was being sent.
            return self._row(key, bridge)

        asking.stops.append(
            async_call_later(
                self.hass,
                timedelta(minutes=minutes),
                partial(self._async_timed_out, key, transaction),
            )
        )
        self._async_tick()
        return self._row(key, bridge)

    async def _async_subscribe(
        self, asking: _Asking, response: str, key: str, transaction: str
    ) -> None:
        """Listen for the answer, and return once the broker confirmed it.

        Or once it had its seconds to: asking all the same, the deadline
        covers an answer that came too early.
        """
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components import mqtt  # noqa: PLC0415

        confirmed = self.hass.loop.create_future()

        @callback
        def _async_processed(subscriptions: list[tuple[str, int]]) -> None:
            if not confirmed.done() and any(
                subscribed == response for subscribed, _ in subscriptions
            ):
                confirmed.set_result(None)

        stop_waiting = async_dispatcher_connect(
            self.hass, _MQTT_PROCESSED_SUBSCRIPTIONS, _async_processed
        )
        try:
            asking.stops.append(
                await mqtt.async_subscribe(
                    self.hass, response, partial(self._async_heard, key, transaction)
                )
            )
            async with asyncio.timeout(_SUBSCRIBED_WITHIN):
                await confirmed
        except TimeoutError:
            pass
        finally:
            stop_waiting()

    def _bridge(self, bridge_id: str) -> tuple[str, dr.DeviceEntry]:
        """Return a bridge of Zigbee2MQTT by its device ID, and its key."""
        for key, bridge in self._bridge_keys().items():
            if bridge.id == bridge_id:
                return key, bridge
        raise RefusedError(REFUSED_NOT_FOUND)

    def _devices_on(self, bridge: dr.DeviceEntry) -> dict[str, str]:
        """Return the node of each Zigbee2MQTT device on a bridge, and its device."""
        found: dict[str, str] = {}
        registry = dr.async_get(self.hass)
        for device in dr.async_entries_for_config_entry(
            registry, bridge.config_entry_id
        ):
            if device.via_device_id != bridge.id:
                continue
            if (ieee := ieee_of(device)) is not None:
                found[node_of(ieee)] = device.id
        return found

    @callback
    def _async_heard(self, key: str, transaction: str, message: ReceiveMessage) -> None:
        """Keep the answer to a request of X-ray's own, and nothing else.

        An answer to anyone else, like Zigbee2MQTT's own frontend, is not
        what a person asked X-ray for, however good. One of another
        Zigbee2MQTT on the same topic is not of this network.
        """
        asking = self._asking.get(key)
        if asking is None or asking.transaction != transaction:
            return
        try:
            answer = json.loads(message.payload)
        except TypeError, ValueError:
            return
        if not isinstance(answer, dict) or answer.get("transaction") != transaction:
            return

        now = dt_util.utcnow()
        if answer.get("status") != "ok":
            error = answer.get("error")
            self._async_done(
                key,
                failure=_Failure(
                    FAILED_ERROR,
                    now,
                    error=error if isinstance(error, str) else None,
                ),
            )
            return

        data = answer.get("data")
        value = data.get("value") if isinstance(data, dict) else None
        coordinator = _coordinator_of(value)
        if coordinator is not None and coordinator != key:
            return

        bridge = self._bridge_keys().get(key)
        had_device = self._devices_on(bridge) if bridge is not None else {}
        try:
            found = _map(
                _kept(value, key, now, (_ieee_of_node(node) for node in had_device))
            )
        except _UnreadableError:
            self._async_done(key, failure=_Failure(FAILED_UNREADABLE, now))
            return
        self._async_done(key, found=found)

    @callback
    def _async_timed_out(self, key: str, transaction: str, _: datetime) -> None:
        """Give up on an answer that did not come in time."""
        asking = self._asking.get(key)
        if asking is None or asking.transaction != transaction:
            return
        self._async_done(
            key,
            failure=_Failure(FAILED_TIMEOUT, dt_util.utcnow(), minutes=asking.minutes),
        )

    @callback
    def _async_done(
        self, key: str, *, found: _Map | None = None, failure: _Failure | None = None
    ) -> None:
        """End a request: keep what it gave, or why it gave nothing."""
        self._async_stop_waiting(key)
        if found is not None:
            self._maps[key] = found
            self._failures.pop(key, None)
            self._memory.async_schedule_save()
            for changed in list(self._listeners):
                changed()
        elif failure is not None:
            self._failures[key] = failure
        self._async_tick()

    @callback
    def _async_stop_waiting(self, key: str) -> None:
        """Stop listening and waiting for one network's answer."""
        if (asking := self._asking.pop(key, None)) is None:
            return
        for stop in asking.stops:
            stop()

    @callback
    def _async_tick(self) -> None:
        """Say a request started or ended, for a page that shows it."""
        async_dispatcher_send(self.hass, SIGNAL_XRAY_ZIGBEE2MQTT_ROUTES_CHANGED)

    @callback
    def _async_device_removed(
        self, event: Event[dr.EventDeviceRegistryUpdatedData]
    ) -> None:
        """Forget the routes of a bridge that was removed."""
        for domain, identifier in identifiers_of(event.data["device"]["identifiers"]):
            if domain != MQTT or not identifier.startswith(BRIDGE_PREFIX):
                continue
            key = identifier.removeprefix(BRIDGE_PREFIX)
            # A request that ran, or failed, is shown: say it is gone.
            shown = key in self._asking or key in self._failures
            self._async_stop_waiting(key)
            self._failures.pop(key, None)
            if self._maps.pop(key, None) is not None:
                shown = True
                self._memory.async_schedule_save()
                for changed in list(self._listeners):
                    changed()
            if shown:
                self._async_tick()

    @callback
    def async_has_map(self, entry: ConfigEntry) -> bool:
        """Return whether a network map of a broker is kept, links or not."""
        registry = dr.async_get(self.hass)
        bridges = bridges_of(
            dr.async_entries_for_config_entry(registry, entry.entry_id)
        )
        return any(
            key in self._maps
            for key, bridge in self._bridge_keys().items()
            if bridge.id in bridges
        )

    @callback
    def async_links(self, entry: ConfigEntry) -> list[Link]:
        """Return the links of every network map of a broker, as of now.

        A node that left its network since the map, or moved to another
        one, takes every link it had along: a route over it ends there. A
        node that never had a device stays, by its address. A node without a
        device in more than one map is of the newest: a node is in one
        network at a time.
        """
        if not self._maps:
            return []

        registry = dr.async_get(self.hass)
        devices = dr.async_entries_for_config_entry(registry, entry.entry_id)
        bridges = bridges_of(devices)
        keys = {
            key: bridge
            for key, bridge in self._bridge_keys().items()
            if bridge.id in bridges
        }
        now = _devices_now(devices, keys)
        maps = {key: found for key in keys if (found := self._maps.get(key))}
        newest = _newest_map_of(maps)

        links: list[Link] = []
        for key, found in maps.items():
            # The registry knows where a device is: the maps only say it for
            # a node without one.
            elsewhere = {
                node for node in found.nodes if node not in now and newest[node] != key
            }
            links.extend(
                _links_now(
                    entry.entry_id, key, keys[key].id, found, now, elsewhere=elsewhere
                )
            )
        return links


def _devices_now(
    devices: list[dr.DeviceEntry], keys: dict[str, dr.DeviceEntry]
) -> dict[str, tuple[str, str]]:
    """Return every Zigbee2MQTT device on a broker now: its network, its device."""
    # Each coordinator is of its own network, its bridge the device of it.
    now: dict[str, tuple[str, str]] = {
        node_of(key): (key, bridge.id) for key, bridge in keys.items()
    }
    key_of_bridge = {bridge.id: key for key, bridge in keys.items()}
    for device in devices:
        if (bridge_key := key_of_bridge.get(device.via_device_id or "")) is None:
            continue
        if (ieee := ieee_of(device)) is not None:
            now[node_of(ieee)] = (bridge_key, device.id)
    return now


def _newest_map_of(maps: dict[str, _Map]) -> dict[str, str]:
    """Return, for each node, the network whose map has it newest."""
    newest: dict[str, _Map] = {}
    key_of: dict[str, str] = {}
    for key, found in maps.items():
        for node in found.nodes:
            if node not in newest or newest[node].taken < found.taken:
                newest[node] = found
                key_of[node] = key
    return key_of


def _links_now(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    entry_id: str,
    key: str,
    bridge_id: str,
    found: _Map,
    now: dict[str, tuple[str, str]],
    *,
    elsewhere: set[str],
) -> Iterable[Link]:
    """Return the links of one map, without the nodes that left since.

    `elsewhere` are the nodes a newer map of another network has.
    """

    def device_of(node: str) -> str | None:
        if node == found.coordinator:
            return bridge_id
        if (where := now.get(node)) is not None and where[0] == key:
            return where[1]
        return None

    gone = (
        elsewhere
        | {node for node in found.had_device if now.get(node, ("",))[0] != key}
        | {
            node
            for node, (other, _) in now.items()
            if other != key and node in found.nodes
        }
    )
    network = ZigbeeNetwork(source=MQTT, entry_id=entry_id, device_of=device_of)
    return (
        link
        for link in zigbee_links(network, found.tables, found.is_router)
        if link.from_node not in gone and link.to_node not in gone
    )


def _ieee_of_node(node: str) -> str:
    """Return a node the way Zigbee2MQTT writes its IEEE address."""
    return "0x" + node.replace(":", "")


@callback
def _is_bridge_removed(data: dr.EventDeviceRegistryUpdatedData) -> bool:
    """Return whether a registry change is a bridge of Zigbee2MQTT going."""
    return data["action"] == "remove" and any(
        domain == MQTT and identifier.startswith(BRIDGE_PREFIX)
        for domain, identifier in identifiers_of(data["device"]["identifiers"])
    )


@callback
def async_get_zigbee2mqtt_routes(hass: HomeAssistant) -> XrayZigbee2MqttRoutes | None:
    """Return the routes of every Zigbee2MQTT, None while Spook is not loaded."""
    return hass.data.get(DATA_XRAY_ZIGBEE2MQTT_ROUTES)


async def async_setup_zigbee2mqtt_routes(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Load the routes kept, and return how to stop."""
    routes = hass.data[DATA_XRAY_ZIGBEE2MQTT_ROUTES] = XrayZigbee2MqttRoutes(
        hass, await _async_load_memory(hass)
    )
    routes.async_start()

    @callback
    def _async_stop() -> None:
        routes.async_stop()
        if hass.data.get(DATA_XRAY_ZIGBEE2MQTT_ROUTES) is routes:
            del hass.data[DATA_XRAY_ZIGBEE2MQTT_ROUTES]

    return _async_stop


async def async_remove_xray_zigbee2mqtt_routes(hass: HomeAssistant) -> None:
    """Remove the routes kept, for Spook being removed."""
    if (memory := hass.data.pop(DATA_XRAY_ZIGBEE2MQTT_ROUTES_MEMORY, None)) is not None:
        await memory.async_remove()
        return

    # Not loaded in this run, like Spook disabled before the restart.
    await Store(hass, STORAGE_VERSION, STORAGE_KEY).async_remove()
