"""Spook - Your homie."""

from __future__ import annotations

from datetime import timedelta

from homeassistant.components import automation
from homeassistant.const import EVENT_LOVELACE_UPDATED
from homeassistant.core import callback
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    label_registry as lr,
)
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util import dt as dt_util

from ....base.settings import (
    SIGNAL_EXCLUSION_LABEL_CHANGED,
    TIDINESS_GRACE_DAYS,
    async_get_settings,
)
from ....const import LOGGER
from ....issues.exclusions import async_label_id
from ....references.registry_usage import async_unused_labels
from ....repairs import AbstractSpookRepair
from ...template.configuration import EVENT_TEMPLATE_RELOADED


class SpookRepair(AbstractSpookRepair):
    """Spook repair finds labels that are not applied to anything.

    A label that is on no entity, device, or area, and that nothing names,
    is not doing anything. Surfaced as tidiness, with a fix flow to remove
    it. Named counts in the same places as for an empty area, by its ID, or
    in a template by its name.
    """

    domain = "homeassistant"
    repair = "unused_labels"
    # An automation or script that starts or stops naming a label says so
    # once its reload is done: automations with their reload event, scripts
    # by going and coming back. Edited, it is no registry change at all.
    # Neither is a template entity from YAML reloaded, or a dashboard saved.
    inspect_events = {
        automation.EVENT_AUTOMATION_RELOADED,
        EVENT_TEMPLATE_RELOADED,
        EVENT_LOVELACE_UPDATED,
        lr.EVENT_LABEL_REGISTRY_UPDATED,
        ar.EVENT_AREA_REGISTRY_UPDATED,
        dr.EVENT_DEVICE_REGISTRY_UPDATED,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
    }
    inspect_entity_registry_fields = frozenset({"labels"})
    inspect_on_entity_added_or_removed = "script"
    # A template helper or a count helper changed in the UI: what a
    # template looks up, or what a count selects, keeps one in use.
    inspect_config_entry_changed = frozenset({"template", "spook_count"})
    # Once a day: one younger than the tidiness grace is left alone, and nothing
    # that happens to the label says when it is old enough to look at.
    inspect_interval = timedelta(days=1)
    automatically_clean_up_issues = True
    # Time to finish setting it up, a day unless set on the Settings page.
    inspect_on_setting = TIDINESS_GRACE_DAYS
    # By the ID of the label every issue is filed under.
    excluded_by_label = "label"

    async def async_activate(self) -> None:
        """Also look again once another label is Spook's own.

        A label Spook takes over is not announced by Home Assistant, and an
        unused one reported before would stay up as tidying to do, while it
        is Spook's label and on nothing for a reason.
        """
        await super().async_activate()
        self._event_subs.add(
            async_dispatcher_connect(
                self.hass, SIGNAL_EXCLUSION_LABEL_CHANGED, self._async_label_is_spooks
            )
        )

    @callback
    def _async_label_is_spooks(self, _label_id: str) -> None:
        """Look again, on the event loop: the debouncer is not thread safe."""
        self.inspect_debouncer.async_schedule_call()

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        label_registry = lr.async_get(self.hass)

        # Spook's own label is on nothing in most houses, and that is fine:
        # nothing is kept out of Spook's sight. Removing it is not tidying.
        spook_label_id = async_label_id(self.hass)

        grace = timedelta(
            days=async_get_settings(self.hass).number(TIDINESS_GRACE_DAYS)
        )
        cutoff = dt_util.utcnow() - grace
        aged: list[lr.LabelEntry] = []
        for label in label_registry.async_list_labels():
            self.possible_issue_ids.add(label.label_id)

            if label.label_id == spook_label_id:
                continue
            # Just created; leave time to apply it to something.
            if label.created_at <= cutoff:
                aged.append(label)

        for label in await async_unused_labels(self.hass, aged, shared=True):
            self.async_create_issue(
                issue_id=label.label_id,
                is_fixable=True,
                data={"unused_label_id": label.label_id, "label": label.name},
                translation_placeholders={"label": label.name},
            )
