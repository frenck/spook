"""Spook - Your homie. Finding the update entities an update action is aimed at."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.update import DOMAIN as UPDATE_DOMAIN
from homeassistant.const import ATTR_ENTITY_ID, ENTITY_MATCH_ALL
from homeassistant.core import callback, split_entity_id
from homeassistant.exceptions import ServiceValidationError

from ...const import DOMAIN
from ...controls.targets import async_excluded, async_targets

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, ServiceCall


@callback
def async_update_entity_ids(hass: HomeAssistant, call: ServiceCall) -> list[str]:
    """Return the update entities the call is aimed at, sorted by entity ID.

    Every update entity in it, also the ones an area or a device brings
    along: Home Assistant makes them configuration or diagnostic entities,
    which its own actions leave out of an area. And `all` is every update
    entity there is, less what the call leaves out.

    Only the ones with a state: one that is disabled has none, and is not
    there to be asked anything. A target without any is refused.
    """
    if call.data.get(ATTR_ENTITY_ID) == ENTITY_MATCH_ALL:
        everything = set(hass.states.async_entity_ids(UPDATE_DOMAIN))
        everything -= async_excluded(hass, call)
    else:
        _named, everything = async_targets(hass, call, primary_entities_only=False)

    entity_ids = sorted(
        entity_id
        for entity_id in everything
        if split_entity_id(entity_id)[0] == UPDATE_DOMAIN
        and hass.states.get(entity_id) is not None
    )

    if not entity_ids:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="update_no_update_entities",
        )

    return entity_ids
