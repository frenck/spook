"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.components import automation, script
from homeassistant.components.websocket_api import ERR_NOT_FOUND

from ....base.websocket import AbstractSpookWebSocketCommand
from ....xray.model import async_get_xray
from ....xray.usage import async_get_xray_usage, async_not_read, async_reach

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Show everything one automation or script touches in X-ray.

    For administrators only, like the overview.
    """

    command = "spook/xray/reach"
    admin_only = True
    schema = {vol.Required("place"): str}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with what one automation or script touches.

        Takes the entity ID of an automation or a script as `place`. The
        answer is what `spook__automation_reach` answers with, the very same
        reading.

        `place` has its `kind`, `id`, `name`, `edit_url`, `off`
        (`switched_off`, `failed_to_load`, `disabled` or null), the
        `blueprint` it was made from, and why part of it is `unsure`.
        `entities` are the entities it names, each with the `device` it
        belongs to, the `area` it is in, whether it is `known` at all, and
        its `roles`. `devices` are the devices it touches, each with `how`:
        `device`, `entity`, or the area, floor or label it reaches it
        through as `area:<id>`, its `roles`, and the `hubs` it connects
        through on its way home, nearest first: empty when it hangs on
        nothing. `ways` are the areas,
        floors and labels it names, each with its `roles`. A role is
        `starts`, `checks` or `does`; none means none could be told.

        `calls` are the scripts it calls as its configuration names them,
        each with its `id`, `name` and whether it is `known`: a script that
        is gone has no name. What a called script touches is its own reach,
        not in here. A script a template picks is not in `calls`: it is in
        `unsure`. `gone_named` is what it names that is gone, each with its
        `kind`, its `id` as written and its `roles`, see `async_gone_named`;
        a gone entity keeps its row in `entities` too, a gone script in
        `calls`. `hubs` are the devices what it touches connects through,
        with how many lean on each: the devices with that hub in theirs. `not_read` says what was not read.

        It has no subscription of its own: ask again on a tick of
        `spook/xray/subscribe` that says `usages`, or a change to devices
        or entities.
        """
        place_id: str = msg["place"]
        key = (place_id.partition(".")[0], place_id)

        # The usages first: the model read after them is the one of now, and
        # nothing else is awaited before the answer.
        usages = await async_get_xray_usage(hass).async_usages()
        model = await async_get_xray(hass).async_index()
        if key[0] not in (automation.DOMAIN, script.DOMAIN) or (
            key not in usages.places
        ):
            connection.send_error(
                msg["id"],
                ERR_NOT_FOUND,
                f"There is no automation or script {place_id!r}.",
            )
            return

        connection.send_result(
            msg["id"],
            {
                **async_reach(hass, model, usages, key),
                "not_read": async_not_read(hass, usages).as_dict(),
            },
        )
