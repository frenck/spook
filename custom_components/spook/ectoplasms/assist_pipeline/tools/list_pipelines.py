"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.core import valid_entity_id
from homeassistant.helpers.llm import ToolResult

from ....llm_tools import READ_ONLY, AbstractSpookTool
from ....voice_tools import pipeline_devices, pipelines, preferred_pipeline_id

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


def _engine(
    hass: HomeAssistant, engine: str | None, **settings: Any
) -> JsonObjectType | None:
    """Return one step of a pipeline: its engine and how it is set, None if off.

    An engine is an entity nowadays, and then its name is known and whether
    it is there. Older pipelines can name a provider, like `cloud`, which is
    given as it is: whether one of those is there cannot be told.
    """
    if not engine:
        return None

    step: JsonObjectType = {"engine": engine, **settings}
    if valid_entity_id(engine):
        state = hass.states.get(engine)
        step["name"] = None if state is None else state.name
        step["found"] = state is not None
    return step


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell how each voice pipeline is set up."""

    domain = "assist_pipeline"
    name = "spook__list_pipelines"
    title = "List voice pipelines"
    description = (
        "How each Assist voice pipeline is set up: its language, the "
        "conversation agent, speech-to-text, text-to-speech with its voice, "
        "the wake word, whether local commands are handled first, which one "
        "is preferred, and the voice devices that use it. An engine with "
        "found false is not there anymore. Use spook__pipeline_runs for what "
        "happened when one was used."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema({})

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Describe every pipeline, with the devices on it."""
        preferred = preferred_pipeline_id(hass)
        devices = pipeline_devices(hass)

        rows: list[JsonObjectType] = [
            {
                "pipeline_id": pipeline.id,
                "name": pipeline.name,
                "preferred": pipeline.id == preferred,
                "language": pipeline.language,
                "conversation": _engine(
                    hass,
                    pipeline.conversation_engine,
                    language=pipeline.conversation_language,
                    prefer_local_intents=pipeline.prefer_local_intents,
                ),
                "speech_to_text": _engine(
                    hass, pipeline.stt_engine, language=pipeline.stt_language
                ),
                "text_to_speech": _engine(
                    hass,
                    pipeline.tts_engine,
                    language=pipeline.tts_language,
                    voice=pipeline.tts_voice,
                ),
                "wake_word": _engine(
                    hass, pipeline.wake_word_entity, wake_word_id=pipeline.wake_word_id
                ),
                "devices": devices.get(pipeline.id, []),
            }
            for pipeline in pipelines(hass)
        ]

        return ToolResult(data={"total": len(rows), "pipelines": rows})
