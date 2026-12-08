"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ....base.websocket import ERR_NOT_LOADED, AbstractSpookWebSocketCommand
from ....xray.links import async_read_links
from ....xray.links.behind import links_answer
from ....xray.links.link import PROTOCOLS
from ....xray.model import async_get_xray

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Show the real links of the home: who talks to whom, how well, since when.

    For administrators only, like the rest of X-ray.
    """

    command = "spook/xray/links"
    admin_only = True
    schema = {vol.Optional("protocol"): vol.In(PROTOCOLS)}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with the links the networks know of, of one `protocol` or all.

        `links`: each between two nodes, `from` and `to` their devices, null
        for a node Home Assistant has no device for, which `from_node` and
        `to_node` name anyway, in the network of `entry_id`: an address is
        only unique there. `to` is the end nearer Home Assistant. `uses`
        says it is the route `from` takes, and `to_home` that `to` is Home
        Assistant's own radio. Without `uses`, the two only hear each other,
        or a message was tried over it: `known_from` says which.
        `route_for` names the node whose own route, or try, a hop is part
        of, in a network that routes by source, like Z-Wave: there `uses`
        says the hop is on that node's route, not that `from` goes home by
        it itself. Null where each node has one next hop for all.
        `known_from` says how the network knows: `route_table`, `child`,
        `hearing`, worked out from who hears whom: for a route, the likely
        one, `tried`, a link a message was tried over and did not arrive
        by: with strength `none`, it broke there, or `client_table`, an
        access point or switch that says `from` is on it now. Nothing on
        Wi-Fi or a cable is `to_home`: Home Assistant is on that network
        itself. `port`: the port of a switch a cable is in, null otherwise.
        How well in `strength`, a word, and `value` in `unit`. `heard_by`
        says which end measured it. `measured` says when: `at` and whether
        it is `exact`, at least that old when not, `at` null when nobody
        knows. A link that rests on more than one reading is as old as the
        oldest. `sleeps`: `from` sleeps, and what is known of it is old.
        `behind`: the devices whose way home goes over the link, `from`'s
        own first, one per physical thing; empty for a link that carries
        nothing.

        `signals`: per device, how well its last message arrived. Not a
        route: in a mesh, only the last hop.

        `sources`: every network set up, and its `problem` when it could not
        be read, null when it was.

        `unnamed`: per access point or switch, how many clients it has that
        Home Assistant has no device for. Only the count: nothing else of
        them is said.

        Ask again on a tick of `spook/xray/subscribe` that says `links` or
        `devices`: `behind` names devices, twins once, in the order of
        their names.
        """
        if (found := await async_read_links(hass, msg.get("protocol"))) is None:
            connection.send_error(
                msg["id"], ERR_NOT_LOADED, "Spook is not loaded right now."
            )
            return

        # The model after the links: a device that joined while a network
        # was read is on its own link.
        model = await async_get_xray(hass).async_index()
        connection.send_result(msg["id"], links_answer(model, found))
