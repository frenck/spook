"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.marketplace.const import DOMAIN
from homeassistant.components.marketplace.enums import RepositoryCategory
from homeassistant.components.marketplace.exceptions import (
    MarketplaceError,
    RepositoryBusyError,
)
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import ToolGroup, error
from ....llm_tools.marketplace import (
    AbstractSpookMarketplaceTool,
    busy,
    change,
    core_message,
    installed_version,
    is_spook,
    resolve,
    unknown_repository,
)

if TYPE_CHECKING:
    from homeassistant.components.marketplace.base import MarketplaceManager
    from homeassistant.components.marketplace.repositories.base import Repository
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


def _refusal(hass: HomeAssistant, repository: Repository) -> ToolResult | None:
    """Return why the repository cannot be uninstalled, or None if it can.

    The checks of the Marketplace's uninstall command, in its order, with
    Spook refusing itself before any of them.
    """
    # The code doing the uninstalling would be the code being removed.
    if is_spook(repository):
        return error(
            "Spook does not uninstall itself: this tool is part of the "
            "code it would remove. Uninstall Spook in the Marketplace "
            "itself."
        )

    if repository.installing:
        return busy(repository)

    if not repository.data.installed:
        return error(
            core_message(
                "repository_not_installed",
                {"repository": repository.data.full_name},
            )
        )

    # Its config entries run the installed code, ignored ones too.
    if (
        repository.data.category == RepositoryCategory.INTEGRATION
        and repository.data.domain
        and hass.config_entries.async_entries(repository.data.domain)
    ):
        return error(
            core_message("repository_in_use", {"repository": repository.data.full_name})
        )

    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookMarketplaceTool):
    """Uninstall something the Marketplace installed."""

    domain = DOMAIN
    name = "spook__marketplace_uninstall"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:storefront-remove-outline"
    title = "Uninstall from the Marketplace"
    description = (
        "Uninstall a custom integration, dashboard card or resource, theme or "
        "template that was installed from Home Assistant's Marketplace, and "
        "remove its files. Use it when someone wants a custom integration, "
        "card or theme from the Marketplace or HACS removed, uninstalled or "
        "deleted. A card takes the dashboard resources under its own "
        "/local/community/ folder with it, unless the resources are set in "
        "YAML; one listed under another URL stays, for "
        "spook__delete_resource. This changes the house and cannot be "
        "undone other than by installing it again, so only do it when the user "
        "asked for it. An integration that is still set up has to be deleted "
        "under Settings > Devices & services first. Use "
        "spook__marketplace_installed to see what is installed. The result "
        "says whether Home Assistant needs a restart; this tool never restarts "
        "it."
    )
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=True, open_world=True
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "repository",
                description=(
                    "The installed repository, as owner/name, or its Marketplace ID."
                ),
            ): str,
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
        """Uninstall the repository.

        Mirrors the Marketplace's `marketplace/repository/uninstall` command,
        which is a websocket command and cannot be called: the same checks,
        in the same order.
        """
        if (repository := resolve(marketplace, args["repository"])) is None:
            return unknown_repository(args["repository"])

        if (refusal := _refusal(hass, repository)) is not None:
            return refusal

        version_before = installed_version(repository)
        repository.data.new = False

        # What is on disk is enough to uninstall it. GitHub is only asked when
        # it can be, or for a theme stored before its file name was.
        theme_without_file_name = (
            repository.data.category == RepositoryCategory.THEME
            and not repository.data.file_name
        )
        if marketplace.github_connected or theme_without_file_name:
            try:
                await repository.update_repository(ignore_issues=True, force=True)
            except MarketplaceError as exception:
                # As the Marketplace logs it: what went wrong, no traceback.
                repository.logger.error(  # noqa: TRY400
                    "%s %s", repository.string, exception
                )

        try:
            await repository.uninstall()
        except RepositoryBusyError:
            return busy(repository)
        except MarketplaceError:
            return error(
                core_message(
                    "uninstall_failed", {"repository": repository.data.full_name}
                )
            )

        await marketplace.data.async_write()
        return change(
            hass, repository, action="uninstalled", version_before=version_before
        )
