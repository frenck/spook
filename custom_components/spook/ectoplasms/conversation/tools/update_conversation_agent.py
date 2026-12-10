"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.config_entries import ConfigEntryState, UnknownEntry, UnknownSubEntry
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....ai.conversation_agent_changes import ChangeRefused, PlannedChange, plan_change
from ....ai.conversation_agents import find_agent_of_entity
from ....dashboards.tools import fingerprint
from ....llm_tools.api_selection import integration_name
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....llm_tools.config_entries import (
    ENTRY_ID_FIELD,
    find_entry,
    find_subentry,
    unknown_entry,
)

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry, ConfigSubentry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_NOTHING: Final = "Nothing was changed."

_NOT_WHAT_WAS_SHOWN: Final = (
    "The agent is not what the preview with this confirm token showed: it "
    "was changed since, or the token is of another change. Nothing was "
    "changed. Call again without confirm, show the person that preview, and "
    "confirm with its token."
)


def _agent(
    hass: HomeAssistant, entry: ConfigEntry, subentry: ConfigSubentry
) -> JsonObjectType:
    """Return which agent this is, the way the list shows it."""
    entities = er.async_entries_for_config_entry(er.async_get(hass), entry.entry_id)
    return {
        "name": subentry.title,
        "entity_id": next(
            (
                entity.entity_id
                for entity in entities
                if entity.config_subentry_id == subentry.subentry_id
            ),
            None,
        ),
        "integration": integration_name(hass, entry),
        "entry_id": entry.entry_id,
        "subentry_id": subentry.subentry_id,
    }


def _is_asking_agent(
    hass: HomeAssistant,
    llm_context: LLMContext,
    entry: ConfigEntry,
    subentry: ConfigSubentry,
) -> bool:
    """Return whether this is the agent the request came from.

    Home Assistant says which agent handles a request. Changing that one
    reloads its entry halfway through its own answer.
    """
    agent = find_agent_of_entity(hass, getattr(llm_context, "agent_id", None))
    return (
        agent is not None
        and agent.subentry is not None
        and agent.entry.entry_id == entry.entry_id
        and agent.subentry.subentry_id == subentry.subentry_id
    )


def _find(
    hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
) -> tuple[ConfigEntry, ConfigSubentry] | ToolResult:
    """Return the agent to change, or why it is not one to change."""
    if (entry := find_entry(hass, args["entry_id"])) is None:
        return error(unknown_entry(args["entry_id"], _NOTHING))
    if (subentry := find_subentry(entry, args["subentry_id"])) is None:
        return error(
            f"{entry.title} ({entry.domain}) has no subentry "
            f"{args['subentry_id']}, or that short ID fits more than one. "
            "spook__list_conversation_agents lists the agents with their "
            f"subentry_id. {_NOTHING}"
        )

    if _is_asking_agent(hass, llm_context, entry, subentry):
        return error(
            f"{subentry.title} is the agent running this conversation. "
            "Changing it reloads it halfway through this answer. Change it "
            f"from another agent, or in its integration's own form. {_NOTHING}"
        )

    return entry, subentry


def _preview(
    subentry: ConfigSubentry,
    agent: JsonObjectType,
    planned: PlannedChange,
    token: str,
) -> ToolResult:
    """Return what would change, and the token to confirm it with."""
    if not planned.changes:
        return ToolResult(
            data={
                "action": "nothing_to_change",
                "agent": agent,
                "note": f"{subentry.title} is set up like that already.",
            }
        )

    return ToolResult(
        data={
            "action": "nothing_changed",
            "agent": agent,
            "changes": planned.changes,
            "confirm": token,
            "next": (
                "Show the person each setting before and after. Only when "
                "they agree, call again with the same change and confirm "
                "set to this confirm token."
            ),
        }
    )


