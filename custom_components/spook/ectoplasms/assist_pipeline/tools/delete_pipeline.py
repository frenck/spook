"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....assist.pipeline_writing import namesake
from ....assist.tools import (
    find_pipeline,
    pipeline_data,
    pipeline_devices,
    pipeline_row,
    preferred_pipeline_id,
)
from ....dashboards.tools import fingerprint
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# Where a pipeline can be picked that Spook does not read.
_NOT_LOOKED_AT = (
    "A dashboard button with the assist action can name a pipeline, and the "
    "Home Assistant apps can remember one. Spook did not look at those, "
    "nor at voice devices whose integration is not loaded right now: one "
    "that picked this pipeline uses the preferred one once it loads."
)


def _deletable(hass: HomeAssistant, wanted: str) -> Any | str:
    """Return the pipeline to delete, or why it cannot be deleted."""
    if (pipeline := find_pipeline(hass, wanted.strip())) is None:
        return (
            f"There is no pipeline with the ID or name {wanted!r}. "
            "spook__list_pipelines lists the pipelines there are."
        )

    # Home Assistant refuses this too: something always has to be preferred.
    if pipeline.id == preferred_pipeline_id(hass):
        return (
            f"{pipeline.name} is the preferred pipeline, and Home Assistant "
            "does not delete that one. Nothing was deleted. Make another "
            "pipeline preferred first, with spook__set_preferred_pipeline."
        )

    return pipeline


def _what_goes(hass: HomeAssistant, pipeline: Any) -> tuple[JsonObjectType, str]:
    """Return the pipeline as the list shows it, and the token of that list.

    Not the preferred one, so every device listed picked it by name. Those
    go to a pipeline with the same name once it is gone, or else to the
    preferred one.
    """
    row = pipeline_row(
        hass, pipeline, preferred_pipeline_id(hass), pipeline_devices(hass)
    )
    # Where the devices go is part of what was shown, so part of the token.
    other = namesake(hass, pipeline)
    return row, fingerprint(
        [pipeline.to_json(), row["devices"], None if other is None else other.id]
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Delete an Assist voice pipeline, after showing what uses it."""

    domain = "assist_pipeline"
    name = "spook__delete_pipeline"
    group = ToolGroup.VOICE_AND_AI
    icon = "spook:voice-pipeline"
    title = "Delete a voice pipeline"
    description = (
        "Delete an Assist voice pipeline. Use it when someone wants to remove "
        "or get rid of a voice assistant they no longer use. Not the preferred "
        "one, which Home Assistant does not delete either. Two steps: without "
        "confirm it deletes nothing, and returns the pipeline and the voice "
        "devices that picked it, which go back to the preferred pipeline, with "
        "a confirm token. Show that to the person. Only after they agree, call "
        "again with confirm set to that token. It refuses when anything in the "
        "list changed since."
    )
    # A deleted pipeline only comes back when somebody makes it again.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "pipeline",
                description="The pipeline: its pipeline ID, or its name.",
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the list the person saw and agreed "
                    "to, to delete it. Left out, it only lists."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List what goes, or delete the pipeline once that is confirmed.

        From the first check to the delete nothing is awaited, so the
        confirm deletes what the list showed, and Home Assistant's own
        check for the preferred pipeline sees the same house.
        """
        if isinstance(pipeline := _deletable(hass, args["pipeline"]), str):
            return error(pipeline)

        row, token = _what_goes(hass, pipeline)
        described = {"pipeline": row, "not_looked_at": _NOT_LOOKED_AT}

        # A device that picked it by name goes to a pipeline with the same
        # name if there is one, else to the preferred pipeline.
        other = namesake(hass, pipeline)
        goes_to = (
            "the preferred pipeline"
            if other is None
            else f"{other.name} ({other.id}), which has the same name"
        )

        if (confirm := args.get("confirm")) is None:
            return ToolResult(
                data={
                    "action": "nothing_deleted",
                    **described,
                    "confirm": token,
                    "next": (
                        "Show the person the pipeline and the voice devices "
                        f"that go to {goes_to}. Only when they agree, call "
                        "again with confirm set to this confirm token."
                    ),
                }
            )

        if confirm != token:
            return error(
                "The pipeline, or the voice devices that picked it, are not "
                "what the list with this confirm token showed, or the token is "
                "of another list. Nothing was deleted. List again without "
                "confirm, show the person that list, and confirm with its token."
            )

        await pipeline_data(hass).pipeline_store.async_delete_item(pipeline.id)

        return ToolResult(
            data={
                "action": "deleted",
                **described,
                "next": (
                    f"The voice devices listed use {goes_to} now."
                    if row["devices"]
                    else "No voice device had picked it."
                ),
            }
        )
