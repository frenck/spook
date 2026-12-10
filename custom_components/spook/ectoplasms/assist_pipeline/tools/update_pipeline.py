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
    namesake,
    updated_settings,
)
from ....assist.tools import (
    find_pipeline,
    pipeline_data,
    pipeline_devices,
    pipeline_row,
    preferred_pipeline_id,
)
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


def _picked_by_name(
    devices: dict[str, list[JsonObjectType]], pipeline_id: str
) -> list[JsonObjectType]:
    """Return the voice devices that picked this pipeline by its name.

    A voice device keeps the name of the pipeline it picked. Once that name
    is gone, Assist puts the device back on the preferred pipeline.
    """
    return [
        device
        for device in devices.get(pipeline_id, [])
        if not device["follows_preferred"]
    ]


def _checked(
    hass: HomeAssistant, pipeline: Any, args: dict[str, Any]
) -> dict[str, Any] | str:
    """Return the pipeline's settings after the change, or why not as a string."""
    given = {key: args[key] for key in (*SETTINGS, "name") if key in args}
    if not given:
        return (
            f"Nothing to change: give at least one of {', '.join(('name', *SETTINGS))}."
        )

    if (
        "name" in given
        and (refusal := name_refusal(hass, given["name"], pipeline.id)) is not None
    ):
        return refusal

    try:
        return updated_settings(hass, pipeline, given)
    except PipelineRefusedError as err:
        return f"Nothing was changed. {err}"


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Change an Assist voice pipeline."""

    domain = "assist_pipeline"
    name = "spook__update_pipeline"
    group = ToolGroup.VOICE_AND_AI
    icon = "spook:voice-pipeline"
    title = "Update a voice pipeline"
    description = (
        "Change an Assist voice pipeline: its name, language, conversation "
        "agent, speech-to-text or text-to-speech. Use it when someone wants "
        "another voice, language, STT or TTS engine, or AI conversation agent "
        "for a voice assistant, or to rename it. Only what is given changes. A "
        "language left out is picked again to match when its engine or the "
        "pipeline's language changes. Each engine has to be there and speak "
        "the language, and a refusal lists the ones there are. Answers with "
        "the pipeline before and after. A voice device picks its pipeline by "
        "name, so a renamed pipeline loses those devices to the preferred one, "
        "and the answer names them."
    )
    # Only what is given changes, and the same change twice is the same pipeline.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "pipeline",
                description="The pipeline: its pipeline ID, or its name.",
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional("name", description="The new name."): probatio.All(
                str, probatio.Length(min=1)
            ),
            **SETTINGS_FIELDS,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Check the change, and write it to the store Assist keeps them in.

        Nothing is awaited between the checks and the update, so what was
        checked is what is changed.
        """
        if (pipeline := find_pipeline(hass, args["pipeline"].strip())) is None:
            return error(
                f"There is no pipeline with the ID or name {args['pipeline']!r}. "
                "spook__list_pipelines lists the pipelines there are."
            )

        if isinstance(settings := _checked(hass, pipeline, args), str):
            return error(settings)

        preferred = preferred_pipeline_id(hass)
        devices = pipeline_devices(hass)
        before = pipeline_row(hass, pipeline, preferred, devices)
        moved = (
            _picked_by_name(devices, pipeline.id)
            if settings["name"] != pipeline.name
            else []
        )

        updated = await pipeline_data(hass).pipeline_store.async_update_item(
            pipeline.id, settings
        )

        after = pipeline_row(hass, updated, preferred, pipeline_devices(hass))
        data: JsonObjectType = {
            "action": "updated",
            "changed": updated.to_json() != pipeline.to_json(),
            "before": before,
            "after": after,
        }
        if moved and (other := namesake(hass, pipeline)) is not None:
            data["moved_to"] = {"pipeline_id": other.id, "devices": moved}
            data["next"] = (
                "These voice devices picked the pipeline by its old name, "
                f"which another pipeline has too ({other.id}): they use that "
                "one now. Pick this one again in their pipeline select if "
                "they should keep using it."
            )
        elif moved:
            data["moved_to_preferred"] = moved
            data["next"] = (
                "These voice devices picked the pipeline by its old name, "
                "and use the preferred pipeline now. Pick it again in their "
                "pipeline select if they should keep using it."
            )
        return ToolResult(data=data)
