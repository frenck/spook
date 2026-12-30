"""Spook - Your homie. What the tools about the Marketplace share.

Home Assistant's Marketplace installs custom integrations, dashboard
resources, themes and templates from GitHub. Its panel talks to it over
websocket commands, and these tools do what those commands do: through the
Marketplace itself, with its own checks, in the same order. Kept here rather
than in one of the tools, so none of them imports another.
"""

from __future__ import annotations

from abc import abstractmethod
from typing import TYPE_CHECKING, Any, override

from homeassistant.components.marketplace.base import async_get_marketplace
from homeassistant.components.marketplace.const import (
    DOMAIN as MARKETPLACE_DOMAIN,
    SIGNAL_REPOSITORY_INSTALLED,
)
from homeassistant.components.marketplace.enums import RepositoryCategory
from homeassistant.components.marketplace.exceptions import (
    GitHubRateLimitError,
    MarketplaceError,
    ReplacesBuiltInNotConfirmedError,
    RepositoryBusyError,
)
from homeassistant.components.marketplace.utils.regex import (
    extract_repository_from_url,
)
from homeassistant.components.marketplace.utils.storage import async_load_from_storage
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.llm import ToolResult
from homeassistant.helpers.translation import async_get_exception_message

from ..const import DOMAIN
from .base import AbstractSpookTool, error

if TYPE_CHECKING:
    from homeassistant.components.marketplace.base import MarketplaceManager
    from homeassistant.components.marketplace.repositories.base import Repository
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

CATEGORIES = tuple(str(category) for category in RepositoryCategory)

# Spook, as the Marketplace knows it. Removing it is removing the code that
# runs the tool doing the removing.
_SPOOK_REPOSITORY = "frenck/spook"

# What the restart repairs of the Marketplace start with, up to Home Assistant
# 2026.12. Written out here: 2027.1 dropped both the repairs and its constant.
_RESTART_ISSUE_PREFIX = "restart_required_"


def core_message(
    translation_key: str, placeholders: dict[str, str] | None = None
) -> str:
    """Return one of the Marketplace's own messages, as its panel shows it.

    The way its websocket commands word an error: the Marketplace's text,
    in English, through what renders the message of an exception of it.
    Home Assistant drops the full stop.
    """
    message = async_get_exception_message(
        MARKETPLACE_DOMAIN, translation_key, placeholders
    )
    return f"{message}."


def failure_message(
    exception: MarketplaceError, fallback_key: str, placeholders: dict[str, str]
) -> str:
    """Return what went wrong, the way the Marketplace's panel is told.

    Mirrors `send_marketplace_error` of its websocket commands, which needs a
    connection to answer on: the error's own message when it has one, else
    the fallback that names the repository and what the error said.
    """
    if exception.translation_key:
        return f"{exception}."
    return core_message(fallback_key, {**placeholders, "error": str(exception)})


def failure(
    exception: MarketplaceError,
    fallback_key: str,
    placeholders: dict[str, str],
    hint: str | None = None,
) -> ToolResult:
    """Return what went wrong as an error result, with a hint if there is one."""
    message = failure_message(exception, fallback_key, placeholders)

    # A rate limit says what to do already, a hint would only distract.
    if hint and not isinstance(exception, GitHubRateLimitError):
        message = f"{message} {hint}"
    return error(message)


def resolve(marketplace: MarketplaceManager, reference: str) -> Repository | None:
    """Return the repository a person or a model names.

    As `owner/name`, the way people write it, as a link to it on GitHub, or
    as the Marketplace's own ID. A repository renamed on GitHub is found by
    its old name too, as the Marketplace keeps track of that.
    """
    reference = reference.strip()
    if (repository := marketplace.repositories.get_by_id(reference)) is not None:
        return repository

    if (full_name := extract_repository_from_url(reference)) is None:
        return None

    if (repository := marketplace.repositories.get_by_full_name(full_name)) is None:
        renamed = marketplace.common.renamed_repositories
        repository = marketplace.repositories.get_by_full_name(
            renamed.get(full_name) or renamed.get(reference)
        )
    return repository


