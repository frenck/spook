"""Tests for the solar forecasts in the energy settings that are gone."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock

from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    mock_config_flow,
    mock_integration,
    mock_platform,
)
import pytest

from homeassistant.components.energy.data import async_get_manager
from homeassistant.config_entries import ConfigFlow
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.energy.repairs.unknown_solar_forecasts import (
    SpookRepair,
)
from custom_components.spook.energy_dashboard.preferences import (
    energy_preferences_without_solar_forecasts,
)
from custom_components.spook.repairs import (
    EnergyUnknownSolarForecastsFixFlow,
    async_create_fix_flow,
)
from tests.repair_helpers import (
    async_disable_config_entry,
    async_issue_about,
    async_wait_out_the_repair,
    wire_fix_flow,
)
from tests.energy_settings_helpers import async_save_energy, energy_lists

if TYPE_CHECKING:
    from collections.abc import Iterator

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.components.energy.data import EnergyManager
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

_ISSUE_ID = "energy_unknown_solar_forecasts_energy_unknown_solar_forecasts"

# What the forecast integration of these tests says, so a forecast that is
# drawn can be told apart from one that is skipped.
_FORECAST = {"wh_hours": {"2026-12-01T12:00:00+00:00": 1234}}


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts."""
    _ = recorder_db_url, enable_custom_integrations


class _ForecastFlow(ConfigFlow, domain="spook_forecast"):
    """A config flow that does nothing, for entries that set up."""


@pytest.fixture(autouse=True)
def forecast_flow() -> Iterator[None]:
    """Give the forecast integration of these tests its config flow."""
    with mock_config_flow("spook_forecast", _ForecastFlow):
        yield


def _solar(*forecasts: str) -> dict[str, Any]:
    """Return a solar source that takes its forecast from these entries."""
    return {
        "type": "solar",
        "stat_energy_from": "sensor.solar_production",
        "config_entry_solar_forecast": list(forecasts),
    }


async def _forecast_entry(
    hass: HomeAssistant, *, set_up: bool = True
) -> MockConfigEntry:
    """Add the entry of a solar forecast integration, set up and forecasting.

    Standing in for Forecast.Solar, which would go out to the internet for
    its forecast. Neither has anything that takes an entry out of the energy
    settings when it is removed.
    """

    async def _async_get_solar_forecast(
        _hass: HomeAssistant, _entry_id: str
    ) -> dict[str, Any]:
        return _FORECAST

    mock_integration(
        hass,
        MockModule(
            "spook_forecast",
            async_setup_entry=AsyncMock(return_value=None),
            async_unload_entry=AsyncMock(return_value=None),
        ),
    )
    mock_platform(hass, "spook_forecast.config_flow")
    mock_platform(
        hass,
        "spook_forecast.energy",
        SimpleNamespace(async_get_solar_forecast=_async_get_solar_forecast),
    )

    entry = MockConfigEntry(domain="spook_forecast")
    entry.add_to_hass(hass)
    if set_up:
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
    return entry


async def _removed_entry_id(hass: HomeAssistant) -> str:
    """Return the ID of a forecast entry that existed, and was removed."""
    entry = await _forecast_entry(hass)
    await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()
    return entry.entry_id


async def _energy_settings(
    hass: HomeAssistant, sources: list[dict[str, Any]]
) -> EnergyManager:
    """Give Home Assistant these energy sources, with energy loaded."""
    hass.config.components.add("energy")
    manager = await async_get_manager(hass)
    await async_save_energy(manager, {"energy_sources": sources})
    return manager


# What Home Assistant does, and why this repair exists at all.


