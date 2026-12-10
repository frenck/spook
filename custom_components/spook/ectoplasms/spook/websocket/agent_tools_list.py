"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ....llm_tools.base import async_describe_agent_tools

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """List what AI agents may do in this house with Spook's tools.

    For administrators only: the instructions can say anything about the
    house, and what an agent may change is theirs to decide.
    """

    command = "spook/agent_tools/list"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with every tool this house has what for, and the switches.

        `tools` holds each tool by `name`, with its `group`, its `kind`
        (`looks`, `changes` or `removes`), `on` for its own switch, and
        `handed_out` for whether an agent gets it right now. Next to them
        `groups_off`, `look_only` and `instructions`.
        """
        connection.send_result(msg["id"], async_describe_agent_tools(hass))
