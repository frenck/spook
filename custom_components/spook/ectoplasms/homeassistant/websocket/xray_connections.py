"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.components.websocket_api import ERR_NOT_FOUND

from ....base.websocket import ERR_NOT_LOADED, AbstractSpookWebSocketCommand
from ....xray.connections import GoneError, answer, async_read_connections

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Show how each device reaches Home Assistant: the home, a floor or a room.

    For administrators only, like the rest of X-ray.
    """

    command = "spook/xray/connections"
    admin_only = True
    schema = {
        vol.Exclusive("floor", "scope"): str,
        vol.Exclusive("area", "scope"): str,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with the Connections of the whole home, one `floor` or one `area`.

        `devices`: every connected device the picture draws, with its `way`
        home (a protocol, `wired` for a cable, `hub` for one behind a hub, or
        `unread`), its `radio` and `hub`, whether it `passes_on` others and
        over which networks (`passes_on_over`: always a list, empty when
        none, in X-ray's order; `passes_on` is whether it has any, also for
        an access point whose only clients have no device), its
        `strength`, who said it (`strength_source`) and when that was
        `measured`. `reached_over`: `local` or `cloud`, how Home Assistant
        reaches it by its integration's word, null when that says neither.
        `on_network`: true when something says it has an address on this
        network, null otherwise. `clients_without_device`: how
        many on an access point or switch Home Assistant has no device for.
        In a room, the devices at the far end of a line come along with
        `here` false, in the order of the home.

        `networks`: per protocol, how many `devices`, how many `weak`, how
        many `rated`, the oldest `measured`, whether it `routes`, whether it
        was `heard`, and the `problems` of the networks that could not be
        read.

        `lines`: every hop a device takes in, and for a device no network
        names a hop of, one to the hub Home Assistant registers it behind
        (`known_from` `through_hub`: the hops in between are not known, and
        `status` says whether the hub reaches it, `unreachable` also for a
        message that was tried and did not arrive). Such a line is weak when
        the device's own last hop reads weak; the hops between it and the
        hub are not known, so it never says the link to the hub itself is
        weak. `backbone` says the
        device a line starts at passes others on. The whole home has them
        all; a floor or a room the ones that touch it, their far end
        `above`, `below`, `loose` or `away` when not drawn there, except a
        Bluetooth proxy elsewhere: it hears, it is no way out. Each with
        what leans on it, `behind`. `nodes`: what a line ends at
        that is no device, named once. `home_ends`: the devices where a
        network reaches Home Assistant. `busiest`: the key of the hop the
        most lean on, never a line to a hub.

        `weak`: the weak ways in, weakest first. `reach_only`,
        `listen_only` and `hidden`: devices a network only reaches, only
        listens to, or keeps behind a hub. `oldest` and `nothing` are of
        the whole home, wherever asked.

        `above`, `below`, `loose`: on a floor, the hops that leave it, by
        where to. A line to a hub elsewhere says where it goes, and is no
        hop: it does not count here. Null elsewhere. In a room, a hub
        elsewhere a device here is behind comes along like a far end.

        The home is read anew at every ask, from memory: no network is
        asked anything. Ask again on a tick of `spook/xray/subscribe` that
        says `links`, `devices`, `floors` or `areas`. A hop measured again at
        the same strength ticks nothing: its `measured` moves on at the next
        ask.
        """
        if (connections := await async_read_connections(hass)) is None:
            connection.send_error(
                msg["id"], ERR_NOT_LOADED, "Spook is not loaded right now."
            )
            return

        _, reading = connections
        try:
            found = answer(reading, floor=msg.get("floor"), area=msg.get("area"))
        except GoneError:
            what = "floor" if "floor" in msg else "area"
            connection.send_error(
                msg["id"], ERR_NOT_FOUND, f"There is no {what} {msg[what]!r}."
            )
            return

        connection.send_result(msg["id"], found)
