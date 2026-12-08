"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.homeassistant.scene import EVENT_SCENE_RELOADED
from homeassistant.const import (
    EVENT_COMPONENT_LOADED,
    EVENT_SERVICE_REGISTERED,
    EVENT_SERVICE_REMOVED,
)
from homeassistant.helpers import entity_registry as er

from ....const import LOGGER
from ....references.entity_filtering import (
    async_filter_known_entity_ids,
    async_get_all_entity_ids,
)
from ....references.entity_suggestions import async_describe_unknown_entities
from ....repairs import LOOK_AT_LEAST_DAILY, AbstractSpookRepair

if TYPE_CHECKING:
    from homeassistant.components.homeassistant import scene


class SpookRepair(AbstractSpookRepair):
    """Spook repair tries to find unknown entities in scenes."""

    domain = "scene"
    repair = "scene_unknown_entity_references"
    # A name that is an action is no unknown entity, so an action coming or
    # going changes the answer.
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_SCENE_RELOADED,
        EVENT_SERVICE_REGISTERED,
        EVENT_SERVICE_REMOVED,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
    }
    inspect_interval = LOOK_AT_LEAST_DAILY
    # An entity in a scene can be state-only, coming and going without the
    # entity registry hearing. A scene made with `scene.create` comes and
    # goes the same way.
    inspect_on_entity_added_or_removed = True

    automatically_clean_up_issues = True
    excluded_by_label = "entity"
    references_kind = "entity"

    async def async_inspect(self) -> None:
        """Trigger a inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        # Check if Home Assistant scenes are loaded
        if "homeassistant_scene" not in self.hass.data:
            self.async_found_nothing_to_look_at()
            return

        scenes: list[scene.HomeAssistantScene] = self.hass.data[
            "homeassistant_scene"
        ].entities.values()
        if not scenes:
            self.async_found_nothing_to_look_at()

        known_entity_ids = async_get_all_entity_ids(self.hass)

        # Taken as a snapshot: describing what is missing can hand the event
        # loop a turn, and a change to the live collection during it ends the
        # inspection in a `RuntimeError`. #1558.
        for entity in list(scenes):
            if unknown_entities := async_filter_known_entity_ids(
                self.hass,
                entity_ids=entity.scene_config.states,
                known_entity_ids=known_entity_ids,
            ):
                # Scenes created in YAML can lack a unique ID, in which case
                # there is no editor to deep-link to; fall back to the
                # scene overview page.
                edit_url = (
                    f"/config/scene/edit/{entity.unique_id}"
                    if entity.unique_id is not None
                    else "/config/scene/dashboard"
                )
                self.async_create_issue(
                    issue_id=entity.entity_id,
                    references=unknown_entities,
                    translation_placeholders={
                        "entities": await async_describe_unknown_entities(
                            self.hass, sorted(unknown_entities)
                        ),
                        "scene": entity.name,
                        "entity_id": entity.entity_id,
                        "edit": edit_url,
                    },
                )
                LOGGER.debug(
                    "Spook found unknown entities references in %s "
                    "and created an issue for it; Entities: %s",
                    entity.entity_id,
                    ", ".join(unknown_entities),
                )
