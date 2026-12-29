"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from homeassistant.components.websocket_api import ERR_NOT_SUPPORTED

from ....base.settings import async_get_settings, check_agent_instructions
from ....base.websocket import AbstractSpookWebSocketCommand
from ....llm_tools.api import TOOLS_SUPPORTED
from ....llm_tools.groups import ToolGroup

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

# The error code of a tool Spook does not have. Its own, so the panel can
# tell it apart from a message that is not well formed.
ERR_UNKNOWN_TOOL: Final = "unknown_tool"


def _instructions(value: Any) -> str:
    """Return the instructions as Spook keeps them, empty or `None` for none.

    The reason a value is refused goes back to the panel, which shows it.
    """
    if value is None:
        return ""

    if not isinstance(value, str):
        msg = "expected text"
        raise vol.Invalid(msg)

    try:
        return check_agent_instructions(value)
    except ValueError as err:
        raise vol.Invalid(str(err)) from err


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Switch what AI agents may do in this house with Spook's tools."""

    command = "spook/agent_tools/update"
    admin_only = True
    # Each optional, and what is left out stays as it is. A group Spook does
    # not have is refused here, a tool below: which tools there are is only
    # known once Spook found them.
    schema = {
        vol.Optional("groups"): {vol.In([group.value for group in ToolGroup]): bool},
        vol.Optional("tools"): {str: bool},
        vol.Optional("look_only"): bool,
        vol.Optional("instructions"): _instructions,
        vol.Optional("ask_credit"): bool,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Switch what was asked, and answer with how it all is now.

        Groups by key and tools by name, each true for on and false for off.
        All or nothing: one tool Spook does not have, and nothing changes.
        The answer is the same as that of `spook/agent_tools/list`.
        """
        if not TOOLS_SUPPORTED:
            connection.send_error(
                msg["id"],
                ERR_NOT_SUPPORTED,
                "This Home Assistant is too old for Spook's tools for AI agents.",
            )
            return

        # Only imports where the tools exist, see `llm_tools/api.py`.
        # pylint: disable-next=import-outside-toplevel
        from ....llm_tools.base import (  # noqa: PLC0415
            DATA_TOOLS,
            async_describe_agent_tools,
        )

        tools: dict[str, bool] = msg.get("tools", {})
        known = {tool.name for tool in hass.data.get(DATA_TOOLS, ())}
        if unknown := sorted(set(tools) - known):
            connection.send_error(
                msg["id"],
                ERR_UNKNOWN_TOOL,
                f"Spook has no tool {', '.join(unknown)}.",
            )
            return

        async_get_settings(hass).async_set_agent_tools(
            groups=msg.get("groups"),
            tools=tools,
            look_only=msg.get("look_only"),
            instructions=msg.get("instructions"),
            ask_credit=msg.get("ask_credit"),
        )
        connection.send_result(msg["id"], async_describe_agent_tools(hass))
