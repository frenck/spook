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
    SHORTCUT_ID_DESCRIPTION,
    SHORTCUT_PATH_DESCRIPTION,
    SHORTCUT_PROBLEM_HINTS,
    check_icon,
)
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# What can change about a shortcut.
_FIELDS = ("title", "icon", "path", "require_admin")


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Change one of Spook's sidebar shortcuts."""

    domain = DOMAIN
    name = "spook__update_sidebar_shortcut"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:bookmark-outline"
    title = "Update a sidebar shortcut"
    description = (
        "Change one of Spook's sidebar shortcuts: its name, its icon, the page "
        "it opens, or whether it is for administrators only. Use it when "
        "someone wants a shortcut that was added to the sidebar renamed, given "
        "another icon or pointed at another page. Only what is given changes, "
        "in everybody's sidebar straight away. A new path is checked like "
        "spook__create_sidebar_shortcut checks one."
    )
    # Only what is given changes, and the same change twice is the same
    # shortcut.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required("shortcut_id", description=SHORTCUT_ID_DESCRIPTION): str,
            probatio.Optional(
                "title", description="The name it shows in the sidebar."
            ): str,
            probatio.Optional(
                "icon",
                description="A Material Design icon, like 'mdi:hammer'.",
            ): str,
            probatio.Optional("path", description=SHORTCUT_PATH_DESCRIPTION): str,
            probatio.Optional(
                "require_admin",
                description=(
                    "True to keep it for administrators only, false to put "
                    "it in everybody's sidebar."
                ),
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Change the shortcut, and tell what it is now."""
        if not any(field in args for field in _FIELDS):
            return error(
                f"Nothing to change: give at least one of {', '.join(_FIELDS)}."
            )

        shortcuts = async_get_sidebar_shortcuts(hass)
        current = next(
            (
                shortcut
                for shortcut in shortcuts.shortcuts()
                if shortcut.shortcut_id == args["shortcut_id"]
            ),
            None,
        )
        if current is None:
            return error(
                "Spook has no such sidebar shortcut. "
                f"{SHORTCUT_PROBLEM_HINTS['not_found']}"
            )

        try:
            title = tidy_title(args["title"]) if "title" in args else current.title
            icon = check_icon(args["icon"]) if "icon" in args else current.icon
        except ValueError as err:
            return error(f"{err}. Nothing changed.")

        try:
            shortcut = shortcuts.async_update(
                current.shortcut_id,
                title=title,
                icon=icon,
                path=args.get("path", current.path),
                require_admin=args.get("require_admin", current.require_admin),
            )
        except SidebarShortcutError as err:
            return error(f"{err}. Nothing changed. {SHORTCUT_PROBLEM_HINTS[err.code]}")

        return ToolResult(
            data={
                "action": "updated",
                "changed": shortcut != current,
                "shortcut": asdict(shortcut)
                | {"registered": shortcuts.is_registered(shortcut.shortcut_id)},
            }
        )
