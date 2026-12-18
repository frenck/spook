"""Spook - Your homie. What the tools about updates share.

What only the tools need: an update entity, or why there is none, in words
a model reads. What the actions need too lives in `updates.py`. Kept here
rather than in one of the tools, so none of them imports another.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.update import (
    DOMAIN as UPDATE_DOMAIN,
    UpdateEntityFeature,
    UpdateEntityStateAttribute,
)
from homeassistant.const import STATE_UNAVAILABLE
from homeassistant.core import split_entity_id, valid_entity_id

from ..llm_tools.base import error
from .updates import features

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import ToolResult
    from homeassistant.util.json import JsonObjectType

ENTITY_ID_DESCRIPTION = (
    "The update entity, by its entity ID, like 'update.home_assistant_core_update'."
)

# What an update entity can be asked to do, by the name a model reads.
_FEATURES = {
    "install": UpdateEntityFeature.INSTALL,
    "specific_version": UpdateEntityFeature.SPECIFIC_VERSION,
    "backup": UpdateEntityFeature.BACKUP,
    "release_notes": UpdateEntityFeature.RELEASE_NOTES,
    "progress": UpdateEntityFeature.PROGRESS,
}


def lookup(hass: HomeAssistant, entity_id: str) -> State | ToolResult:
    """Return the state of the update entity, or why there is none to use.

    An `update` action skips an entity that is unavailable, and one that is
    not there, without a word. So both are told here, before anything is
    asked of it.
    """
    entity_id = entity_id.strip().lower()

    if not valid_entity_id(entity_id):
        return error(
            f"{entity_id!r} is not an entity ID. {ENTITY_ID_DESCRIPTION} "
            "spook__list_updates lists them."
        )

    if (domain := split_entity_id(entity_id)[0]) != UPDATE_DOMAIN:
        return error(
            f"{entity_id} is a {domain} entity. This tool only works on update "
            "entities, the ones that start with 'update.'. spook__list_updates "
            "lists them."
        )

    if (state := hass.states.get(entity_id)) is None:
        return error(
            f"There is no update entity {entity_id}. Use spook__list_updates "
            "to see the update entities there are."
        )

    if state.state == STATE_UNAVAILABLE:
        return unavailable(entity_id)

    return state


def unavailable(entity_id: str) -> ToolResult:
    """Return the answer for an update entity that is not available."""
    return error(
        f"{entity_id} is unavailable right now, so it cannot be asked "
        "anything. The integration it belongs to may be starting, or cannot "
        "reach what it updates. Try again later, or look at the integration "
        "under Settings > Devices & services."
    )


def row(state: State) -> JsonObjectType:
    """Return what the updates page shows of an update entity."""
    attributes = state.attributes
    supported = features(state)

    return {
        "entity_id": state.entity_id,
        "name": state.name,
        "title": attributes.get(UpdateEntityStateAttribute.TITLE),
        # On is an update waiting. Off is up to date, or skipped.
        "state": state.state,
        "installed_version": attributes.get(
            UpdateEntityStateAttribute.INSTALLED_VERSION
        ),
        "latest_version": attributes.get(UpdateEntityStateAttribute.LATEST_VERSION),
        "skipped": attributes.get(UpdateEntityStateAttribute.SKIPPED_VERSION)
        is not None,
        "in_progress": bool(attributes.get(UpdateEntityStateAttribute.IN_PROGRESS)),
        "update_percentage": attributes.get(
            UpdateEntityStateAttribute.UPDATE_PERCENTAGE
        ),
        "auto_update": bool(attributes.get(UpdateEntityStateAttribute.AUTO_UPDATE)),
        "release_summary": attributes.get(UpdateEntityStateAttribute.RELEASE_SUMMARY),
        "release_url": attributes.get(UpdateEntityStateAttribute.RELEASE_URL),
        "supports": {name: flag in supported for name, flag in _FEATURES.items()},
    }
