"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import CONF_ENTITY_ID
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....helper_writing import (
    ENTITY_ID_DESCRIPTION,
    Helper,
    async_lookup,
    async_used_by,
    caller,
    writing,
)
from ....llm_tools import DEFAULT_LIMIT, AbstractSpookTool, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


async def _async_delete(
    hass: HomeAssistant, helper: Helper, llm_context: LLMContext
) -> str | None:
    """Delete the helper, and return why that failed, None when it did not.

    A UI helper goes through Spook's own delete action for its domain, a
    helper with an integration of its own by removing its config entry.
    """
    try:
        if helper.entry is not None:
            await hass.config_entries.async_remove(helper.entry.entry_id)
        else:
            await hass.services.async_call(
                helper.integration,
                "delete",
                {CONF_ENTITY_ID: helper.entity_id},
                blocking=True,
                context=caller(llm_context),
            )
    except (HomeAssistantError, probatio.Invalid) as err:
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
        "Remove one helper made in the UI, with all of its entities. Two "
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
            used_by = await async_used_by(hass, helper.entity_ids(hass))
            usages = {
                "used_by_total": len(used_by),
                "used_by": used_by[:DEFAULT_LIMIT],
            }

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

            if (failure := await _async_delete(hass, helper, llm_context)) is not None:
                return error(f"{helper.entity_id} could not be deleted: {failure}")

        return ToolResult(data={"action": "deleted", **described, **usages})
