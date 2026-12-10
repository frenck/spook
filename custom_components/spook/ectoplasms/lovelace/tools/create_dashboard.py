"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.lovelace import DOMAIN
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult
from homeassistant.util import slugify

from ....dashboards.lifecycle import SETTINGS, async_create_dashboard
from ....dashboards.tools import fingerprint
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


def _first_view() -> dict[str, Any]:
    """Return what a new dashboard starts with: one view, one empty section.

    So a card can go in right away, with spook__save_card. Without a
    configuration of its own, Home Assistant makes one up as it opens, and
    nothing can be added to that until somebody takes control of it in the
    editor.
    """
    return {"type": "sections", "sections": [{"type": "grid", "cards": []}]}


def _settings(args: dict[str, Any]) -> dict[str, Any]:
    """Return the dashboard the way the dashboards page sends it.

    The URL path is made from the title when none is given, the way the
    dashboards page suggests one.
    """
    settings = {field: args[field] for field in SETTINGS if field in args}
    if (url_path := args.get("url_path")) is None:
        url_path = f"dashboard-{slugify(args['title'], separator='-')}"
    settings["url_path"] = url_path
    return settings


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Create a new dashboard, like the dashboards page does."""

    domain = DOMAIN
    name = "spook__create_dashboard"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:view-dashboard-outline"
    title = "Create a dashboard"
    description = (
        "Create a new dashboard, like the dashboards page under Settings does, "
        "stored by Home Assistant. Use it when someone wants a new dashboard, "
        "Lovelace UI or page, for a room, a tablet on the wall or a topic, "
        "like 'make me a garden dashboard'. It starts with one view with one "
        "empty section, 'sections.0', ready for spook__save_card. Add more "
        "views with spook__save_view. The URL path is made from the title when "
        "not given, like 'dashboard-garden'. One that is taken, by a dashboard "
        "or a page of Home Assistant, is refused."
    )
    prompt_hint = "Use spook__create_dashboard to make a new dashboard."
    # Asked twice, the second is refused: the URL path is taken by then.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "title", description="The title the sidebar shows, like 'Garden'."
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "url_path",
                description=(
                    "The URL path it opens at, with a hyphen, like "
                    "'dashboard-garden'. Leave it out to make one from the "
                    "title."
                ),
            ): str,
            probatio.Optional(
                "icon", description="The icon in the sidebar, like 'mdi:flower'."
            ): str,
            probatio.Optional(
                "show_in_sidebar",
                description="Whether the sidebar shows it (default: true).",
                default=True,
            ): bool,
            probatio.Optional(
                "require_admin",
                description=(
                    "Whether only administrators can open it (default: false)."
                ),
                default=False,
            ): bool,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Create the dashboard, with its first view, the way the action does."""
        first_view = _first_view()
        try:
            created = await async_create_dashboard(
                hass, _settings(args), {"views": [first_view]}
            )
        except HomeAssistantError as err:
            # Home Assistant leaves the full stop off a translated message.
            return error(f"{str(err).rstrip('.')}. Nothing was created.")

        # The action leaves one that is there as it is. Asked by an
        # assistant, that is a dashboard the person did not mean to replace.
        if not created["created"]:
            return error(
                f"The URL path {created['url_path']} is taken, by a dashboard "
                "that is there already. Give another url_path. Nothing was "
                "created."
            )

        return ToolResult(
            data={
                "action": "created",
                "dashboard": created["url_path"],
                "title": created["title"],
                "view": {"index": 0, "path": None, "title": None},
                "hash": fingerprint(first_view),
                "sections": [
                    {
                        "position": "sections.0",
                        "hash": fingerprint(first_view["sections"][0]),
                    }
                ],
                "note": (
                    f"The dashboard was created at /{created['url_path']}, with "
                    "one view and one empty section. Add a card with "
                    "spook__save_card, into 'sections.0' with the hash of "
                    "that section."
                ),
            }
        )
