"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....lint_rules import TOPICS, guide
from ....llm_tools import READ_ONLY, AbstractSpookTool

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Say how to write something the way Home Assistant reads it today."""

    domain = DOMAIN
    name = "spook__get_guide"
    title = "How to write it today"
    description = (
        "How to write part of an automation, script, scene or dashboard the "
        "way Home Assistant reads it today, by topic: what to write, what "
        f"not to, and why. Topics: {', '.join(TOPICS)}. Made from the same "
        "rules spook__check_draft holds a draft to, so a draft written this "
        "way passes them. Without a topic, the topics."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional("topic", description="What to write."): probatio.In(
                TOPICS
            ),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Return the guide of one topic, or the topics."""
        if (topic := args.get("topic")) is None:
            return ToolResult(
                data={
                    "topics": list(TOPICS),
                    "next": "Ask again with one of these topics.",
                }
            )

        return ToolResult(data={"topic": topic, "guide": guide(topic)})
