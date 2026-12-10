"""Spook - Your homie. How well the messages of Zigbee2MQTT's devices arrive.

Zigbee2MQTT is no integration of Home Assistant: its devices come in
through MQTT discovery, into the MQTT config entry. So this reads what that
discovery put in the registries, and the states of two entities per device
(`lib/extension/homeassistant.ts` in Zigbee2MQTT):

- A Zigbee2MQTT device has `zigbee2mqtt_<IEEE address>` as identifier, and
  hangs on its bridge by `via_device`. The bridge, one per Zigbee2MQTT,
  has `zigbee2mqtt_bridge_<IEEE address of the coordinator>`. Groups have
  identifiers of their own, and are no device of the network. The bridge
  and `via_device` came together, in Zigbee2MQTT 1.35.0 (January 2024),
  and Zigbee2MQTT sends its discovery again on every start. One older than
  that has no bridge, so it reads as no network at all.
- Each entity's unique ID is `<IEEE address>_<object ID>_<base topic>`.
  Link quality is the `linkquality` one, last seen the `last_seen` one,
  both off in Home Assistant until a person turns them on. Last seen is
  off in Zigbee2MQTT too, until `advanced.last_seen` says otherwise.

What that gives, and what it does not:

- Link quality is of the last message only, as the radio that received it
  heard it: the last hop. Never a route, nor who the message came through.
  So these are signals, and nothing is said about a route.
- When it was measured comes from last seen, which Zigbee2MQTT sends in the
  same message, from the same frame. Without last seen, nobody knows. See
  `_measured` for why the link quality's own state time is no answer.
- Two Zigbee2MQTT on one broker share the one MQTT entry, so their signals
  share its `entry_id`: harmless for a signal, as a device is in one
  network at a time.

Routes come only when a person asks Zigbee2MQTT for its network map, in
X-ray: that makes the whole mesh answer, and takes minutes. The request
and the answer kept are in `zigbee2mqtt_routes.py`, by bridge: the key of
each network. This reads the routes from there, as links of a map with
its age, next to the signals.

Nothing here publishes or subscribes to anything on MQTT.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
import math
import re
from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.const import STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.core import Event, callback
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from .link import (
    PROBLEM_LINK_QUALITY_OFF,
    PROTOCOL_ZIGBEE,
    UNKNOWN,
    CouldNotReadError,
    Found,
    Link,
    LinkReader,
    Measured,
    NothingHereError,
    Signal,
)

# Zigbee2MQTT's link quality is the same 0 to 255 as ZHA's: the radio's LQI
# of the last frame (its `linkquality` expose, `withValueMin(0)` and
# `withValueMax(255)`, unit "lqi", in Zigbee2MQTT's `lib/model/device.ts`).
# So the same words, from the same table.
from .zigbee import ZIGBEE_LQI

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import (
        CALLBACK_TYPE,
        EventStateChangedData,
        HomeAssistant,
        State,
    )

    from .zigbee2mqtt_routes import XrayZigbee2MqttRoutes

MQTT: Final = "mqtt"

# The routes a person asked Zigbee2MQTT for, kept while Spook is loaded.
DATA_XRAY_ZIGBEE2MQTT_ROUTES: HassKey[XrayZigbee2MqttRoutes] = HassKey(
    "spook_xray_zigbee2mqtt_routes"
)

DEVICE_PREFIX: Final = "zigbee2mqtt_"
BRIDGE_PREFIX: Final = "zigbee2mqtt_bridge_"
# The IEEE address the way Zigbee2MQTT writes it.
IEEE: Final = re.compile(r"0x[0-9a-f]{16}")
_LINK_QUALITY: Final = "linkquality"
_LAST_SEEN: Final = "last_seen"
_NO_VALUE: Final = (STATE_UNKNOWN, STATE_UNAVAILABLE)


@dataclass(frozen=True, slots=True)
class _Device:
    """A device of a Zigbee2MQTT network, and its two entities that say how."""

    device_id: str
    #: Its IEEE address, the way ZHA writes it: one network, one notation.
    node: str
    #: The link quality entity, None when it is off or not there.
    link_quality: str | None
    #: The last seen entity, None when it is off or not there.
    last_seen: str | None


def node_of(ieee: str) -> str:
    """Return an IEEE address of Zigbee2MQTT the way ZHA writes it."""
    digits = ieee.removeprefix("0x")
    return ":".join(digits[index : index + 2] for index in range(0, 16, 2))


def bridges_of(devices: Iterable[dr.DeviceEntry]) -> set[str]:
    """Return the IDs of the Zigbee2MQTT bridges among devices."""
    return {
        device.id
        for device in devices
        if any(
            domain == MQTT and identifier.startswith(BRIDGE_PREFIX)
            for domain, identifier in device.identifiers
        )
    }


def ieee_of(device: dr.DeviceEntry) -> str | None:
    """Return the IEEE address of a Zigbee2MQTT device, None for anything else."""
    for domain, identifier in device.identifiers:
        if domain != MQTT or not identifier.startswith(DEVICE_PREFIX):
            continue
        if IEEE.fullmatch(ieee := identifier.removeprefix(DEVICE_PREFIX)):
            return ieee
    return None


def _value(state: State | None) -> float | None:
    """Return the link quality a state says, None when it says none."""
    if state is None or state.state in _NO_VALUE:
        return None
    try:
        value = float(state.state)
    except ValueError:
        return None
    return value if math.isfinite(value) else None


def _measured(state: State | None) -> Measured:
    """Return when the last message arrived, by the last seen entity.

    Exact: Zigbee2MQTT sends last seen with the link quality, both of the
    same frame, and resends the real moment when it sends its cache. As a
    timestamp (`ISO_8601`, `ISO_8601_local`) or as milliseconds (`epoch`).
    Its `relative` way, like "5 minutes ago", says no moment.

    Without last seen, nobody knows. The link quality's own state time
    would lie both ways. Too new: Zigbee2MQTT resends every state it keeps
    when Home Assistant comes online, so after a restart that time is the
    resend, not the message. Too old: MQTT writes a state only when it
    changed, so a newer message with the same link quality leaves no time.
    """
    if state is None or state.state in _NO_VALUE:
        return UNKNOWN

    if (moment := dt_util.parse_datetime(state.state)) is not None:
        if moment.tzinfo is None:
            return UNKNOWN
        return Measured(dt_util.as_utc(moment), exact=True)

    try:
        moment = datetime.fromtimestamp(float(state.state) / 1000, UTC)
    except ValueError, OverflowError, OSError:
        return UNKNOWN
    return Measured(moment, exact=True)


class Zigbee2MqttLinks(LinkReader):
    """How well the messages of every Zigbee2MQTT device on one broker arrive."""

    domain = MQTT
    protocol = PROTOCOL_ZIGBEE
    # A product name, never translated. The entry's title is the broker's.
    title = "Zigbee2MQTT"

    _stop_states: CALLBACK_TYPE | None = None
    _stop_registries: tuple[CALLBACK_TYPE, ...] = ()
    _following: frozenset[str] = frozenset()

    @override
    @classmethod
    def has_network(cls, hass: HomeAssistant, entry: ConfigEntry) -> bool:
        """Return whether a Zigbee2MQTT bridge is on this broker, loaded or not."""
        return bool(
            bridges_of(
                dr.async_entries_for_config_entry(dr.async_get(hass), entry.entry_id)
            )
        )

    @override
    @classmethod
    def has_device(
        cls, hass: HomeAssistant, entry: ConfigEntry, device: dr.DeviceEntry
    ) -> bool:
        """Return whether a device on this broker is a bridge, or hangs on one."""
        bridges = bridges_of(
            dr.async_entries_for_config_entry(dr.async_get(hass), entry.entry_id)
        )
        return device.id in bridges or (
            device.via_device_id in bridges and ieee_of(device) is not None
        )

    def _devices(self) -> list[_Device]:
        """Return the Zigbee2MQTT devices of this entry, by its registries.

        A device of a Zigbee2MQTT network has its IEEE address as identifier,
        and hangs on a bridge of Zigbee2MQTT in this entry. Each entity by
        its unique ID, never by its name or entity ID.
        """
        entity_registry = er.async_get(self.hass)
        devices = dr.async_entries_for_config_entry(
            dr.async_get(self.hass), self.entry.entry_id
        )
        if not (bridges := bridges_of(devices)):
            raise NothingHereError

        found: list[_Device] = []
        for device in devices:
            if device.via_device_id not in bridges:
                continue
            if (ieee := ieee_of(device)) is None:
                continue

            entities = er.async_entries_for_device(
                entity_registry, device.id, include_disabled_entities=True
            )
            found.append(
                _Device(
                    device_id=device.id,
                    node=node_of(ieee),
                    link_quality=_entity(entities, ieee, _LINK_QUALITY),
                    last_seen=_entity(entities, ieee, _LAST_SEEN),
                )
            )

        return found

    @override
    @callback
    def async_start(self) -> None:
        """Follow the link quality entities, their registries, and the routes.

        No MQTT: the states Home Assistant has already say it. The routes
        come when a person asks for them, and are kept elsewhere.
        """
        bus = self.hass.bus
        routes = self.hass.data.get(DATA_XRAY_ZIGBEE2MQTT_ROUTES)
        self._stop_registries = (
            *((routes.async_listen(self.changed),) if routes is not None else ()),
            bus.async_listen(
                er.EVENT_ENTITY_REGISTRY_UPDATED,
                self._async_registry_changed,
                event_filter=self._is_link_quality_change,
            ),
            bus.async_listen(
                dr.EVENT_DEVICE_REGISTRY_UPDATED,
                self._async_registry_changed,
                event_filter=self._is_zigbee2mqtt_device_change,
            ),
        )
        self._async_follow()

    @override
    @callback
    def async_stop(self) -> None:
        """Stop following."""
        for stop in self._stop_registries:
            stop()
        self._stop_registries = ()
        if self._stop_states is not None:
            self._stop_states()
            self._stop_states = None
        self._following = frozenset()

    @callback
    def _async_follow(self) -> None:
        """Follow the states of the link quality entities that are on now."""
        try:
            devices = self._devices()
        except NothingHereError:
            devices = []
        following = frozenset(
            device.link_quality for device in devices if device.link_quality is not None
        )
        if following == self._following and self._stop_states is not None:
            return

        if self._stop_states is not None:
            self._stop_states()
        self._following = following
        self._stop_states = async_track_state_change_event(
            self.hass, following, self._async_state_changed
        )

    @callback
    def _is_link_quality_change(self, data: er.EventEntityRegistryUpdatedData) -> bool:
        """Return whether a registry change may touch a link quality entity here."""
        if data["action"] == "remove":
            return data["entity_id"] in self._following
        entry = er.async_get(self.hass).async_get(data["entity_id"])
        return (
            entry is not None
            and entry.config_entry_id == self.entry.entry_id
            and f"_{_LINK_QUALITY}_" in entry.unique_id
        )

    @callback
    def _async_registry_changed(self, _: Event[Any]) -> None:
        """Follow again, and compare: the network itself may have changed.

        A link quality entity turned on, off, renamed, new or gone. One that
        goes takes its signal along, and its state listener goes before its
        state does: no state change says so. A bridge or device that came or
        went changes whether there is a network, or a problem, without any
        state at all.
        """
        self._async_follow()
        self.changed()

    @callback
    def _is_zigbee2mqtt_device_change(
        self, data: dr.EventDeviceRegistryUpdatedData
    ) -> bool:
        """Return whether a registry change is of a Zigbee2MQTT device here."""
        if data["action"] == "remove":
            identifiers = data["device"]["identifiers"]
            config_entries = data["device"]["config_entries"]
        elif (
            device := dr.async_get(self.hass).async_get(data["device_id"])
        ) is not None:
            identifiers, config_entries = device.identifiers, device.config_entries
        else:
            return False
        return self.entry.entry_id in config_entries and any(
            domain == MQTT and identifier.startswith(DEVICE_PREFIX)
            for domain, identifier in identifiers
        )

    @callback
    def _async_state_changed(self, event: Event[EventStateChangedData]) -> None:
        """Say a change only when the link quality got another word."""
        before = ZIGBEE_LQI.word(_value(event.data["old_state"]))
        now = ZIGBEE_LQI.word(_value(event.data["new_state"]))
        if before != now:
            self.changed()

    @override
    async def async_read(self) -> Found:
        """Return how well each device's last message arrived, as Home Assistant knows.

        From the registries and the states, in one go: nothing here waits.
        With the routes of the last network map a person asked for, when
        there is one. Those say how the devices are heard too, as old as
        the map: without link quality, that is all there is, and no
        problem.
        """
        devices = self._devices()
        links = self._routes()
        if (
            not links
            and devices
            and all(device.link_quality is None for device in devices)
        ):
            raise CouldNotReadError(PROBLEM_LINK_QUALITY_OFF)

        return Found(links=tuple(links), signals=tuple(self._signals(devices)))

    def _routes(self) -> list[Link]:
        """Return the links of the network maps kept for this broker."""
        if (routes := self.hass.data.get(DATA_XRAY_ZIGBEE2MQTT_ROUTES)) is None:
            return []
        return routes.async_links(self.entry)

    def _signals(self, devices: Iterable[_Device]) -> Iterable[Signal]:
        """Return the signal of each device whose link quality says one."""
        states = self.hass.states
        for device in devices:
            if device.link_quality is None:
                continue
            if (lqi := _value(states.get(device.link_quality))) is None:
                continue

            last_seen = states.get(device.last_seen) if device.last_seen else None
            yield Signal(
                protocol=PROTOCOL_ZIGBEE,
                source=MQTT,
                entry_id=self.entry.entry_id,
                node=device.node,
                device=device.device_id,
                strength=ZIGBEE_LQI.word(lqi),
                value=lqi,
                unit=ZIGBEE_LQI.unit,
                rssi=None,
                measured=_measured(last_seen),
            )


def _entity(
    entities: Iterable[er.RegistryEntry], ieee: str, object_id: str
) -> str | None:
    """Return the entity ID of one of a device's sensors, None when it is off.

    By its unique ID, `<IEEE address>_<object ID>_<base topic>`. The base
    topic is Zigbee2MQTT's own, so any will do: the device is already one
    of this network. Should two match, the shortest is the sensor itself,
    the other an expose whose name only starts the same.
    """
    prefix = f"{ieee}_{object_id}_"
    matches = sorted(
        (
            entity
            for entity in entities
            if entity.platform == MQTT
            and entity.domain == "sensor"
            and entity.unique_id.startswith(prefix)
            and len(entity.unique_id) > len(prefix)
        ),
        key=lambda entity: len(entity.unique_id),
    )
    if not matches or matches[0].disabled:
        return None
    return matches[0].entity_id
