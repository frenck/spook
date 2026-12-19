"""Walk a draft with the editor's inputs, without running any actions."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv

from ....base.websocket import AbstractSpookWebSocketCommand
from ....dry_run import DryRunError, async_dry_run, kind_of
from ....dry_run.expectation import check_expectation
from ....runs.trace_errors import safe_error_message
from ..editor import DRY_RUN, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


async def _walk(hass: HomeAssistant, msg: dict[str, Any]) -> dict[str, Any]:
    """Use only the supplied draft, even when it fails validation."""
    entity_id = msg["entity_id"]
    kind = kind_of(entity_id)
    if kind is None:
        message = "Choose an automation or script."
        raise DryRunError(message)
    if "id" in msg["config"]:
        message = "Remove the top-level id from the draft."
        raise DryRunError(message)
    if "trigger" in msg and kind != "automation":
        message = "Only automations have triggers."
        raise DryRunError(message)
    if isinstance(msg.get("trigger", {}).get("index"), bool):
        message = "Use an integer for the trigger index."
        raise DryRunError(message)
    return await async_dry_run(
        hass,
        kind,
        msg["config"],
        entity_id=entity_id,
        trigger=msg.get("trigger"),
        variables=msg.get("variables"),
        assume=msg.get("assume"),
    )


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Simulate an automation or script in the connected home."""

    command = DRY_RUN
    admin_only = True
    schema = {
        vol.Required("entity_id"): cv.entity_id,
        vol.Required("config"): dict,
        vol.Optional("trigger"): vol.Any(
            {
                vol.Required("index"): vol.All(int, vol.Range(min=0)),
                vol.Optional("data"): dict,
            },
            {vol.Required("id"): str, vol.Optional("data"): dict},
        ),
        vol.Optional("variables"): dict,
        vol.Optional("assume"): dict,
        vol.Optional("expect"): vol.Any(
            {vol.Required("no_actions"): vol.All(bool, vol.In((True,)))},
            {
                vol.Required("action"): cv.entity_id,
                vol.Optional("target"): {vol.Required("entity_id"): cv.entity_id},
                vol.Optional("data"): {cv.slug: vol.Any(int, float, bool)},
            },
        ),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Check the editor session again before disclosing the result."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            try:
                result = await _walk(hass, msg)
            except DryRunError as err:
                check()
                connection.send_error(
                    msg["id"], "invalid_draft", safe_error_message(str(err))
                )
                return
            except HomeAssistantError, ValueError, TypeError:
                check()
                connection.send_error(
                    msg["id"], "invalid_draft", "Check the draft and dry run inputs."
                )
                return
            check()
            if "expect" in msg:
                result["expectation"] = check_expectation(result, msg["expect"])
            connection.send_result(msg["id"], result)
