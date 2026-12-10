"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup
from ....templates.formatting import FORMAT_TEMPLATE, format_template, parse_error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# Enough for every template of one automation or dashboard in one call.
_MAX_TEMPLATES = 50


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Format templates in one house style, without changing what they render."""

    domain = DOMAIN
    name = FORMAT_TEMPLATE
    group = ToolGroup.AUTOMATIONS
    icon = "spook:code-braces-format"
    title = "Format templates"
    description = (
        "Format Home Assistant templates (Jinja) in one consistent, human "
        "readable house style. Use it when writing or changing any template, "
        "for an automation, script, template entity, notification or "
        "dashboard card, before showing it to someone or saving it, and when "
        "someone asks to format, tidy up, clean up, beautify, pretty print, "
        "indent or make a template readable. Give the templates of the work in "
        "as few calls as you can, at most 50 a call. Spaces around operators and filters, single quotes "
        "inside, and a long one wrapped: one condition, one filter or one "
        "item per line. It never changes what a template renders: each "
        "result is checked against Home Assistant's own template parser, "
        "and a template it is not sure of comes back as it was. One Home "
        "Assistant cannot parse comes back as it was too, with why under "
        "error: fix that first. Comments, raw blocks and the text between "
        "tags stay as written, every space of it."
    )
    annotations = READ_ONLY
    prompt_hint = (
        "Every template you write or change goes through "
        f"{FORMAT_TEMPLATE} before you show or save it; use what it gives back."
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "templates",
                description=(
                    "The templates to format, each as the text of the "
                    "template itself, not the YAML around it."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=_MAX_TEMPLATES)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Format each template, or say why it was left as it was."""
        answers = [_formatted(template) for template in args["templates"]]
        return ToolResult(
            data={
                "templates": answers,
                "yaml": (
                    "In YAML, put a template that fits on one line in double "
                    "quotes, and one that comes back on several lines in a "
                    "| block, without quotes: that keeps it exactly as "
                    "formatted."
                ),
            }
        )


def _formatted(template: str) -> dict[str, Any]:
    """Return one template formatted, whether that changed it, or why not."""
    if (why := parse_error(template)) is not None:
        return {"formatted": template, "changed": False, "error": why}

    formatted = format_template(template)
    return {"formatted": formatted, "changed": formatted != template}
