"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.marketplace.const import DOMAIN
from homeassistant.components.marketplace.utils.validate import is_valid_ref
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import ToolGroup, error
from ....llm_tools.marketplace import (
    AbstractSpookMarketplaceTool,
    async_install,
    core_message,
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
    """Install another version of something the Marketplace installed."""

    domain = DOMAIN
    name = "spook__marketplace_set_version"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:source-branch"
    title = "Change a Marketplace version"
    description = (
        "Update something installed from Home Assistant's Marketplace to its "
        "newest version, or install a given version of it: a newer one, or an "
        "older one to go back to. Use it when someone wants a custom "
        "integration, card or theme from the Marketplace or HACS updated, "
        "upgraded, downgraded or rolled back. For other updates, use "
        "spook__install_update instead. This changes the house, so only do it "
        "when the user asked for it. Use spook__marketplace_installed to see "
        "what has an update, and spook__marketplace_info with include_releases "
        "for the versions there are. The result says whether Home Assistant "
        "needs a restart; this tool never restarts it."
    )
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=True, open_world=True
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "repository",
                description=(
                    "The installed repository, as owner/name like "
                    "'frenck/spook', or its Marketplace ID."
                ),
            ): str,
            probatio.Optional(
                "version",
                description=(
                    "The version to install, like '1.2.0'. Leave it out to "
                    "update to the newest one."
                ),
            ): str,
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
        """Install the version.

        The way the Marketplace's update entity installs one, with its checks:
        a usable version, and not the one that is installed already. The
        install itself is the one its panel uses for another version.
        """
        if (repository := resolve(marketplace, args["repository"])) is None:
            return unknown_repository(args["repository"])

        if not repository.data.installed:
            return error(
                core_message(
                    "repository_not_installed",
                    {"repository": repository.data.full_name},
                )
                + " Use spook__marketplace_install to install it."
            )

        version: str | None = args.get("version")
        if version is not None and not is_valid_ref(version):
            return error(core_message("invalid_version", {"version": version}))

        if not (to_install := version or repository.display_available_version):
            return error(core_message("version_unknown"))

        if to_install == repository.display_installed_version:
            return error(
                core_message(
                    "version_already_installed",
                    {
                        "repository": repository.data.full_name,
                        "version": to_install,
                    },
                )
            )

        return await async_install(
            hass,
            repository,
            action="updated" if version is None else "version_changed",
            version=to_install,
        )
