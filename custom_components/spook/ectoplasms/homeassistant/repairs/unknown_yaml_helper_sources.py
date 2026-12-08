"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.const import (
    ATTR_RESTORED,
    EVENT_COMPONENT_LOADED,
    EVENT_STATE_CHANGED,
)
from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er

from ....references.entity_filtering import async_get_all_entity_ids
from ....repairs import LOOK_AT_LEAST_DAILY, AbstractSpookRepair
from ....ui_helpers.sources import (
    async_unknown_yaml_helper_sources,
    async_yaml_helpers,
    yaml_helper_sources,
)

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.core import Event, HomeAssistant, State


def _restored(state: State | None) -> bool:
    """Return whether a state is the one Home Assistant keeps while away."""
    return state is not None and state.attributes.get(ATTR_RESTORED) is True


class SpookRepair(AbstractSpookRepair):
    """Spook repair that finds YAML helpers running on unknown source entities.

    A helper set up in YAML has no config entry to read, so this asks the
    running entity. A helper whose platform failed to set up at all is not
    running, and so not seen.
    """

    domain = "homeassistant"
    repair = "unknown_yaml_helper_sources"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
    }
    inspect_interval = LOOK_AT_LEAST_DAILY
    # A source can be state-only, a YAML sensor without a unique ID, which
    # arrives long after the helper that reads it, without the entity
    # registry hearing.
    inspect_on_entity_added_or_removed = True

    automatically_clean_up_issues = True
    excluded_by_label = "entity"
    references_kind = "entity"

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the repair."""
        super().__init__(hass)
        self._helper_entity_ids: set[str] = set()

    async def async_activate(self) -> None:
        """Look again once a helper is back from a reload.

        A reload is how a fixed YAML configuration gets read. One without a
        unique ID goes and comes back, which the base hears. One in the
        entity registry waits the reload out in the state Home Assistant
        keeps for it while it is away, which only shows on the helpers the
        last look found.
        """
        await super().async_activate()

        @callback
        def _reloaded(event_data: Mapping[str, Any]) -> bool:
            """Return whether a helper went away for a reload, or is back."""
            return event_data.get("entity_id") in self._helper_entity_ids and (
                _restored(event_data.get("old_state"))
                or _restored(event_data.get("new_state"))
            )

        @callback
        def _look_again(_: Event) -> None:
            self.inspect_debouncer.async_schedule_call()

        self._event_subs.add(
            self.hass.bus.async_listen(
                EVENT_STATE_CHANGED, _look_again, event_filter=_reloaded
            )
        )

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        # Worked out once for the round, not once per helper.
        known_entity_ids = async_get_all_entity_ids(self.hass)

        helpers = [
            (platform, entity)
            for platform, entity in async_yaml_helpers(self.hass)
            if entity.entity_id is not None
        ]
        if not helpers:
            self.async_found_nothing_to_look_at()
            return

        # Added to, never replaced: a helper being reloaded is missing from
        # its platform until it is back, and a look in between would forget
        # it right before it returns.
        self._helper_entity_ids |= {entity.entity_id for _, entity in helpers}

        for platform, entity in helpers:
            unknown = async_unknown_yaml_helper_sources(
                self.hass,
                yaml_helper_sources(platform, entity),
                known_entity_ids=known_entity_ids,
            )
            if not unknown:
                continue

            state = self.hass.states.get(entity.entity_id)
            sources = "\n".join(f"- `{source}`" for source in sorted(unknown))
            self.async_create_issue(
                issue_id=entity.entity_id,
                references=unknown,
                issue_domain=platform.platform_name,
                translation_placeholders={
                    "helper": state.name if state else entity.entity_id,
                    "entity_id": entity.entity_id,
                    "domain": platform.platform_name,
                    "sources": sources,
                },
            )
