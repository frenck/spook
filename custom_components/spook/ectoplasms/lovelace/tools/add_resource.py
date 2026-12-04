"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override
from urllib.parse import urlsplit

import probatio

from homeassistant.components.lovelace import DOMAIN
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....dashboard_resources import find_duplicates, group_key
from ....llm_tools import AbstractSpookTool, error
from ....resource_usage import async_stored_resources

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# The kinds of file a dashboard loads. Home Assistant also takes `html`,
# an HTML import no browser runs anymore.
_TYPES: Final = ("module", "js", "css")
_WEB_SCHEMES: Final = frozenset({"http", "https"})


def _why_not_a_url(url: str) -> str | None:
    """Return why this is not a URL a dashboard can load, None when it is.

    A path on this Home Assistant, like `/local/card.js`, or a web address.
    Never code itself, like a `data:` or `javascript:` URL: what a resource
    runs, runs for everyone who opens a dashboard, so it comes from a file
    somebody can read.
    """
    if not url:
        return "A resource needs a URL."
    if any(character.isspace() for character in url):
        return f"{url!r} is not a URL: it has spaces in it."

    try:
        parts = urlsplit(url)
    except ValueError:
        return f"{url!r} is not a URL."

    if parts.scheme in _WEB_SCHEMES and parts.netloc:
        return None
    if not parts.scheme and url.startswith("/"):
        return None
    return (
        f"{url!r} is not a URL Spook adds. A resource is a file: a path on "
        "this Home Assistant like '/local/card.js', or an http or https "
        "address. Code itself, like a data: or javascript: URL, is never "
        "added."
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Add a URL to the resources the dashboards load."""

    domain = DOMAIN
    name = "spook__add_resource"
    title = "Add a dashboard resource"
    description = (
        "Add a file to the dashboard resources, like the Resources page "
        "under Settings, Dashboards does: the URL of a custom card or style, "
        "from /local, or a web address. A URL only, never code itself. One "
        "that is listed already, or the same file behind another cache "
        "buster, is refused: the browser would load it twice. When the "
        "resources are set in YAML, it is refused. A Marketplace or HACS "
        "card adds its own resource when it is installed."
    )
    # Asked twice, the second is refused: the URL is listed by then.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "url",
                description=(
                    "The URL of the file, like '/local/my-card.js' or "
                    "'https://example.com/card.js'."
                ),
            ): str,
            probatio.Optional(
                "type",
                description=(
                    "How the dashboard loads it: 'module' for a JavaScript "
                    "module, which nearly every custom card is, 'js' for a "
                    "plain script, 'css' for a stylesheet (default: module)."
                ),
                default="module",
            ): probatio.In(_TYPES),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Add the resource, unless it is not a URL, or is listed already."""
        url: str = args["url"].strip()
        if (why_not := _why_not_a_url(url)) is not None:
            return error(f"{why_not} Nothing was added.")

        if isinstance(resources := await async_stored_resources(hass), ToolResult):
            return resources
        items = list(resources.async_items() or [])

        if listed := next((item for item in items if item.get("url") == url), None):
            return error(
                f"{url} is a resource already, of type {listed.get('type')}. "
                "Nothing was added."
            )
        new = {"type": args["type"], "url": url}
        if twice := find_duplicates([*items, new]).get(group_key(new)):
            others = ", ".join(sorted(set(twice) - {url}))
            return error(
                f"{url} is the same file as {others}, already a resource: the "
                "browser would load it twice. Change that one instead, by "
                "deleting it and adding this. Nothing was added."
            )

        # Through the collection, the way the Resources page adds one.
        try:
            await resources.async_create_item({"res_type": args["type"], "url": url})
        except (HomeAssistantError, probatio.Invalid) as err:
            return error(f"Home Assistant did not add the resource: {err}")

        return ToolResult(
            data={
                "action": "added",
                "url": url,
                "type": args["type"],
                "note": (
                    "Added. A dashboard loads it the next time it is opened "
                    "or reloaded in the browser."
                ),
            }
        )
