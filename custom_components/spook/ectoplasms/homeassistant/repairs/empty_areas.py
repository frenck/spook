"""Spook - Your homie."""

from __future__ import annotations

from datetime import timedelta

from homeassistant.components import automation
from homeassistant.const import EVENT_LOVELACE_UPDATED
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.util import dt as dt_util

from ....base.settings import TIDINESS_GRACE_DAYS, async_get_settings
from ....const import LOGGER
from ....references.registry_usage import async_unused_areas
from ....repairs import AbstractSpookRepair
from ...template.configuration import EVENT_TEMPLATE_RELOADED


class SpookRepair(AbstractSpookRepair):
    """Spook repair finds areas that hold nothing and are used nowhere.

    An area with no devices, no entities, no vacuum cleaning it, and nothing
    naming it is dead weight. Surfaced as tidiness, with a fix flow to
    remove it. Named counts anywhere: an automation, a script, a template
    helper, a template entity from YAML or a dashboard, by its ID, or in a
    template by its name or an alias.
    """

    domain = "homeassistant"
    repair = "empty_areas"
    # An automation or script that starts or stops naming an area says so
    # once its reload is done: automations with their reload event, scripts
    # by going and coming back. Edited, it is no registry change at all.
    # Neither is a template entity from YAML reloaded, or a dashboard saved.
    inspect_events = {
        automation.EVENT_AUTOMATION_RELOADED,
        EVENT_TEMPLATE_RELOADED,
        EVENT_LOVELACE_UPDATED,
        ar.EVENT_AREA_REGISTRY_UPDATED,
        dr.EVENT_DEVICE_REGISTRY_UPDATED,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
    }
    # An entity in the area, or a vacuum cleaning it by its own map.
    inspect_entity_registry_fields = frozenset({"area_id", "options"})
    inspect_on_entity_added_or_removed = "script"
    # A template helper or a count helper changed in the UI: what a
    # template looks up, or what a count selects, keeps one in use.
    inspect_config_entry_changed = frozenset({"template", "spook_count"})
    # Once a day: one younger than the tidiness grace is left alone, and nothing
    # that happens to the area says when it is old enough to look at.
    inspect_interval = timedelta(days=1)
    automatically_clean_up_issues = True
    # Time to finish setting it up, a day unless set on the Settings page.
    inspect_on_setting = TIDINESS_GRACE_DAYS
    excluded_by_label = "area"

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        area_registry = ar.async_get(self.hass)

        grace = timedelta(
            days=async_get_settings(self.hass).number(TIDINESS_GRACE_DAYS)
        )
        cutoff = dt_util.utcnow() - grace
        aged: list[ar.AreaEntry] = []
        for area in area_registry.async_list_areas():
            self.possible_issue_ids.add(area.id)

            # Just created; leave time to assign devices and entities.
            if area.created_at <= cutoff:
                aged.append(area)

        for area in await async_unused_areas(self.hass, aged, shared=True):
            self.async_create_issue(
                issue_id=area.id,
                is_fixable=True,
                data={"empty_area_id": area.id, "area": area.name},
                translation_placeholders={"area": area.name},
            )
