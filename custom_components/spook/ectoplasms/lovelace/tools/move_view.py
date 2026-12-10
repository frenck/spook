"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.lovelace import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....dashboards.layout import replaced
from ....dashboards.tools import (
    DASHBOARD_DESCRIPTION,
    HASH_DESCRIPTION,
    VIEW_DESCRIPTION,
    fingerprint,
    view_ref,
    views_of,
)
from ....dashboards.writing import (
    Edit,
    async_save,
    async_view_to_change,
    unchanged,
    writing,
)
from ....llm_tools.base import AbstractSpookTool, ToolGroup

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


async def _async_plan(
    hass: HomeAssistant, args: dict[str, Any]
) -> tuple[Edit, dict[str, Any]] | ToolResult:
    """Return the dashboard with the view at its new position, and how to name it.

    A view is named by its position too, and the views can be reordered
    between two calls: the hash says it is the view the caller meant.
    """
    if isinstance(
        found := await async_view_to_change(
            hass, args["dashboard"], args["view"], args["expected_hash"]
        ),
        ToolResult,
    ):
        return found

    others = [
        other
        for number, other in enumerate(views_of(found.read))
        if number != found.index
    ]
    to = min(args["index"], len(others))
    edit = Edit(
        dashboard=found.dashboard,
        read=found.read,
        config=replaced(
            found.read, ["views"], [*others[:to], found.view, *others[to:]]
        ),
        before=found.view,
        after=found.view,
    )
    answer = {
        "dashboard": found.url_path,
        "view": view_ref(to, found.view),
        "from_index": found.index,
        "hash": fingerprint(found.view),
    }
    return edit, answer


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Move one view of a dashboard to another position."""

    domain = DOMAIN
    name = "spook__move_view"
    group = ToolGroup.DASHBOARDS
    icon = "spook:view-sections"
    title = "Move a dashboard view"
    description = (
        "Move one view of a dashboard made in the UI to another position among "
        "its views, the order of the tabs. Use it when someone wants the views "
        "or tabs of a dashboard reordered, like one moved to the front. Give "
        "the view and its hash from spook__get_dashboard, and the position it "
        "takes, counted from 0. The view itself stays exactly as it is, and so "
        "does everything else. A YAML dashboard is refused, with the file it "
        "is in."
    )
    # Nothing is lost by a move, and moving it there again leaves it there.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required("dashboard", description=DASHBOARD_DESCRIPTION): str,
            probatio.Required("view", description=VIEW_DESCRIPTION): probatio.Any(
                str, int
            ),
            probatio.Required("expected_hash", description=HASH_DESCRIPTION): str,
            probatio.Required(
                "index",
                description=(
                    "The position the view takes, counted from 0. A number "
                    "past the last puts it at the end."
                ),
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=0)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Move the view, if it is still the view the caller saw."""
        async with writing(hass):
            if isinstance(plan := await _async_plan(hass, args), ToolResult):
                return plan
            edit, answer = plan

            if edit.config == edit.read:
                return unchanged(answer, "view")

            if (failed := await async_save(hass, edit)) is not None:
                return failed

        answer["action"] = "moved"
        answer["note"] = (
            f"The view moved from position {answer['from_index']} to "
            f"{answer['view']['index']} in dashboard {answer['dashboard']}. "
            "The views in between moved along. A link to a view by its "
            "position now opens another one, a link by its path still works."
        )
        return ToolResult(data=answer)
