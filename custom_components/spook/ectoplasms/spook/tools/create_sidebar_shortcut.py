"""Spook - Your homie."""

from __future__ import annotations

from dataclasses import asdict
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....const import DOMAIN
from ....frontend.sidebar_shortcuts import (
    SidebarShortcutError,
    async_get_sidebar_shortcuts,
    tidy_title,
)
from ....frontend.sidebar_tools import (
    SHORTCUT_PATH_DESCRIPTION,
    SHORTCUT_PROBLEM_HINTS,
    check_icon,
)
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Add a sidebar shortcut to a page inside Home Assistant."""

    domain = DOMAIN
    name = "spook__create_sidebar_shortcut"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:bookmark-outline"
    title = "Create a sidebar shortcut"
    description = (
        "Add an item to Home Assistant's sidebar that opens a page inside Home "
        "Assistant, like Tools under Settings ('config/tools'), the logs "
        "('config/logs') or the automations ('config/automation/dashboard'). "
        "Use it when someone wants a shortcut, link or menu item in the "
        "sidebar to a page they open often. For a new dashboard there, use "
        "spook__create_dashboard instead. In everybody's sidebar straight "
        "away, no restart. Refused for a full web address, a path with a "
        "query, a page of its own like 'history', a page that starts with "
        "something Home Assistant does not have, or a path that has an item "
        "already. Most pages worth a shortcut are under Settings, which only "
        "administrators can open, so a shortcut is for administrators only "
        "unless require_admin is false."
    )
    # Every call adds another shortcut, if the path is still free.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "title", description="The name it shows in the sidebar."
            ): str,
            probatio.Required(
                "icon",
                description="A Material Design icon, like 'mdi:hammer'.",
            ): str,
            probatio.Required("path", description=SHORTCUT_PATH_DESCRIPTION): str,
            probatio.Optional(
                "require_admin",
                description=(
                    "False to put it in the sidebar of who is not an "
                    "administrator too (default: true)."
                ),
                default=True,
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Add the shortcut, and tell what it is."""
        try:
            title = tidy_title(args["title"])
            icon = check_icon(args["icon"])
        except ValueError as err:
            return error(f"{err}. Nothing changed.")

        shortcuts = async_get_sidebar_shortcuts(hass)
        try:
            shortcut = shortcuts.async_create(
                title=title,
                icon=icon,
                path=args["path"],
                require_admin=args["require_admin"],
            )
        except SidebarShortcutError as err:
            return error(f"{err}. Nothing changed. {SHORTCUT_PROBLEM_HINTS[err.code]}")

        return ToolResult(
            data={
                "action": "created",
                "shortcut": asdict(shortcut)
                | {"registered": shortcuts.is_registered(shortcut.shortcut_id)},
            }
        )