def _installed(marketplace: MarketplaceManager, full_name: str) -> Repository | None:
    """Return the repository of that name when it is installed here.

    Also when it was renamed on GitHub since: a warning keeps the name it
    was given under, and what is installed goes by the new one.
    """
    repository = resolve(marketplace, full_name)
    if repository is None or not repository.data.installed:
        return None
    return repository


async def async_critical_warnings(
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


def removed_warnings(marketplace: MarketplaceManager) -> list[JsonObjectType]:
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


def unknown_repository(reference: str) -> ToolResult:
    """Return the answer for a repository the Marketplace does not know."""
    return error(
        f"The Marketplace has no repository {reference!r}. Name it as "
        "owner/name, like 'frenck/spook', or find it with "
        "spook__marketplace_search first."
    )


def installed_version(repository: Repository) -> str | None:
    """Return the version that is installed, None for one that is not."""
    if not repository.data.installed:
        return None
    return repository.display_installed_version or None


def row(repository: Repository) -> JsonObjectType:
    """Return what every list says about a repository, at the least."""
    return {
        "repository": repository.data.full_name,
        "name": repository.display_name,
        "category": str(repository.data.category),
        "installed": repository.data.installed,
        "installed_version": installed_version(repository),
        "available_version": repository.display_available_version or None,
    }


def is_spook(repository: Repository) -> bool:
    """Return whether the repository is Spook itself."""
    return repository.data.full_name.lower() == _SPOOK_REPOSITORY or (
        repository.data.category == RepositoryCategory.INTEGRATION
        and repository.data.domain == DOMAIN
    )


def restart_required(hass: HomeAssistant, repository: Repository) -> bool:
    """Return whether Home Assistant needs a restart for the change to count.

    An integration says so itself: code the loader already knows keeps
    running until a restart. Since Home Assistant 2027.1, a dashboard
    resource does too. Before that, the Marketplace only raised a restart
    repair for it, when it created the folder resources are served from.
    """
    if repository.pending_restart:
        return True

    prefix = f"{_RESTART_ISSUE_PREFIX}{repository.data.id}_"
    return any(
        domain == MARKETPLACE_DOMAIN and issue_id.startswith(prefix)
        for domain, issue_id in ir.async_get(hass).issues
    )


def change(
    hass: HomeAssistant,
    repository: Repository,
    *,
    action: str,
    version_before: str | None,
) -> ToolResult:
    """Return what a change did, so the model can tell the user exactly that."""
    return ToolResult(
        data={
            "repository": repository.data.full_name,
            "action": action,
            **_state(hass, repository, version_before),
        }
    )


def _state(
    hass: HomeAssistant, repository: Repository, version_before: str | None
) -> JsonObjectType:
    """Return where a repository stands after something was done to it."""
    return {
        "version_before": version_before,
        "version_after": installed_version(repository),
        "restart_required": restart_required(hass, repository),
        # A dashboard has the old resource loaded, until the page reloads.
        "reload_dashboards": repository.data.category == RepositoryCategory.PLUGIN,
    }


def replaces_built_in(repository: Repository, domain: str) -> ToolResult:
    """Return the answer for an install that would replace a built-in integration.

    Only the Marketplace finds this out, once it downloaded the version:
    one that declares another domain than the newest. The person never
    saw that, so it is not installed.
    """
    return error(
        f"{repository.data.full_name} replaces the built-in {domain} "
        "integration of Home Assistant, in this version. Once it is "
        "installed, Home Assistant loads this custom integration instead of "
        f"its own {domain} integration, until it is uninstalled again. "
        "Nothing was installed. Tell the person: if that is what they want, "
        "they install it in the Marketplace, which asks them."
    )


async def async_install(
    hass: HomeAssistant,
    repository: Repository,
    *,
    action: str,
    version: str | None,
    confirm_replace_built_in: bool = False,
) -> ToolResult:
    """Install a repository, or another version of it.

    Mirrors the Marketplace's `marketplace/repository/install` command, its
    install itself included: the handler is a websocket command and cannot
    be called. The Marketplace does all the checking. The signal after a
    first install is what adds its update entity, so it goes out even when a
    step after writing the files failed, as the files are in place.
    """
    version_before = installed_version(repository)
    was_installed = repository.data.installed
    restart_was_required = restart_required(hass, repository)

    try:
        try:
            await repository.async_install_repository(
                ref=version, confirm_replace_built_in=confirm_replace_built_in
            )
        finally:
            if not was_installed and repository.data.installed:
                async_dispatcher_send(hass, SIGNAL_REPOSITORY_INSTALLED, repository)
    except ReplacesBuiltInNotConfirmedError as exception:
        return replaces_built_in(repository, exception.domain)
    except RepositoryBusyError:
        return busy(repository)
    except MarketplaceError as exception:
        if not isinstance(exception, GitHubRateLimitError):
            # As the Marketplace logs it: what went wrong, no traceback.
            repository.logger.error(  # noqa: TRY400
                "%s %s", repository.string, exception
            )
        hint = None
        if version is not None and version not in (
            *repository.data.published_tags,
            repository.data.default_branch,
        ):
            hint = (
                f"{version!r} is not one of the versions the Marketplace knows "
                "of; spook__marketplace_info with include_releases lists them."
            )
        failed = failure(
            exception, "install_failed", {"repository": repository.data.full_name}, hint
        )

        # A step after writing the files can fail too, and then the files
        # are in place and a restart may be waited for all the same. The
        # user needs to hear that as much as that it failed.
        #
        # A version that changed, or a restart waited for only since this
        # attempt, says files were written. With a restart waited for
        # already and the version as it was, nothing does: installing the
        # same version again writes its files without changing either.
        state = _state(hass, repository, version_before)
        if state["version_after"] != version_before or (
            state["restart_required"] and not restart_was_required
        ):
            note = (
                "Its files were written before it failed, so this is where "
                "it stands now."
            )
        elif state["restart_required"]:
            note = "A restart was waited for before this attempt, and still is."
        else:
            return failed

        return ToolResult(
            data={
                "error": f"{failed.data['error']} {note}",
                "repository": repository.data.full_name,
                **state,
            },
            error=True,
        )

    return change(hass, repository, action=action, version_before=version_before)


def busy(repository: Repository) -> ToolResult:
    """Return the answer for a repository that is being installed right now."""
    return error(
        core_message("repository_busy", {"repository": repository.data.full_name})
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class AbstractSpookMarketplaceTool(AbstractSpookTool):
    """What every Marketplace tool shares: the Marketplace, or why there is none.

    Like the decorator every websocket command of the Marketplace has. The
    Marketplace can be set up while its entry is not loaded, or not yet.
    """

    #: Installing and updating are refused until the user read the warning
    #: the Marketplace shows when it is first opened.
    requires_accepted_warning = False

    #: Adding a repository by hand needs a GitHub account connected.
    requires_github = False

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Get the Marketplace, check what the tool needs of it, then run."""
        try:
            marketplace = async_get_marketplace(hass)
        except HomeAssistantError as err:
            return error(
                f"{err}. Its entry under Settings > Devices & services "
                "has to be set up and running for these tools to work."
            )

        # Asked of the user. A tool that changes something has one, or it
        # was refused before it got here.
        user_id = llm_context.context.user_id if llm_context.context else None
        if self.requires_accepted_warning and (
            user_id is None or not marketplace.warning_accepted(user_id)
        ):
            return error(core_message("warning_not_accepted"))

        if self.requires_github and not marketplace.github_connected:
            return error(core_message("github_not_connected"))

        return await self._async_run_with(hass, marketplace, args, llm_context)

    @abstractmethod
    async def _async_run_with(
        self,
        hass: HomeAssistant,
        marketplace: MarketplaceManager,
        args: dict[str, Any],
        llm_context: LLMContext,
    ) -> ToolResult:
        """Do what the tool does, with the Marketplace at hand."""
