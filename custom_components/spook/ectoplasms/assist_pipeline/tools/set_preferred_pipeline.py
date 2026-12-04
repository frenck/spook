"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools import AbstractSpookTool, error
from ....voice_tools import (
    find_pipeline,
    pipeline_data,
    pipeline_devices,
    preferred_pipeline_id,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Make an Assist voice pipeline the preferred one."""

    domain = "assist_pipeline"
    name = "spook__set_preferred_pipeline"
    title = "Set the preferred voice pipeline"
    description = (
        "Make an Assist voice pipeline the preferred one: the one used "
        "wherever no other is picked, like on voice devices left on "
        "preferred. Answers with the pipeline that was "
        "preferred before, and the voice devices that move along."
    )
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "pipeline",
                description="The pipeline: its pipeline ID, or its name.",
            ): probatio.All(str, probatio.Length(min=1)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Set the preferred pipeline in the store, like the voice assistants page."""
        if (pipeline := find_pipeline(hass, args["pipeline"].strip())) is None:
            return error(
                f"There is no pipeline with the ID or name {args['pipeline']!r}. "
                "spook__list_pipelines lists the pipelines there are."
            )

        store = pipeline_data(hass).pipeline_store
        previous_id = preferred_pipeline_id(hass)
        previous = store.data.get(previous_id)
        described = {
            "pipeline": {"pipeline_id": pipeline.id, "name": pipeline.name},
            "previous": {
                "pipeline_id": previous_id,
                "name": None if previous is None else previous.name,
            },
        }

        if previous_id == pipeline.id:
            return ToolResult(
                data={
                    "action": "nothing_changed",
                    **described,
                    "next": f"{pipeline.name} is the preferred pipeline already.",
                }
            )

        # The devices on "preferred" follow along to the new one.
        following = [
            device
            for device in pipeline_devices(hass).get(previous_id, [])
            if device["follows_preferred"]
        ]
        store.async_set_preferred_item(pipeline.id)

        return ToolResult(
            data={"action": "set_preferred", **described, "devices_moved": following}
        )
