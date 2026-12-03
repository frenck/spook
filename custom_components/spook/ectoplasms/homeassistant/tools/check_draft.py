"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....configuration_cache import read_once
from ....draft_checking import (
    DRAFT_KINDS,
    DraftError,
    async_check_draft,
    async_describe_unknown_entities,
    draft_config,
)
from ....lint_rules import lint, lint_rows
from ....llm_tools import READ_ONLY, AbstractSpookTool, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Check a draft for ghosts, and for how it is written."""

    domain = DOMAIN
    name = "spook__check_draft"
    title = "Check a draft"
    description = (
        "Check a draft automation, script, scene or dashboard card before "
        "saving it. First the way Spook's repairs would check it after: "
        "entities, actions, devices, areas, floors, labels, triggers, "
        "conditions and integration entries that do not exist, users that "
        "were removed, attributes an entity never has, and states an entity "
        "is never in, under unknown. Missing entities come with what Spook "
        "knows, like a likely rename. A field that takes an entity ID but "
        "holds something that is not one is listed under not_entity_ids. "
        "Then how it is written, under lint: steps that fail every time, "
        "settings that do nothing, and what Home Assistant removed, "
        "deprecated or renamed, each with where it is and the rule it "
        "breaks, explained once under rules. Clean means neither found "
        "anything."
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
            config = draft_config(args["config"])

            # Linted first: validating the steps the way Home Assistant does
            # rewrites an old `service` to `action` in place, and then the
            # linter would never see it. Read once: nobody hands this draft
            # in again, so remembering what was read only keeps it around.
            with read_once():
                found = lint(hass, args["kind"], config)

            unknown: dict[str, Any] = await async_check_draft(
                hass, args["kind"], config
            )
        except DraftError as err:
            return error(str(err))

        if entities := unknown.get("entities"):
            unknown["entities"] = await async_describe_unknown_entities(hass, entities)

        return ToolResult(
            data={
                "clean": not unknown and not found,
                "unknown": unknown,
                **lint_rows(found),
            }
        )
