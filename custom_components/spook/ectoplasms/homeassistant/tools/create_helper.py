"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.config_entries import SOURCE_USER
from homeassistant.const import CONF_ENTITY_ID
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import ToolAnnotations, ToolResult
from homeassistant.loader import IntegrationNotFound, async_get_integration

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....ui_helpers.flows import FlowFinished, async_walk_flow
from ....ui_helpers.writing import (
    CONFIG_ENTRY,
    UI,
    UI_HELPER_DOMAINS,
    action_fields,
    caller,
    writing,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


async def _async_create_ui_helper(
    hass: HomeAssistant, domain: str, options: dict[str, Any], llm_context: LLMContext
) -> ToolResult:
    """Make a helper with Spook's own create action for its domain.

    The same action an automation would call, with its checks: the fields
    Home Assistant takes, an entity ID that is free, a helper that is not
    left behind half made.
    """
    if not hass.services.has_service(domain, "create"):
        return error(
            f"Spook's {domain}.create action is not there: the {domain} "
            "integration is not loaded. Nothing was made."
        )

    try:
        response = await hass.services.async_call(
            domain,
            "create",
            options,
            blocking=True,
            context=caller(llm_context),
            return_response=True,
        )
    except probatio.Invalid as err:
        return ToolResult(
            data={
                "error": f"Home Assistant did not take it: {err}. Nothing was made.",
                "fields": action_fields(hass, domain, "create"),
            },
            error=True,
        )
    except HomeAssistantError as err:
        return error(f"The helper could not be made: {err}")

    entity_id = (response or {}).get(CONF_ENTITY_ID)
    registry_entry = (
        er.async_get(hass).async_get(entity_id) if isinstance(entity_id, str) else None
    )
    return ToolResult(
        data={
            "action": "created",
            "helper": domain,
            "source": UI,
            "entity_ids": [entity_id] if entity_id else [],
            "collection_id": None
            if registry_entry is None
            else registry_entry.unique_id,
        }
    )


async def _async_create_config_entry_helper(
    hass: HomeAssistant, domain: str, options: dict[str, Any], menu: list[str]
) -> ToolResult:
    """Make a helper with its integration's own config flow."""
    try:
        result = await hass.config_entries.flow.async_init(
            domain, context={"source": SOURCE_USER}
        )
    except HomeAssistantError as err:
        return error(f"The flow of {domain} could not start: {err}")

    outcome = await async_walk_flow(
        hass.config_entries.flow, result, options, menu, keep_current=False
    )
    if not isinstance(outcome, FlowFinished):
        return outcome

    entry = outcome.result.get("result")
    entry_id = getattr(entry, "entry_id", None)
    entity_ids = sorted(
        registry_entry.entity_id
        for registry_entry in er.async_entries_for_config_entry(
            er.async_get(hass), entry_id or ""
        )
    )

    created: dict[str, Any] = {
        "action": "created",
        "helper": domain,
        "source": CONFIG_ENTRY,
        "config_entry_id": entry_id,
        "title": outcome.result.get("title"),
        "entity_ids": entity_ids,
    }
    if outcome.ignored:
        created["ignored"] = outcome.ignored
    return ToolResult(data=created)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Make a helper, any kind, in one call."""

    domain = DOMAIN
    name = "spook__create_helper"
    group = ToolGroup.AUTOMATIONS
    icon = "mdi:tools"
    title = "Create a helper"
    description = (
        "Make a helper, the way Settings > Devices & services > Helpers "
        "does. Use it when someone wants to add or make a helper, like an "
        "input_boolean, input_number, input_select, counter, timer, "
        "schedule, template sensor or group, or a person or tag. To find "
        "which helper fits a need, use spook__suggest_helper first. "
        "A toggle, number, text, dropdown, date and time, button, "
        "counter, timer or schedule takes its fields in options, like "
        "{'name': 'Guest mode'}. So does a person, with 'person' as helper, "
        "and a tag, with 'tag'. A helper with an integration of its own, "
        "like template, group, derivative, min_max, utility_meter, "
        "threshold, trend, switch_as_x, or Spook's "
        "spook_attribute_as_sensor, spook_calibration, spook_count, "
        "spook_inverse, spook_read_only, spook_recurring_task and "
        "spook_time_in_state, "
        "runs through its own setup "
        "steps: pick from its menus with menu, like ['sensor'] for a "
        "template sensor, and give the fields of its forms in options. "
        "Home Assistant checks every step. When a menu choice or a required "
        "field is missing, nothing is made and the step comes back with its "
        "fields, to ask the person. Returns the entity IDs made."
    )
    prompt_hint = (
        "Use spook__create_helper to make a helper, and ask the person for "
        "every field it says is missing instead of guessing."
    )
    # Asked twice, it makes two.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "helper",
                description=(
                    "What kind of helper, by its integration: like "
                    "'input_boolean', 'counter', 'timer', 'template', 'group' "
                    "or 'spook_calibration'."
                ),
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "options",
                description=(
                    "The fields, like {'name': 'Guest mode', 'icon': "
                    "'mdi:account-multiple'}. A field of a section goes in an "
                    "object under the name of that section."
                ),
                default={},
            ): dict,
            probatio.Optional(
                "menu",
                description=(
                    "What to pick from each menu the setup shows, in order, "
                    "like ['sensor'] for a template sensor."
                ),
                default=[],
            ): [str],
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Make the helper with what Home Assistant makes that kind with."""
        domain = args["helper"].strip().lower()

        async with writing(hass):
            if domain in UI_HELPER_DOMAINS:
                return await _async_create_ui_helper(
                    hass, domain, args["options"], llm_context
                )

            try:
                integration = await async_get_integration(hass, domain)
            except IntegrationNotFound:
                return error(
                    f"There is no integration {domain!r}. Give the domain of "
                    "a helper, like 'input_boolean' or 'template'."
                )

            if integration.integration_type != "helper" or not integration.config_flow:
                return error(
                    f"{domain} is not a helper that can be set up from the "
                    "UI, so this tool cannot make one. Nothing was made."
                )

            return await _async_create_config_entry_helper(
                hass, domain, args["options"], args["menu"]
            )
