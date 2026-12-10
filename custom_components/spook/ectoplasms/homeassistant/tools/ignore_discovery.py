"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.config_entries import (
    SOURCE_IGNORE,
    ConfigFlowContext,
    ConfigFlowResult,
)
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import (
    AbstractSpookTool,
    ToolGroup,
    conversation_language,
    error,
)
from ....llm_tools.config_entries import async_flow_title, find_flow, is_discovery

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

_NOTHING: Final = "Nothing was ignored."


def _refusal(flow: ConfigFlowResult) -> str | None:
    """Return why this flow cannot be ignored, or None when it can."""
    domain = flow["handler"]
    if not is_discovery(flow):
        return (
            f"That flow of {domain} is not a discovery, it is a "
            f"{flow['context'].get('source')} flow. Only a discovery can "
            f"be ignored. {_NOTHING}"
        )

    # What the ignored entry is matched on when it is found again.
    # Home Assistant offers no Ignore without one either.
    if not flow["context"].get("unique_id"):
        return (
            f"This discovery of {domain} does not say which device it is, "
            "so there is nothing to recognize it by later, and the UI "
            f"offers no Ignore for it either. {_NOTHING}"
        )
    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Ignore one discovered device or service, like Ignore on its card."""

    domain = DOMAIN
    name = "spook__ignore_discovery"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "mdi:radar"
    title = "Ignore a discovery"
    description = (
        "Ignore one discovered device or service, like Ignore on its card "
        "under Discovered in Settings, Devices & services. Use it when "
        "someone wants to hide, dismiss or stop seeing a discovered device "
        "or service that Home Assistant keeps offering to set up. Home Assistant "
        "keeps an ignored entry for it, so it stops offering it, also after "
        "a restart. Only a discovery can be ignored, not a reauthentication. "
        "config__get_flows_in_progress gives the flow_id. "
        "spook__unignore_discovery undoes it."
    )
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "flow_id",
                description=(
                    "The flow_id of the discovery, the short one "
                    "config__get_flows_in_progress gives or the full one."
                ),
            ): probatio.All(str, probatio.Length(min=1)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Ignore the discovery the way the UI does."""
        flow_id = args["flow_id"].strip()

        if (flow := find_flow(hass, flow_id)) is None:
            return error(
                f"There is no discovery {flow_id}, or that short ID fits more "
                "than one. It may have been set up or ignored already. "
                f"config__get_flows_in_progress lists them. {_NOTHING}"
            )

        if (refusal := _refusal(flow)) is not None:
            return error(refusal)

        domain = flow["handler"]
        unique_id = flow["context"]["unique_id"]

        title = await async_flow_title(
            hass, flow, conversation_language(hass, llm_context)
        )

        # The discovery may have been set up while the title was looked up.
        # Home Assistant replaces an entry with the same unique ID by the
        # ignored one, and that would take the set up one's devices and
        # entities along. So a last look, with nothing awaited until the
        # ignore starts.
        existing = hass.config_entries.async_entry_for_domain_unique_id(
            domain, unique_id
        )
        if find_flow(hass, flow["flow_id"]) is None or existing is not None:
            return error(
                f"{title} was set up or ignored just now, while Spook looked "
                f"at it. config__get_config_entries shows it. {_NOTHING}"
            )

        # Like the UI: the discovery key goes along, so stopping to ignore
        # it later has Home Assistant look for it again.
        context = ConfigFlowContext(source=SOURCE_IGNORE)
        if "discovery_key" in flow["context"]:
            context["discovery_key"] = flow["context"]["discovery_key"]

        try:
            result = await hass.config_entries.flow.async_init(
                domain, context=context, data={"unique_id": unique_id, "title": title}
            )
        except HomeAssistantError as err:
            return error(f"{title} could not be ignored: {err}")

        if result["type"] is not FlowResultType.CREATE_ENTRY:
            return error(
                f"{domain} would not ignore {title}: "
                f"{result.get('reason', result['type'])}. {_NOTHING}"
            )

        entry = result["result"]
        return ToolResult(
            data={
                "action": "ignored",
                "integration": domain,
                "title": title,
                "entry_id": entry.entry_id,
            }
        )
