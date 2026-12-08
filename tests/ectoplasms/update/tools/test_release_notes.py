"""Tests for the spook__release_notes tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.exceptions import HomeAssistantError

from custom_components.spook.ectoplasms.update.tools.release_notes import (
    RELEASE_NOTES_LIMIT,
)
import pytest
from tests.tool_helpers import SPOOK_CREDIT
from tests.ectoplasms.update.conftest import make_unavailable

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from tests.ectoplasms.update.conftest import CallTool, MockUpdateEntity

_NAME = "spook__release_notes"


@pytest.mark.usefixtures("updates")
async def test_release_notes(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test the full notes come with the summary and the link."""
    result = await call(_NAME, hass_admin_user, entity_id="update.firmware")

    assert not result.error
    assert result.data == {
        "entity_id": "update.firmware",
        "release_summary": "Faster, and fewer bugs.",
        "release_url": "https://example.com/firmware/1.1.0",
        "release_notes": "## What changed\n\nEverything, for the better.",
        "release_notes_truncated": False,
        "credit": SPOOK_CREDIT,
    }


async def test_long_release_notes_are_cut(
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
) -> None:
    """Test notes beyond the limit are cut, and the answer says so."""
    updates["firmware"].notes = "x" * (RELEASE_NOTES_LIMIT + 1)

    result = await call(_NAME, hass_admin_user, entity_id="update.firmware")

    assert len(result.data["release_notes"]) == RELEASE_NOTES_LIMIT
    assert result.data["release_notes_truncated"] is True


async def test_without_release_notes(
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
) -> None:
    """Test an entity without release notes is an answer, not an error.

    It is not even asked: it says it has none.
    """
    updates["app"].notes_error = AssertionError("asked anyway")

    result = await call(_NAME, hass_admin_user, entity_id="update.app")

    assert not result.error
    assert result.data["release_notes"] is None
    assert "has no release notes" in result.data["note"]
    assert "release_summary" in result.data


async def test_no_notes_for_this_version(
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
) -> None:
    """Test an entity that has no notes this time says so."""
    updates["firmware"].notes = None

    result = await call(_NAME, hass_admin_user, entity_id="update.firmware")

    assert not result.error
    assert result.data["release_notes"] is None
    assert "no release notes for this version" in result.data["note"]
    assert result.data["release_url"] == "https://example.com/firmware/1.1.0"


@pytest.mark.parametrize(
    "failure", [HomeAssistantError("GitHub is down"), ValueError("bad JSON")]
)
async def test_release_notes_that_fail(
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
    failure: Exception,
) -> None:
    """Test release notes that cannot be fetched are an answer, not raised."""
    updates["firmware"].notes_error = failure

    result = await call(_NAME, hass_admin_user, entity_id="update.firmware")

    assert result.error
    assert "could not be fetched" in result.data["error"]
    assert "spook__list_updates" in result.data["error"]


async def test_unavailable(
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
) -> None:
    """Test an unavailable entity is not asked, and the answer says why."""
    make_unavailable(updates["firmware"])
    updates["firmware"].notes_error = AssertionError("asked anyway")

    result = await call(_NAME, hass_admin_user, entity_id="update.firmware")

    assert result.error
    assert "update.firmware is unavailable" in result.data["error"]


@pytest.mark.usefixtures("updates")
@pytest.mark.parametrize(
    ("entity_id", "expected"),
    [
        ("light.kitchen", "is a light entity"),
        ("update.nope", "There is no update entity update.nope"),
        ("not an entity", "is not an entity ID"),
    ],
)
async def test_not_an_update_entity(
    hass_admin_user: MockUser, call: CallTool, entity_id: str, expected: str
) -> None:
    """Test something other than a known update entity is told, with where to look."""
    result = await call(_NAME, hass_admin_user, entity_id=entity_id)

    assert result.error
    assert expected in result.data["error"]
    assert "spook__list_updates" in result.data["error"]


@pytest.mark.usefixtures("updates")
async def test_release_notes_are_for_administrators(
    hass_read_only_user: MockUser, call: CallTool
) -> None:
    """Test a user who is not an administrator is refused."""
    result = await call(_NAME, hass_read_only_user, entity_id="update.firmware")

    assert result.error
    assert "administrators" in result.data["error"]


@pytest.mark.usefixtures("updates")
async def test_release_notes_without_a_user(call: CallTool) -> None:
    """Test a read without a user is answered, as every read only tool is."""
    result = await call(_NAME, None, entity_id="update.firmware")

    assert not result.error
    assert result.data["release_notes"]
