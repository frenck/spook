"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....base.settings import async_get_settings
from ....ideas.finding import async_catalogue
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Take back that the person does not want an idea, so it is suggested again."""

    domain = DOMAIN
    name = "spook__unignore_idea"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "mdi:lightbulb-outline"
    title = "Stop ignoring an idea"
    description = (
        "Take back that the person does not want an idea, so Spook suggests "
        "it again. Use it when someone wants a hidden or ignored idea back, "
        "changed their mind about one, or wants to undo spook__ignore_idea. "
        "spook__list_ideas with not_wanted true and fit any shows the ones they said no "
        "to, marked not_wanted."
    )
    # Undone with spook__ignore_idea, and an idea wanted is wanted.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "idea", description="The ID of the idea, from spook__list_ideas."
            ): probatio.All(str, probatio.Length(min=1)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Take the idea off the list of the ones the person does not want.

        By every ID it is on the list by: one it had before it was merged
        into another counts for it too.
        """
        catalogue = await async_catalogue(hass)
        if (idea := catalogue.find(args["idea"])) is None:
            return error(
                f"There is no idea {args['idea']!r}. Find one with "
                "spook__list_ideas. Nothing was changed."
            )

        settings = async_get_settings(hass)
        said = {
            idea_id
            for idea_id in settings.ideas_not_wanted
            if catalogue.current_id(idea_id) == idea.id
        }
        changed = settings.async_set_ideas_wanted(said, wanted=True)
        return ToolResult(
            data={
                "action": "unignored" if changed else "not_ignored",
                "idea": idea.id,
                "title": idea.title,
                "next": (
                    "Spook suggests it again where it fits."
                    if changed
                    else "It was not ignored, so nothing changed."
                ),
            }
        )
