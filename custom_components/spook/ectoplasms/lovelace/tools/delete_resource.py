"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.lovelace import DOMAIN
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....dashboards.resource_changes import changing_resources
from ....dashboards.resource_usage import (
    CUSTOM_PREFIX,
    async_custom_types_in_use,
    async_stored_resources,
    file_name_of,
    named_alike,
)
from ....dashboards.writing import async_as_read
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....usage.finding import dashboards_not_read

if TYPE_CHECKING:
    from homeassistant.components.lovelace.resources import (
        ResourceStorageCollection,
    )
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

    from ..dashboards import Dashboard


async def _async_named_like(
    hass: HomeAssistant,
    url: str,
    unreadable: set[str],
    read: dict[str, tuple[Dashboard, str]],
) -> dict[str, list[str]]:
    """Return the custom cards named like the file, and the dashboards using each.

    A dashboard that would not load goes in `unreadable`, and every one
    read goes in `read`.
    """
    file_name = file_name_of(url)
    in_use = await async_custom_types_in_use(hass, unreadable=unreadable, read=read)
    return {
        f"{CUSTOM_PREFIX}{custom_type}": sorted(used_by)
        for custom_type, used_by in sorted(in_use.items())
        if named_alike(file_name, custom_type)
    }


async def _async_delete(
    hass: HomeAssistant,
    resources: ResourceStorageCollection,
    url: str,
    looked_at: tuple[list[dict[str, Any]], dict[str, tuple[Dashboard, str]]],
) -> int | ToolResult:
    """Delete every listing of the resource, and return how many went.

    Through the collection, the way the Resources page deletes one. Not
    when a dashboard changed while Spook looked for the cards: it could
    have started using one from this file.
    """
    listed, read = looked_at
    deleted = 0
    for item in listed:
        # Before every listing, not once: each delete waits on Home
        # Assistant's listeners, and a dashboard can start using the card
        # from a listing that is still left.
        if not await async_as_read(hass, read):
            return error(
                f"A dashboard changed while Spook looked at what uses {url}. "
                f"{deleted} of the {len(listed)} listings of it were deleted. "
                "Call again to look once more."
            )

        # Looking for the cards took turns of the event loop, and so does
        # each delete: the Resources page can have given this ID another
        # URL or type meanwhile. Asked right before, with nothing awaited in
        # between.
        if resources.data.get(item["id"]) != item:
            return error(
                f"The resource {url} changed while Spook looked at what uses "
                f"it. {deleted} of the {len(listed)} listings of it were "
                "deleted. Look at it again with spook__list_resources."
            )
        try:
            await resources.async_delete_item(item["id"])
        except HomeAssistantError as err:
            return error(
                f"Home Assistant did not delete the resource: {err}. {deleted} "
                f"of the {len(listed)} listings of it were deleted."
            )
        deleted += 1
    return deleted


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Delete a URL from the resources the dashboards load."""

    domain = DOMAIN
    name = "spook__delete_resource"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:file-code-outline"
    title = "Delete a dashboard resource"
    description = (
        "Delete a file from the dashboard resources, like the Resources page "
        "under Settings, Dashboards does, by its URL as spook__list_resources "
        "gives it. Use it when someone wants a custom card or style file they "
        "no longer use taken out of the dashboards. Not to tidy up a file "
        "listed twice: every listing of the URL goes, so nothing of it is "
        "left. To uninstall a card that came from the Marketplace or HACS, "
        "with its files, use spook__marketplace_uninstall instead. When a dashboard uses a custom card named like the file, it "
        "is refused with those cards and dashboards: they stop showing without "
        "it. That match is a guess, by name. A dashboard Spook could not read "
        "is named, and refused the same way: it could be the one using it. "
        "delete_anyway deletes it all the same, only when the person said so. "
        "When the resources are set in YAML, it is refused."
    )
    # A deleted resource only comes back by adding it again. Asked twice,
    # the second finds nothing left to delete.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "url",
                description="The URL of the resource, exactly as listed.",
            ): str,
            probatio.Optional(
                "delete_anyway",
                description=(
                    "Delete it even though a dashboard uses a custom card "
                    "named like it, or could not be read. Only when the "
                    "person said so."
                ),
                default=False,
            ): bool,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Delete the resource, unless a dashboard looks to be using it."""
        url: str = args["url"].strip()
        # The lock the lovelace actions hold too, from the list to the
        # delete.
        async with changing_resources(hass):
            if isinstance(resources := await async_stored_resources(hass), ToolResult):
                return resources

            # Copies, to tell later whether the stored one is still this one.
            listed = [
                dict(item)
                for item in resources.async_items() or []
                if item.get("url") == url
            ]
            if not listed:
                return error(
                    f"No resource has the URL {url!r}. spook__list_resources lists "
                    "them. Nothing was deleted."
                )

            unreadable: set[str] = set()
            read: dict[str, tuple[Dashboard, str]] = {}
            named_like = await _async_named_like(hass, url, unreadable, read)
            # A dashboard that would not load could be the one using it: not
            # knowing is no reason to go ahead.
            not_read = list(dashboards_not_read(unreadable))
            if (named_like or not_read) and not args["delete_anyway"]:
                refusal: dict[str, Any] = {
                    "error": (
                        "Dashboards use custom cards named like this file, and "
                        "those stop showing without it, or Spook could not read "
                        "every dashboard to tell. Show the person. Only when "
                        "they say so, call again with delete_anyway. Nothing "
                        "was deleted."
                    ),
                }
                if named_like:
                    refusal["cards_named_like_it"] = named_like
                if not_read:
                    refusal["not_looked_at"] = not_read
                return ToolResult(data=refusal, error=True)

            if isinstance(
                deleted := await _async_delete(hass, resources, url, (listed, read)),
                ToolResult,
            ):
                return deleted

            data: dict[str, Any] = {
                "action": "deleted",
                "url": url,
                "deleted": deleted,
                "note": (
                    "Deleted. A dashboard stops loading it the next time it is "
                    "opened or reloaded in the browser."
                ),
            }
            if not_read:
                data["not_looked_at"] = not_read
            if named_like:
                data["cards_named_like_it"] = named_like
                data["note"] += (
                    " The cards named like it stop showing, unless another file holds them."
                )
            return ToolResult(data=data)
