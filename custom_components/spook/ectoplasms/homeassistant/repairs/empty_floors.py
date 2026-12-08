"""Spook - Your homie."""

from __future__ import annotations

from datetime import timedelta

from homeassistant.components import automation
from homeassistant.const import EVENT_LOVELACE_UPDATED
from homeassistant.helpers import (
    area_registry as ar,
    floor_registry as fr,
)
from homeassistant.util import dt as dt_util

from ....base.settings import TIDINESS_GRACE_DAYS, async_get_settings
from ....const import LOGGER
from ....references.registry_usage import async_empty_floors
from ....repairs import AbstractSpookRepair
from ...template.configuration import EVENT_TEMPLATE_RELOADED


class SpookRepair(AbstractSpookRepair):
    """Spook repair finds floors that hold no areas and are used nowhere.

    A floor exists to group areas. One with no areas, and nothing naming it,
    is dead weight. Surfaced as tidiness, with a fix flow to remove it. Named
    counts in the same places as for an empty area, by its ID, or in a
    template by its name or an alias.
    """

    domain = "homeassistant"
    repair = "empty_floors"
    # An automation or script that starts or stops naming a floor says so
    # once its reload is done: automations with their reload event, scripts
    # by going and coming back. Edited, it is no registry change at all.
    # Neither is a template entity from YAML reloaded, or a dashboard saved.
    inspect_events = {
        automation.EVENT_AUTOMATION_RELOADED,
        EVENT_TEMPLATE_RELOADED,
        EVENT_LOVELACE_UPDATED,
        fr.EVENT_FLOOR_REGISTRY_UPDATED,
        ar.EVENT_AREA_REGISTRY_UPDATED,
    }
    inspect_on_entity_added_or_removed = "script"
    # A template helper or a count helper changed in the UI: what a
    # template looks up, or what a count selects, keeps one in use.
    inspect_config_entry_changed = frozenset({"template", "spook_count"})
    # Once a day: one younger than the tidiness grace is left alone, and nothing
    # that happens to the floor says when it is old enough to look at.
    inspect_interval = timedelta(days=1)
    automatically_clean_up_issues = True
    # Time to finish setting it up, a day unless set on the Settings page.
    inspect_on_setting = TIDINESS_GRACE_DAYS
    # By the ID of the floor every issue is filed under.
    excluded_by_label = "floor"

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        floor_registry = fr.async_get(self.hass)

        grace = timedelta(
            days=async_get_settings(self.hass).number(TIDINESS_GRACE_DAYS)
        )
        cutoff = dt_util.utcnow() - grace
        aged: list[fr.FloorEntry] = []
        for floor in floor_registry.async_list_floors():
            self.possible_issue_ids.add(floor.floor_id)

            # Just created; leave time to assign areas.
            if floor.created_at <= cutoff:
                aged.append(floor)

        for floor in await async_empty_floors(self.hass, aged, shared=True):
            self.async_create_issue(
                issue_id=floor.floor_id,
                is_fixable=True,
                data={"empty_floor_id": floor.floor_id, "floor": floor.name},
                translation_placeholders={"floor": floor.name},
            )
