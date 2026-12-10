"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.lovelace import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....dashboards.layout import card_count, replaced
from ....dashboards.tools import (
    DASHBOARD_DESCRIPTION,
    HASH_DESCRIPTION,
    VIEW_DESCRIPTION,
    view_ref,
    views_of,
)
from ....dashboards.writing import Edit, async_save, async_view_to_change, writing
from ....llm_tools.base import AbstractSpookTool, ToolGroup

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


async def _async_plan(
    hass: HomeAssistant, args: dict[str, Any]
) -> tuple[Edit, dict[str, Any]] | ToolResult:
    """Return the dashboard without the view, and how to name it in the answer."""
    if isinstance(
        found := await async_view_to_change(
            hass, args["dashboard"], args["view"], args["expected_hash"]
        ),
        ToolResult,
    ):
        return found

    views = views_of(found.read)
    edit = Edit(
        dashboard=found.dashboard,
        read=found.read,
        config=replaced(
            found.read, ["views"], [*views[: found.index], *views[found.index + 1 :]]
        ),
        before=found.view,
        after=None,
    )
    answer = {
        "dashboard": found.url_path,
        "view": view_ref(found.index, found.view),
        "cards": card_count(found.view),
    }
    return edit, answer


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Take one view off a dashboard, with its cards."""

    domain = DOMAIN
    name = "spook__delete_view"
    group = ToolGroup.DASHBOARDS
    icon = "spook:view-sections"
    title = "Delete a dashboard view"
    description = (
        "Take one view off a dashboard made in the UI, with all of its cards. "
        "Use it when someone wants a view, tab or page of a dashboard removed. "
        "For one card, use spook__delete_card instead. Give the view and its "
        "hash from spook__get_dashboard: when the view changed in any way "
        "since, nothing is deleted. The views after it move up one. Everything "
        "else on the dashboard stays exactly as it is. A YAML dashboard is "
        "refused, with the file it is in."
    )
    # A deleted view, and its cards, only come back by adding them again.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required("dashboard", description=DASHBOARD_DESCRIPTION): str,
            probatio.Required("view", description=VIEW_DESCRIPTION): probatio.Any(
                str, int
            ),
            probatio.Required("expected_hash", description=HASH_DESCRIPTION): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Take the view out, if it is still the view the caller saw."""
        async with writing(hass):
            if isinstance(plan := await _async_plan(hass, args), ToolResult):
                return plan
            edit, answer = plan

            if (failed := await async_save(hass, edit)) is not None:
                return failed

        answer["action"] = "deleted"
        answer["note"] = (
            f"The view was deleted from dashboard {answer['dashboard']}, "
            f"with its {answer['cards']} cards. The views after it moved up "
            "one. A link to this view, or to a view by its position, now "
            "leads somewhere else or nowhere: spook__dashboard_problems "
            "shows those once Spook looked."
        )
        return ToolResult(data=answer)
