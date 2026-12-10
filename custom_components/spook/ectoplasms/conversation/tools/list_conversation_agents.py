"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolResult

from ....ai.conversation_agents import agent_row, find_agents, pipeline_use
from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


def _other_agents(hass: HomeAssistant, listed: set[str]) -> list[JsonObjectType]:
    """Return the conversation agents that are not kept in a config entry.

    Home Assistant's own agent, and any set up in YAML: they are there to
    talk to, but have no settings a tool can read or change.
    """
    return [
        {"entity_id": state.entity_id, "name": state.name}
        for state in hass.states.async_all("conversation")
        if state.entity_id not in listed
    ]


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List the LLM conversation agents and AI Tasks, and how each is set."""

    domain = "conversation"
    name = "spook__list_conversation_agents"
    group = ToolGroup.VOICE_AND_AI
    icon = "mdi:creation-outline"
    title = "List the conversation agents and how they are set up"
    description = (
        "Lists every LLM conversation agent and AI Task of the house, like "
        "the ones of OpenAI, Anthropic Claude, Google Gemini, Ollama, "
        "OpenRouter and other AI integrations, and how each is set up: its "
        "integration, config entry and subentry, model, its prompt (the "
        "instructions it gets, in full), the LLM APIs it may use (Assist, "
        "Spook's own API, an MCP server) by name, its other options like "
        "temperature, max tokens, reasoning and web search, the Assist "
        "pipelines that use it, and whether it is the agent of the preferred "
        "pipeline. Use it when someone asks how an AI agent, chatbot, LLM or "
        "voice assistant is set up, what it was told, which model it runs, "
        "what it can control, or before changing one of them with "
        "spook__update_conversation_agent. API keys and other secrets are "
        "never shown, and a secret inside a prompt is redacted. prompt null: "
        "no prompt of its own is stored, so the integration's default "
        "applies. pipelines null: Assist is not loaded, so pipelines were "
        "not read. settings_in entry_options: an older or custom integration "
        "that keeps one agent in its entry's options, which this cannot "
        "change. other_agents: agents without settings to read, like Home "
        "Assistant's own."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema({})

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List the agents, with the pipelines that use each."""
        use = pipeline_use(hass)
        agents = find_agents(hass)

        data: JsonObjectType = {
            "agents": [agent_row(hass, agent, use) for agent in agents],
            "other_agents": _other_agents(
                hass,
                {entity_id for agent in agents for entity_id in agent.entity_ids},
            ),
        }
        if use is None:
            data["pipelines_note"] = (
                "Assist pipelines are not loaded, or could not be read, so "
                "which pipeline uses which agent is not known."
            )
        if not agents:
            data["hint"] = (
                "No AI integration with a conversation agent or AI Task is "
                "set up. Add one, like OpenAI, Anthropic, Google Generative "
                "AI or Ollama, under Settings, Devices & services."
            )
        return ToolResult(data=data)
