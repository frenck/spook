"""Tests for the spook__marketplace_install tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

import probatio

from homeassistant.auth.const import GROUP_ID_ADMIN
from homeassistant.components.marketplace.const import (
    DOMAIN as MARKETPLACE_DOMAIN,
    SIGNAL_REPOSITORY_INSTALLED,
)
from homeassistant.components.marketplace.enums import RepositoryCategory
from homeassistant.components.marketplace.exceptions import (
    GitHubAnonymousRateLimitError,
    MarketplaceError,
    ReplacesBuiltInNotConfirmedError,
    RepositoryBusyError,
)
from homeassistant.core import callback
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from custom_components.spook.ectoplasms.marketplace.tools import (
    marketplace_install,
)
import pytest
from tests.tool_helpers import SPOOK_CREDIT
from tests.ectoplasms.marketplace.conftest import fake_install

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.marketplace.repositories.base import Repository
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

    from tests.ectoplasms.marketplace.conftest import AddRepository, CallTool

_NAME = "spook__marketplace_install"


async def _install(
    call: CallTool, user: MockUser | None, **tool_args: Any
) -> ToolResult:
    """Install the way a model does: list first, then confirm with its token."""
    listed = await call(_NAME, user, **tool_args)
    if listed.error:
        return listed
    return await call(_NAME, user, **tool_args, confirm=listed.data["confirm"])


async def test_install(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    add_repository: AddRepository,
    call: CallTool,
) -> None:
    """Test the newest version is installed, and the result says what it did."""
    repository = add_repository("someone/thing", domain="thing")
    installs = fake_install(repository, restart=True)
    signalled: list[Repository] = []

    @callback
    def _installed(installed: Repository) -> None:
        signalled.append(installed)

    async_dispatcher_connect(hass, SIGNAL_REPOSITORY_INSTALLED, _installed)

    result = await _install(call, hass_admin_user, repository="someone/thing")

    assert not result.error
    assert result.data == {
        "repository": "someone/thing",
        "action": "installed",
        "version_before": None,
        "version_after": "1.0.0",
        "restart_required": True,
        "reload_dashboards": False,
        "credit": SPOOK_CREDIT,
    }
    # No version asked for, so the one the list showed: the Marketplace
    # refreshes first, and would take a release that came out since.
    assert installs == ["1.0.0"]
    # What adds its update entity.
    assert signalled == [repository]


async def test_install_a_given_version(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test a version asked for is the one installed."""
    repository = add_repository("someone/card", RepositoryCategory.PLUGIN)
    installs = fake_install(repository)

    result = await _install(
        call, hass_admin_user, repository="someone/card", version="0.9.0"
    )

    assert installs == ["0.9.0"]
    assert result.data["version_after"] == "0.9.0"
    assert result.data["restart_required"] is False
    assert result.data["reload_dashboards"] is True


async def test_install_says_a_resource_waits_for_a_restart(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    add_repository: AddRepository,
    call: CallTool,
) -> None:
    """Test the restart repair of the Marketplace counts, as it does for it.

    A dashboard resource installed into a folder the Marketplace created
    this session is served after a restart. The Marketplace says so with a
    repair, not on the repository.
    """
    repository = add_repository("someone/card", RepositoryCategory.PLUGIN)
    fake_install(repository)
    ir.async_create_issue(
        hass,
        MARKETPLACE_DOMAIN,
        f"restart_required_{repository.data.id}_tags/1.0.0",
        is_fixable=True,
        severity=ir.IssueSeverity.WARNING,
        translation_key="restart_required",
        translation_placeholders={"name": "Card"},
    )

    result = await _install(call, hass_admin_user, repository="someone/card")

    assert result.data["restart_required"] is True


