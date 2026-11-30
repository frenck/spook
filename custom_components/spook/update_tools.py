"""Spook - Your homie. What the tools about updates share.

An update entity tells what is installed, what is out, and what it can do
about that. These tools read it from the state machine, the way the
updates page of Home Assistant shows it, and change it through the
`update` actions, with their own checks. Kept here rather than in one of
the tools, so none of them imports another.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.update import (
    ATTR_AUTO_UPDATE,
    ATTR_IN_PROGRESS,
    ATTR_INSTALLED_VERSION,
    ATTR_LATEST_VERSION,
    ATTR_RELEASE_SUMMARY,
    ATTR_RELEASE_URL,
    ATTR_SKIPPED_VERSION,
    ATTR_TITLE,
    ATTR_UPDATE_PERCENTAGE,
    DOMAIN as UPDATE_DOMAIN,
    UpdateEntityFeature,
)
from homeassistant.const import ATTR_SUPPORTED_FEATURES, STATE_UNAVAILABLE
from homeassistant.core import split_entity_id, valid_entity_id

from .llm_tools import error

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


def features(state: State) -> UpdateEntityFeature:
    """Return what the update entity says it supports."""
    return UpdateEntityFeature(state.attributes.get(ATTR_SUPPORTED_FEATURES) or 0)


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


def has_update(state: State) -> bool:
    """Return whether an install without a version has something to install.

    The check of the `update.install` action itself: a latest version, and
    one that is not the installed version. A skipped version counts, as it
    can still be installed.
    """
    latest_version = state.attributes.get(ATTR_LATEST_VERSION)
    return latest_version is not None and latest_version != state.attributes.get(
        ATTR_INSTALLED_VERSION
    )


def row(state: State) -> JsonObjectType:
    """Return what the updates page shows of an update entity."""
    attributes = state.attributes
    supported = features(state)

    return {
        "entity_id": state.entity_id,
        "name": state.name,
        "title": attributes.get(ATTR_TITLE),
        # On is an update waiting. Off is up to date, or skipped.
        "state": state.state,
        "installed_version": attributes.get(ATTR_INSTALLED_VERSION),
        "latest_version": attributes.get(ATTR_LATEST_VERSION),
        "skipped": attributes.get(ATTR_SKIPPED_VERSION) is not None,
        "in_progress": bool(attributes.get(ATTR_IN_PROGRESS)),
        "update_percentage": attributes.get(ATTR_UPDATE_PERCENTAGE),
        "auto_update": bool(attributes.get(ATTR_AUTO_UPDATE)),
        "release_summary": attributes.get(ATTR_RELEASE_SUMMARY),
        "release_url": attributes.get(ATTR_RELEASE_URL),
        "supports": {name: flag in supported for name, flag in _FEATURES.items()},
    }