def _reload(hass: HomeAssistant, entry: ConfigEntry) -> str:
    """Have the agent pick up its new settings, the way its own form does.

    The form only saves. An AI integration reloads itself on that, with an
    update listener; one that has none is reloaded here, as the form would
    have it. An entry that is not loaded picks it up when it does.
    """
    if entry.update_listeners:
        return "by_integration"
    if entry.state is not ConfigEntryState.LOADED:
        return "not_loaded"
    hass.config_entries.async_schedule_reload(entry.entry_id)
    return "reloading"


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Change the prompt, APIs, model or options of a conversation agent."""

    domain = "conversation"
    name = "spook__update_conversation_agent"
    group = ToolGroup.VOICE_AND_AI
    icon = "mdi:creation-outline"
    title = "Change how a conversation agent is set up"
    description = (
        "Change how an LLM conversation agent or AI Task of an AI integration "
        "is set up, like the ones of OpenAI, Anthropic Claude, Google Gemini, "
        "Ollama or OpenRouter: its prompt (the instructions it gets), the LLM "
        "APIs it may use (llm_hass_api, like assist or spook), its model, and "
        "other options like temperature, max tokens, reasoning effort or web "
        "search. Use it when someone wants to tune, tweak or fix another AI "
        "agent: rewrite or extend what it is told, give it more or less "
        "control of the house, switch it to another model, or make it more "
        "or less creative. Read the agent with "
        "spook__list_conversation_agents first: it gives the entry_id, the "
        "subentry_id and the setting names it has. A setting that is left "
        "out stays as it is; an option set to null goes back to the "
        "integration's default. The prompt replaces the whole prompt, so "
        "give all of it. An agent on the recommended settings needs "
        "recommended set to false in options before its model or other "
        "options change, as in its own form. The prompt has to read as a "
        "template, and the APIs have to be there; a model name is not "
        "checked with the AI service, so a typo only shows on its next "
        "request. Two steps: without confirm it changes nothing and returns "
        "each setting before and after, with a confirm token. Show that to "
        "the person: a different prompt or set of APIs changes what that "
        "assistant does and may do. Only after they agree, call again with "
        "the same change and confirm set to that token. The entry then "
        "reloads, like after its own form. It refuses to change the agent "
        "running this conversation, which would reload it halfway through "
        "its answer, and an agent an older integration keeps in its entry's "
        "options."
    )
    prompt_hint = (
        "Before changing another AI agent's prompt, APIs or model, preview "
        "the change with spook__update_conversation_agent without confirm, "
        "and show it to the person."
    )
    # A changed prompt only comes back by writing the old one again.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            **ENTRY_ID_FIELD,
            probatio.Required(
                "subentry_id",
                description=(
                    "The subentry_id of the agent, as "
                    "spook__list_conversation_agents gives it."
                ),
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "prompt",
                description=(
                    "The whole new prompt, the instructions the agent gets. "
                    "A template, like the integration's own form takes."
                ),
            ): str,
            probatio.Optional(
                "llm_hass_api",
                description=(
                    "The IDs of every LLM API the agent may use, like "
                    "assist, spook or homeassistant. Replaces what it has; "
                    "an empty list leaves it without any."
                ),
            ): [str],
            probatio.Optional(
                "model",
                description="The model to use, as the AI service names it.",
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "options",
                description=(
                    "Other settings by the name the agent stores them under, "
                    "like recommended, temperature, max_tokens or "
                    "web_search. Null puts one back to the integration's "
                    "default."
                ),
            ): dict,
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the preview the person saw and "
                    "agreed to, to make the change. Left out, it only previews."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Preview the change, or make it once that is confirmed.

        Nothing is awaited from the look at the agent to the change: what
        is saved is what the preview showed.
        """
        found = _find(hass, args, llm_context)
        if isinstance(found, ToolResult):
            return found
        entry, subentry = found

        try:
            planned = plan_change(hass, entry, subentry, args)
        except ChangeRefused as err:
            return error(str(err))

        agent = _agent(hass, entry, subentry)
        token = fingerprint(
            [entry.entry_id, subentry.subentry_id, dict(subentry.data), planned.data]
        )
        if not planned.changes or (confirm := args.get("confirm")) is None:
            return _preview(subentry, agent, planned, token)
        if confirm != token:
            return error(_NOT_WHAT_WAS_SHOWN)

        try:
            hass.config_entries.async_update_subentry(
                entry, subentry, data=planned.data
            )
        except UnknownEntry, UnknownSubEntry:
            return error(f"{subentry.title} was removed just now. {_NOTHING}")

        return ToolResult(
            data={
                "action": "updated",
                "agent": agent,
                "changes": planned.changes,
                "reload": _reload(hass, entry),
            }
        )
