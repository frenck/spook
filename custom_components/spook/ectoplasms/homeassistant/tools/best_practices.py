"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool
from ....writing.guide import BEST_PRACTICES, TOPICS, async_guide

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Say how to write something well, for the Home Assistant of today."""

    domain = DOMAIN
    name = BEST_PRACTICES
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
        f"never disagree. Topics: {', '.join(TOPICS)}."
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
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Return the guide of one topic, or where to start."""
        guide = await async_guide(hass)

        if (topic := args.get("topic")) is None:
            return ToolResult(
                data={
                    **guide.overview(),
                    "next": "Ask again with the topic the work needs.",
                }
            )

        return ToolResult(data=guide.topics[topic].as_dict())
