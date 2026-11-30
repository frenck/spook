"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.marketplace.const import DOMAIN
from homeassistant.components.marketplace.utils.storage import async_load_from_storage
from homeassistant.helpers.llm import ToolResult

from ....llm_tools import DEFAULT_LIMIT, MAX_LIMIT, READ_ONLY
from ....marketplace_tools import AbstractSpookMarketplaceTool, resolve

if TYPE_CHECKING:
    from homeassistant.components.marketplace.base import MarketplaceManager
    from homeassistant.components.marketplace.repositories.base import Repository
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


def _installed(marketplace: MarketplaceManager, full_name: str) -> Repository | None:
    """Return the repository of that name when it is installed here.

    Also when it was renamed on GitHub since: a warning keeps the name it
    was given under, and what is installed goes by the new one.
    """
    repository = resolve(marketplace, full_name)
    if repository is None or not repository.data.installed:
        return None
    return repository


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

        The Marketplace looks a critical repository up by the name in the
        list. One renamed since is installed under its new name, so it is
        neither removed nor stored. Here it is found, and told with the
        name it goes by now.
        """
        records = {
            record["repository"]: record
            for record in await async_load_from_storage(hass, "critical") or []
        }
        for fetched in marketplace.critical_repositories:
            if fetched["repository"] not in records and _installed(
                marketplace, fetched["repository"]
            ):
                records[fetched["repository"]] = {**fetched, "acknowledged": False}

        flagged: list[JsonObjectType] = []
        for full_name, record in records.items():
            repository = _installed(marketplace, full_name)
            acknowledged = record.get("acknowledged", True)
            if acknowledged and repository is None:
                continue

            warning: JsonObjectType = {
                "repository": full_name,
                "reason": record.get("reason"),
                "link": record.get("link"),
                "installed": repository is not None,
                "acknowledged": acknowledged,
            }
            if repository is not None and repository.data.full_name != full_name:
                warning["installed_as"] = repository.data.full_name
            flagged.append(warning)
        return flagged

    @staticmethod
    def _removed(marketplace: MarketplaceManager) -> list[JsonObjectType]:
        """Return the installed repositories the catalog removed.

        As the `marketplace/repositories/removed` command lists them: not
        the ones the user chose to ignore. Only the installed ones, as the
        Marketplace forgets the others, and not the critical ones, which are
        listed apart.

        Ignoring one stores the name the repository goes by then. So one
        renamed since it was removed is ignored under its new name, and
        both are looked at.
        """
        ignored = marketplace.common.ignored_repositories
        flagged: list[JsonObjectType] = []
        for removed in marketplace.repositories.list_removed:
            if (
                removed.repository is None
                or removed.repository in ignored
                or removed.removal_type == "critical"
            ):
                continue

            repository = _installed(marketplace, removed.repository)
            if repository is None or repository.data.full_name in ignored:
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
