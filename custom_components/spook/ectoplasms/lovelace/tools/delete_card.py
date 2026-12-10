"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.lovelace import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....dashboards.cards import card_as_seen, taken_out
from ....dashboards.layout import replaced
from ....dashboards.tools import (
    CARD_DESCRIPTION,
    DASHBOARD_DESCRIPTION,
    HASH_DESCRIPTION,
    VIEW_DESCRIPTION,
    view_ref,
)
from ....dashboards.writing import Edit, async_save, async_view_to_change, writing
from ....llm_tools.base import AbstractSpookTool, ToolGroup

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


async def _async_plan(
    hass: HomeAssistant, args: dict[str, Any]
) -> tuple[Edit, dict[str, Any]] | ToolResult:
    """Return the dashboard without the card, and how to name it in the answer."""
    if isinstance(
        found := await async_view_to_change(hass, args["dashboard"], args["view"]),
        ToolResult,
    ):
        return found

    position: str = args["card"]
    if isinstance(
        seen := card_as_seen(found.view, position, args["expected_hash"]), ToolResult
    ):
        return seen
    segments, card = seen

    if isinstance(new_view := taken_out(found.view, segments, position), ToolResult):
        return new_view

    edit = Edit(
        dashboard=found.dashboard,
        read=found.read,
        config=replaced(found.read, ["views", found.index], new_view),
        before=card,
        after=None,
    )
    answer = {
        "dashboard": found.url_path,
        "view": view_ref(found.index, found.view),
        "position": position,
        "type": card.get("type"),
    }
    return edit, answer


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Take one card off a dashboard."""

    domain = DOMAIN
    name = "spook__delete_card"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:card-outline"
    title = "Delete a dashboard card"
    description = (
        "Take one card off a view of a dashboard made in the UI. Use it when "
        "someone wants a card or tile removed from a dashboard. For a whole "
        "view, use spook__delete_view instead. Give its position and its hash "
        "from spook__get_dashboard: when the card at that position is no "
        "longer the one with that hash, nothing is deleted. A card in a stack "
        "goes from the stack, the cards after it move up one. Everything else "
        "on the dashboard stays exactly as it is. A YAML dashboard is refused, "
        "with the file it is in."
    )
    # A deleted card only comes back by adding it again.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required("dashboard", description=DASHBOARD_DESCRIPTION): str,
            probatio.Required("view", description=VIEW_DESCRIPTION): probatio.Any(
                str, int
            ),
            probatio.Required("card", description=CARD_DESCRIPTION): str,
            probatio.Required("expected_hash", description=HASH_DESCRIPTION): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Take the card out, if it is still the card the caller saw."""
        async with writing(hass):
            if isinstance(plan := await _async_plan(hass, args), ToolResult):
                return plan
            edit, answer = plan

            if (failed := await async_save(hass, edit)) is not None:
                return failed

        answer["action"] = "deleted"
        answer["note"] = (
            f"The card at {answer['position']} was deleted from dashboard "
            f"{answer['dashboard']}. The cards after it in the same place "
            "moved up one, so their positions changed: read the view again "
            "before the next change. Nothing else changed."
        )
        return ToolResult(data=answer)
