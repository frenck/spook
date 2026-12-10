"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....writing.guide import BEST_PRACTICES, CARDS, TOPICS, async_guide

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Say how to write something well, for the Home Assistant of today."""

    domain = DOMAIN
    name = BEST_PRACTICES
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "mdi:school-outline"
    title = "Best practices for Home Assistant"
    description = (
        "Best practices for Home Assistant: how to write automations, "
        "scripts, scenes, templates and dashboards well for the Home "
        "Assistant of today. Use it when someone asks how to write an "
        "automation, script, template or dashboard well, for tips, "
        "conventions or the recommended way, or before writing or reviewing "
        "one. By topic: what to write, what not to, why, and "
        "the page of the documentation that says so. Without a topic: where "
        "to start, and what each topic covers. Read that first, it is short. "
        "It opens with the first decision for any automation: idempotent, or "
        "an event. Where a line can be checked, it is a rule "
        "spook__check_draft holds a draft to, named under rule, so the two "
        f"never disagree. Topics: {', '.join(TOPICS)}. "
        "For a custom dashboard card, like Mushroom, Bubble Card, button-card, "
        "card-mod or apexcharts-card, ask by card instead: what it is for, "
        "what Home Assistant does without it, its card types, the options "
        "that matter, examples and what goes wrong, checked against the "
        f"card's current version. Cards: {', '.join(CARDS)}."
    )
    annotations = READ_ONLY
    prompt_hint = (
        "Before writing or changing an automation, script, scene, template or "
        f"dashboard, read {BEST_PRACTICES} for that topic."
    )
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "topic",
                description="What to read about. Leave out for where to start.",
            ): probatio.In(TOPICS),
            probatio.Optional(
                "card",
                description=(
                    "The custom dashboard card to read about, instead of a "
                    "topic. Without either, the start lists every card with "
                    "the names people give it."
                ),
            ): probatio.In(CARDS),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Return the guide of one topic or card, or where to start."""
        # One question at a time. Not refused by the schema: an exclusive
        # pair comes out as a schema many models cannot read.
        if "topic" in args and "card" in args:
            return error("Ask for a topic or a card, not both.")

        guide = await async_guide(hass)

        if (card := args.get("card")) is not None:
            return ToolResult(data=guide.cards[card].as_dict())

        if (topic := args.get("topic")) is None:
            return ToolResult(
                data={
                    **guide.overview(),
                    "next": (
                        "Ask again with the topic the work needs, or the card it uses."
                    ),
                }
            )

        return ToolResult(data=guide.topics[topic].as_dict())
