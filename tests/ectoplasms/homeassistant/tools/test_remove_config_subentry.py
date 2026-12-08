"""Tests for the spook__remove_config_subentry tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry, async_mock_service

from homeassistant.config_entries import ConfigSubentryData, UnknownEntry
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.setup import async_setup_component

from custom_components.spook.usage.registry_removing import NOT_WHAT_WAS_SHOWN
import pytest
from tests.ectoplasms.homeassistant.tools.conftest import confirming

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__remove_config_subentry"
_WEATHER = "forecast"
_HOME = "01HOMEHOMEHOMEHOMEHOMEaaaa"
_CABIN = "01CABINCABINCABINCABINbbbb"
_HOME_SENSOR = "sensor.home_temperature"
_CABIN_SENSOR = "sensor.cabin_temperature"
_AUTOMATION = "automation.cabin_frost"


@pytest.fixture
def call(call: CallTool) -> CallTool:
    """Confirm the way a model does: with the token of the list it was shown."""
    return confirming(call)


@pytest.fixture
async def forecast(hass: HomeAssistant) -> ConfigEntry:
    """Return a weather entry with two locations, each a subentry.

    Each location has a device with a temperature sensor. An automation
    reads the cabin's.
    """
    entry = MockConfigEntry(
        domain=_WEATHER,
        title="Forecast",
        subentries_data=[
            ConfigSubentryData(
                data={},
                subentry_id=subentry_id,
                subentry_type="location",
                title=title,
                unique_id=title,
            )
            for subentry_id, title in ((_HOME, "Home"), (_CABIN, "Cabin"))
        ],
    )
    entry.add_to_hass(hass)

    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)
    for subentry_id, name in ((_HOME, "home"), (_CABIN, "cabin")):
        device = device_registry.async_get_or_create(
            config_entry_id=entry.entry_id,
            config_subentry_id=subentry_id,
            identifiers={(_WEATHER, name)},
            name=name.capitalize(),
        )
        entity_registry.async_get_or_create(
            "sensor",
            _WEATHER,
            f"{name}_temperature",
            suggested_object_id=f"{name}_temperature",
            config_entry=entry,
            config_subentry_id=subentry_id,
            device_id=device.id,
        )

    hass.states.async_set(_CABIN_SENSOR, "3")
    async_mock_service(hass, "notify", "notify")
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "frost",
                "alias": "Cabin frost",
                "triggers": [
                    {
                        "trigger": "numeric_state",
                        "entity_id": _CABIN_SENSOR,
                        "below": 0,
                    }
                ],
                "actions": [{"action": "notify.notify", "data": {"message": "Frost"}}],
            }
        },
    )
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    await hass.async_block_till_done()
    return entry


async def test_the_preview_removes_nothing(
    call: CallTool, hass_admin_user: MockUser, forecast: ConfigEntry
) -> None:
    """Test without confirm the subentry, what goes along and its users are listed.

    Only the cabin's: the home location stays out of it.
    """
    result = await call(
        _NAME, hass_admin_user, entry_id=forecast.entry_id, subentry_id=_CABIN
    )

    assert not result.error, result.data
    data = result.data
    assert data["action"] == "nothing_removed"
    assert data["subentry"] == {
        "subentry_id": _CABIN,
        "subentry_type": "location",
        "title": "Cabin",
    }
    assert [device["name"] for device in data["devices"]] == ["Cabin"]
    assert data["entities"] == [_CABIN_SENSOR]
    assert [usage["id"] for usage in data["used_by"]] == [_AUTOMATION]
    assert data["confirm"]
    assert _CABIN in forecast.subentries


async def test_confirm_removes_it_by_short_ids(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    forecast: ConfigEntry,
) -> None:
    """Test confirming removes the subentry, its device and entity, and no more.

    By the short IDs Home Assistant's own tools hand out.
    """
    result = await call(
        _NAME,
        hass_admin_user,
        entry_id=f"{_WEATHER}:{forecast.entry_id[-4:]}",
        subentry_id="location:bbbb",
        confirm=True,
    )
    await hass.async_block_till_done()

    assert not result.error, result.data
    assert result.data["action"] == "removed"
    assert result.data["broken_references"] == 1
    assert list(forecast.subentries) == [_HOME]
    entity_registry = er.async_get(hass)
    assert entity_registry.async_get(_CABIN_SENSOR) is None
    assert entity_registry.async_get(_HOME_SENSOR) is not None
    assert [
        device.name
        for device in dr.async_entries_for_config_entry(
            dr.async_get(hass), forecast.entry_id
        )
    ] == ["Home"]


async def test_the_entry_removed_meanwhile(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    forecast: ConfigEntry,
) -> None:
    """Test a refusal, not a crash, when the entry itself goes meanwhile."""
    with patch.object(
        hass.config_entries, "async_remove_subentry", side_effect=UnknownEntry
    ):
        result = await call(
            _NAME,
            hass_admin_user,
            entry_id=forecast.entry_id,
            subentry_id="location:bbbb",
            confirm=True,
        )

    assert result.error
    assert "Its subentries went with it" in result.data["error"]


async def test_a_stale_token_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    forecast: ConfigEntry,
) -> None:
    """Test a confirm for a list that no longer holds removes nothing."""
    listed = await call(
        _NAME, hass_admin_user, entry_id=forecast.entry_id, subentry_id=_CABIN
    )
    er.async_get(hass).async_get_or_create(
        "sensor",
        _WEATHER,
        "cabin_wind",
        config_entry=forecast,
        config_subentry_id=_CABIN,
    )

    result = await call(
        _NAME,
        hass_admin_user,
        entry_id=forecast.entry_id,
        subentry_id=_CABIN,
        confirm=listed.data["confirm"],
    )

    assert result.error
    assert result.data["error"] == NOT_WHAT_WAS_SHOWN
    assert _CABIN in forecast.subentries


async def test_a_renamed_subentry_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    forecast: ConfigEntry,
) -> None:
    """Test a subentry renamed since the list is not the one the person saw."""
    listed = await call(
        _NAME, hass_admin_user, entry_id=forecast.entry_id, subentry_id=_CABIN
    )
    hass.config_entries.async_update_subentry(
        forecast, forecast.subentries[_CABIN], title="Lodge"
    )

    result = await call(
        _NAME,
        hass_admin_user,
        entry_id=forecast.entry_id,
        subentry_id=_CABIN,
        confirm=listed.data["confirm"],
    )

    assert result.error
    assert result.data["error"] == NOT_WHAT_WAS_SHOWN
    assert _CABIN in forecast.subentries


async def test_the_token_of_another_subentry_is_refused(
    call: CallTool, hass_admin_user: MockUser, forecast: ConfigEntry
) -> None:
    """Test a token for the home location does not remove the cabin."""
    home = await call(
        _NAME, hass_admin_user, entry_id=forecast.entry_id, subentry_id=_HOME
    )

    result = await call(
        _NAME,
        hass_admin_user,
        entry_id=forecast.entry_id,
        subentry_id=_CABIN,
        confirm=home.data["confirm"],
    )

    assert result.error
    assert _CABIN in forecast.subentries


async def test_an_unknown_subentry(
    call: CallTool, hass_admin_user: MockUser, forecast: ConfigEntry
) -> None:
    """Test a subentry the entry does not have is said to be not there."""
    result = await call(
        _NAME, hass_admin_user, entry_id=forecast.entry_id, subentry_id="location:nope"
    )

    assert result.error
    assert "has no subentry" in result.data["error"]


async def test_an_unknown_entry(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test an entry that is not there is said to be not there."""
    result = await call(_NAME, hass_admin_user, entry_id="nope", subentry_id=_CABIN)

    assert result.error
    assert "config__get_config_entries" in result.data["error"]


async def test_refused_without_an_administrator(
    call: CallTool, paulus: User, forecast: ConfigEntry
) -> None:
    """Test a user who is not an administrator removes nothing, sees nothing."""
    result = await call(_NAME, paulus, entry_id=forecast.entry_id, subentry_id=_CABIN)

    assert result.error
    assert "administrators" in result.data["error"]
    assert _CABIN in forecast.subentries
