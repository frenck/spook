"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....house.things import THING_KINDS, ThingNotFoundError, async_find_thing
from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    error,
)
from ....usage.rename_tools import async_rename_impact, impact_data

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell what follows a rename and what breaks, before it happens."""

    domain = DOMAIN
    name = "spook__rename_impact"
    group = ToolGroup.HOME_AT_A_GLANCE
    icon = "mdi:rename-outline"
    title = "What a rename breaks"
    description = (
        "Before renaming an entity ID, a device, an area, a floor or a label: "
        "every place that uses it, sorted into what follows the rename, what "
        "breaks, and what Spook is not sure of. Use it when someone asks what "
        "breaks, or what they must update, if they rename something, or "
        "whether a rename is safe. For where an entity, area, floor or label "
        "is used now, use spook__find_usages; for a device, spook__describe. "
        "Only says something follows where Home "
        "Assistant's own code shows it does. Says what Spook itself picks up "
        "after the rename, and what it did not look at. Renames nothing."
    )
    prompt_hint = (
        "Use spook__rename_impact before renaming anything, and pass on what breaks."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "reference",
                description=(
                    "What is renamed, as it is called now: an entity ID like "
                    "'light.kitchen', a device ID, or the ID or name of an "
                    "area, floor or label."
                ),
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "kind",
                description=(
                    "What it is, if known. Needed when an area and a label share an ID."
                ),
            ): probatio.In(THING_KINDS),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of places in each list "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find what is renamed, and sort every place that uses it."""
        reference = args["reference"].strip()
        if not reference:
            return error("Say what is renamed.")

        try:
            thing = async_find_thing(hass, reference, args.get("kind"))
        except ThingNotFoundError as err:
            return error(str(err))

        if (impact := await async_rename_impact(hass, thing)) is None:
            return error(
                f"{thing.id} has no unique ID, so Home Assistant cannot rename "
                "it: its entity ID comes from where it is set up, like YAML."
            )

        return ToolResult(
            data={
                "renaming": {"kind": thing.kind, "id": thing.id},
                **impact_data(impact, args["limit"]),
            }
        )
