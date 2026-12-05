"""Tests for the spook__marketplace_info tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock, call as awaited

from aiogithubapi import GitHubReleaseModel

from homeassistant.components.marketplace.exceptions import (
    GitHubAnonymousRateLimitError,
    MarketplaceError,
)

from custom_components.spook.ectoplasms.marketplace.tools.marketplace_info import (
    README_LIMIT,
    RELEASE_NOTES_LIMIT,
    RELEASES_LIMIT,
)
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.marketplace.base import MarketplaceManager

    from tests.ectoplasms.marketplace.conftest import AddRepository, CallTool

_NAME = "spook__marketplace_info"


def _release(tag: str, body: str = "") -> GitHubReleaseModel:
    """Return a release, the way GitHub's API describes one."""
    return GitHubReleaseModel(
        {
            "tag_name": tag,
            "name": f"Release {tag}",
            "published_at": "2026-11-01T12:00:00Z",
            "prerelease": False,
            "body": body,
        }
    )


async def test_info(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test a repository in full, from what the Marketplace knows already."""
    repository = add_repository(
        "frenck/spook",
        domain="spook",
        installed=True,
        installed_version="0.9.0",
    )
    repository.update_repository = AsyncMock()
    repository.async_get_releases = AsyncMock()

    result = await call(_NAME, hass_admin_user, repository="Frenck/Spook")

    assert not result.error
    data: dict[str, Any] = result.data
    assert data["repository"] == "frenck/spook"
    assert data["id"] == repository.data.id
    assert data["installed_version"] == "0.9.0"
    assert data["available_version"] == "1.0.0"
    assert data["pending_upgrade"] is True
    assert data["versions"] == ["1.0.0", "0.9.0"]
    assert data["replaces_built_in"] is False
    assert "readme" not in data
    assert "releases" not in data

    # Without the readme or releases asked for, GitHub is left alone.
    repository.update_repository.assert_not_awaited()
    repository.async_get_releases.assert_not_awaited()
    # A model reading it is not a person who has seen it.
    assert repository.data.new is True


async def test_info_by_id_and_by_link(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test a repository is found by its ID and by its address on GitHub."""
    repository = add_repository("frenck/spook", domain="spook")

    for reference in (repository.data.id, "https://github.com/frenck/spook"):
        result = await call(_NAME, hass_admin_user, repository=reference)
        assert result.data["repository"] == "frenck/spook"


async def test_info_by_its_old_name(
    hass_admin_user: MockUser,
    marketplace: MarketplaceManager,
    add_repository: AddRepository,
    call: CallTool,
) -> None:
    """Test a repository renamed on GitHub is found by the name people knew."""
    add_repository("frenck/spook", domain="spook")
    marketplace.common.renamed_repositories["frenck/ghost"] = "frenck/spook"

    result = await call(_NAME, hass_admin_user, repository="frenck/ghost")

    assert result.data["repository"] == "frenck/spook"


async def test_info_knows_a_built_in_replacement(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test it says when an install would take the place of a built-in."""
    add_repository("someone/better-light", domain="light")

    result = await call(_NAME, hass_admin_user, repository="someone/better-light")

    assert result.data["replaces_built_in"] is True


async def test_info_readme_is_capped(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test the readme comes from the refresh, cut to size, and says so."""
    repository = add_repository("frenck/spook", domain="spook")

    async def _update_repository(**_: Any) -> None:
        repository.additional_info = "# Spook\n" + "Boo! " * README_LIMIT

    repository.update_repository = AsyncMock(side_effect=_update_repository)

    result = await call(
        _NAME, hass_admin_user, repository="frenck/spook", include_readme=True
    )

    assert not result.error
    assert len(result.data["readme"]) == README_LIMIT
    assert result.data["readme"].startswith("# Spook")
    assert result.data["readme_truncated"] is True
    repository.update_repository.assert_awaited_once_with(
        ignore_issues=True, force=True
    )

    # Fetched once, as the Marketplace's own page does.
    await call(_NAME, hass_admin_user, repository="frenck/spook", include_readme=True)
    repository.update_repository.assert_awaited_once()


async def test_info_readme_when_rate_limited(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test out of requests, the readme is fetched on its own."""
    repository = add_repository("frenck/spook", domain="spook")
    repository.update_repository = AsyncMock(side_effect=GitHubAnonymousRateLimitError)
    repository.async_get_readme_contents = AsyncMock(return_value="# Spook")

    result = await call(
        _NAME, hass_admin_user, repository="frenck/spook", include_readme=True
    )

    assert not result.error
    assert result.data["readme"] == "# Spook"
    assert result.data["readme_truncated"] is False


async def test_info_readme_that_failed_is_said_and_tried_again(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test a failed fetch is told apart from no readme, and retried."""
    repository = add_repository("frenck/spook", domain="spook")
    repository.update_repository = AsyncMock(side_effect=MarketplaceError("Boo"))

    result = await call(
        _NAME, hass_admin_user, repository="frenck/spook", include_readme=True
    )

    assert not result.error
    assert result.data["readme"] == ""
    assert (
        "Could not update the information of frenck/spook: Boo"
        in (result.data["readme_error"])
    )

    repository.update_repository.side_effect = None
    result = await call(
        _NAME, hass_admin_user, repository="frenck/spook", include_readme=True
    )

    assert repository.update_repository.await_args_list == [
        awaited(ignore_issues=True, force=True),
        awaited(ignore_issues=True, force=True),
    ]
    assert "readme_error" not in result.data


async def test_info_readme_that_did_not_arrive_is_said_and_tried_again(
    hass_admin_user: MockUser,
    marketplace: MarketplaceManager,
    add_repository: AddRepository,
    call: CallTool,
) -> None:
    """Test a readme whose download failed is not taken for no readme.

    The Marketplace hands back an empty readme when the download failed,
    without raising. The repository lists a readme among its files, so it
    is there: said, and fetched again the next time.
    """
    repository = add_repository("frenck/spook", domain="spook")
    marketplace.async_download_file = AsyncMock(return_value=None)

    async def _update_repository(**_: Any) -> None:
        repository.treefiles = ["README.md", "hacs.json"]
        repository.additional_info = await repository.async_get_readme_contents()

    repository.update_repository = AsyncMock(side_effect=_update_repository)

    result = await call(
        _NAME, hass_admin_user, repository="frenck/spook", include_readme=True
    )

    assert not result.error
    assert result.data["readme"] == ""
    assert "could not be downloaded" in result.data["readme_error"]

    marketplace.async_download_file.return_value = b"# Spook"
    result = await call(
        _NAME, hass_admin_user, repository="frenck/spook", include_readme=True
    )

    assert repository.update_repository.await_count == 2  # noqa: PLR2004
    assert result.data["readme"] == "# Spook"
    assert "readme_error" not in result.data


async def test_info_readme_that_did_not_arrive_when_rate_limited(
    hass_admin_user: MockUser,
    marketplace: MarketplaceManager,
    add_repository: AddRepository,
    call: CallTool,
) -> None:
    """Test out of requests, a readme that did not arrive is said as well."""
    repository = add_repository("frenck/spook", domain="spook")
    repository.treefiles = ["README.md", "hacs.json"]
    repository.update_repository = AsyncMock(side_effect=GitHubAnonymousRateLimitError)
    marketplace.async_download_file = AsyncMock(return_value=None)

    result = await call(
        _NAME, hass_admin_user, repository="frenck/spook", include_readme=True
    )

    assert not result.error
    assert result.data["readme"] == ""
    assert "could not be downloaded" in result.data["readme_error"]

    marketplace.async_download_file.return_value = b"# Spook"
    result = await call(
        _NAME, hass_admin_user, repository="frenck/spook", include_readme=True
    )

    assert result.data["readme"] == "# Spook"
    assert "readme_error" not in result.data


async def test_info_readme_the_panel_marked_fetched_without_one(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test the mark of the Marketplace's page is not taken for a readme.

    Its page marks a repository as fetched when the readme did not arrive
    as well. The repository lists one, so it is fetched here all the same.
    """
    repository = add_repository("frenck/spook", domain="spook")
    repository.treefiles = ["README.md", "hacs.json"]
    repository.updated_info = True

    async def _update_repository(**_: Any) -> None:
        repository.additional_info = "# Spook"

    repository.update_repository = AsyncMock(side_effect=_update_repository)

    result = await call(
        _NAME, hass_admin_user, repository="frenck/spook", include_readme=True
    )

    assert result.data["readme"] == "# Spook"
    assert "readme_error" not in result.data
    repository.update_repository.assert_awaited_once_with(
        ignore_issues=True, force=True
    )


async def test_info_of_a_repository_without_a_readme_is_fetched_once(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test no readme among the files is an answer, not something to retry."""
    repository = add_repository("frenck/spook", domain="spook")

    async def _update_repository(**_: Any) -> None:
        repository.treefiles = ["hacs.json"]

    repository.update_repository = AsyncMock(side_effect=_update_repository)

    for _ in range(2):
        result = await call(
            _NAME, hass_admin_user, repository="frenck/spook", include_readme=True
        )

        assert result.data["readme"] == ""
        assert "readme_error" not in result.data

    repository.update_repository.assert_awaited_once()


async def test_info_releases_are_capped(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test the releases are capped in number, and their notes in length."""
    repository = add_repository("frenck/spook", domain="spook")
    releases = [_release(f"1.{minor}.0", "x" * 1000) for minor in range(15, 0, -1)]
    repository.async_get_releases = AsyncMock(return_value=releases)

    result = await call(
        _NAME, hass_admin_user, repository="frenck/spook", include_releases=True
    )

    assert not result.error
    assert result.data["releases_total"] == 15  # noqa: PLR2004
    assert len(result.data["releases"]) == RELEASES_LIMIT
    newest = result.data["releases"][0]
    assert newest["tag"] == "1.15.0"
    assert newest["name"] == "Release 1.15.0"
    assert newest["prerelease"] is False
    assert len(newest["notes"]) == RELEASE_NOTES_LIMIT
    assert newest["notes_truncated"] is True


async def test_info_without_releases(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test a repository without releases says where it installs from."""
    repository = add_repository("frenck/spook", domain="spook")
    repository.async_get_releases = AsyncMock(return_value=[])

    result = await call(
        _NAME, hass_admin_user, repository="frenck/spook", include_releases=True
    )

    assert result.data["releases"] == []
    assert "default branch" in result.data["releases_note"]


async def test_info_releases_when_rate_limited(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test releases out of reach leave the rest of the answer standing."""
    repository = add_repository("frenck/spook", domain="spook")
    repository.async_get_releases = AsyncMock(side_effect=GitHubAnonymousRateLimitError)

    result = await call(
        _NAME, hass_admin_user, repository="frenck/spook", include_releases=True
    )

    assert not result.error
    assert result.data["repository"] == "frenck/spook"
    assert result.data["releases"] == []
    assert "connect GitHub" in result.data["releases_error"]


@pytest.mark.usefixtures("marketplace")
async def test_info_of_an_unknown_repository(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a repository the Marketplace does not know is an answer."""
    result = await call(_NAME, hass_admin_user, repository="nobody/nothing")

    assert result.error
    assert "nobody/nothing" in result.data["error"]
    assert "spook__marketplace_search" in result.data["error"]


@pytest.mark.usefixtures("marketplace")
async def test_info_is_for_administrators(
    hass_read_only_user: MockUser, call: CallTool
) -> None:
    """Test a user who is not an administrator gets nothing."""
    result = await call(_NAME, hass_read_only_user, repository="frenck/spook")

    assert result.error
    assert "administrators" in result.data["error"]
