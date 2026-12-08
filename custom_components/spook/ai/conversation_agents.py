"""Spook - Your homie. The LLM conversation agents of this house, and how they are set.

An AI integration, like OpenAI, Anthropic, Google Generative AI or Ollama,
keeps each conversation agent as a subentry of its entry, and each AI Task
too: the prompt, the APIs it may use, the model and the rest in the data of
that subentry. Older integrations, and some custom ones, keep one agent in
the options of the entry instead.

Read by the tool that lists the agents and by the one that changes them,
kept here so neither imports the other. The entry's own data is never read:
that is where the API key lives.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import sys
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.diagnostics import REDACTED
from homeassistant.const import CONF_LLM_HASS_API, CONF_PROMPT
from homeassistant.helpers import entity_registry as er, llm
from homeassistant.loader import IntegrationNotLoaded, async_get_loaded_integration

from ..assist.tools import pipelines, preferred_pipeline_id
from ..house.integration_diagnostics import (
    is_secret_key,
    text_without_secrets,
    without_secrets,
)
from ..llm_tools.api_selection import integration_name, selected_api_ids

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.config_entries import ConfigEntry, ConfigSubentry
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

#: The subentry types that are an agent, and what kind of agent each is.
SUBENTRY_KINDS: Final = {"conversation": "conversation", "ai_task_data": "ai_task"}

#: The entity domains of those agents.
_AGENT_DOMAINS: Final = frozenset(SUBENTRY_KINDS.values())

#: Where the model is kept: most integrations say `chat_model`, Ollama and
#: OpenRouter say `model`.
MODEL_KEYS: Final = ("chat_model", "model")

#: Whether the integration's own form shows the advanced settings.
RECOMMENDED: Final = "recommended"

# Settings named like a secret that are not one: a count of tokens, and the
# words speech to text listens for.
_NOT_A_SECRET: Final = frozenset({"keywords", "custom_prompt_keywords"})


def is_credential(key: str) -> bool:
    """Return whether a setting looks like it holds a secret.

    `max_tokens` has `token` in it, but is a number of them, not one.
    """
    if key in _NOT_A_SECRET or key.endswith("_tokens"):
        return False
    return is_secret_key(key)


def shown_value(key: str, value: Any) -> Any:
    """Return a setting the way a model may see it: no secret in it."""
    if is_credential(key):
        return REDACTED
    if isinstance(value, str):
        return text_without_secrets(value)
    return without_secrets(value)


def model_key(settings: Mapping[str, Any]) -> str | None:
    """Return under which key an agent keeps its model, None if under none."""
    return next((key for key in MODEL_KEYS if key in settings), None)


@dataclass(slots=True)
class Agent:
    """One agent: where its settings are kept, and its entities."""

    entry: ConfigEntry
    subentry: ConfigSubentry | None
    kind: str
    entity_ids: list[str] = field(default_factory=list)

    @property
    def name(self) -> str:
        """Return the name the agent was given, or else its entry's."""
        return self.entry.title if self.subentry is None else self.subentry.title

    @property
    def settings(self) -> Mapping[str, Any]:
        """Return the settings of the agent: its subentry's, or the entry's options."""
        return self.entry.options if self.subentry is None else self.subentry.data


def find_agents(hass: HomeAssistant) -> list[Agent]:
    """Return every agent kept in a config entry, by entry and in entry order.

    A subentry of an agent type is an agent, also when it has no entity
    right now, like when its entry did not load. An entry without such
    subentries is one when it has a conversation or AI Task entity itself.
    """
    registry = er.async_get(hass)
    found: list[Agent] = []

    for entry in hass.config_entries.async_entries():
        entities = [
            entity
            for entity in er.async_entries_for_config_entry(registry, entry.entry_id)
            if entity.domain in _AGENT_DOMAINS
        ]

        in_subentries = [
            Agent(
                entry=entry,
                subentry=subentry,
                kind=SUBENTRY_KINDS[subentry.subentry_type],
                entity_ids=[
                    entity.entity_id
                    for entity in entities
                    if entity.config_subentry_id == subentry.subentry_id
                ],
            )
            for subentry in entry.subentries.values()
            if subentry.subentry_type in SUBENTRY_KINDS
        ]
        found.extend(in_subentries)
        if in_subentries:
            continue

        # One agent per entity kind, in the options of the entry.
        found.extend(
            Agent(
                entry=entry,
                subentry=None,
                kind=kind,
                entity_ids=[
                    entity.entity_id for entity in entities if entity.domain == kind
                ],
            )
            for kind in sorted({entity.domain for entity in entities})
        )

    return found


def find_agent_of_entity(hass: HomeAssistant, entity_id: str | None) -> Agent | None:
    """Return the agent an entity belongs to, None if it is not one of those."""
    if entity_id is None:
        return None
    return next(
        (agent for agent in find_agents(hass) if entity_id in agent.entity_ids), None
    )


@dataclass(slots=True)
class PipelineUse:
    """Which Assist pipelines use which agent, and which one is preferred."""

    #: The pipelines per conversation engine, as the pipeline names it.
    by_engine: dict[str, list[JsonObjectType]]

    #: The preferred pipeline's conversation engine.
    preferred_engine: str | None


