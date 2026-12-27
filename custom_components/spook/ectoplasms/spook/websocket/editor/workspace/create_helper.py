"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.exceptions import HomeAssistantError, Unauthorized

from ......base.websocket import AbstractSpookWebSocketCommand
from ......ui_helpers.managing import EntityIdTakenError
from ....editor.capabilities import CREATE_HELPER
from ....editor.helpers import async_create_helper, can_be_created
from ....editor.session import editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Create the helper an automation, script or dashboard already names."""

    command = CREATE_HELPER
    admin_only = True
    schema = {
        vol.Required("entity_id"): str,
        # What the dialog of this kind asks. Home Assistant checks it.
        vol.Required("helper"): {str: object},
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Create it under exactly this ID, or answer why that was not done.

        An answer and not an error: nothing went wrong, and the editor has
        something to say about each of these.
        """
        entity_id = msg["entity_id"]
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            answer: dict[str, Any]
            if not can_be_created(entity_id):
                answer = {"why_not": "not_possible"}
            else:
                try:
                    await async_create_helper(hass, entity_id, msg["helper"], check)
                except EntityIdTakenError:
                    answer = {"why_not": "taken"}
                except Unauthorized:
                    raise
                except HomeAssistantError as err:
                    answer = {"why_not": "refused", "message": str(err)}
                else:
                    answer = {"created": entity_id}
            connection.send_result(msg["id"], answer)
