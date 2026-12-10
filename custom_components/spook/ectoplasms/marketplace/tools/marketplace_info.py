"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.marketplace.const import DOMAIN
from homeassistant.components.marketplace.exceptions import (
    GitHubAnonymousRateLimitError,
    GitHubRateLimitError,
    MarketplaceError,
)
from homeassistant.components.marketplace.repositories.base import README_FILENAMES
from homeassistant.components.marketplace.websocket.repositories import (
    repository_summary,
)
from homeassistant.const import Platform
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import ToolGroup
from ....llm_tools.marketplace import (
    AbstractSpookMarketplaceTool,
    failure_message,
    resolve,
    unknown_repository,
)

if TYPE_CHECKING:
    from homeassistant.components.marketplace.base import MarketplaceManager
    from homeassistant.components.marketplace.repositories.base import Repository
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# A readme runs from a few lines to a manual with every option explained.
# This keeps what it opens with, which is what it is and how to set it up,
# at about two thousand tokens.
README_LIMIT = 8000

# Enough to see how often it releases and what changed lately. The notes of
# a release can be a full changelog, the start says what it is about.
RELEASES_LIMIT = 10
RELEASE_NOTES_LIMIT = 600


def _capped(text: str, limit: int) -> tuple[str, bool]:
    """Return the start of a text that fits, and whether anything was cut."""
    if len(text) <= limit:
        return text, False
    return text[:limit], True


def _lists_readme(repository: Repository) -> bool:
    """Return whether the repository has a readme among its files."""
    return any(name in repository.treefiles for name in README_FILENAMES)


def _readme_settled(repository: Repository) -> bool:
    """Return whether the readme is in, or known not to be there.

    Without its files known, a readme that is not there and one that did
    not arrive look the same, and that is not settled.
    """
    if repository.additional_info:
        return True
    return bool(repository.treefiles) and not _lists_readme(repository)


