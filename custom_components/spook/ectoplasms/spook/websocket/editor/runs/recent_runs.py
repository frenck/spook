"""List the newest runs of the home, or of one automation or script."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.components.websocket_api import ERR_NOT_FOUND
from homeassistant.helpers import config_validation as cv

from ......base.websocket import AbstractSpookWebSocketCommand
from ......runs.editor_traces import async_recent_runs
from ......writing.config_writing import entity_id_of, kind_of
from ....editor.capabilities import RECENT_RUNS
from ....editor.session import editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Answer with one bounded list, however many automations there are."""

    command = RECENT_RUNS
    admin_only = True
    schema = {
        vol.Optional("entity_id"): vol.All(
            cv.entity_id, cv.entity_domain(["automation", "script"])
        ),
        # An item that was renamed is still found by the key it is stored under.
        vol.Inclusive("domain", "stored"): vol.In(("automation", "script")),
        vol.Inclusive("item_id", "stored"): vol.All(str, vol.Length(min=1)),
        vol.Optional("only"): vol.In(("errors", "conditions")),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Check the editor session before and after the read."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            entity_id = msg.get("entity_id")
            if domain := msg.get("domain"):
                entity_id = entity_id_of(hass, kind_of(domain), msg["item_id"])
                if entity_id is None:
                    connection.send_error(
                        msg["id"], ERR_NOT_FOUND, "Home Assistant does not have this."
                    )
                    return
            result = await async_recent_runs(
                hass, entity_id=entity_id, only=msg.get("only")
            )
            check()
            connection.send_result(msg["id"], result)
