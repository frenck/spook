"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolResult

from ....assist.assistant_setup import async_check_assistant_setup
from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# The fix of each finding, with the IDs its row carries. The pipeline is only
# checked while the Assist pipelines are loaded, so its tool is there then.
# An agent without a subentry_id keeps its settings in the integration's own
# options, which the tool cannot write: its row says where a person can.
_NO_SUBENTRY = (
    "One whose subentry_id is null is changed by the person, on its edit page."
)
_FIX_MISSING_APIS = (
    "For an agent under missing_apis: spook__update_conversation_agent with "
    f"its entry_id and subentry_id selects APIs that are there. {_NO_SUBENTRY}"
)
_FIX_ADMIN_API_ON_VOICE = (
    "For a pipeline under admin_api_on_voice: spook__update_pipeline with its "
    "pipeline_id as pipeline gives it another agent, or "
    "spook__update_conversation_agent with its entry_id and subentry_id takes "
    f"the administrator API away from this one. {_NO_SUBENTRY}"
)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Find assistants that are set up in a way that cannot work."""

    domain = "conversation"
    name = "spook__assistant_setup_check"
    group = ToolGroup.VOICE_AND_AI
    icon = "mdi:message-alert-outline"
    title = "Check how assistants are set up"
    description = (
        "Finds conversation agents and MCP servers set up in a way that cannot "
        "work. Use it when an AI agent, LLM, chatbot, MCP server or voice "
        "assistant does not work, fails every request, or works in the app but "
        "not on a voice device. 'missing_apis': a selected LLM API that is not "
        "there, so the agent fails every request; 'waiting': one whose "
        "integration entry did not load yet, so it may come back, given with "
        "the entry that registers it. 'admin_api_on_voice': a voice pipeline "
        "whose agent has an API for administrators only selected, like Home "
        "Assistant's administrator API or Spook's. Home Assistant refuses that "
        "agent all of its APIs for any request without a signed-in "
        "administrator, so it fails on the voice devices listed under "
        "fails_on_devices, which talk without a user; in the app it works for "
        "an administrator. Only judges once Home Assistant has fully started."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema({})

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Check the selected APIs, and the agents of the voice pipelines."""
        if (setup := async_check_assistant_setup(hass)) is None:
            return ToolResult(
                data={
                    "checked": False,
                    "reason": (
                        "Home Assistant has not fully started, so APIs can "
                        "still be on their way. Ask again once it has."
                    ),
                }
            )

        data: JsonObjectType = {
            "checked": True,
            "missing_apis": setup.missing_apis,
            "waiting": setup.waiting,
            "admin_api_on_voice": setup.admin_api_on_voice or [],
        }
        if setup.admin_api_on_voice is None:
            data["pipelines_note"] = (
                "Assist pipelines are not loaded, so no voice pipeline was checked."
            )

        if (
            not setup.missing_apis
            and not setup.waiting
            and not data["admin_api_on_voice"]
        ):
            data["hint"] = "Every assistant is set up in a way that can work."

        fixes = []
        if setup.missing_apis:
            fixes.append(_FIX_MISSING_APIS)
        if data["admin_api_on_voice"]:
            fixes.append(_FIX_ADMIN_API_ON_VOICE)
        if fixes:
            data["next"] = " ".join(fixes)
        return ToolResult(data=data)