def _readme_not_arrived(repository: Repository) -> str | None:
    """Return what to say when a readme that is there did not arrive.

    The Marketplace hands back an empty readme when its download failed,
    the same as for a repository without one. The files of the repository
    tell them apart: one that lists a readme has one.
    """
    if repository.additional_info or not _lists_readme(repository):
        return None

    return (
        f"The readme of {repository.data.full_name} could not be downloaded "
        "this time. Ask again to try once more."
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookMarketplaceTool):
    """Tell everything about one repository in the Marketplace."""

    domain = DOMAIN
    name = "spook__marketplace_info"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "spook:hacs"
    title = "Show a Marketplace repository"
    description = (
        "Show one repository of Home Assistant's Marketplace in full, as its "
        "page in the Marketplace does: what it is, its versions, whether it is "
        "installed, whether an update waits, and whether it would replace a "
        "built-in integration. Use it when someone asks about one custom "
        "integration, card or theme from the Marketplace or HACS: what it "
        "does, how to set it up, its versions, changelog or release notes. On "
        "request also its readme and its recent releases with their notes, "
        "which are fetched from GitHub. Find the repository with "
        "spook__marketplace_search first."
    )
    annotations = ToolAnnotations(
        read_only=True, destructive=False, idempotent=True, open_world=True
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "repository",
                description=(
                    "The repository, as owner/name like 'frenck/spook', or its "
                    "Marketplace ID."
                ),
            ): str,
            probatio.Optional(
                "include_readme",
                description=(
                    "Also return the readme, for how to set it up (default: false)."
                ),
                default=False,
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Optional(
                "include_releases",
                description=(
                    f"Also return the {RELEASES_LIMIT} most recent releases "
                    "and their notes, for what changed (default: false)."
                ),
                default=False,
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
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
        """Show the repository.

        Mirrors the Marketplace's `marketplace/repository/info` command, with
        two differences. It only goes to GitHub when the readme is asked
        for, which is what that trip is for. And it leaves the repository's
        new mark alone: that says a person has not looked at it yet, and a
        model reading it is not that person.
        """
        if (repository := resolve(marketplace, args["repository"])) is None:
            return unknown_repository(args["repository"])

        readme_error = None
        # The Marketplace's own page marks a repository as fetched when its
        # readme did not arrive too. So that mark alone is not taken for it.
        if args["include_readme"] and not (
            repository.updated_info and _readme_settled(repository)
        ):
            readme_error = await self._async_refresh(repository)

        data: JsonObjectType = {
            "repository": repository.data.full_name,
            **repository_summary(marketplace, repository),
            "beta": repository.data.show_beta,
            "default_branch": repository.data.default_branch,
            "issues": repository.data.open_issues,
            "versions": list(repository.data.published_tags),
            "ref": repository.ref,
            "replaces_built_in": await repository.async_replaces_built_in(),
            "selected_tag": repository.data.selected_tag,
            "update_entity_id": er.async_get(hass).async_get_entity_id(
                Platform.UPDATE, DOMAIN, repository.data.id
            ),
            "version_or_commit": repository.display_version_or_commit,
        }

        if args["include_readme"]:
            data["readme"], data["readme_truncated"] = _capped(
                repository.additional_info or "", README_LIMIT
            )
            if readme_error is not None:
                data["readme_error"] = readme_error

        if args["include_releases"]:
            data.update(await self._async_releases(repository))

        return ToolResult(data=data)

    @staticmethod
    async def _async_refresh(repository: Repository) -> str | None:
        """Fetch the repository from GitHub, its readme with it.

        As the info command does it. Out of requests, it shows what is known
        and tries the readme alone, which is no request to GitHub's API.
        Returns why it failed, or None when it did not.

        One difference: the command marks a failed fetch as done, so its
        page does not ask again on every visit. Here a failure is said, and
        the next call tries again, so a model can tell a readme that could
        not be fetched from one that is not there.

        That goes for a readme that did not arrive too, on either way of
        fetching it.
        """
        try:
            await repository.update_repository(ignore_issues=True, force=True)
        except GitHubAnonymousRateLimitError:
            repository.logger.debug("%s Rate limited", repository.string)
            if not repository.additional_info:
                repository.additional_info = (
                    await repository.async_get_readme_contents()
                )
            return _readme_not_arrived(repository)
        except MarketplaceError as exception:
            # As the Marketplace logs it: what went wrong, no traceback.
            repository.logger.error(  # noqa: TRY400
                "%s %s", repository.string, exception
            )
            return failure_message(
                exception, "refresh_failed", {"repository": repository.data.full_name}
            )

        if _readme_settled(repository):
            repository.updated_info = True
        return _readme_not_arrived(repository)

    @staticmethod
    async def _async_releases(repository: Repository) -> JsonObjectType:
        """Return the recent releases, or why there are none to show.

        As the releases command gets them. A failure here leaves the rest of
        the answer standing, so it is told rather than returned as an error.
        """
        try:
            releases = await repository.async_get_releases()
        except MarketplaceError as exception:
            # A rate limit is expected, and says nothing about the repository.
            if not isinstance(exception, GitHubRateLimitError):
                repository.logger.exception(
                    "Could not get the releases for %s", repository.string
                )
            return {
                "releases": [],
                "releases_error": failure_message(
                    exception,
                    "releases_failed",
                    {"repository": repository.data.full_name},
                ),
            }

        shown = []
        for release in releases[:RELEASES_LIMIT]:
            notes, truncated = _capped(release.body or "", RELEASE_NOTES_LIMIT)
            shown.append(
                {
                    "tag": release.tag_name,
                    "name": release.name,
                    "published_at": release.published_at,
                    "prerelease": bool(release.prerelease),
                    "notes": notes,
                    "notes_truncated": truncated,
                }
            )

        if not shown:
            return {
                "releases": [],
                "releases_total": 0,
                "releases_note": (
                    "It has no releases on GitHub. The Marketplace installs it "
                    "from its default branch."
                ),
            }

        return {"releases": shown, "releases_total": len(releases)}
