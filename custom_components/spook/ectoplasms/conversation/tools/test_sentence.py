"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.core import Context
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolResult
from homeassistant.util import language as language_util

from ....assist.pipeline_writing import HOME_ASSISTANT_AGENT
from ....assist.tools import find_pipeline, preferred_pipeline_id
from ....llm_tools.base import (
    DEFAULT_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    error,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


MAX_TARGETS: Final = DEFAULT_LIMIT


async def _async_recognize(
    hass: HomeAssistant, sentence: str, language: str, context: Context
) -> dict[str, Any] | str | None:
    """Return how the built-in agent reads a sentence, without acting on it.

    What the sentence debug tool of Home Assistant's voice settings does.
    Returns why not, as text, when the built-in agent is not there.
    Imported here: the conversation integration needs libraries that are
    only there once it is.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.conversation.agent_manager import (  # noqa: PLC0415
        get_agent_manager,
    )

    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.conversation.models import (  # noqa: PLC0415
        ConversationInput,
    )

    agent = get_agent_manager(hass).default_agent
    if agent is None:
        return "Home Assistant's built-in conversation agent is not set up yet."

    # Without this, a language the agent has no sentences for reads as a
    # sentence it does not understand, which sends a model looking for
    # other words instead of another language.
    if not language_util.matches(language, agent.supported_languages):
        return (
            f"Home Assistant's built-in conversation agent does not speak "
            f"'{language}'. Give the language of the sentence."
        )

    return await agent.async_debug_recognize(
        ConversationInput(
            text=sentence,
            context=context,
            conversation_id=None,
            device_id=None,
            satellite_id=None,
            language=language,
            agent_id=agent.entity_id,
        )
    )


def _other_preferred_agent(hass: HomeAssistant) -> JsonObjectType | None:
    """Return the agent the preferred pipeline hands sentences to, if not the built-in one.

    What is tested here is the built-in agent. When people talk to another
    one, an answer about the built-in agent is not what they get.
    """
    # Conversation runs without pipelines too: then nothing else is asked.
    if "assist_pipeline" not in hass.config.components:
        return None

    pipeline = find_pipeline(hass, preferred_pipeline_id(hass))
    if pipeline is None or pipeline.conversation_engine == HOME_ASSISTANT_AGENT:
        return None

    state = hass.states.get(pipeline.conversation_engine)
    return {
        "pipeline": pipeline.name,
        "agent": pipeline.conversation_engine,
        "name": None if state is None else state.name,
        "prefer_local_intents": pipeline.prefer_local_intents,
    }


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell how Assist understands a sentence, without doing it."""

    domain = "conversation"
    name = "spook__test_sentence"
    group = ToolGroup.VOICE_AND_AI
    icon = "mdi:chat-processing-outline"
    title = "Test a sentence"
    description = (
        "How Home Assistant's built-in conversation agent understands a "
        "sentence, without doing anything: nothing is switched and no "
        "automation runs. Use it when someone asks why Assist does not "
        "understand a voice command, what a sentence would do, or wants to "
        "test a custom sentence or a sentence trigger. For what a real voice "
        "command did, use spook__pipeline_runs instead. Says whether it "
        "matched, the intent, the slots it filled (like name, area, domain), "
        "the entities it would target, and whether a built-in sentence, a "
        "custom sentence (with its file) or a sentence trigger of an "
        "automation matched. A sentence that did not match has no intent; the "
        "closest one comes apart, with the slots it could not fill. Only the "
        "built-in agent: an AI agent decides for itself and cannot be tested "
        "this way. When the preferred pipeline talks to another agent, "
        "`preferred_agent` names it: with `prefer_local_intents` the built-in "
        "agent still gets a sentence first, without it the answer here is not "
        "what people get."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "sentence", description="The sentence, as somebody would say it."
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "language",
                description=(
                    "The language of the sentence, like 'nl' or 'en'. Leave "
                    "it out for the language of the house."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Have the built-in agent read the sentence, and say what it got."""
        sentence: str = args["sentence"]
        language: str = args.get("language") or hass.config.language

        try:
            result = await _async_recognize(
                hass, sentence, language, llm_context.context or Context()
            )
        except HomeAssistantError as err:
            return error(f"The sentence could not be tested: {err}")

        if isinstance(result, str):
            return error(result)

        data: JsonObjectType = {
            "sentence": sentence,
            "language": language,
            "nothing_was_run": True,
        }
        if (other := _other_preferred_agent(hass)) is not None:
            data["preferred_agent"] = other
        if result is None:
            data["match"] = False
            data["hint"] = (
                "The built-in agent does not understand this sentence at "
                "all, not even partly. Try other words, or add a custom "
                "sentence or a sentence trigger."
            )
            return ToolResult(data=data)

        data.update(result)

        # Home Assistant names the closest intent when the sentence did not
        # match, like HassVacuumStart for a vacuum by a name it does not
        # know. Under "intent" that reads as what saying it would do, which
        # is nothing at all. So no intent, and the guess under its own name.
        if result.get("match") is False and "intent" in result:
            data["intent"] = None
            data["closest_intent"] = result["intent"]
            data["hint"] = (
                "Not understood: no intent would run. The closest intent is "
                "only what the built-in agent got nearest to, with the slots "
                "it could not fill under unmatched_slots."
            )

        # "Turn off the lights" can target every light in the house.
        if len(targets := result.get("targets") or {}) > MAX_TARGETS:
            data["targets"] = dict(list(targets.items())[:MAX_TARGETS])
            data["targets_left_out"] = len(targets) - MAX_TARGETS
        if result.get("source") == "trigger":
            data["hint"] = (
                "A sentence trigger of an automation matched. Saying it "
                "runs that automation, which was not run now."
            )
        return ToolResult(data=data)
