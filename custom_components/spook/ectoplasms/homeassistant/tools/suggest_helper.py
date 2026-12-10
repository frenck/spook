"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....search.word_matching import has_words
from ....ui_helpers.tools import helper_row, search_helpers

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# A model weighs a few, not the whole list.
_DEFAULT_LIMIT = 5
_MAX_LIMIT = 20


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell which helper fits a need, Home Assistant's and Spook's."""

    domain = DOMAIN
    name = "spook__suggest_helper"
    group = ToolGroup.AUTOMATIONS
    icon = "mdi:head-lightbulb-outline"
    title = "Suggest a helper"
    description = (
        "Find the helper that fits a need, from the helpers Home Assistant "
        "and Spook have, best match first. Use it when someone asks which "
        "helper to use, how to do something without a template, or wants a "
        "toggle, counter, timer, input_boolean or other helper for a need; "
        "for templates in this house a helper could replace, use "
        "spook__helper_candidates. Describe the need in plain words, "
        "like 'sensor reads too high', 'how long has the door been open', "
        "'average of several sensors' or 'switch that is really a light'. "
        "It matches against a fixed list of needs per helper, so it never "
        "guesses. Each result says the helper's domain, whether it is Home "
        "Assistant's or Spook's, whether it is made in the helper dialog "
        "('ui') or with a config flow ('config_flow'), the kinds of entity "
        "it makes, and why it fits."
    )
    prompt_hint = "Use spook__suggest_helper to pick the helper for a need."
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "queries",
                description=(
                    "One to five phrasings of the same need, like "
                    "['sensor reads too high', 'offset a temperature sensor']."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=5)),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of helpers to return "
                    f"(default: {_DEFAULT_LIMIT}, max: {_MAX_LIMIT})."
                ),
                default=_DEFAULT_LIMIT,
            ): probatio.All(
                probatio.Coerce(int), probatio.Range(min=1, max=_MAX_LIMIT)
            ),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Search the list of needs, off the event loop."""
        queries: list[str] = args["queries"]
        if not has_words(queries):
            return error(
                "The queries hold no words to search for. Describe the need, "
                "like 'average of several sensors'."
            )

        hits = await hass.async_add_executor_job(search_helpers, queries)
        if not hits:
            return ToolResult(
                data={
                    "total": 0,
                    "helpers": [],
                    "hint": (
                        "No helper on the list answers this need. Try other "
                        "words, or fewer. A template helper works out "
                        "anything a template can, when nothing else fits."
                    ),
                }
            )

        helpers = []
        for hit in hits[: args["limit"]]:
            row = helper_row(hit.thing)
            row["matched"] = ", ".join(hit.why)
            if hit.partial:
                row["partial"] = True
            helpers.append(row)

        return ToolResult(
            data={
                "total": len(hits),
                "helpers": helpers,
                "hint": (
                    "A helper is made under Settings > Devices & services > "
                    "Helpers. A result marked partial matches all but a word "
                    "or so of the need."
                ),
            }
        )
