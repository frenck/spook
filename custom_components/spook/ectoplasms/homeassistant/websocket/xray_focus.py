"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.components.websocket_api import ERR_INVALID_FORMAT, ERR_NOT_FOUND
from homeassistant.helpers import device_registry as dr

from ....base.websocket import AbstractSpookWebSocketCommand
from ....xray.links import READERS, async_get_links
from ....xray.links.link import links_of, route_known, route_of, tried_route_of
from ....xray.model import async_focus, async_focus_rows, async_get_xray, one_thing

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

    from ....xray.links.link import Link, Signal, Source
    from ....xray.model import Model


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Show one thing in X-ray, and everything it hangs together with.

    For administrators only, like the overview.
    """

    command = "spook/xray/focus"
    admin_only = True
    schema = {
        vol.Exclusive("device_id", "thing"): str,
        vol.Exclusive("entity_id", "thing"): str,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with one device or entity, and what it hangs together with.

        Takes a `device_id` or an `entity_id`, one of the two. Answers with
        the entity, if asked for one, and its device. Where it is: `area`
        and `floor`. Its `way_home`: the links up to the hub it all ends
        at, through a twin when the device itself hangs on nothing. What
        connects through it in `behind`, by room, its child devices in
        `parts`. Those, and its own twins, come once each in `others`.
        The device and each of those say since when they are not
        reachable in `unavailable_since`: `at` and whether it is `exact`,
        `at` null when nobody knows yet, null itself while reachable. And
        `pages`: where its device and its entities are in Home Assistant.

        Next to `way_home`, which is how Home Assistant's registry hangs it
        together, the real one: `route`, the hops its network says it
        takes, each a link the way `spook/xray/links` gives one, and
        `route_known`, whether that route reaches Home Assistant. And
        `links`: every real link of the device, the route and what it only
        hears. Of the device, a twin, or the device it is part of, whose
        radio it shares. Empty, and `route_known` false,
        when no network X-ray reads knows of it. `route_tried`: when its
        last message did not arrive and there is no route, the way it was
        tried, hop by hop, never the way in use. `route_sources`: the
        networks read for it, the device's own and those it is heard
        through, each with its problem or none. `signals`: how well its
        last messages arrived, each a signal the way `spook/xray/links`
        gives one, for a network that says no route, like a Hue Bridge
        that says whether it reaches the device. `listen_only`: whether
        the device, or its one thing, only listens, like an RTS blind: its
        network sends to it and hears nothing back. No signal is then how
        it works, never a problem.

        It has no subscription of its own: ask again on a tick of
        `spook/xray/subscribe`.
        """
        if "device_id" not in msg and "entity_id" not in msg:
            connection.send_error(
                msg["id"], ERR_INVALID_FORMAT, "Ask for a device_id or an entity_id."
            )
            return

        model = await async_get_xray(hass).async_index()
        focus = async_focus(
            hass, model, device_id=msg.get("device_id"), entity_id=msg.get("entity_id")
        )
        if focus is None:
            what = "device" if "device_id" in msg else "entity"
            thing = msg.get("device_id") or msg.get("entity_id")
            connection.send_error(
                msg["id"], ERR_NOT_FOUND, f"There is no {what} {thing!r}."
            )
            return

        connection.send_result(msg["id"], await _async_with_links(hass, model, focus))


async def _async_with_links(
    hass: HomeAssistant, model: Model, focus: dict[str, Any]
) -> dict[str, Any]:
    """Add the real links of the device in focus, next to its way home.

    Its own, a twin's, or those of the device it is part of: one radio. Every device at the
    other end of one is named in `others` too.
    """
    route: list[Link] = []
    tried: list[Link] = []
    links: list[Link] = []
    signals: list[Signal] = []
    sources: list[Source] = []
    listen_only = False
    device = model.devices.get(focus["device"]["id"]) if focus["device"] else None
    if device is not None and (readers := async_get_links(hass)) is not None:
        found = await readers.async_read()
        thing = one_thing(model, device.id)
        route = route_of(found.links, thing)
        # The way the last message was tried, only when nothing arrived.
        tried = [] if route else tried_route_of(found.links, thing)
        links = links_of(found.links, thing)
        signals = [signal for signal in found.signals if signal.device in thing]
        sources = _sources_of(hass, found.sources, thing, (*route, *tried, *links))
        listen_only = any(
            device_id in source.listen_only
            for source in found.sources
            for device_id in thing
        )

    ends = {
        end
        for link in (*route, *tried, *links)
        for end in (link.from_device, link.to_device)
        if end is not None and end not in focus["others"]
    }
    ends.discard(device.id if device is not None else None)
    return {
        **focus,
        "route": [link.as_dict() for link in route],
        "route_known": route_known(route),
        "route_tried": [link.as_dict() for link in tried],
        "links": [link.as_dict() for link in links],
        "signals": [signal.as_dict() for signal in signals],
        "route_sources": [source.as_dict() for source in sources],
        "listen_only": listen_only,
        "others": {**focus["others"], **async_focus_rows(hass, model, ends)},
    }


def _sources_of(
    hass: HomeAssistant,
    read: Iterable[Source],
    thing: list[str],
    links: Iterable[Link],
) -> list[Source]:
    """Return the networks read for a thing, from the same read as its links.

    The route and its sources never disagree. The thing's own networks
    first: in its order, each device's entries sorted. An entry can hold
    more than its network, like a broker: only a network the device is in
    counts. Then the networks it is heard through, like a Bluetooth sensor
    of its own integration through a scanner's entry, in the order of its
    links. Each once.
    """
    registry = dr.async_get(hass)
    by_entry = {source.entry_id: source for source in read}
    own = (
        source
        for device_id in thing
        # A part, like one socket of a power strip, is in the network of the
        # device it is part of. That device follows it in the thing.
        if (registered := registry.async_get(device_id, include_child_devices=False))
        is not None
        for entry_id in sorted(
            # A composite device from before the split of Core 2026.8 still
            # spans entries; any other device belongs to one.
            registered.config_entries
            if registered.is_composite_device
            else {registered.config_entry_id}
        )
        if (source := by_entry.get(entry_id)) is not None
        and _in_network(hass, source, registered)
    )
    heard = (
        source for link in links if (source := by_entry.get(link.entry_id)) is not None
    )
    return list(dict.fromkeys((*own, *heard)))


def _in_network(hass: HomeAssistant, source: Source, device: dr.DeviceEntry) -> bool:
    """Return whether a device is in the network a source reads."""
    reader = READERS.get(source.integration)
    entry = hass.config_entries.async_get_entry(source.entry_id)
    if reader is None or entry is None:
        return True
    return reader.has_device(hass, entry, device)
