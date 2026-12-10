"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import ATTR_ENTITY_ID, CONF_ID, CONF_NAME
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....ui_helpers.flows import FlowFinished, async_walk_flow
from ....ui_helpers.managing import (
    async_get_storage_collection,
    async_update_stored_helper,
)
from ....ui_helpers.writing import (
    ENTITY_ID_DESCRIPTION,
    Helper,
    async_lookup,
    caller,
    writing,
)
from ...person.fields import PERSON_FIELDS
from ...tag.fields import TAG_FIELDS

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.helpers.typing import VolDictType

# Kept like a UI helper, with rules of their own on top of their fields:
# a user linked to one person only, the name of a tag kept on its entity.
# Their update action knows those, so that is what changes them, with only
# these fields of theirs.
CHANGED_BY_THEIR_ACTION: dict[str, VolDictType] = {
    "person": PERSON_FIELDS,
    "tag": TAG_FIELDS,
}


def _as_set_up(hass: HomeAssistant, helper: Helper, item_id: str) -> dict[str, Any]:
    """Return a person or tag as it is set up, its name as it shows."""
    stored = dict(async_get_storage_collection(hass, helper.integration).data[item_id])
    entry = er.async_get(hass).async_get(helper.entity_id)
    if helper.integration == "tag" and entry is not None:
        stored[CONF_NAME] = entry.name or entry.original_name
    return stored


async def _async_update_with_action(
    hass: HomeAssistant,
    helper: Helper,
    item_id: str,
    options: dict[str, Any],
    llm_context: LLMContext,
) -> ToolResult:
    """Change a person or a tag with Spook's own update action for it.

    The same action an automation would call, with its checks, as the
    person who asked.
    """
    domain = helper.integration

    # The action is an entity action: an area, a device or a label in its
    # data reaches every person or tag in it, on top of the one asked for.
    fields = sorted(str(marker) for marker in CHANGED_BY_THEIR_ACTION[domain])
    if not_a_field := sorted(set(options) - set(fields)):
        return error(
            "Home Assistant did not take the change: "
            f"{', '.join(not_a_field)} is not a setting of a {domain}, which "
            f"has {', '.join(fields)}. Nothing changed."
        )

    if not hass.services.has_service(domain, "update"):
        return error(
            f"Spook's {domain}.update action is not there: the {domain} "
            "integration is not loaded. Nothing changed."
        )

    # The action reaches the persons and tags that are running. One that is
    # disabled, Home Assistant leaves out, and nothing would be written.
    if hass.data[DATA_INSTANCES][domain].get_entity(helper.entity_id) is None:
        return error(
            f"{helper.entity_id} is disabled, or not loaded, so it cannot be "
            "changed. Enable it first. Nothing changed."
        )

    before = _as_set_up(hass, helper, item_id)
    try:
        await hass.services.async_call(
            domain,
            "update",
            {**options, ATTR_ENTITY_ID: helper.entity_id},
            blocking=True,
            context=caller(llm_context),
        )
    except probatio.Invalid as err:
        return error(f"Home Assistant did not take the change: {err}. Nothing changed.")
    except HomeAssistantError as err:
        return error(f"{helper.entity_id} could not be changed: {err}")

    after = _as_set_up(hass, helper, item_id)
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


async def _async_update_ui_helper(
    hass: HomeAssistant, helper: Helper, item_id: str, options: dict[str, Any]
) -> ToolResult:
    """Change a UI helper in its storage collection, as its settings dialog does.

    The same change the `<domain>.update` actions make: on top of what is
    stored, checked as a whole, the entity ID kept.
    """
    if CONF_ID in options:
        return error("The ID a helper is stored by cannot change. Nothing changed.")

    try:
        before, after = await async_update_stored_helper(
            hass, helper.integration, item_id, options
        )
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
    group = ToolGroup.AUTOMATIONS
    icon = "mdi:tools"
    title = "Update a helper"
    description = (
        "Change the settings of one helper made in the UI: a toggle, "
        "number, counter, timer or other, or a helper with an integration of "
        "its own, like a template, group or derivative. Use it when someone "
        "wants to change, edit or reconfigure a helper, like the maximum of "
        "a counter, the options of a dropdown (input_select) or the duration "
        "of a timer; to make one, use spook__create_helper. Also a person, like "
        "{'user_id': ..., 'device_trackers': [...]}, or the name and "
        "description of a tag. Only what is given "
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

            if helper.item_id is not None and (
                helper.integration in CHANGED_BY_THEIR_ACTION
            ):
                return await _async_update_with_action(
                    hass, helper, helper.item_id, args["options"], llm_context
                )

            if helper.item_id is not None:
                return await _async_update_ui_helper(
                    hass, helper, helper.item_id, args["options"]
                )

            return await _async_update_config_entry_helper(
                hass, helper, args["options"], args["menu"]
            )
