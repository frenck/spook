"""Spook - Your homie."""

from __future__ import annotations

from functools import partial
from typing import TYPE_CHECKING

from homeassistant.components import script
from homeassistant.helpers import area_registry as ar, floor_registry as fr

from ....references.entity_filtering import (
    async_filter_known_floor_ids,
    async_get_all_floor_ids,
)
from ....references.extraction import (
    async_raw_config_references,
    core_references,
    only_in_disabled_steps,
)
from ....repairs import AbstractSpookEntityComponentUnknownReferencesRepair

if TYPE_CHECKING:
    from typing import Any


class SpookRepair(AbstractSpookEntityComponentUnknownReferencesRepair):
    """Spook repair tries to find unknown referenced floors in scripts."""

    domain = script.DOMAIN
    repair = "script_unknown_floor_references"
    # Templates look floors up through areas as well, so a renamed area
    # can change what they find.
    inspect_events = {
        ar.EVENT_AREA_REGISTRY_UPDATED,
        fr.EVENT_FLOOR_REGISTRY_UPDATED,
    }
    inspect_on_entity_added_or_removed = "script"

    unavailable_entity_class = script.UnavailableScriptEntity
    entity_label = "script"
    reference_label = "floors"
    edit_url_pattern = "/config/script/edit/{unique_id}"

    _known_floor_ids: set[str]

    async def _async_setup_inspection(self) -> None:
        """Cache known floor IDs for this inspection cycle."""
        self._known_floor_ids = async_get_all_floor_ids(self.hass)

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return unknown floor IDs referenced by ``entity``."""
        floor_ids = core_references(entity, "floors")

        # Also walk the raw configuration; the built-in extraction misses
        # references nested in some step types, like repeat sequences.
        if raw_config := getattr(entity, "raw_config", None):
            # Templates that look up a floor that is not there are read too.
            references = partial(async_raw_config_references, self.hass, kind="floors")
            floor_ids.update(references(raw_config))
            # A disabled step does nothing, so what only it names is left out.
            # Read the same way, or a template there still counts.
            floor_ids -= only_in_disabled_steps(raw_config, references)

        return async_filter_known_floor_ids(
            self.hass,
            floor_ids=floor_ids,
            known_floor_ids=self._known_floor_ids,
        )
