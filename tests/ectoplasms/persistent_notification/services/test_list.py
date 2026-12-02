"""Tests for the persistent_notification.list action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING

from homeassistant.components import persistent_notification
from homeassistant.components.persistent_notification.helpers import (
    _async_get_or_create_notifications,
)
from homeassistant.core import Context
from homeassistant.setup import async_setup_component
import pytest

from custom_components.spook.ectoplasms.persistent_notification.services import (
    list as list_service,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant, ServiceResponse


@pytest.fixture
async def notifications(hass: HomeAssistant) -> None:
    """Set up the persistent notifications, as a start does, and the action."""
    assert await async_setup_component(hass, "persistent_notification", {})
    assert list_service.SpookService(hass).async_register()


async def async_list(hass: HomeAssistant, user: MockUser) -> ServiceResponse:
    """Call the action as this user, and return what it responds."""
    return await hass.services.async_call(
        "persistent_notification",
        "list",
        {},
        blocking=True,
        return_response=True,
        context=Context(user_id=user.id),
    )


@pytest.fixture
def create_at(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> Callable[..., None]:
    """Return a way to create a notification, as Home Assistant does, at a time."""

    def create(
        when: str,
        message: str,
        *,
        title: str | None = None,
        notification_id: str | None = None,
    ) -> None:
        freezer.move_to(datetime.fromisoformat(when))
        persistent_notification.async_create(
            hass, message, title=title, notification_id=notification_id
        )

    return create


@pytest.mark.usefixtures("notifications")
async def test_lists_nothing_without_notifications(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """No notifications, an empty list, not an error."""
    assert await async_list(hass, hass_admin_user) == {"notifications": []}


@pytest.mark.usefixtures("notifications")
async def test_lists_the_notifications_oldest_first(
    hass: HomeAssistant, create_at: Callable[..., None], hass_admin_user: MockUser
) -> None:
    """Every notification, oldest first, with its time in UTC, a missing title as null."""
    create_at(
        "2026-11-03T08:00:00+00:00",
        "The back door is open.",
        title="Back door",
        notification_id="back_door",
    )
    create_at(
        "2026-11-01T22:15:30+00:00",
        "Login attempt failed from 192.0.2.1.",
        title="Login attempt failed",
        notification_id="http-login",
    )
    create_at(
        "2026-11-02T12:00:00+00:00",
        "Time to change the filter.",
        notification_id="filter",
    )

    assert await async_list(hass, hass_admin_user) == {
        "notifications": [
            {
                "notification_id": "http-login",
                "title": "Login attempt failed",
                "message": "Login attempt failed from 192.0.2.1.",
                "created_at": "2026-11-01T22:15:30+00:00",
            },
            {
                "notification_id": "filter",
                "title": None,
                "message": "Time to change the filter.",
                "created_at": "2026-11-02T12:00:00+00:00",
            },
            {
                "notification_id": "back_door",
                "title": "Back door",
                "message": "The back door is open.",
                "created_at": "2026-11-03T08:00:00+00:00",
            },
        ]
    }


@pytest.mark.usefixtures("notifications")
async def test_the_same_time_goes_by_notification_id(
    hass: HomeAssistant, create_at: Callable[..., None], hass_admin_user: MockUser
) -> None:
    """Created at the same moment, the order is still the same every call."""
    for notification_id in ("charlie", "alpha", "bravo"):
        create_at(
            "2026-11-01T12:00:00+00:00",
            "Same time.",
            notification_id=notification_id,
        )

    response = await async_list(hass, hass_admin_user)

    assert isinstance(response, dict)
    assert [
        notification["notification_id"] for notification in response["notifications"]
    ] == ["alpha", "bravo", "charlie"]


@pytest.mark.usefixtures("notifications")
async def test_a_dismissed_notification_is_gone(
    hass: HomeAssistant, create_at: Callable[..., None], hass_admin_user: MockUser
) -> None:
    """Dismissed is dismissed: it is not listed anymore."""
    create_at("2026-11-01T12:00:00+00:00", "Stays.", notification_id="stays")
    create_at("2026-11-02T12:00:00+00:00", "Goes.", notification_id="goes")
    persistent_notification.async_dismiss(hass, "goes")

    assert await async_list(hass, hass_admin_user) == {
        "notifications": [
            {
                "notification_id": "stays",
                "title": None,
                "message": "Stays.",
                "created_at": "2026-11-01T12:00:00+00:00",
            }
        ]
    }


@pytest.mark.usefixtures("notifications")
async def test_an_updated_notification_has_its_new_message_and_time(
    hass: HomeAssistant, create_at: Callable[..., None], hass_admin_user: MockUser
) -> None:
    """Created again with the same ID, it is one notification, moved to the back."""
    create_at(
        "2026-11-01T12:00:00+00:00",
        "Battery at 20%.",
        title="Smoke detector",
        notification_id="battery",
    )
    create_at(
        "2026-11-02T12:00:00+00:00",
        "The dishwasher is done.",
        notification_id="dishwasher",
    )
    create_at(
        "2026-11-03T12:00:00+00:00",
        "Battery at 5%.",
        title="Smoke detector",
        notification_id="battery",
    )

    assert await async_list(hass, hass_admin_user) == {
        "notifications": [
            {
                "notification_id": "dishwasher",
                "title": None,
                "message": "The dishwasher is done.",
                "created_at": "2026-11-02T12:00:00+00:00",
            },
            {
                "notification_id": "battery",
                "title": "Smoke detector",
                "message": "Battery at 5%.",
                "created_at": "2026-11-03T12:00:00+00:00",
            },
        ]
    }


@pytest.mark.usefixtures("notifications")
async def test_allowed_for_a_non_admin(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Every user sees the notifications in the sidebar, so this lists them too."""
    persistent_notification.async_create(hass, "For all.", notification_id="all")

    response = await async_list(hass, hass_read_only_user)

    assert isinstance(response, dict)
    assert [
        notification["notification_id"] for notification in response["notifications"]
    ] == ["all"]


@pytest.mark.usefixtures("notifications")
async def test_the_response_is_a_copy(
    hass: HomeAssistant, create_at: Callable[..., None], hass_admin_user: MockUser
) -> None:
    """What an automation does with the response leaves the notifications be."""
    create_at(
        "2026-11-01T12:00:00+00:00",
        "Untouched.",
        title="Kept",
        notification_id="kept",
    )

    response = await async_list(hass, hass_admin_user)
    assert isinstance(response, dict)
    response["notifications"][0]["message"] = "Changed."
    response["notifications"][0]["title"] = None
    response["notifications"].clear()

    kept = _async_get_or_create_notifications(hass)
    assert list(kept) == ["kept"]
    assert kept["kept"]["message"] == "Untouched."
    assert kept["kept"]["title"] == "Kept"
    assert kept["kept"]["created_at"] == datetime.fromisoformat(
        "2026-11-01T12:00:00+00:00"
    )


async def test_waits_for_persistent_notifications(hass: HomeAssistant) -> None:
    """Without the integration loaded, there is no action yet."""
    assert not list_service.SpookService(hass).async_register()
    assert not hass.services.has_service("persistent_notification", "list")
