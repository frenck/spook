"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.marketplace.const import DOMAIN
from homeassistant.components.marketplace.exceptions import (
    AppRepositoryError,
    CoreRepositoryError,
    MarketplaceError,
)
from homeassistant.components.marketplace.utils.regex import (
    extract_repository_from_url,
)
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import ToolGroup, error
from ....llm_tools.marketplace import (
    CATEGORIES,
    AbstractSpookMarketplaceTool,
    core_message,
    failure,
    row,
)

if TYPE_CHECKING:
    from homeassistant.components.marketplace.base import MarketplaceManager
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


def _refused(exception: MarketplaceError, repository: str) -> ToolResult:
    """Return why the Marketplace will not take a repository.

    The same answers its commands give: Home Assistant itself and app
    repositories by their own message, anything else as a failed add.
    """
    if isinstance(exception, CoreRepositoryError):
        return error(core_message("core_repository"))
    if isinstance(exception, AppRepositoryError):
        return error(core_message("app_repository", {"repository": repository}))
    return failure(exception, "add_failed", {"repository": repository})


async def _async_detected_category(
    marketplace: MarketplaceManager, repository: str
) -> str | ToolResult:
    """Return the one category a repository holds, or why there is not one.

    As the `marketplace/repositories/detect` command finds out for the
    panel. A repository can hold more than one kind, and which one to add
    it as is then up to the user.
    """
    try:
        detected = await marketplace.async_detect_categories(repository)
    except MarketplaceError as exception:
        return _refused(exception, repository)

    if not detected:
        return error(f"{repository} holds nothing the Marketplace can install.")

    if len(detected) > 1:
        return error(
            f"{repository} holds more than one kind of thing to install: "
            f"{', '.join(sorted(map(str, detected)))}. Ask the user which one, "
            "and call this tool again with that category."
        )

    return str(detected[0])


def _not_added(marketplace: MarketplaceManager, repository: str) -> ToolResult:
    """Return why the Marketplace registered nothing, as far as it is known."""
    if repository in marketplace.common.archived_repositories:
        return error(core_message("repository_archived", {"repository": repository}))

    if renamed := marketplace.common.renamed_repositories.get(repository):
        return error(
            f"{repository} is called {renamed} on GitHub now. Add it by that "
            "name instead."
        )

    return error(
        f"The Marketplace did not add {repository}. Check the Home Assistant "
        "logs for why."
    )


async def _async_add(
    marketplace: MarketplaceManager, repository: str, category: str
) -> ToolResult:
    """Add a repository the Marketplace does not have yet, as its command does."""
    if repository in marketplace.common.skip:
        marketplace.common.skip.remove(repository)

    if renamed := marketplace.common.renamed_repositories.get(repository):
        repository = renamed

    if marketplace.repositories.get_by_full_name(repository):
        return error(
            core_message("repository_exists", {"repository": repository})
            + " Use spook__marketplace_info to see it."
        )

    try:
        errors = await marketplace.async_register_repository(
            repository_full_name=repository, category=category
        )
    except MarketplaceError as exception:
        return _refused(exception, repository)

    # All of them are in the log already, the first tells what to fix.
    if errors:
        return failure(errors[0], "add_failed", {"repository": repository})

    # An archived repository, or one renamed on GitHub, is not added, and
    # the Marketplace says nothing about it. What it noted down says why.
    if (added := marketplace.repositories.get_by_full_name(repository)) is None:
        return _not_added(marketplace, repository)

    return ToolResult(
        data={
            "repository": repository,
            "action": "added",
            "category": category,
            "version_before": None,
            "version_after": None,
            "restart_required": False,
            "details": row(added),
        }
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookMarketplaceTool):
    """Add a custom repository to the Marketplace."""

    domain = DOMAIN
    name = "spook__marketplace_add_repository"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:source-repository"
    title = "Add a repository to the Marketplace"
    description = (
        "Add a GitHub repository that is not in the catalog of Home "
        "Assistant's Marketplace, so it can be installed from there. Use it "
        "when someone wants a custom repository, a GitHub link or owner/name, "
        "added to the Marketplace or HACS. Only for a repository the user "
        "named: one nobody reviewed for the catalog. This changes the house, "
        "so only do it when the user asked for it. Check with "
        "spook__marketplace_search first that it is not in the catalog "
        "already, and install it with spook__marketplace_install after. Needs "
        "a GitHub account connected to the Marketplace."
    )
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=True
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "repository",
                description=(
                    "The repository, as owner/name or as its address on GitHub."
                ),
            ): str,
            probatio.Optional(
                "category",
                description=(
                    "What it holds: 'integration', 'plugin' (dashboard cards "
                    "and resources), 'theme' or 'template'. Leave it out to "
                    "have the Marketplace work it out from the repository."
                ),
            ): probatio.In(CATEGORIES),
        }
    )
    requires_accepted_warning = True
    requires_github = True

    @override
    async def _async_run_with(
        self,
        hass: HomeAssistant,
        marketplace: MarketplaceManager,
        args: dict[str, Any],
        llm_context: LLMContext,
    ) -> ToolResult:
        """Add the repository.

        Mirrors the Marketplace's `marketplace/repositories/add` command,
        which is a websocket command and cannot be called: the same checks,
        in the same order. Without a category, it first asks what the
        repository holds, as the `marketplace/repositories/detect` command
        does for the panel.
        """
        if (repository := extract_repository_from_url(args["repository"])) is None:
            return error(
                core_message("invalid_repository", {"repository": args["repository"]})
            )

        if (category := args.get("category")) is None:
            detected = await _async_detected_category(marketplace, repository)
            if isinstance(detected, ToolResult):
                return detected
            category = detected

        if category not in marketplace.common.categories:
            return error(core_message("invalid_category", {"category": category}))

        return await _async_add(marketplace, repository, category)
