"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolResult

from ....assist.tools import (
    pipeline_devices,
    pipeline_row,
    pipelines,
    preferred_pipeline_id,
)
from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell how each voice pipeline is set up."""

    domain = "assist_pipeline"
    name = "spook__list_pipelines"
    group = ToolGroup.VOICE_AND_AI
    icon = "spook:voice-pipeline"
    title = "List voice pipelines"
    description = (
        "How each Assist voice pipeline is set up: its language, the "
        "conversation agent, speech-to-text, text-to-speech with its voice, "
        "the wake word, whether local commands are handled first, which one is "
        "preferred, and the voice devices that use it. Use it when someone "
        "asks which voice assistants there are, what language or voice Assist "
        "speaks, which wake word, STT or TTS engine it uses, or which pipeline "
        "a voice satellite uses. An engine with found false is not there "
        "anymore. Use spook__pipeline_runs for what happened when one was "
        "used."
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
            pipeline_row(hass, pipeline, preferred, devices)
            for pipeline in pipelines(hass)
        ]

        return ToolResult(data={"total": len(rows), "pipelines": rows})
