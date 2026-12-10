"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.marketplace.const import DOMAIN
from homeassistant.components.marketplace.enums import RepositoryCategory
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import DEFAULT_LIMIT, MAX_LIMIT, READ_ONLY, ToolGroup, error
from ....llm_tools.marketplace import CATEGORIES, AbstractSpookMarketplaceTool, row
from ....search.marketplace_search import Candidate, search, short_description
from ....search.word_matching import has_words

if TYPE_CHECKING:
    from homeassistant.components.marketplace.base import MarketplaceManager
    from homeassistant.components.marketplace.repositories.base import Repository
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


def _candidate(repository: Repository) -> Candidate:
    """Return what the search needs to know of a repository."""
    data = repository.data
    return Candidate(
        key=data.id,
        full_name=data.full_name,
        name=repository.display_name,
        category=data.category,
        description=data.description or "",
        topics=tuple(data.topics),
        authors=tuple(data.authors),
        domain=data.domain if data.category == RepositoryCategory.INTEGRATION else None,
        installed=data.installed,
        hidden=data.hide,
        stars=data.stargazers_count,
        downloads=data.downloads,
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookMarketplaceTool):
    """Search the Marketplace's catalog."""

    domain = DOMAIN
    name = "spook__marketplace_search"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:store-search-outline"
    title = "Search the Marketplace"
    description = (
        "Search Home Assistant's Marketplace for custom integrations, "
        "dashboard cards and resources, themes and templates to install. Use "
        "it when someone asks for a custom card, integration or theme, whether "
        "one exists for their device or service, or what HACS has for "
        "something. For apps (formerly add-ons), use spook__app_search "
        "instead. Looks in names, owner/name, descriptions, topics, authors "
        "and integration domains; well matched and much used comes first. Name "
        "the kind in words, like 'mushroom card', 'nord theme' or 'alarm "
        "integration'. Send the same wish in a few phrasings at once: a short "
        "one next to a longer one, a synonym, the English term. Use "
        "spook__marketplace_info next for the details of one result, and "
        "spook__marketplace_install to install it."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "queries",
                description=(
                    "One to five phrasings of the same wish, like "
                    "['zigbee', 'zigbee2mqtt'] or ['weather card', 'forecast']. "
                    "A repository matches when every word of one phrasing "
                    "matches. A word of four letters or more also matches "
                    "the start of a longer one, and words like 'home "
                    "assistant' or 'for' may be left unmatched."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=5)),
            probatio.Optional(
                "category",
                description=(
                    "Only this kind: 'integration', 'plugin' (dashboard cards "
                    "and resources), 'theme' or 'template'."
                ),
            ): probatio.In(CATEGORIES),
            probatio.Optional(
                "installed",
                description=(
                    "True for only what is installed, false for only what is not."
                ),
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
        """Search the catalog.

        What the Marketplace's panel lists: the categories it has turned on,
        and only repositories it has fetched the details of. The catalog is
        thousands of repositories, so the ranking runs off the event loop.
        """
        queries: list[str] = args["queries"]
        if not has_words(queries):
            return error(
                "The queries hold no words to search for. Send a word or two, "
                "like 'zigbee' or 'weather card'."
            )

        listed = {
            repository.data.id: repository
            for repository in marketplace.repositories.list_all
            if repository.data.category in marketplace.common.categories
            and repository.data.last_fetched
        }
        # Read here, as the Marketplace changes its repositories on the loop.
        candidates = [_candidate(repository) for repository in listed.values()]
        found = await hass.async_add_executor_job(
            lambda: search(
                candidates,
                queries,
                category=args.get("category"),
                installed=args.get("installed"),
            )
        )

        if not found:
            return ToolResult(
                data={
                    "total": 0,
                    "repositories": [],
                    "hint": (
                        "Nothing matched. Try fewer words, other words, or "
                        "the English term, or leave out the category."
                    ),
                    # Not in the catalog is not the end: a repository the
                    # user knows of can still be added, when they ask.
                    "next": (
                        "Not in the catalog at all? Ask the user for its "
                        "GitHub repository: spook__marketplace_add_repository "
                        "adds one they name."
                    ),
                }
            )

        repositories = [listed[candidate.key] for candidate in found]
        return ToolResult(
            data={
                "total": len(repositories),
                "repositories": [
                    {
                        **row(repository),
                        "description": short_description(
                            repository.data.description or ""
                        ),
                        "stars": repository.data.stargazers_count,
                    }
                    for repository in repositories[: args["limit"]]
                ],
            }
        )
