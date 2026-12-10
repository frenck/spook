"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....dashboards.tools import fingerprint
from ....llm_tools.base import MAX_LIMIT, AbstractSpookTool, ToolGroup, error
from ....ui_helpers.managing import async_get_storage_collection
from ....ui_helpers.writing import (
    ENTITY_ID_DESCRIPTION,
    Helper,
    async_lookup,
    async_used_by,
    writing,
)
from ....usage.finding import dashboards_not_read

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

_NOT_WHAT_WAS_SHOWN: Final = (
    "The helper, or what uses it, is not what the list with this confirm "
    "token showed: something changed since, or the token is of another "
    "list. Nothing was deleted. List again without confirm, show the person "
    "that list, and confirm with its token."
)


def _stored(hass: HomeAssistant, helper: Helper) -> str | None:
    """Return a hash of what the helper is stored as now, None once it is gone.

    Its item in the storage collection, or its config entry: what a save
    in the UI changes, so a confirm of an older list is turned down.
    """
    if helper.entry is not None:
        if (
            entry := hass.config_entries.async_get_entry(helper.entry.entry_id)
        ) is None:
            return None
        return fingerprint([entry.title, dict(entry.data), dict(entry.options)])

    collection = async_get_storage_collection(hass, helper.integration)
    if (item_id := helper.item_id) is None or item_id not in collection.data:
        return None
    return fingerprint(collection.data[item_id])


async def _async_delete(
    hass: HomeAssistant, helper: Helper, seen: str | None
) -> str | None:
    """Delete the helper that was looked up, and return why not, None if it was.

    By what it is stored as, never by its entity ID: the usages were looked
    up in between, and an entity ID can move to another helper meanwhile.
    A UI helper goes from its storage collection, the way Spook's delete
    action removes it, a helper with an integration of its own by removing
    its config entry. Both are checked to still be what the list showed
    right before, with nothing awaited in between.
    """
    if seen is None or _stored(hass, helper) != seen:
        return _NOT_WHAT_WAS_SHOWN

    try:
        if helper.entry is not None:
            await hass.config_entries.async_remove(helper.entry.entry_id)
            return None

        collection = async_get_storage_collection(hass, helper.integration)
        await collection.async_delete_item(helper.item_id)
    except HomeAssistantError as err:
        return f"{helper.entity_id} could not be deleted: {err}"
    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Remove one helper, after showing what uses it."""

    domain = DOMAIN
    name = "spook__delete_helper"
    group = ToolGroup.AUTOMATIONS
    icon = "mdi:tools"
    title = "Delete a helper"
    description = (
        "Remove one helper made in the UI, with all of its entities, or a "
        "person or a tag. Use it when someone wants to delete or remove a "
        "helper, like an input_boolean, counter, timer, template sensor or "
        "group. For an automation, script or scene, use spook__delete_config "
        "instead. A person's user account stays. Two steps: without "
        "confirm it deletes nothing, and returns the helper and every "
        "automation, script, scene, dashboard and helper that uses it, "
        "naming any dashboard it could not read, with a confirm token. Show "
        "that to the person. Only after they agree, call again with confirm "
        "set to that token. It refuses when anything in the list changed "
        "since. Anything that used the helper then points at something that "
        "is not there. A helper from YAML is left alone: only the YAML can "
        "remove it."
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
                    "The confirm token of the list the person saw and agreed "
                    "to, to delete it. Left out, it only lists."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Show what uses the helper, or delete it when that is confirmed."""
        confirm: str | None = args.get("confirm")

        # Looked up again on the confirming call, right before the delete:
        # what the person agreed to may have changed in between.
        async with writing(hass):
            if isinstance(
                helper := await async_lookup(hass, args["entity_id"]), ToolResult
            ):
                return helper

            described = helper.as_dict(hass)
            seen = _stored(hass, helper)
            unreadable: set[str] = set()
            used_by = await async_used_by(
                hass, helper.entity_ids(hass), unreadable_dashboards=unreadable
            )
            usages: dict[str, Any] = {
                "used_by_total": len(used_by),
                "used_by": used_by[:MAX_LIMIT],
            }

            # A dashboard that would not load was not read: said, so the
            # person does not take the list for all of it.
            if not_read := dashboards_not_read(unreadable):
                usages["not_looked_at"] = list(not_read)

            # A confirm only deletes what the person saw, so a list too
            # long to show gets no token.
            if len(used_by) > MAX_LIMIT:
                return ToolResult(
                    data={
                        "action": "nothing_deleted",
                        **described,
                        **usages,
                        "next": (
                            f"{len(used_by)} places use it, more than the "
                            f"{MAX_LIMIT} one answer can show. A confirm "
                            "only deletes what the person saw. Delete it "
                            "on the helpers page under Settings instead."
                        ),
                    }
                )

            # Everything the list shows, and what it is now, in short.
            token = fingerprint([described, usages, seen])
            if confirm is None:
                return ToolResult(
                    data={
                        "action": "nothing_deleted",
                        **described,
                        **usages,
                        "confirm": token,
                        "next": (
                            "Show the person the helper and what uses it. "
                            "Only when they agree, call again with confirm "
                            "set to this confirm token."
                        ),
                    }
                )
            if confirm != token:
                return error(_NOT_WHAT_WAS_SHOWN)

            if (failure := await _async_delete(hass, helper, seen)) is not None:
                return error(failure)

        return ToolResult(data={"action": "deleted", **described, **usages})
