"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.marketplace.const import DOMAIN
from homeassistant.components.marketplace.utils.validate import is_valid_ref
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....dashboards.tools import fingerprint
from ....llm_tools.base import ToolGroup, error
from ....llm_tools.marketplace import (
    AbstractSpookMarketplaceTool,
    async_install,
    core_message,
    installed_version,
    resolve,
    unknown_repository,
)

if TYPE_CHECKING:
    from homeassistant.components.marketplace.base import MarketplaceManager
    from homeassistant.components.marketplace.repositories.base import Repository
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_NOT_WHAT_WAS_SHOWN: Final = (
    "The repository, or what would be installed, is not what the list with "
    "this confirm token showed: something changed since, like a new "
    "release, or the token is of another list. Nothing was installed. List "
    "again without confirm, show the person that list, and confirm with "
    "its token."
)


async def _async_what_comes(
    repository: Repository, version: str | None
) -> JsonObjectType:
    """Return what installing it brings into the house, the way the list shows it.

    Whether it replaces a built-in integration goes by the domain the
    Marketplace knows now, the one of the newest version. Another version
    can declare another domain, which only the install reads. So the yes to
    this list confirms a replacement for the newest version only, and the
    Marketplace refuses any other version that replaces a built-in.
    """
    data = repository.data
    what: JsonObjectType = {
        "repository": data.full_name,
        "name": repository.display_name,
        "description": data.description or None,
        "authors": list(data.authors) or [data.full_name.split("/", 1)[0]],
        "stars": data.stargazers_count,
        "category": str(data.category),
        "version": version or repository.display_available_version or None,
        "replaces_built_in": await repository.async_replaces_built_in(),
    }
    if what["replaces_built_in"]:
        what["domain"] = data.domain
    return what


def _token(what: JsonObjectType) -> str:
    """Return the confirm token: everything the list shows, in short.

    Not its stars: a repository people like would hand out a new token
    with every one of them.
    """
    return fingerprint({key: value for key, value in what.items() if key != "stars"})


def _listed(what: JsonObjectType, token: str | None) -> ToolResult:
    """Return the list of what would be installed, with its confirm token.

    Without a token for a repository that replaces a built-in and has no
    release to pin: the person can say yes to that in the Marketplace only.
    """
    if token is None:
        return ToolResult(
            data={
                "action": "nothing_installed",
                **what,
                "next": (
                    "It takes the place of a built-in integration, and it "
                    "has no release to pin: it installs whatever its default "
                    "branch holds at that moment. This tool does not install "
                    "that. Tell the person: if they want it, they install it "
                    "in the Marketplace, which asks them."
                ),
            }
        )

    return ToolResult(
        data={
            "action": "nothing_installed",
            **what,
            "confirm": token,
            "next": (
                "Show the person what would be installed, who made it, and "
                "whether it takes the place of a built-in integration. It "
                "runs code from GitHub. Only when they agree, call again with "
                "the same version and confirm set to this confirm token."
            ),
        }
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookMarketplaceTool):
    """Install a repository from the Marketplace."""

    domain = DOMAIN
    name = "spook__marketplace_install"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:storefront-plus-outline"
    title = "Install from the Marketplace"
    description = (
        "Install a custom integration, dashboard card or resource, theme or "
        "template from Home Assistant's Marketplace, the newest version or a "
        "given one. Use it when someone wants a custom integration, card, "
        "theme or HACS repository installed, added or downloaded. For apps "
        "(formerly add-ons), use spook__app_install instead. This changes the "
        "house and runs code from GitHub, so only do it when the user asked "
        "for it. Find the repository with spook__marketplace_search first. Two "
        "steps: without confirm it installs nothing, and returns the "
        "repository, its authors, its stars, its category, the version that "
        "would be installed, and whether it replaces a built-in integration of "
        "Home Assistant, with a confirm token. Show that to the person. Only "
        "after they agree, call again with the same version and confirm set to "
        "that token. It refuses when anything in the list changed since, like "
        "a new release. A repository without releases that replaces a built-in "
        "integration is not installed here: the Marketplace asks for that "
        "itself. The result says whether Home Assistant needs a restart; this "
        "tool never restarts it. Use spook__marketplace_set_version for "
        "something already installed."
    )
    prompt_hint = (
        "Before installing from the Marketplace, call "
        "spook__marketplace_install without confirm and show the person "
        "what it lists."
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
                "confirm",
                description=(
                    "The confirm token of the list the person saw and agreed "
                    "to, to install it. Left out, it only lists."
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
        """List what would be installed, or install it once confirmed.

        The Marketplace finds out it would replace a built-in integration
        only once it has downloaded what to install. Asked first here, with
        the same question it asks, so the person hears it before anything
        is fetched. The Marketplace still asks it again itself, and a yes
        to the list is the yes it asks for.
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

        what = await _async_what_comes(repository, version)
        token = _token(what)

        # Asked for the newest, the Marketplace refreshes the repository
        # first and would take a release that came out since. The version
        # the list showed is the one the person agreed to. Without releases
        # it installs the default branch, and there is no release to pin.
        to_install = version
        if to_install is None and repository.display_version_or_commit == "version":
            to_install = repository.display_available_version or None

        # Unpinned, the install takes whatever the branch holds by then,
        # which can declare another built-in than the one the list named.
        # A yes to the list is no yes to that, so it hands out no token.
        unpinned_replacement = bool(what["replaces_built_in"]) and to_install is None
        if (confirm := args.get("confirm")) is None or unpinned_replacement:
            return _listed(what, None if unpinned_replacement else token)
        if confirm != token:
            return error(_NOT_WHAT_WAS_SHOWN)

        return await async_install(
            hass,
            repository,
            action="installed",
            version=to_install,
            confirm_replace_built_in=(
                version is None
                and to_install is not None
                and bool(what["replaces_built_in"])
            ),
        )
