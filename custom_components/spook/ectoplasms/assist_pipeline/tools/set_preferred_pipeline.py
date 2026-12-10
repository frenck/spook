"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....assist.tools import (
    find_pipeline,
    pipeline_devices,
    preferred_pipeline_id,
    set_preferred_pipeline,
)
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Make an Assist voice pipeline the preferred one."""

    domain = "assist_pipeline"
    name = "spook__set_preferred_pipeline"
    group = ToolGroup.VOICE_AND_AI
    icon = "mdi:star-outline"
    title = "Set the preferred voice pipeline"
    description = (
        "Make an Assist voice pipeline the preferred one: the one used "
        "wherever no other is picked, like on voice devices left on preferred. "
        "Use it when someone wants another default voice assistant, or to "
        "change which pipeline Assist and the voice devices use. Answers with "
        "the pipeline that was preferred before, and the voice devices that "
        "move along."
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
        """Set the preferred pipeline, with the same code as the action."""
        try:
            pipeline = find_pipeline(hass, args["pipeline"].strip())
        except ServiceValidationError as err:
            return error(f"{err} spook__list_pipelines lists them with their IDs.")
        if pipeline is None:
            return error(
                f"There is no pipeline with the ID or name {args['pipeline']!r}. "
                "spook__list_pipelines lists the pipelines there are."
            )

        # The devices on "preferred" follow along to the new one: who they
        # are is asked before the switch, while they are still on the old one.
        previous_id = preferred_pipeline_id(hass)
        following = [
            device
            for device in pipeline_devices(hass).get(previous_id, [])
            if device["follows_preferred"]
        ]

        described = set_preferred_pipeline(hass, pipeline)
        if not described.pop("changed"):
            return ToolResult(
                data={
                    "action": "nothing_changed",
                    **described,
                    "next": f"{pipeline.name} is the preferred pipeline already.",
                }
            )

        return ToolResult(
            data={"action": "set_preferred", **described, "devices_moved": following}
        )
