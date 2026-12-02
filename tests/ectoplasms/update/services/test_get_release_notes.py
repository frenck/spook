"""Tests for the update.get_release_notes action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
import pytest

from .conftest import async_call

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.update.conftest import MockUpdateEntity

NOTES = "## What changed\n\nEverything, for the better."


@pytest.mark.usefixtures("house")
async def test_release_notes(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """The full notes, with the versions, the summary and the link."""
    response = await async_call(
        hass, "get_release_notes", hass_admin_user, entity_id="update.firmware"
    )

    assert response == {
        "update.firmware": {
            "available": True,
            "installed_version": "1.0.0",
            "latest_version": "1.1.0",
            "release_summary": "Faster, and fewer bugs.",
            "release_url": "https://example.com/firmware/1.1.0",
            "release_notes": NOTES,
            "error": None,
        }
    }


async def test_without_release_notes(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: dict[str, MockUpdateEntity],
) -> None:
    """One that has no release notes is not asked, and has none."""
    house["app"].notes_error = AssertionError("asked anyway")

    response = await async_call(
        hass, "get_release_notes", hass_admin_user, entity_id="update.app"
    )

    assert response == {
        "update.app": {
            "available": True,
            "installed_version": "2.0.0",
            "latest_version": "2.1.0",
            "release_summary": None,
            "release_url": None,
            "release_notes": None,
            "error": None,
        }
    }


async def test_unavailable_is_told_not_asked(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: dict[str, MockUpdateEntity],
) -> None:
    """An unavailable update is told as such, next to the others."""
    house["gone"].notes_error = AssertionError("asked anyway")

    response = await async_call(
        hass,
        "get_release_notes",
        hass_admin_user,
        entity_id=["update.gone", "update.firmware"],
    )

    assert response is not None
    assert response["update.gone"]["available"] is False  # type: ignore[index]
    assert response["update.gone"]["release_notes"] is None  # type: ignore[index]
    assert response["update.gone"]["error"] is None  # type: ignore[index]
    assert response["update.firmware"]["release_notes"] == NOTES  # type: ignore[index]


@pytest.mark.usefixtures("house")
async def test_a_state_without_its_entity(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """A state left over from before a restart has nobody to ask."""
    hass.states.async_set(
        "update.restored",
        "on",
        {
            "installed_version": "1.0.0",
            "latest_version": "2.0.0",
            "supported_features": 16,
        },
    )

    response = await async_call(
        hass, "get_release_notes", hass_admin_user, entity_id="update.restored"
    )

    assert response is not None
    assert response["update.restored"]["available"] is False  # type: ignore[index]
    assert response["update.restored"]["latest_version"] == "2.0.0"  # type: ignore[index]
    assert response["update.restored"]["release_notes"] is None  # type: ignore[index]


async def test_unavailable_before_its_state_says_so(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: dict[str, MockUpdateEntity],
) -> None:
    """An entity that went unavailable is not asked, whatever its state says."""
    # pylint: disable-next=protected-access
    house["firmware"]._attr_available = False  # noqa: SLF001
    house["firmware"].notes_error = AssertionError("asked anyway")

    response = await async_call(
        hass, "get_release_notes", hass_admin_user, entity_id="update.firmware"
    )

    assert response is not None
    assert response["update.firmware"]["available"] is False  # type: ignore[index]
    assert response["update.firmware"]["latest_version"] == "1.1.0"  # type: ignore[index]
    assert response["update.firmware"]["release_notes"] is None  # type: ignore[index]
    assert response["update.firmware"]["error"] is None  # type: ignore[index]


@pytest.mark.parametrize(
    ("failure", "error"),
    [
        (HomeAssistantError("GitHub is down"), "GitHub is down"),
        (ValueError("bad JSON"), "the integration behind it failed, its log says more"),
    ],
)
async def test_one_failing_leaves_the_others(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: dict[str, MockUpdateEntity],
    caplog: pytest.LogCaptureFixture,
    failure: Exception,
    error: str,
) -> None:
    """Notes that cannot be fetched are an error for that update only."""
    house["firmware"].notes_error = failure
    house["skipped"].notes = "Skipped, but still worth a read."

    with caplog.at_level(logging.ERROR):
        response = await async_call(
            hass,
            "get_release_notes",
            hass_admin_user,
            entity_id=["update.firmware", "update.skipped"],
        )

    assert response is not None
    assert response["update.firmware"]["available"] is True  # type: ignore[index]
    assert response["update.firmware"]["error"] == error  # type: ignore[index]
    assert response["update.firmware"]["release_notes"] is None  # type: ignore[index]
    assert response["update.firmware"]["latest_version"] == "1.1.0"  # type: ignore[index]
    assert response["update.skipped"] == {
        "available": True,
        "installed_version": "1.0.0",
        "latest_version": "2.0.0",
        "release_summary": None,
        "release_url": None,
        "release_notes": "Skipped, but still worth a read.",
        "error": None,
    }
    # Only a bug in the integration is one for its log.
    assert ("Could not get the release notes" in caplog.text) is isinstance(
        failure, ValueError
    )


@pytest.mark.usefixtures("house")
async def test_every_update_of_a_target(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """All of them, each under its own entity ID."""
    response = await async_call(
        hass, "get_release_notes", hass_admin_user, entity_id="all"
    )

    assert response is not None
    assert sorted(response) == [
        "update.app",
        "update.busy",
        "update.current",
        "update.firmware",
        "update.gone",
        "update.home_assistant_core_update",
        "update.notify_only",
        "update.skipped",
    ]


@pytest.mark.usefixtures("house")
async def test_no_update_entities(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """A target without a single update entity is refused."""
    hass.states.async_set("light.kitchen", "on")

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(
            hass, "get_release_notes", hass_admin_user, entity_id="light.kitchen"
        )

    assert raised.value.translation_key == "update_no_update_entities"


@pytest.mark.usefixtures("house")
async def test_for_administrators_only(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """The update dialog's release notes are for administrators, so these are."""
    hass_read_only_user.mock_policy(
        {"entities": {"entity_ids": {"update.firmware": True}}}
    )

    with pytest.raises(Unauthorized):
        await async_call(
            hass, "get_release_notes", hass_read_only_user, entity_id="update.firmware"
        )
