"""Spook - Your homie."""

from __future__ import annotations

from datetime import timedelta

from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from ....const import LOGGER
from ....energy_dashboard.preferences import (
    SIGNAL_ENERGY_SETTINGS_SAVED,
    async_follow_energy_settings,
    async_has_energy_settings,
    async_unknown_energy_entities,
)
from ....recorder_database.questions import RecorderDidNotAnswer
from ....references.entity_suggestions import async_describe_unknown_entities
from ....repairs import AbstractSpookRepair, CouldNotLook


class SpookRepair(AbstractSpookRepair):
    """Spook repair finds unknown entities referenced in the energy dashboard.

    Home Assistant validates the energy preferences but only surfaces the
    result inside the energy configuration panel; a removed entity left in
    the energy dashboard otherwise goes unnoticed.
    """

    domain = "energy"
    repair = "energy_unknown_references"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
    }

    # Whether a source counts as known now depends on what the recorder holds,
    # and statistics arriving or being cleared raises no event at all. Without
    # a clock, an issue raised before the first import would sit there until
    # some unrelated registry change happened along, which on a quiet system
    # can be a long time.
    inspect_interval = timedelta(hours=1)

    automatically_clean_up_issues = True

    async def async_activate(self) -> None:
        """Activate the repair, and look again when the energy settings are saved.

        Somebody picking another entity in the energy settings fixes what
        this reports, and nothing in the registries changes when they do.
        Without this the issue stayed until the next look on the clock.
        #2067.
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

        # Looked at all the same: a recorder that is migrating still keeps
        # what is up, the same as it does with energy settings.
        if not await async_has_energy_settings(self.hass):
            self.async_found_nothing_to_look_at()

        try:
            unknown = await async_unknown_energy_entities(self.hass)
        except RecorderDidNotAnswer as reason:
            # Without the statistics, an imported source looks unknown. What
            # is up stays up rather than getting judged on half the answer.
            raise CouldNotLook(str(reason)) from reason

        if unknown:
            entities = await async_describe_unknown_entities(self.hass, sorted(unknown))
            self.async_create_issue(
                issue_id=self.repair,
                references=unknown,
                is_fixable=True,
                data={
                    "energy_unknown_entity_ids": ",".join(sorted(unknown)),
                    "entities": entities,
                },
                translation_placeholders={"entities": entities},
            )
