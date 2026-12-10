"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....assist.pipeline_writing import (
    SETTINGS,
    SETTINGS_FIELDS,
    PipelineRefusedError,
    name_refusal,
    new_settings,
)
from ....assist.tools import (
    pipeline_data,
    pipeline_devices,
    pipeline_row,
    preferred_pipeline_id,
)
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Create an Assist voice pipeline."""

    domain = "assist_pipeline"
    name = "spook__create_pipeline"
    group = ToolGroup.VOICE_AND_AI
    icon = "spook:voice-pipeline"
    title = "Create a voice pipeline"
    description = (
        "Create an Assist voice pipeline, like the voice assistants page does. "
        "Use it when someone wants a new voice assistant, one in another "
        "language, or to try another speech-to-text, text-to-speech or AI "
        "conversation agent. To change one that exists, use "
        "spook__update_pipeline instead. Only the name is needed: it then "
        "talks to Home Assistant's own agent in the house's language, without "
        "speech. Each engine has to be there and speak the language, and a "
        "refusal lists the ones there are. A language left out is picked to "
        "match. It does not become the preferred pipeline: "
        "spook__set_preferred_pipeline does that."
    )
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "name", description="The name of the new pipeline."
            ): probatio.All(str, probatio.Length(min=1)),
            **SETTINGS_FIELDS,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Check the new pipeline, and add it to the store Assist keeps them in.

        Nothing is awaited between the checks and the create, so the name is
        still free when the pipeline takes it.
        """
        if (refusal := name_refusal(hass, args["name"])) is not None:
            return error(refusal)

        given = {key: args[key] for key in SETTINGS if key in args}
        try:
            settings = new_settings(hass, args["name"], given)
        except PipelineRefusedError as err:
            return error(f"Nothing was created. {err}")

        pipeline = await pipeline_data(hass).pipeline_store.async_create_item(settings)

        return ToolResult(
            data={
                "action": "created",
                "pipeline": pipeline_row(
                    hass, pipeline, preferred_pipeline_id(hass), pipeline_devices(hass)
                ),
            }
        )
