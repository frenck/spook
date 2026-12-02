"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.components.input_datetime import valid_initial
from homeassistant.const import CONF_ID
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....helper_collections import async_get_storage_collection
from ....helper_flows import FlowFinished, async_walk_flow
from ....helper_writing import ENTITY_ID_DESCRIPTION, Helper, async_lookup, writing
from ....llm_tools import AbstractSpookTool, error

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# What a helper needs that its collection does not check before storing,
# the same checks Spook's create actions run. A date and time helper with an
# initial value that does not parse is stored, and then fails to load.
_CHECKS_THE_COLLECTION_SKIPS: dict[
    str, tuple[Callable[[dict[str, Any]], dict[str, Any]], ...]
] = {"input_datetime": (valid_initial,)}


async def _async_update_ui_helper(
    hass: HomeAssistant, helper: Helper, item_id: str, options: dict[str, Any]
) -> ToolResult:
    """Change a UI helper in its storage collection, as its settings dialog does.

    Home Assistant replaces the whole stored helper with what it is given,
    the way the dialog sends every field. So the change goes on top of what
    is stored: renaming a schedule keeps its time blocks, a counter its step.
    The collection checks the result as a whole, like a minimum above the
    maximum. The entity ID stays what it is.
    """
    if CONF_ID in options:
        return error("The ID a helper is stored by cannot change. Nothing changed.")

    try:
        collection = async_get_storage_collection(hass, helper.integration)
        before = dict(collection.data[item_id])
        changed = {
            key: value for key, value in before.items() if key != CONF_ID
        } | options
        for validator in _CHECKS_THE_COLLECTION_SKIPS.get(helper.integration, ()):
            changed = validator(changed)
        after = await collection.async_update_item(item_id, changed)
    except probatio.Invalid as err:
        return error(f"Home Assistant did not take the change: {err}. Nothing changed.")
    except (HomeAssistantError, KeyError, ValueError) as err:
        return error(f"The helper could not be changed: {err}. Nothing changed.")

    return ToolResult(
        data={
            "action": "updated",
            **helper.as_dict(hass),
            "changed": sorted(
                key
                for key in set(before) | set(after)
                if before.get(key) != after.get(key)
            ),
        }
    )


async def _async_update_config_entry_helper(
    hass: HomeAssistant, helper: Helper, options: dict[str, Any], menu: list[str]
) -> ToolResult:
    """Change a helper with its integration's own options flow.

    Every field not given keeps what it has, the way the options dialog
    shows it filled in with the current settings.
    """
    entry = helper.entry
    if entry is None or not entry.supports_options:
        return error(
            f"{helper.entity_id} is a {helper.integration} helper without "
            "settings to change after it is made. Nothing changed."
        )

    before = dict(entry.options)
    try:
        result = await hass.config_entries.options.async_init(entry.entry_id)
    except HomeAssistantError as err:
        return error(f"The options of {helper.entity_id} could not open: {err}")

    outcome = await async_walk_flow(
        hass.config_entries.options, result, options, menu, keep_current=True
    )
    if not isinstance(outcome, FlowFinished):
        return outcome

    after = entry.options
    updated: dict[str, Any] = {
        "action": "updated",
        **helper.as_dict(hass),
        "changed": sorted(
            key for key in set(before) | set(after) if before.get(key) != after.get(key)
        ),
    }
    if outcome.ignored:
        updated["ignored"] = outcome.ignored
    return ToolResult(data=updated)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Change the settings of one helper."""

    domain = DOMAIN
    name = "spook__update_helper"
    title = "Update a helper"
    description = (
        "Change the settings of one helper made in the UI: a toggle, "
        "number, counter, timer or other, or a helper with an integration of "
        "its own, like a template, group or derivative. Only what is given "
        "in options changes, and Home Assistant checks it. The entity ID "
        "never changes. When the settings of a helper ask for a field that "
        "is missing or wrong, nothing changes and the fields come back, to "
        "ask the person. A helper from YAML is left alone: only the YAML can "
        "change it."
    )
    prompt_hint = (
        "Use spook__update_helper to change the settings of a helper, with "
        "only what the person asked to change."
    )
    # Only what is given changes, and the same change twice is the same helper.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required("entity_id", description=ENTITY_ID_DESCRIPTION): str,
            probatio.Required(
                "options",
                description=(
                    "What to change, by field, like {'max': 30} or "
                    "{'state': '{{ ... }}'}."
                ),
            ): dict,
            probatio.Optional(
                "menu",
                description="What to pick from each menu the settings show, in order.",
                default=[],
            ): [str],
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Change the helper with what Home Assistant changes that kind with."""
        if not args["options"]:
            return error("Nothing to change: give at least one field in options.")

        # Looked up under the lock, right before the change, so a helper
        # removed meanwhile is not written to.
        async with writing(hass):
            if isinstance(
                helper := await async_lookup(hass, args["entity_id"]), ToolResult
            ):
                return helper

            if helper.item_id is not None:
                return await _async_update_ui_helper(
                    hass, helper, helper.item_id, args["options"]
                )

            return await _async_update_config_entry_helper(
                hass, helper, args["options"], args["menu"]
            )
