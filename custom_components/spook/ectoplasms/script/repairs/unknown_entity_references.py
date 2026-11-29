# pylint: disable=duplicate-code  # Mirrors the automation one; one shared base is its own change.
"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components import script
from homeassistant.const import (
    EVENT_COMPONENT_LOADED,
    EVENT_SERVICE_REGISTERED,
    EVENT_SERVICE_REMOVED,
)
from homeassistant.helpers import entity_registry as er

from ....action_extraction import (
    RememberedNames,
    async_extract_entities_from_action_config,
    async_unknown_entities_named,
)
from ....entity_filtering import async_get_all_entity_ids, async_get_all_services
from ....reference_extraction import (
    core_references,
    names_given_to_templates,
    without_never_rendered,
)
from ....repairs import (
    LOOK_AT_LEAST_DAILY,
    AbstractSpookEntityComponentUnknownReferencesRepair,
)
from ....template_extraction import (
    async_extract_entities_from_config,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


async def extract_template_entities_from_script_entity(
    hass: HomeAssistant,
    entity: Any,
    known_services: set[str] | None = None,
) -> set[str]:
    """Extract entities from script configuration using Template analysis.

    This function finds template strings in script configuration and creates
    Template objects to extract entity references using Template.async_render_to_info().
    This provides more comprehensive entity detection than regex-based parsing alone.

    ``known_services`` is built once per inspection and handed down, because
    building it flattens every service Home Assistant has and every script
    with a template in it needs the same answer.

    Read from the configuration as written, like the automation repair does.
    The script helper underneath keeps no configuration of its own, so this
    used to find nothing at all.
    """
    if not (config := getattr(entity, "raw_config", None)):
        return set()

    # A description, a name or a field example is shown, never rendered: an
    # entity in an example template there is not one the script uses.
    return await async_extract_entities_from_config(
        hass,
        without_never_rendered(config),
        known_services,
        names_given_to_templates(config),
    )


class SpookRepair(AbstractSpookEntityComponentUnknownReferencesRepair):
    """Spook repair tries to find unknown referenced entity in scripts."""

    domain = script.DOMAIN
    repair = "script_unknown_entity_references"
    # A name that is an action is no unknown entity, so an action coming or
    # going changes the answer.
    #
    # They also say when a script reload is done: every script that changed
    # takes its own action along when it goes, and brings it back.
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_SERVICE_REGISTERED,
        EVENT_SERVICE_REMOVED,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
    }
    inspect_interval = LOOK_AT_LEAST_DAILY
    inspect_config_entry_changed = True
    inspect_on_entity_added_or_removed = True

    unavailable_entity_class = script.UnavailableScriptEntity
    entity_label = "script"
    reference_label = "entities"
    references_are_entities = True
    edit_url_pattern = "/config/script/edit/{unique_id}"

    _known_entity_ids: set[str]
    _known_services: set[str]
    _remembered: RememberedNames

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the repair, remembering nothing yet."""
        super().__init__(hass)
        self._remembered = RememberedNames()

    async def async_activate(self) -> None:
        """Handle the activating a repair."""
        self._event_subs.add(self._remembered.async_follow_actions(self.hass))
        await super().async_activate()

    async def _async_setup_inspection(self) -> None:
        """Cache what every script in this cycle needs looked up.

        The service set is in here for the same reason as the entity ids:
        building it flattens every service Home Assistant has, and it is the
        same answer for every script in one pass.
        """
        self._known_entity_ids = async_get_all_entity_ids(
            self.hass, include_all_none=True
        )
        self._known_services = async_get_all_services(self.hass)
        self._remembered.start_round(self._known_services)

    async def _async_named_in(
        self, config: dict[str, Any], shadowed: frozenset[str]
    ) -> set[str]:
        """Return the entities a configuration names, read once until it changes."""
        return await self._remembered.async_named_in(
            config, shadowed, self._async_read_named_in
        )

    async def _async_read_named_in(
        self, config: dict[str, Any], shadowed: frozenset[str]
    ) -> set[str]:
        """Return the entities a configuration names, the way this repair reads it.

        The same reading the report is built from, the steps and templates
        alike, so comparing it with and without the disabled steps leaves out
        exactly what only those name. ``shadowed`` comes from the whole
        configuration, as `config` can be one without its disabled steps.
        """
        steps = config.get("sequence") or []
        named = await async_extract_entities_from_action_config(
            self.hass,
            # A single step can be written without a list.
            [steps] if isinstance(steps, dict) else steps,
            known_services=self._known_services,
            shadowed=shadowed,
        )
        named |= await async_extract_entities_from_config(
            self.hass,
            without_never_rendered(config),
            self._known_services,
            shadowed,
        )
        return named

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return unknown entity IDs referenced by ``entity`` (incl. templates)."""
        # Get all referenced entities from the script
        all_entities = core_references(entity, "entities")

        # Home Assistant's own list leaves out entities handed over as action
        # data, like `entity: light.kitchen` in a call to another script. The
        # automation repair reads those from the configuration as written, and
        # so does this one.
        # Its templates too, read the same way, so it is read once: the very
        # reading the report settles with below.
        if isinstance(raw_config := getattr(entity, "raw_config", None), dict):
            all_entities.update(
                await self._async_named_in(
                    raw_config, names_given_to_templates(raw_config)
                )
            )

        return await async_unknown_entities_named(
            self.hass,
            all_entities,
            raw_config,
            named_in=self._async_named_in,
            known_entity_ids=self._known_entity_ids,
            known_services=self._known_services,
        )
