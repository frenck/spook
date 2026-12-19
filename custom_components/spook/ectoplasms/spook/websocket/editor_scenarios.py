"""Manage named dry runs for one automation or script."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from homeassistant.helpers import config_validation as cv

from ....base.websocket import AbstractSpookWebSocketCommand
from ....writing.scenarios import async_scenarios
from ..editor import EXPECTATION_SCHEMA, SCENARIOS, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

_FIELDS: Final = {
    "list": set(),
    "create": {"scenario"},
    "update": {"scenario", "scenario_id", "revision"},
    "delete": {"scenario_id", "revision"},
}
_TOKEN: Final = vol.All(str, vol.Match(r"^[0-9a-f]{32}\Z"))


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Keep dry runs separate from the configuration they check."""

    command = SCENARIOS
    admin_only = True
    schema = {
        vol.Required("domain"): vol.In(("automation", "script")),
        vol.Required("item_id"): vol.All(str, vol.Length(min=1)),
        vol.Required("operation"): vol.In(tuple(_FIELDS)),
        vol.Optional("scenario_id"): _TOKEN,
        vol.Optional("revision"): _TOKEN,
        vol.Optional("scenario"): {
            vol.Required("name"): vol.All(str, str.strip, vol.Length(min=1, max=100)),
            vol.Required("assume"): {cv.entity_id: str},
            vol.Required("expect"): EXPECTATION_SCHEMA,
            vol.Optional("trigger"): vol.All(str, vol.Match(r"^[0-9a-f]{64}\Z")),
        },
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Only create and update accept inputs. Only automations need triggers."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            fields = msg.keys() - {"type", "id", "domain", "item_id", "operation"}
            if fields != _FIELDS[msg["operation"]] or (
                "scenario" in msg
                and ("trigger" in msg["scenario"]) != (msg["domain"] == "automation")
            ):
                connection.send_error(
                    msg["id"], "invalid_format", "Check scenario fields."
                )
                return
            items = await async_scenarios(hass, msg, check)
            check()
            connection.send_result(msg["id"], {"scenarios": items})
