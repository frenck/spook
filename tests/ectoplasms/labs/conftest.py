"""Fixtures for the tests of Spook's Labs actions and tools.

Home Assistant's own Labs, set up the way a start sets it up, with the
preview features of the integrations Home Assistant ships. Winter mode of
the frontend is the one switched, the one people asked for: the frontend
counts as set up, as it always is. The kitchen sink is the one that is not.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock

from homeassistant.components.backup import async_get_manager
from homeassistant.components.labs import async_is_preview_feature_enabled
from homeassistant.const import EVENT_LABS_UPDATED
from homeassistant.core import Context
from homeassistant.setup import async_setup_component

from pytest_homeassistant.common import async_capture_events
import pytest

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.components.backup.manager import BackupManager
    from homeassistant.core import Event, HomeAssistant

WINTER_MODE = "frontend.winter_mode"
# A preview feature Labs knows, of an integration that is not set up.
NOT_SET_UP = "kitchen_sink.special_repair"


@pytest.fixture(autouse=True)
async def labs(hass: HomeAssistant) -> None:
    """Set up Labs, and count the frontend as set up, as a start does."""
    assert await async_setup_component(hass, "labs", {})
    hass.config.components.add("frontend")


@pytest.fixture
def labs_updated(hass: HomeAssistant) -> list[Event]:
    """Return every labs_updated event from here on."""
    return async_capture_events(hass, EVENT_LABS_UPDATED)


@pytest.fixture
async def backup(hass: HomeAssistant) -> AsyncIterator[AsyncMock]:
    """Set up the backup integration, standing in for making the backup.

    The stand-in checks winter mode is still off while the backup is made.
    """
    assert await async_setup_component(hass, "backup", {})
    # Its config entry comes from a discovery flow, in a task of its own.
    await hass.async_block_till_done(wait_background_tasks=True)
    manager: BackupManager = async_get_manager(hass)

    async def _still_off() -> None:
        """Make the backup while the preview feature is still off."""
        assert not async_is_preview_feature_enabled(hass, "frontend", "winter_mode")

    create = AsyncMock(side_effect=_still_off)
    manager.async_create_automatic_backup = create

    yield create

    # Nothing left scheduled after the test.
    # pylint: disable-next=protected-access
    manager.config.data.schedule._unschedule_next(manager)  # noqa: SLF001


async def async_call(
    hass: HomeAssistant, service: str, user: MockUser, **data: Any
) -> None:
    """Call one of the Labs actions as this user."""
    await hass.services.async_call(
        "labs", service, data, blocking=True, context=Context(user_id=user.id)
    )


def stored(hass_storage: dict[str, Any]) -> list[dict[str, str]]:
    """Return the preview features Labs wrote to disk as switched on."""
    return hass_storage["core.labs"]["data"]["preview_feature_status"]
