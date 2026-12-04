"""Tests for the labs.disable_preview_feature action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from homeassistant.components.labs import (
    async_is_preview_feature_enabled,
    async_update_preview_feature,
)
from homeassistant.components.labs.const import LABS_DATA
from homeassistant.exceptions import HomeAssistantError, Unauthorized

from custom_components.spook.ectoplasms.labs.services import disable_preview_feature
import pytest
from tests.ectoplasms.labs.conftest import async_call, stored

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import Event, HomeAssistant

pytestmark = pytest.mark.usefixtures("spook_translations")

_ACTION = "disable_preview_feature"


@pytest.fixture(autouse=True)
async def winter_mode_on(hass: HomeAssistant) -> None:
    """Register the action, with winter mode switched on on the Labs page."""
    assert disable_preview_feature.SpookService(hass).async_register()
    await async_update_preview_feature(hass, "frontend", "winter_mode", enabled=True)


async def test_winter_mode_off(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    hass_storage: dict[str, Any],
    labs_updated: list[Event],
) -> None:
    """Test it switches winter mode off, stored, and tells the frontend."""
    await async_call(
        hass, _ACTION, hass_admin_user, preview_feature="frontend.winter_mode"
    )

    assert not async_is_preview_feature_enabled(hass, "frontend", "winter_mode")
    assert stored(hass_storage) == []
    assert [event.data for event in labs_updated] == [
        {"domain": "frontend", "preview_feature": "winter_mode", "enabled": False}
    ]


async def test_off_already_changes_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser, labs_updated: list[Event]
) -> None:
    """Test switching off what is off writes nothing, and tells nobody."""
    with patch.object(hass.data[LABS_DATA].store, "async_save") as save:
        await async_call(
            hass, _ACTION, hass_admin_user, preview_feature="analytics.snapshots"
        )

    save.assert_not_called()
    assert not labs_updated


async def test_off_for_an_integration_not_set_up(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test one of an integration that is not set up can still go off.

    Off is what an integration finds once it sets up, so nothing hides.
    """
    await async_update_preview_feature(
        hass, "kitchen_sink", "special_repair", enabled=True
    )

    await async_call(
        hass, _ACTION, hass_admin_user, preview_feature="kitchen_sink.special_repair"
    )

    assert not async_is_preview_feature_enabled(hass, "kitchen_sink", "special_repair")


async def test_unknown_preview_feature(
    hass: HomeAssistant, hass_admin_user: MockUser, labs_updated: list[Event]
) -> None:
    """Test a preview feature Labs does not know is refused, by its name."""
    with pytest.raises(
        HomeAssistantError,
        match=r"Home Assistant Labs has no preview feature winter_mode\.",
    ):
        await async_call(hass, _ACTION, hass_admin_user, preview_feature="winter_mode")

    assert async_is_preview_feature_enabled(hass, "frontend", "winter_mode")
    assert not labs_updated


async def test_refused_for_a_non_admin(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test only an admin switches it, as on the Labs page."""
    with pytest.raises(Unauthorized):
        await async_call(
            hass, _ACTION, hass_read_only_user, preview_feature="frontend.winter_mode"
        )

    assert async_is_preview_feature_enabled(hass, "frontend", "winter_mode")