def pipeline_use(hass: HomeAssistant) -> PipelineUse | None:
    """Return which pipelines use which agent, None when that cannot be read.

    Assist keeps its pipelines in hass.data, a place of its own that can
    move between versions of Home Assistant: one that is not as expected
    is not read, rather than taking the whole list down with it.
    """
    if "assist_pipeline" not in hass.config.components:
        return None

    try:
        preferred = preferred_pipeline_id(hass)
        found = pipelines(hass)
        by_engine: dict[str, list[JsonObjectType]] = {}
        preferred_engine: str | None = None
        for pipeline in found:
            engine = pipeline.conversation_engine
            if pipeline.id == preferred:
                preferred_engine = engine
            if not engine:
                continue
            by_engine.setdefault(engine, []).append(
                {
                    "pipeline_id": pipeline.id,
                    "name": pipeline.name,
                    "preferred": pipeline.id == preferred,
                }
            )
    except ImportError, AttributeError, KeyError, TypeError:
        return None

    return PipelineUse(by_engine=by_engine, preferred_engine=preferred_engine)


def _engines(agent: Agent) -> list[str]:
    """Return the names a pipeline can give this agent by.

    Its entities. Older pipelines name an agent kept in an entry's options
    by the ID of that entry.
    """
    if agent.subentry is None:
        return [*agent.entity_ids, agent.entry.entry_id]
    return agent.entity_ids


def _apis(hass: HomeAssistant, settings: Mapping[str, Any]) -> list[JsonObjectType]:
    """Return the APIs an agent may use, by name, and whether each is there."""
    registered = {api.id: api for api in llm.async_get_apis(hass)}
    rows: list[JsonObjectType] = []
    for api_id in selected_api_ids(settings):
        api = registered.get(api_id)
        rows.append(
            {
                "id": api_id,
                "name": None if api is None else api.name,
                "registered": api is not None,
                "admin_only": None if api is None else api.requires_admin,
            }
        )
    return rows


def _other_settings(settings: Mapping[str, Any]) -> JsonObjectType:
    """Return the settings the row does not show on their own, without secrets."""
    shown = {CONF_PROMPT, CONF_LLM_HASS_API, RECOMMENDED, *MODEL_KEYS}
    return {
        str(key): shown_value(str(key), value)
        for key, value in settings.items()
        if key not in shown
    }


def agent_row(
    hass: HomeAssistant, agent: Agent, use: PipelineUse | None
) -> JsonObjectType:
    """Return how one agent is set up, and which pipelines use it."""
    settings = agent.settings
    key = model_key(settings)
    row: JsonObjectType = {
        "name": agent.name,
        "kind": agent.kind,
        "entity_id": agent.entity_ids[0] if agent.entity_ids else None,
        "integration": integration_name(hass, agent.entry),
        "domain": agent.entry.domain,
        "entry_id": agent.entry.entry_id,
        "entry_title": agent.entry.title,
        "entry_state": agent.entry.state.value,
        "subentry_id": None if agent.subentry is None else agent.subentry.subentry_id,
        "settings_in": "entry_options" if agent.subentry is None else "subentry",
        "model": None if key is None else shown_value(key, settings[key]),
        "recommended": settings.get(RECOMMENDED),
    }
    if len(agent.entity_ids) > 1:
        row["entity_ids"] = agent.entity_ids

    # An AI Task has no prompt and no APIs: it is told what to do per task.
    if agent.kind == "conversation":
        prompt = settings.get(CONF_PROMPT)
        row["prompt"] = (
            text_without_secrets(prompt) if isinstance(prompt, str) else None
        )
        row["apis"] = _apis(hass, settings)

    row["options"] = _other_settings(settings)

    if use is None:
        row["pipelines"] = None
        row["preferred_pipeline_agent"] = None
    else:
        engines = _engines(agent)
        row["pipelines"] = [
            pipeline for engine in engines for pipeline in use.by_engine.get(engine, [])
        ]
        row["preferred_pipeline_agent"] = use.preferred_engine in engines

    row["edit"] = f"/config/integrations/integration/{agent.entry.domain}"
    return row


def _integration_setting_keys(hass: HomeAssistant, domain: str) -> set[str]:
    """Return the setting names an integration's constants know.

    Read from its `const` module, which a loaded AI integration has
    imported already: the `CONF_` names in it. Not every integration keeps
    them there, and a custom one need not have the module at all, so this
    only adds to what the agents themselves have stored.
    """
    try:
        package = async_get_loaded_integration(hass, domain).pkg_path
        module = sys.modules.get(f"{package}.const")
    except IntegrationNotLoaded, AttributeError:
        return set()
    if module is None:
        return set()

    return {
        value
        for name, value in vars(module).items()
        if name.startswith("CONF_") and isinstance(value, str)
    }


def known_settings(
    hass: HomeAssistant, entry: ConfigEntry, subentry_type: str
) -> dict[str, list[Any]]:
    """Return the settings an agent of this type can have, with values seen.

    What the agents of the same type, of every entry of the integration,
    have stored, and the setting names of the integration's constants. Not
    what the entry keeps for itself, like its API key or server URL, and
    nothing named like a secret.
    """
    seen: dict[str, list[Any]] = {}
    for sibling_entry in hass.config_entries.async_entries(entry.domain):
        for subentry in sibling_entry.subentries.values():
            if subentry.subentry_type != subentry_type:
                continue
            for key, value in subentry.data.items():
                seen.setdefault(key, []).append(value)

    for key in _integration_setting_keys(hass, entry.domain):
        seen.setdefault(key, [])

    return {
        key: values
        for key, values in seen.items()
        if key not in entry.data and not is_credential(key)
    }