@pytest.mark.usefixtures("recorder_mock")
async def test_home_assistant_keeps_a_removed_forecast(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test a removed forecast stays in the energy settings, and is skipped.

    Nothing in Home Assistant takes it out, and the dashboard asking for the
    forecast gets nothing for it and no word about why. The day this fails,
    Home Assistant cleans up after itself and the repair can go.
    """
    assert await async_setup_component(hass, "energy", {})
    live = await _forecast_entry(hass)
    gone = await _forecast_entry(hass)
    client = await hass_ws_client(hass)

    await client.send_json_auto_id(
        {
            "type": "energy/save_prefs",
            "energy_sources": [_solar(live.entry_id, gone.entry_id)],
        }
    )
    assert (await client.receive_json())["success"]

    await hass.config_entries.async_remove(gone.entry_id)
    await hass.async_block_till_done()

    manager = await async_get_manager(hass)
    assert manager.data
    assert energy_lists(manager)["energy_sources"][0][
        "config_entry_solar_forecast"
    ] == [
        live.entry_id,
        gone.entry_id,
    ]

    await client.send_json_auto_id({"type": "energy/solar_forecast"})
    response = await client.receive_json()
    assert response["success"]
    assert response["result"] == {live.entry_id: _FORECAST}


# The repair.


async def test_a_removed_forecast_is_reported_the_moment_it_goes(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test removing the entry raises the issue, without waiting for a clock."""
    live = await _forecast_entry(hass)
    going = await _forecast_entry(hass)
    await _energy_settings(hass, [_solar(live.entry_id, going.entry_id)])
    repair = SpookRepair(hass)
    await repair.async_activate()
    await async_wait_out_the_repair(hass, freezer)
    assert async_issue_about(issue_registry, _ISSUE_ID) is None

    await hass.config_entries.async_remove(going.entry_id)
    await async_wait_out_the_repair(hass, freezer)
    await repair.async_deactivate()

    issue = async_issue_about(issue_registry, _ISSUE_ID)
    assert issue
    assert issue.is_fixable
    assert issue.translation_placeholders == {"config_entries": f"- `{going.entry_id}`"}
    assert issue.data
    assert issue.data["energy_unknown_solar_forecast_ids"] == going.entry_id
    assert issue.data["config_entries"] == f"- `{going.entry_id}`"


async def test_an_entry_that_is_not_loaded_is_not_unknown(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an entry that never set up, or is disabled, raises nothing.

    It is there all the same, and its forecast comes back with it.
    """
    not_loaded = await _forecast_entry(hass, set_up=False)
    disabled = await _forecast_entry(hass)
    await async_disable_config_entry(hass, disabled)
    await _energy_settings(hass, [_solar(not_loaded.entry_id, disabled.entry_id)])

    await SpookRepair(hass).async_inspect()

    assert async_issue_about(issue_registry, _ISSUE_ID) is None


async def test_unticking_it_takes_the_issue_away(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test energy settings saved without the forecast clear the issue.

    No config entry changes when they are saved, so the repair has to hear
    about it from the energy settings themselves.
    """
    gone = await _removed_entry_id(hass)
    manager = await _energy_settings(hass, [_solar(gone)])
    repair = SpookRepair(hass)
    await repair.async_activate()
    await async_wait_out_the_repair(hass, freezer)
    assert async_issue_about(issue_registry, _ISSUE_ID)

    await async_save_energy(manager, {"energy_sources": [_solar()]})
    await async_wait_out_the_repair(hass, freezer)
    await repair.async_deactivate()

    assert async_issue_about(issue_registry, _ISSUE_ID) is None


async def test_energy_not_set_up_is_a_no_op(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the repair does nothing when the energy dashboard is absent."""
    await SpookRepair(hass).async_inspect()

    assert async_issue_about(issue_registry, _ISSUE_ID) is None


# Taking it out of the settings, on its own.


def test_taking_out_leaves_the_rest_alone() -> None:
    """Test only the given forecasts go, and the settings passed in stay."""
    preferences = {
        "energy_sources": [
            _solar("gone", "live"),
            _solar("gone"),
            {"type": "gas", "stat_energy_from": "sensor.gas"},
            {"type": "solar", "stat_energy_from": "sensor.roof"},
        ],
        "device_consumption": [{"stat_consumption": "sensor.fridge"}],
    }

    cleaned = energy_preferences_without_solar_forecasts(preferences, {"gone"})

    assert cleaned == {
        "energy_sources": [
            _solar("live"),
            {
                "type": "solar",
                "stat_energy_from": "sensor.solar_production",
                "config_entry_solar_forecast": None,
            },
            {"type": "gas", "stat_energy_from": "sensor.gas"},
            {"type": "solar", "stat_energy_from": "sensor.roof"},
        ]
    }
    assert preferences["energy_sources"][0] == _solar("gone", "live")


# The fix.


def _flow(hass: HomeAssistant, offered: str) -> EnergyUnknownSolarForecastsFixFlow:
    """Return the fix flow for an issue that showed these forecasts."""
    flow = wire_fix_flow(hass, EnergyUnknownSolarForecastsFixFlow(), _ISSUE_ID)
    flow.data = {
        "energy_unknown_solar_forecast_ids": offered,
        "config_entries": "- the list",
    }
    return flow


async def test_the_flow_is_chosen_for_this_issue(hass: HomeAssistant) -> None:
    """Test the issue gets the menu with the three choices."""
    flow = await async_create_fix_flow(
        hass, _ISSUE_ID, {"energy_unknown_solar_forecast_ids": "gone"}
    )

    assert isinstance(flow, EnergyUnknownSolarForecastsFixFlow)


async def test_the_menu_lists_what_was_shown(hass: HomeAssistant) -> None:
    """Test the menu names the forecasts the way the issue named them."""
    gone = await _removed_entry_id(hass)
    await _energy_settings(hass, [_solar(gone)])

    result = await _flow(hass, gone).async_step_init()

    assert result["menu_options"] == ["remove", "manage", "ignore"]
    assert result["description_placeholders"] == {"config_entries": "- the list"}


async def test_taking_out_keeps_what_is_still_there(hass: HomeAssistant) -> None:
    """Test only the removed forecasts go, and the rest of the settings stay."""
    live = await _forecast_entry(hass)
    gone = await _removed_entry_id(hass)
    battery = {
        "type": "battery",
        "stat_energy_from": "sensor.battery_out",
        "stat_energy_to": "sensor.battery_in",
    }
    manager = await _energy_settings(
        hass, [_solar(gone, live.entry_id), _solar(gone), battery]
    )
    await async_save_energy(
        manager, {"device_consumption": [{"stat_consumption": "sensor.fridge"}]}
    )

    result = await _flow(hass, gone).async_step_remove()

    assert result["type"] == "create_entry"
    assert manager.data
    assert energy_lists(manager)["energy_sources"] == [
        _solar(live.entry_id),
        {
            "type": "solar",
            "stat_energy_from": "sensor.solar_production",
            "config_entry_solar_forecast": None,
        },
        battery,
    ]
    assert energy_lists(manager)["device_consumption"] == [
        {"stat_consumption": "sensor.fridge"}
    ]


async def test_one_that_is_there_by_the_press_stays(hass: HomeAssistant) -> None:
    """Test a forecast with an entry when the button is pressed is kept.

    The issue showed it as gone, and something restored the entry since.
    """
    gone = await _removed_entry_id(hass)
    back = await _forecast_entry(hass)
    manager = await _energy_settings(hass, [_solar(gone, back.entry_id)])

    result = await _flow(hass, f"{gone},{back.entry_id}").async_step_remove()

    assert result["type"] == "create_entry"
    assert manager.data
    assert energy_lists(manager)["energy_sources"] == [_solar(back.entry_id)]


async def test_nothing_is_taken_out_that_was_never_shown(
    hass: HomeAssistant,
) -> None:
    """Test a forecast that went after the issue was raised stays."""
    shown = await _removed_entry_id(hass)
    later = await _removed_entry_id(hass)
    manager = await _energy_settings(hass, [_solar(shown, later)])

    await _flow(hass, shown).async_step_remove()

    assert manager.data
    assert energy_lists(manager)["energy_sources"] == [_solar(later)]


async def test_settings_changed_elsewhere_take_out_nothing(
    hass: HomeAssistant,
) -> None:
    """Test a forecast somebody took out already leaves nothing to write."""
    gone = await _removed_entry_id(hass)
    manager = await _energy_settings(hass, [_solar()])

    result = await _flow(hass, gone).async_step_remove()

    assert result["type"] == "abort"
    assert result["reason"] == "nothing_to_remove"
    assert manager.data
    assert energy_lists(manager)["energy_sources"] == [_solar()]