async def test_install_lists_first_and_installs_nothing(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test the first call shows what would come in, and installs nothing."""
    repository = add_repository(
        "someone/thing",
        domain="thing",
        authors=["@someone"],
        stargazers_count=42,
    )
    installs = fake_install(repository)

    result = await call(_NAME, hass_admin_user, repository="someone/thing")

    assert not result.error, result.data
    assert result.data["action"] == "nothing_installed"
    assert result.data["repository"] == "someone/thing"
    assert result.data["authors"] == ["@someone"]
    assert result.data["stars"] == 42  # noqa: PLR2004
    assert result.data["category"] == "integration"
    assert result.data["version"] == "1.0.0"
    assert result.data["replaces_built_in"] is False
    assert result.data["confirm"]
    assert not installs
    assert not repository.data.installed


async def test_install_names_the_owner_without_authors(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test a repository that names no authors is said to be its owner's."""
    add_repository("someone/card", RepositoryCategory.PLUGIN)

    result = await call(
        _NAME, hass_admin_user, repository="someone/card", version="0.9.0"
    )

    assert result.data["authors"] == ["someone"]
    assert result.data["version"] == "0.9.0"


async def test_install_refuses_a_confirm_of_another_list(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test a new release since the list turns its confirm token down."""
    repository = add_repository("someone/thing", domain="thing")
    installs = fake_install(repository)

    listed = await call(_NAME, hass_admin_user, repository="someone/thing")
    repository.data.last_version = "2.0.0"

    result = await call(
        _NAME,
        hass_admin_user,
        repository="someone/thing",
        confirm=listed.data["confirm"],
    )

    assert result.error
    assert "Nothing was installed" in result.data["error"]
    assert not installs

    # Nor does a token of another version.
    other = await call(
        _NAME, hass_admin_user, repository="someone/thing", version="0.9.0"
    )
    result = await call(
        _NAME,
        hass_admin_user,
        repository="someone/thing",
        confirm=other.data["confirm"],
    )

    assert result.error
    assert not installs


async def test_install_takes_no_yes_without_the_list(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test the old confirm_replace_built_in on its own installs nothing."""
    repository = add_repository("someone/thing", domain="thing")
    installs = fake_install(repository)

    with pytest.raises(probatio.Invalid):
        await call(
            _NAME,
            hass_admin_user,
            repository="someone/thing",
            confirm_replace_built_in=True,
        )

    assert not installs
    assert not repository.data.installed


async def test_install_shows_it_replaces_a_built_in(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test replacing a built-in integration is in the list, and agreed to there."""
    repository = add_repository("someone/better-light", domain="light")
    installs = fake_install(repository)

    listed = await call(_NAME, hass_admin_user, repository="someone/better-light")

    assert not listed.error
    assert listed.data["replaces_built_in"] is True
    assert listed.data["domain"] == "light"
    assert not installs

    result = await call(
        _NAME,
        hass_admin_user,
        repository="someone/better-light",
        confirm=listed.data["confirm"],
    )

    assert not result.error, result.data
    assert repository.data.installed


async def test_install_of_a_version_judged_by_the_domain_known_now(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test a given version is listed with the domain the Marketplace knows.

    Another version can declare another domain, which only the install
    reads. Here the domain known now is a built-in, the version asked for is
    not, and the yes to the list installs it.
    """
    repository = add_repository("someone/was-a-light", domain="light")
    installs = fake_install(repository)

    result = await _install(
        call, hass_admin_user, repository="someone/was-a-light", version="0.9.0"
    )

    assert not result.error
    assert installs == ["0.9.0"]


async def test_install_of_a_version_agrees_to_no_built_in(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test the yes to the list does not replace a built-in for another version.

    The list showed the domain of the newest version. The version asked for
    can declare another one, like sun, which the person never saw. The
    Marketplace asks about that one itself.
    """
    repository = add_repository("someone/better-light", domain="light")
    confirmed: list[bool] = []

    async def _async_install_repository(ref: str | None) -> None:
        # pylint: disable-next=protected-access
        confirmed.append(repository._replace_built_in_confirmed)  # noqa: SLF001
        repository.data.installed = True
        repository.data.installed_version = ref

    # pylint: disable-next=protected-access
    repository._async_install_repository = _async_install_repository  # noqa: SLF001

    await _install(
        call, hass_admin_user, repository="someone/better-light", version="0.9.0"
    )
    assert confirmed == [False]

    # The newest version is what the list showed, so the yes counts there.
    repository.data.installed = False
    await _install(call, hass_admin_user, repository="someone/better-light")
    assert confirmed == [False, True]


async def test_install_of_a_branch_replaces_no_built_in(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test a repository without releases never replaces a built-in here.

    It installs whatever its default branch holds by then, refreshed first.
    A new commit can declare sun where the list named light. The person
    never saw that, so the list hands out no token to agree with.
    """
    repository = add_repository(
        "someone/branch-light",
        domain="light",
        releases=False,
        last_version=None,
        published_tags=[],
        last_commit="abc1234",
    )
    confirmed: list[bool] = []

    async def _async_install_repository(_ref: str | None) -> None:
        # pylint: disable-next=protected-access
        confirmed.append(repository._replace_built_in_confirmed)  # noqa: SLF001
        repository.data.installed = True

    # pylint: disable-next=protected-access
    repository._async_install_repository = _async_install_repository  # noqa: SLF001

    listed = await call(_NAME, hass_admin_user, repository="someone/branch-light")

    assert not listed.error
    assert listed.data["replaces_built_in"] is True
    assert listed.data["domain"] == "light"
    assert "confirm" not in listed.data
    assert "in the Marketplace" in listed.data["next"]

    # The token the list would have had, had it handed one out.
    shown = {
        key: value
        for key, value in listed.data.items()
        if key not in ("action", "next")
    }
    # pylint: disable-next=protected-access
    token = marketplace_install._token(shown)  # noqa: SLF001
    result = await call(
        _NAME, hass_admin_user, repository="someone/branch-light", confirm=token
    )

    assert not confirmed
    assert result.data["action"] == "nothing_installed"
    assert not repository.data.installed


async def test_install_of_a_branch_without_a_built_in(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test a repository without releases installs its branch, agreeing to nothing.

    Should the branch declare a built-in by the time it is installed, the
    Marketplace asks about that itself.
    """
    repository = add_repository(
        "someone/branch-thing",
        domain="thing",
        releases=False,
        last_version=None,
        published_tags=[],
        last_commit="abc1234",
    )
    calls: list[tuple[str | None, bool]] = []

    async def _async_install_repository(ref: str | None) -> None:
        calls.append(
            # pylint: disable-next=protected-access
            (ref, repository._replace_built_in_confirmed)  # noqa: SLF001
        )
        repository.data.installed = True

    # pylint: disable-next=protected-access
    repository._async_install_repository = _async_install_repository  # noqa: SLF001

    result = await _install(call, hass_admin_user, repository="someone/branch-thing")

    assert not result.error, result.data
    assert calls == [(None, False)]


async def test_install_tells_core_finding_a_built_in(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test the Marketplace's own refusal is passed on, not agreed to.

    The version that is downloaded decides the domain, so the Marketplace
    can find out only then. The person never saw that in the list.
    """
    repository = add_repository("someone/renamed", domain="renamed")
    fake_install(
        repository, error=ReplacesBuiltInNotConfirmedError("someone/renamed", "sun")
    )

    result = await _install(call, hass_admin_user, repository="someone/renamed")

    assert result.error
    assert "replaces the built-in sun integration" in result.data["error"]
    assert "Nothing was installed" in result.data["error"]


@pytest.mark.parametrize(
    ("exception", "message"),
    [
        (GitHubAnonymousRateLimitError(), "connect GitHub in the Marketplace"),
        (RepositoryBusyError("someone/thing"), "is being installed"),
        (
            MarketplaceError(
                translation_domain=MARKETPLACE_DOMAIN,
                translation_key="requires_newer_home_assistant",
                translation_placeholders={"version": "2099.1.0"},
            ),
            "requires Home Assistant 2099.1.0",
        ),
        (MarketplaceError("Boo"), "Installing someone/thing failed: Boo."),
    ],
)
async def test_install_failures_are_answers(
    hass_admin_user: MockUser,
    add_repository: AddRepository,
    call: CallTool,
    exception: Exception,
    message: str,
) -> None:
    """Test what the Marketplace refuses with becomes a message to pass on."""
    repository = add_repository("someone/thing", domain="thing")
    fake_install(repository, error=exception)

    result = await _install(call, hass_admin_user, repository="someone/thing")

    assert result.error
    assert message in result.data["error"]
    assert not repository.data.installed
    # Nothing was written, so there is nothing to say about where it stands.
    assert "version_after" not in result.data


async def test_install_that_fails_after_writing_says_where_it_stands(
    hass_admin_user: MockUser,
    add_repository: AddRepository,
    call: CallTool,
) -> None:
    """Test a failure after the files were written still says what changed.

    The step after the download can fail, and by then the new version is on
    disk and a restart may be waited for. Hearing only that it failed would
    leave the user with a house that changed and nobody telling them.
    """
    repository = add_repository("someone/thing", domain="thing", version="1.0.0")

    async def _async_install_repository(ref: str | None) -> None:
        repository.data.installed = True
        repository.data.installed_version = ref or repository.data.last_version
        repository.pending_restart = True
        msg = "Boo! The step after the download went wrong"
        raise MarketplaceError(msg)

    # pylint: disable-next=protected-access
    repository._async_install_repository = _async_install_repository  # noqa: SLF001

    result = await _install(call, hass_admin_user, repository="someone/thing")

    assert result.error
    assert "went wrong" in result.data["error"]
    assert "files were written" in result.data["error"]
    assert result.data["repository"] == "someone/thing"
    assert result.data["version_before"] is None
    assert result.data["version_after"] == "1.0.0"
    assert result.data["restart_required"] is True
    assert result.data["reload_dashboards"] is False


async def test_install_that_fails_before_writing_does_not_claim_it_wrote(
    hass_admin_user: MockUser,
    add_repository: AddRepository,
    call: CallTool,
) -> None:
    """Test a restart waited for from before is not put on a failed attempt.

    A failure before anything was written leaves the version as it was. A
    restart that was already waited for is still worth saying, but not as
    something this attempt did.
    """
    repository = add_repository("someone/thing", domain="thing")
    repository.pending_restart = True
    fake_install(repository, error=MarketplaceError("Boo! GitHub said no"))

    result = await _install(call, hass_admin_user, repository="someone/thing")

    assert result.error
    assert "GitHub said no" in result.data["error"]
    assert "files were written" not in result.data["error"]
    assert "waited for before this attempt" in result.data["error"]
    assert result.data["version_before"] is None
    assert result.data["version_after"] is None
    assert result.data["restart_required"] is True


async def test_install_that_fails_after_writing_the_same_version(
    hass_admin_user: MockUser,
    add_repository: AddRepository,
    call: CallTool,
) -> None:
    """Test a restart that is new says files were written, version or not.

    Installing the version that is installed writes its files again. When a
    step after that fails, the version did not change, but the restart
    waited for since did.
    """
    repository = add_repository(
        "someone/thing", domain="thing", installed=True, installed_version="1.0.0"
    )

    async def _async_install_repository(_ref: str | None) -> None:
        repository.pending_restart = True
        msg = "Boo! The step after the download went wrong"
        raise MarketplaceError(msg)

    # pylint: disable-next=protected-access
    repository._async_install_repository = _async_install_repository  # noqa: SLF001

    result = await call(
        "spook__marketplace_set_version",
        hass_admin_user,
        repository="someone/thing",
        version="main",
    )

    assert result.error
    assert "files were written" in result.data["error"]
    assert result.data["version_before"] == "1.0.0"
    assert result.data["version_after"] == "1.0.0"
    assert result.data["restart_required"] is True


async def test_install_of_an_unknown_version(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test a version that does not exist points at where the versions are."""
    repository = add_repository("someone/thing", domain="thing")
    fake_install(
        repository,
        error=MarketplaceError(
            translation_domain=MARKETPLACE_DOMAIN,
            translation_key="version_without_repository_manifest",
            translation_placeholders={
                "repository": "someone/thing",
                "version": "9.9.9",
            },
        ),
    )

    result = await _install(
        call, hass_admin_user, repository="someone/thing", version="9.9.9"
    )

    assert result.error
    assert "Version 9.9.9 of someone/thing" in result.data["error"]
    assert "include_releases" in result.data["error"]


async def test_install_refuses_an_unusable_version(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test a version the Marketplace would never take is refused first."""
    repository = add_repository("someone/thing", domain="thing")
    installs = fake_install(repository)

    result = await _install(
        call, hass_admin_user, repository="someone/thing", version="../etc"
    )

    assert result.error
    assert "not a version the Marketplace can install" in result.data["error"]
    assert not installs


async def test_install_of_something_installed(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test something installed points at the tool for another version."""
    repository = add_repository(
        "someone/thing", domain="thing", installed=True, installed_version="0.9.0"
    )
    installs = fake_install(repository)

    result = await _install(call, hass_admin_user, repository="someone/thing")

    assert result.error
    assert "spook__marketplace_set_version" in result.data["error"]
    assert not installs


@pytest.mark.usefixtures("marketplace")
async def test_install_of_an_unknown_repository(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a repository the Marketplace does not know is an answer."""
    result = await _install(call, hass_admin_user, repository="nobody/nothing")

    assert result.error
    assert "spook__marketplace_search" in result.data["error"]


async def test_install_needs_the_warning_read(
    hass: HomeAssistant, add_repository: AddRepository, call: CallTool
) -> None:
    """Test an administrator who did not read the warning installs nothing."""
    repository = add_repository("someone/thing", domain="thing")
    installs = fake_install(repository)
    other_admin = await hass.auth.async_create_user(
        "Other admin", group_ids=[GROUP_ID_ADMIN]
    )

    result = await _install(call, other_admin, repository="someone/thing")

    assert result.error
    # In Home Assistant's own words, which change between versions.
    assert "warning" in result.data["error"]
    assert "accept" in result.data["error"]
    assert not installs


async def test_install_is_for_administrators(
    hass_read_only_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test a user who is not an administrator installs nothing."""
    repository = add_repository("someone/thing", domain="thing")
    installs = fake_install(repository)

    result = await _install(call, hass_read_only_user, repository="someone/thing")

    assert result.error
    assert "administrators" in result.data["error"]
    assert not installs
    assert not repository.data.installed


async def test_install_needs_a_user(
    add_repository: AddRepository, call: CallTool
) -> None:
    """Test an install without a user is refused."""
    repository = add_repository("someone/thing", domain="thing")
    installs = fake_install(repository)

    result = await _install(call, None, repository="someone/thing")

    assert result.error
    assert "no user" in result.data["error"]
    assert not installs
    assert not repository.data.installed
