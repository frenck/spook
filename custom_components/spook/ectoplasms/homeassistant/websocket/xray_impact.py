"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.components.websocket_api import ERR_INVALID_FORMAT, ERR_NOT_FOUND

from ....base.websocket import AbstractSpookWebSocketCommand
from ....xray.model import async_get_xray
from ....xray.usage import async_get_xray_usage, async_impact

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Show what uses one thing in X-ray, and what more goes when it goes.

    For administrators only, like the overview.
    """

    command = "spook/xray/impact"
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
        """Answer with what uses one device or entity.

        Takes a `device_id` or an `entity_id`, one of the two, like
        `spook/xray/focus`. A device is the physical thing: `devices` is it
        and its twins. `uses` holds the places that use it, by kind:
        `automation`, `script`, `scene`, `group`, `helper`, `template` and
        `dashboard`. Each place has its `id`, `name`, `edit_url`, `off`
        (`switched_off`, `failed_to_load`, `disabled` or null), the
        `blueprint` it was made from, whether it names the `device`, which
        of its `entities` it names, `through` which areas, floors and
        labels it reaches it, and why part of it is `unsure`.

        `behind` is what goes too when it goes, never in `uses` itself.
        `devices` connect through it in its own network, or are part of
        it: those go for certain. `another_network` connect through one of
        those as a twin, in the network of another integration, and may
        find another way. `uses` holds the places that name one of either,
        each with the `devices` it names. `reached` holds the places that
        only reach one through an area, floor or label, each with the
        `devices` behind it reached, `behind` how many of the things it
        reaches through all the areas, floors and labels it names are
        behind it, and `of` how many. Every row there has
        `another_network`: true when all it touches behind it is in
        `another_network`.

        `not_read` says what was not read. Its `unsure` lists every place
        that works out part of what it uses only when it runs, with kind,
        `id`, `name` and why: one left out of `uses` may use it all the
        same.

        It has no subscription of its own: ask again on a tick of
        `spook/xray/subscribe` that says `usages`, or a change to devices
        or entities.
        """
        if "device_id" not in msg and "entity_id" not in msg:
            connection.send_error(
                msg["id"], ERR_INVALID_FORMAT, "Ask for a device_id or an entity_id."
            )
            return

        # The usages first: the model read after them is the one of now, and
        # nothing else is awaited before the answer.
        usages = await async_get_xray_usage(hass).async_usages()
        model = await async_get_xray(hass).async_index()
        impact = async_impact(
            hass,
            model,
            usages,
            device_id=msg.get("device_id"),
            entity_id=msg.get("entity_id"),
        )
        if impact is None:
            what = "device" if "device_id" in msg else "entity"
            thing = msg.get("device_id") or msg.get("entity_id")
            connection.send_error(
                msg["id"], ERR_NOT_FOUND, f"There is no {what} {thing!r}."
            )
            return

        connection.send_result(msg["id"], impact)
