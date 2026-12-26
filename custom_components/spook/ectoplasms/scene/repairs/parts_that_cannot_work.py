"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.homeassistant.scene import EVENT_SCENE_RELOADED
from homeassistant.const import EVENT_COMPONENT_LOADED

from ....base.configuration_cache import read_once
from ....const import LOGGER
from ....repairs import AbstractSpookRepair
from ....writing.lint_repairs import CANNOT_WORK, finding_line, rules_of
from ....writing.lint_rules import lint
from ....writing.migration_checking import scene_settings

if TYPE_CHECKING:
    from homeassistant.components.homeassistant import scene


class SpookRepair(AbstractSpookRepair):
    """Spook repair tries to find what scenes can never set.

    Of the checks for what can never work, only one is about scenes: a light
    set by `color_temp` only, which lights no longer take. Activating the
    scene sets the rest of the light, and leaves its colour temperature as
    it was.

    A scene made with `scene.create` is left alone: nothing can edit it, and
    it is gone at the next restart.
    """

    domain = "scene"
    repair = "scene_parts_that_cannot_work"
    inspect_events = {EVENT_COMPONENT_LOADED, EVENT_SCENE_RELOADED}

    automatically_clean_up_issues = True
    excluded_by_label = "entity"

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        if "homeassistant_scene" not in self.hass.data:
            self.async_found_nothing_to_look_at()
            return

        # Taken as a snapshot, like the other scene repair does. #1558.
        scenes: list[scene.HomeAssistantScene] = list(
            self.hass.data["homeassistant_scene"].entities.values()
        )
        rules = rules_of(CANNOT_WORK)

        for entity in scenes:
            if entity.from_service:
                continue

            # Put together here for this look, so nothing to remember.
            with read_once():
                config = scene_settings(entity)
                found = list(
                    dict.fromkeys(
                        finding_line(rule, hit, config)
                        for rule, hit in lint(self.hass, "scene", config, rules)
                    )
                )
            if not found:
                continue

            # Scenes created in YAML can lack a unique ID, in which case
            # there is no editor to deep-link to; fall back to the scene
            # overview page.
            edit_url = (
                f"/config/scene/edit/{entity.unique_id}"
                if entity.unique_id is not None
                else "/config/scene/dashboard"
            )
            self.async_create_issue(
                issue_id=entity.entity_id,
                references=found,
                translation_placeholders={
                    "found": "\n".join(found),
                    "scene": entity.name,
                    "entity_id": entity.entity_id,
                    "edit": edit_url,
                },
            )
            LOGGER.debug(
                "Spook found what %s can never set and created an issue for it: %s",
                entity.entity_id,
                ", ".join(found),
            )
