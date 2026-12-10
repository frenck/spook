"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.marketplace.const import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import DEFAULT_LIMIT, MAX_LIMIT, READ_ONLY, ToolGroup
from ....llm_tools.marketplace import (
    AbstractSpookMarketplaceTool,
    async_critical_warnings,
    removed_warnings,
)

if TYPE_CHECKING:
    from homeassistant.components.marketplace.base import MarketplaceManager
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookMarketplaceTool):
    """List what the Marketplace warns about."""

    domain = DOMAIN
    name = "spook__marketplace_warnings"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:shield-alert-outline"
    title = "List the Marketplace's warnings"
    description = (
        "List the repositories of Home Assistant's Marketplace that concern "
        "this house and that the Marketplace warns about: critical ones, which "
        "it removes by itself, and installed ones that were removed from its "
        "catalog, with the reason given. Use it when someone asks whether "
        "anything they installed from the Marketplace or HACS is unsafe, a "
        "security risk, abandoned, removed or deprecated. Use "
        "spook__marketplace_uninstall to remove one, if the user asks for "
        "that."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of repositories to return per kind of "
                    f"warning (default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run_with(
        self,
        hass: HomeAssistant,
        marketplace: MarketplaceManager,
        args: dict[str, Any],
        llm_context: LLMContext,
    ) -> ToolResult:
        """List the warnings."""
        critical = await async_critical_warnings(hass, marketplace)
        removed = removed_warnings(marketplace)

        return ToolResult(
            data={
                "critical_total": len(critical),
                "critical": critical[: args["limit"]],
                "removed_total": len(removed),
                "removed": removed[: args["limit"]],
            }
        )
