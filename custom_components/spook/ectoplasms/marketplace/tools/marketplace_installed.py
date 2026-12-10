"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.marketplace.const import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import DEFAULT_LIMIT, MAX_LIMIT, READ_ONLY, ToolGroup
from ....llm_tools.marketplace import (
    CATEGORIES,
    AbstractSpookMarketplaceTool,
    restart_required,
    row,
)

if TYPE_CHECKING:
    from homeassistant.components.marketplace.base import MarketplaceManager
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookMarketplaceTool):
    """List what the Marketplace installed."""

    domain = DOMAIN
    name = "spook__marketplace_installed"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:storefront-check-outline"
    title = "List what the Marketplace installed"
    description = (
        "List what is installed from Home Assistant's Marketplace: custom "
        "integrations, dashboard cards and resources, themes and templates, "
        "each with its installed and available version, whether an update "
        "waits, and whether it waits for a restart. Use it when someone asks "
        "what is installed from the Marketplace or HACS, which custom "
        "integrations or cards they have, or what can be updated or is "
        "outdated. Use spook__marketplace_set_version next to update one. For "
        "updates of Home Assistant, apps and firmware, use spook__list_updates "
        "instead."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "category",
                description=(
                    "Only this kind: 'integration', 'plugin' (dashboard cards "
                    "and resources), 'theme' or 'template'."
                ),
            ): probatio.In(CATEGORIES),
            probatio.Optional(
                "updates_only",
                description="Only what has an update waiting (default: false).",
                default=False,
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of repositories to return "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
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
        """List what is installed, by name.

        Whether an update waits is what the Marketplace's panel and update
        entities say, from what it knows now. Nothing is asked of GitHub.
        """
        installed = sorted(
            (
                repository
                for repository in marketplace.repositories.list_installed
                if args.get("category") in (None, repository.data.category)
                and (not args["updates_only"] or repository.pending_update)
            ),
            key=lambda repository: (
                repository.display_name.casefold(),
                repository.data.full_name.casefold(),
            ),
        )

        return ToolResult(
            data={
                "total": len(installed),
                "updates_available": sum(
                    repository.pending_update for repository in installed
                ),
                "repositories": [
                    {
                        **row(repository),
                        "update_available": repository.pending_update,
                        "restart_required": restart_required(hass, repository),
                    }
                    for repository in installed[: args["limit"]]
                ],
            }
        )
