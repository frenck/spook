"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....base.settings import async_get_settings
from ....ideas.finding import async_catalogue
from ....ideas.tools import not_wanted_ids
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Remember that the person does not want an idea, so it is not suggested again."""

    domain = DOMAIN
    name = "spook__ignore_idea"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "mdi:lightbulb-off-outline"
    title = "Ignore an idea"
    description = (
        "Remember that the person does not want one idea of spook__list_ideas, "
        "so Spook stops suggesting it. Use it when someone says an idea is "
        "not for them, not interested, stop suggesting this, hide this idea, "
        "do not show it again, or they already have it. Spook remembers it "
        "for this house, also after a restart, and it is in Home Assistant's "
        "backups. spook__list_ideas and spook__next_steps leave it out from "
        "then on, and say how many they left out. spook__unignore_idea "
        "brings it back."
    )
    # Undone with spook__unignore_idea, and ignoring it twice is ignoring it.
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
        """Put the idea on the list of the ones the person does not want."""
        catalogue = await async_catalogue(hass)
        if (idea := catalogue.find(args["idea"])) is None:
            return error(
                f"There is no idea {args['idea']!r}. Find one with "
                "spook__list_ideas. Nothing was changed."
            )

        # An idea stored by an ID it had before a merge is ignored already:
        # adding its ID of now would only store it twice.
        changed = idea.id not in not_wanted_ids(hass, catalogue)
        if changed:
            async_get_settings(hass).async_set_ideas_wanted([idea.id], wanted=False)

        return ToolResult(
            data={
                "action": "ignored" if changed else "already_ignored",
                "idea": idea.id,
                "title": idea.title,
                "next": (
                    "Spook no longer suggests it. Tell the person, and that "
                    "spook__unignore_idea brings it back whenever they like."
                ),
            }
        )
