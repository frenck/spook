"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.frontend import async_panel_exists
from homeassistant.components.lovelace import DOMAIN
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult
from homeassistant.util import slugify

from ....dashboard_tools import fingerprint, lookup
from ....dashboard_writing import dashboards_collection, writing
from ....llm_tools import AbstractSpookTool, error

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


def _url_path(args: dict[str, Any]) -> str | ToolResult:
    """Return the URL path for the new dashboard, or why it cannot have it.

    Made from the title when none is given, the way the dashboards page
    suggests one. Home Assistant wants a hyphen in it, so it never takes
    the place of one of its own pages, like `config` or `history`.
    """
    if (url_path := args.get("url_path")) is None:
        return f"dashboard-{slugify(args['title'], separator='-')}"

    url_path = url_path.strip().strip("/")
    if url_path != slugify(url_path, separator="-"):
        return error(
            f"{url_path!r} is not a URL path Home Assistant takes. Lowercase "
            f"letters, digits and hyphens only, like "
            f"{slugify(url_path, separator='-')!r}. Nothing was created."
        )
    if "-" not in url_path:
        return error(
            "The URL path of a dashboard needs a hyphen, like "
            f"'dashboard-{url_path}', so it never takes the place of a page "
            "of Home Assistant itself. Nothing was created."
        )
    return url_path


def _item(args: dict[str, Any]) -> dict[str, Any] | ToolResult:
    """Return the dashboard the way the dashboards page sends it, or why not."""
    if not (title := args["title"].strip()):
        return error("A dashboard needs a title. Nothing was created.")
    if isinstance(url_path := _url_path(args), ToolResult):
        return url_path

    item = {
        "url_path": url_path,
        "title": title,
        "show_in_sidebar": args["show_in_sidebar"],
        "require_admin": args["require_admin"],
        "mode": "storage",
    }
    if "icon" in args:
        item["icon"] = args["icon"]
    return item


async def _async_create(
    hass: HomeAssistant, item: dict[str, Any], first_view: dict[str, Any]
) -> ToolResult | None:
    """Create the dashboard, and save its first view, or say what went wrong."""
    if isinstance(collection := dashboards_collection(hass), ToolResult):
        return collection

    url_path = item["url_path"]
    if async_panel_exists(hass, url_path):
        return error(
            f"The URL path {url_path!r} is taken, by a dashboard or a page of "
            "Home Assistant. Give another url_path. Nothing was created."
        )

    # The collection checks the rest, like the icon, and tells Lovelace to
    # set the dashboard up, the way the dashboards page creates one.
    try:
        await collection.async_create_item(item)
    except (HomeAssistantError, probatio.Invalid) as err:
        return error(
            f"Home Assistant did not create the dashboard: {err}. Nothing was created."
        )

    if isinstance(dashboard := lookup(hass, url_path), ToolResult):
        return error(
            f"The dashboard {url_path} was created, but Home Assistant did not "
            "set it up, so it has no view yet."
        )
    try:
        await dashboard.async_save({"views": [first_view]})
    except HomeAssistantError as err:
        return error(
            f"The dashboard {url_path} was created, but its first view was "
            f"not saved: {err}. It opens with what Home Assistant makes up "
            "for it."
        )
    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Create a new dashboard, like the dashboards page does."""

    domain = DOMAIN
    name = "spook__create_dashboard"
    title = "Create a dashboard"
    description = (
        "Create a new dashboard, like the dashboards page under Settings "
        "does, stored by Home Assistant. It starts with one view with one "
        "empty section, 'sections.0', ready for spook__save_card. Add more "
        "views with spook__save_view. The URL path is made from the title "
        "when not given, like 'dashboard-garden'. One that is taken, by a "
        "dashboard or a page of Home Assistant, is refused."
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
        """Create the dashboard, then give it its first view."""
        if isinstance(item := _item(args), ToolResult):
            return item

        first_view = _first_view()
        async with writing(hass):
            if (failed := await _async_create(hass, item, first_view)) is not None:
                return failed

        return ToolResult(
            data={
                "action": "created",
                "dashboard": item["url_path"],
                "title": item["title"],
                "view": {"index": 0, "path": None, "title": None},
                "hash": fingerprint(first_view),
                "sections": [
                    {
                        "position": "sections.0",
                        "hash": fingerprint(first_view["sections"][0]),
                    }
                ],
                "note": (
                    f"The dashboard was created at /{item['url_path']}, with "
                    "one view and one empty section. Add a card with "
                    "spook__save_card, into 'sections.0' with the hash of "
                    "that section."
                ),
            }
        )
