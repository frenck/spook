"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.marketplace.const import DOMAIN
from homeassistant.components.marketplace.utils.storage import async_load_from_storage
from homeassistant.helpers.llm import ToolResult

from ....llm_tools import DEFAULT_LIMIT, MAX_LIMIT, READ_ONLY
from ....marketplace_tools import AbstractSpookMarketplaceTool

if TYPE_CHECKING:
    from homeassistant.components.marketplace.base import MarketplaceManager
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


def _is_installed(marketplace: MarketplaceManager, full_name: str) -> bool:
    """Return whether the Marketplace has a repository installed here."""
    repository = marketplace.repositories.get_by_full_name(full_name)
    return repository is not None and repository.data.installed


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookMarketplaceTool):
    """List what the Marketplace warns about."""

    domain = DOMAIN
    name = "spook__marketplace_warnings"
    title = "List the Marketplace's warnings"
    description = (
        "List the repositories of Home Assistant's Marketplace that concern "
        "this house and that the Marketplace warns about: critical ones, "
        "which it removes by itself, and installed ones that were removed "
        "from its catalog, with the reason given. Answers 'is anything I "
        "installed unsafe or abandoned'. Use spook__marketplace_uninstall to "
        "remove one, if the user asks for that."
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
        critical = await self._async_critical(hass, marketplace)
        removed = self._removed(marketplace)

        return ToolResult(
            data={
                "critical_total": len(critical),
                "critical": critical[: args["limit"]],
                "removed_total": len(removed),
                "removed": removed[: args["limit"]],
            }
        )

    @staticmethod
    async def _async_critical(
        hass: HomeAssistant, marketplace: MarketplaceManager
    ) -> list[JsonObjectType]:
        """Return the critical repositories that concern this house.

        The Marketplace stores the repositories its catalog marks critical,
        and reads them back for the `marketplace/critical/list` command. One
        that was installed here is removed by the Marketplace and stays
        unacknowledged until someone confirms its repair. One it could not
        remove is not stored at all, so it is tried again: that one is only
        in the critical list it last fetched, and still installed.
        """
        records = {
            record["repository"]: record
            for record in await async_load_from_storage(hass, "critical") or []
        }
        for fetched in marketplace.critical_repositories:
            if fetched["repository"] not in records and _is_installed(
                marketplace, fetched["repository"]
            ):
                records[fetched["repository"]] = {**fetched, "acknowledged": False}

        flagged: list[JsonObjectType] = []
        for full_name, record in records.items():
            installed = _is_installed(marketplace, full_name)
            acknowledged = record.get("acknowledged", True)
            if acknowledged and not installed:
                continue
            flagged.append(
                {
                    "repository": full_name,
                    "reason": record.get("reason"),
                    "link": record.get("link"),
                    "installed": installed,
                    "acknowledged": acknowledged,
                }
            )
        return flagged

    @staticmethod
    def _removed(marketplace: MarketplaceManager) -> list[JsonObjectType]:
        """Return the installed repositories the catalog removed.

        As the `marketplace/repositories/removed` command lists them: not
        the ones the user chose to ignore. Only the installed ones, as the
        Marketplace forgets the others, and not the critical ones, which are
        listed apart.
        """
        flagged: list[JsonObjectType] = []
        for removed in marketplace.repositories.list_removed:
            if (
                removed.repository is None
                or removed.repository in marketplace.common.ignored_repositories
                or removed.removal_type == "critical"
            ):
                continue

            repository = marketplace.repositories.get_by_full_name(removed.repository)
            if repository is None or not repository.data.installed:
                continue

            flagged.append(
                {
                    "repository": repository.data.full_name,
                    "name": repository.display_name,
                    "category": str(repository.data.category),
                    "reason": removed.reason,
                    "link": removed.link,
                    "removal_type": removed.removal_type,
                }
            )
        return sorted(flagged, key=lambda entry: str(entry["repository"]).casefold())
