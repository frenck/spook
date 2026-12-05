"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....helper_collections import async_get_storage_collection
from ....helper_writing import (
    ENTITY_ID_DESCRIPTION,
    Helper,
    async_lookup,
    async_used_by,
    writing,
)
from ....llm_tools import DEFAULT_LIMIT, AbstractSpookTool, error
from ....usage_finding import dashboards_not_read

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


async def _async_delete(hass: HomeAssistant, helper: Helper) -> str | None:
    """Delete the helper that was looked up, and return why not, None if it was.

    By what it is stored as, never by its entity ID: the usages were looked
    up in between, and an entity ID can move to another helper meanwhile.
    A UI helper goes from its storage collection, the way Spook's delete
    action removes it, a helper with an integration of its own by removing
    its config entry. Both are checked to still be there right before,
    with nothing awaited in between.
    """
    try:
        if helper.entry is not None:
            if hass.config_entries.async_get_entry(helper.entry.entry_id) is None:
                return "it was removed just now"
            await hass.config_entries.async_remove(helper.entry.entry_id)
            return None

        collection = async_get_storage_collection(hass, helper.integration)
        if (item_id := helper.item_id) is None or item_id not in collection.data:
            return "it was removed just now"
        await collection.async_delete_item(item_id)
    except HomeAssistantError as err:
        return str(err)
    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Remove one helper, after showing what uses it."""

    domain = DOMAIN
    name = "spook__delete_helper"
    title = "Delete a helper"
    description = (
        "Remove one helper made in the UI, with all of its entities, or a "
        "person or a tag. A person's user account stays. Two "
        "steps: called without confirm, it deletes nothing, and returns the "
        "helper and every automation, script, scene, dashboard and helper "
        "that uses it. Show that to the person. Only after they agree, call "
        "again with confirm set to true, which looks again and deletes. "
        "Anything that used the helper then points at something that is not "
        "there. A helper from YAML is left alone: only the YAML can remove it."
    )
    prompt_hint = (
        "Before removing a helper, call spook__delete_helper without confirm "
        "and show the person what uses it."
    )
    # A deleted helper does not come back.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required("entity_id", description=ENTITY_ID_DESCRIPTION): str,
            probatio.Optional(
                "confirm",
                description=(
                    "True to delete, once the person has seen what uses it "
                    "(default: false, which only shows that)."
                ),
                default=False,
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Show what uses the helper, or delete it when that is confirmed."""
        # Looked up again on the confirming call, right before the delete:
        # what the person agreed to may have changed in between.
        async with writing(hass):
            if isinstance(
                helper := await async_lookup(hass, args["entity_id"]), ToolResult
            ):
                return helper

            described = helper.as_dict(hass)
            unreadable: set[str] = set()
            used_by = await async_used_by(
                hass, helper.entity_ids(hass), unreadable_dashboards=unreadable
            )
            usages: dict[str, Any] = {
                "used_by_total": len(used_by),
                "used_by": used_by[:DEFAULT_LIMIT],
            }

            # A dashboard that would not load was not read: said, so the
            # person does not take the list for all of it.
            if not_read := dashboards_not_read(unreadable):
                usages["not_looked_at"] = list(not_read)

            if not args["confirm"]:
                return ToolResult(
                    data={
                        "action": "nothing_deleted",
                        **described,
                        **usages,
                        "next": (
                            "Show the person the helper and what uses it. "
                            "Only when they agree, call again with confirm "
                            "set to true."
                        ),
                    }
                )

            if (failure := await _async_delete(hass, helper)) is not None:
                return error(f"{helper.entity_id} could not be deleted: {failure}")

        return ToolResult(data={"action": "deleted", **described, **usages})
