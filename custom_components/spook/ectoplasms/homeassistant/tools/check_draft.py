"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....writing.draft_checking import (
    DRAFT_KINDS,
    DraftError,
    async_review_draft,
    draft_config,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Check a draft for ghosts, and for how it is written."""

    domain = DOMAIN
    name = "spook__check_draft"
    group = ToolGroup.AUTOMATIONS
    icon = "mdi:file-check-outline"
    title = "Check a draft"
    description = (
        "Check a draft automation, script, scene or dashboard card before "
        "saving it. Use it when someone wants to validate, review or lint "
        "the YAML of one, find its mistakes or deprecated syntax. For what an "
        "automation or script would do when it runs, use spook__dry_run "
        "instead. First the way the editor validates it on save, the very "
        "check spook__save_config refuses by: what Home Assistant does not "
        "take, like a trigger option written the wrong way, is under invalid. "
        "Then the way Spook's repairs would check it after: "
        "entities, actions, devices, areas, floors, labels, triggers, "
        "conditions and integration entries that do not exist, users that "
        "were removed, attributes an entity never has, and states an entity "
        "is never in, under unknown. Missing entities come with what Spook "
        "knows, like a likely rename. A field that takes an entity ID but "
        "holds something that is not one is listed under not_entity_ids. "
        "Then how it is written, under lint: steps that fail every time, "
        "settings that do nothing, and what Home Assistant removed, "
        "deprecated or renamed, each with where it is and the rule it "
        "breaks, explained once under rules, with a link to the docs. "
        "Advice, what works but the docs write another way, is listed too "
        "and never makes a draft unclean. Clean means none of these found "
        "anything else. When a rule was found, next names the topic of "
        "spook__best_practices that says how to write it. Templates not in "
        "house style come under templates_to_format, each with its "
        "formatted text, the way spook__format_template formats them; that "
        "never makes a draft unclean."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required("kind", description="What the draft is."): probatio.In(
                DRAFT_KINDS
            ),
            probatio.Required(
                "config",
                description=(
                    "The draft, as the JSON object it would be saved as. A "
                    "dashboard can be a single card, a view or a whole dashboard."
                ),
            ): dict,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Check the draft for ghosts, then lint it."""
        try:
            review = await async_review_draft(
                hass, args["kind"], draft_config(args["config"])
            )
        except DraftError as err:
            return error(str(err))
        return ToolResult(data=review)
