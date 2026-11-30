"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.marketplace.const import DOMAIN
from homeassistant.components.marketplace.utils.validate import is_valid_ref
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools import error
from ....marketplace_tools import (
    AbstractSpookMarketplaceTool,
    async_install,
    core_message,
    installed_version,
    replaces_built_in,
    resolve,
    unknown_repository,
)

if TYPE_CHECKING:
    from homeassistant.components.marketplace.base import MarketplaceManager
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookMarketplaceTool):
    """Install a repository from the Marketplace."""

    domain = DOMAIN
    name = "spook__marketplace_install"
    title = "Install from the Marketplace"
    description = (
        "Install a custom integration, dashboard card or resource, theme or "
        "template from Home Assistant's Marketplace, the newest version or a "
        "given one. This changes the house and runs code from GitHub, so "
        "only do it when the user asked for it. Find the repository with "
        "spook__marketplace_search first. The result says whether Home "
        "Assistant needs a restart; this tool never restarts it. Use "
        "spook__marketplace_set_version for something already installed."
    )
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=True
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
                "version",
                description=(
                    "The version to install, like '1.2.0'. Leave it out for the "
                    "newest one."
                ),
            ): str,
            probatio.Optional(
                "confirm_replace_built_in",
                description=(
                    "Set to true only after the user agreed to replace a "
                    "built-in integration of Home Assistant with this one "
                    "(default: false)."
                ),
                default=False,
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
        }
    )
    requires_accepted_warning = True

    @override
    async def _async_run_with(
        self,
        hass: HomeAssistant,
        marketplace: MarketplaceManager,
        args: dict[str, Any],
        llm_context: LLMContext,
    ) -> ToolResult:
        """Install the repository.

        The Marketplace finds out it would replace a built-in integration
        only once it has downloaded what to install. Asked first here, with
        the same question it asks, so the user is asked before anything is
        fetched. The Marketplace still asks it again itself.

        Only for the newest version, which the domain the Marketplace knows
        now belongs to. Another version can declare another domain, and only
        the install itself reads that, so that one is left to the
        Marketplace's own check.
        """
        if (repository := resolve(marketplace, args["repository"])) is None:
            return unknown_repository(args["repository"])

        if repository.data.installed:
            return error(
                f"{repository.data.full_name} is installed already, version "
                f"{installed_version(repository)}. Use "
                "spook__marketplace_set_version to update it or install "
                "another version."
            )

        version: str | None = args.get("version")
        if version is not None and not is_valid_ref(version):
            return error(core_message("invalid_version", {"version": version}))

        if (
            version is None
            and not args["confirm_replace_built_in"]
            and await repository.async_replaces_built_in()
        ):
            return replaces_built_in(repository, str(repository.data.domain))

        return await async_install(
            hass,
            repository,
            action="installed",
            version=version,
            confirm_replace_built_in=args["confirm_replace_built_in"],
        )
