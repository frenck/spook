"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components.energy.data import async_get_manager
from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from ....const import LOGGER
from ....energy_dashboard.core_format import preferences_of
from ....energy_dashboard.preferences import (
    SIGNAL_ENERGY_SETTINGS_SAVED,
    async_follow_energy_settings,
    async_unknown_solar_forecasts,
    solar_forecasts,
)
from ....repairs import AbstractSpookRepair, format_config_entry_references


class SpookRepair(AbstractSpookRepair):
    """Spook repair finds solar forecasts in the energy settings that are gone.

    A solar source takes its forecast from the config entries it names.
    Removing such an entry leaves its ID behind: nothing in Home Assistant
    takes it out. The energy dashboard skips it without a word, and the
    energy settings only draw a box for entries that are there, so there is
    nothing to untick either.
    """

    domain = "energy"
    repair = "energy_unknown_solar_forecasts"
    inspect_events = {EVENT_COMPONENT_LOADED}

    # Removing the entry is what makes the forecast unknown, so that is the
    # moment to look. No clock: nothing else changes the answer.
    inspect_config_entry_changed = True

    automatically_clean_up_issues = True

    async def async_activate(self) -> None:
        """Activate the repair, and look again when the energy settings are saved.

        Somebody taking the forecast out in the energy settings fixes what
        this reports, and no config entry changes when they do.
        """
        await super().async_activate()

        async def _settings_saved() -> None:
            await self.inspect_debouncer.async_call()

        self._event_subs.add(
            async_dispatcher_connect(
                self.hass, SIGNAL_ENERGY_SETTINGS_SAVED, _settings_saved
            )
        )

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        if "energy" not in self.hass.config.components:
            self.async_found_nothing_to_look_at()
            return  # Energy dashboard is not set up.

        LOGGER.debug("Spook is inspecting: %s", self.repair)

        # Asked for here and not when activating: the energy integration may
        # load after Spook, and this is where it is known to be there.
        await async_follow_energy_settings(self.hass)

        preferences = preferences_of(await async_get_manager(self.hass))
        if not solar_forecasts(preferences):
            self.async_found_nothing_to_look_at()

        if unknown := async_unknown_solar_forecasts(self.hass, preferences):
            config_entries = format_config_entry_references(self.hass, sorted(unknown))
            self.async_create_issue(
                issue_id=self.repair,
                references=unknown,
                is_fixable=True,
                data={
                    "energy_unknown_solar_forecast_ids": ",".join(sorted(unknown)),
                    "config_entries": config_entries,
                },
                translation_placeholders={"config_entries": config_entries},
            )
