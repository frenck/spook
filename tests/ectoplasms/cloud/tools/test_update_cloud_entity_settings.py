"""Tests for the spook__update_cloud_entity_settings tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.homeassistant.exposed_entities import (
    async_get_assistant_settings,
)

import pytest
from tests.ectoplasms.cloud.tools.cloud_stand_in import (
    BACK_DOOR,
    FRONT_DOOR,
    make_cloud,
    set_up_cloud,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.cloud.tools.conftest import CallTool

_NAME = "spook__update_cloud_entity_settings"
GOOGLE = "cloud.google_assistant"


def _skips_pin(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether Google skips the PIN for an entity, as stored."""
    options = async_get_assistant_settings(hass, GOOGLE).get(entity_id, {})
    return options.get("disable_2fa") is True


@pytest.mark.usefixtures("cloud", "doors")
async def test_skipping_the_pin_takes_a_confirm(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test skipping the PIN lists first, and only changes with its token."""
    asked = await call(
        _NAME, hass_admin_user, entity_ids=[FRONT_DOOR], disable_2fa=True
    )

    assert not asked.error
    assert asked.data["action"] == "nothing_changed"
    assert [row["entity_id"] for row in asked.data["would_open_without_pin"]] == [
        FRONT_DOOR
    ]
    assert not _skips_pin(hass, FRONT_DOOR)

    wrong = await call(
        _NAME,
        hass_admin_user,
        entity_ids=[FRONT_DOOR],
        disable_2fa=True,
        confirm="not-the-token",
    )
    assert wrong.error
    assert not _skips_pin(hass, FRONT_DOOR)

    # Another list of entities is another token.
    other = await call(
        _NAME,
        hass_admin_user,
        entity_ids=[FRONT_DOOR, BACK_DOOR],
        disable_2fa=True,
        confirm=asked.data["confirm"],
    )
    assert other.error

    done = await call(
        _NAME,
        hass_admin_user,
        entity_ids=[FRONT_DOOR],
        disable_2fa=True,
        confirm=asked.data["confirm"],
    )
    assert not done.error
    assert done.data["changed"] == [FRONT_DOOR]
    assert _skips_pin(hass, FRONT_DOOR)


@pytest.mark.usefixtures("cloud", "doors")
async def test_asking_again_is_one_step(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test asking for the PIN again goes in one step, and says what was."""
    asked = await call(
        _NAME, hass_admin_user, entity_ids=[FRONT_DOOR], disable_2fa=True
    )
    await call(
        _NAME,
        hass_admin_user,
        entity_ids=[FRONT_DOOR],
        disable_2fa=True,
        confirm=asked.data["confirm"],
    )

    result = await call(
        _NAME,
        hass_admin_user,
        entity_ids=[FRONT_DOOR, BACK_DOOR, "lock.gone"],
        disable_2fa=False,
    )

    assert not result.error
    assert result.data["action"] == "asks_for_pin"
    assert result.data["changed"] == [FRONT_DOOR]
    assert result.data["already_that_way"] == [BACK_DOOR]
    assert result.data["not_found"] == ["lock.gone"]
    assert not _skips_pin(hass, FRONT_DOOR)


@pytest.mark.usefixtures("cloud", "doors")
async def test_already_skipping_needs_no_confirm(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test what already skips the PIN lets nobody in who was not, so no list."""
    asked = await call(
        _NAME, hass_admin_user, entity_ids=[FRONT_DOOR], disable_2fa=True
    )
    await call(
        _NAME,
        hass_admin_user,
        entity_ids=[FRONT_DOOR],
        disable_2fa=True,
        confirm=asked.data["confirm"],
    )

    result = await call(
        _NAME, hass_admin_user, entity_ids=[FRONT_DOOR], disable_2fa=True
    )

    assert result.data["already_that_way"] == [FRONT_DOOR]


@pytest.mark.usefixtures("doors")
async def test_signed_out_changes_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a signed out cloud is refused, as the cloud's own command is."""
    set_up_cloud(hass, make_cloud(logged_in=False))

    result = await call(
        _NAME, hass_admin_user, entity_ids=[FRONT_DOOR], disable_2fa=False
    )

    assert result.error


@pytest.mark.usefixtures("cloud", "doors")
async def test_no_user_changes_nothing(call: CallTool) -> None:
    """Test a request without a user is refused: a change wants to know who."""
    result = await call(_NAME, None, entity_ids=[FRONT_DOOR], disable_2fa=False)

    assert result.error
