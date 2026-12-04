"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.lovelace import DOMAIN
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools import AbstractSpookTool, error
from ....resource_usage import (
    CUSTOM_PREFIX,
    async_custom_types_in_use,
    async_stored_resources,
    file_name_of,
    named_alike,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


async def _async_named_like(hass: HomeAssistant, url: str) -> dict[str, list[str]]:
    """Return the custom cards named like the file, and the dashboards using each."""
    file_name = file_name_of(url)
    return {
        f"{CUSTOM_PREFIX}{custom_type}": sorted(used_by)
        for custom_type, used_by in sorted(
            (await async_custom_types_in_use(hass)).items()
        )
        if named_alike(file_name, custom_type)
    }


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Delete a URL from the resources the dashboards load."""

    domain = DOMAIN
    name = "spook__delete_resource"
    title = "Delete a dashboard resource"
    description = (
        "Delete a file from the dashboard resources, like the Resources page "
        "under Settings, Dashboards does, by its URL as spook__list_resources "
        "gives it. Listed more than once, every one goes. When a dashboard "
        "uses a custom card named like the file, it is refused with those "
        "cards and dashboards: they stop showing without it. That match is "
        "a guess, by name. delete_anyway deletes it all the same, only when "
        "the person said so. When the resources are set in YAML, it is "
        "refused."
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
                    "named like it. Only when the person said so."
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

        named_like = await _async_named_like(hass, url)
        if named_like and not args["delete_anyway"]:
            return ToolResult(
                data={
                    "error": (
                        "Dashboards use custom cards named like this file, "
                        "and those stop showing without it. A guess by the "
                        "name, so show the person. Only when they say so, "
                        "call again with delete_anyway. Nothing was deleted."
                    ),
                    "cards_named_like_it": named_like,
                },
                error=True,
            )

        # Through the collection, the way the Resources page deletes one.
        deleted = 0
        for item in listed:
            # Looking for the cards took turns of the event loop, and so does
            # each delete: the Resources page can have given this ID another
            # URL or type meanwhile. Asked right before, with nothing awaited
            # in between.
            if resources.data.get(item["id"]) != item:
                return error(
                    f"The resource {url} changed while Spook looked at what "
                    f"uses it. {deleted} of the {len(listed)} listings of it "
                    "were deleted. Look at it again with spook__list_resources."
                )
            try:
                await resources.async_delete_item(item["id"])
            except HomeAssistantError as err:
                return error(
                    f"Home Assistant did not delete the resource: {err}. "
                    f"{deleted} of the {len(listed)} listings of it were "
                    "deleted."
                )
            deleted += 1

        data: dict[str, Any] = {
            "action": "deleted",
            "url": url,
            "deleted": deleted,
            "note": (
                "Deleted. A dashboard stops loading it the next time it is "
                "opened or reloaded in the browser."
            ),
        }
        if named_like:
            data["cards_named_like_it"] = named_like
            data["note"] += (
                " The cards named like it stop showing, unless another file holds them."
            )
        return ToolResult(data=data)
