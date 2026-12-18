"""Spook - Your homie. What the update tools and actions share.

An update entity tells what is installed, what is out, and what it can do
about that. Spook's tools and actions read it from the state machine, the
way the updates page of Home Assistant shows it, and fetch its release
notes the way the update dialog does.

Kept apart from the tools: the actions are there on every Home Assistant
Spook runs on, the tools only on one that can hold them.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.update import (
    UpdateEntityFeature,
    UpdateEntityStateAttribute,
)
from homeassistant.components.update.const import DATA_COMPONENT
from homeassistant.const import ATTR_SUPPORTED_FEATURES
from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError

from ..const import LOGGER

if TYPE_CHECKING:
    from homeassistant.components.update import UpdateEntity
    from homeassistant.core import HomeAssistant, State


def features(state: State) -> UpdateEntityFeature:
    """Return what the update entity says it supports."""
    return UpdateEntityFeature(state.attributes.get(ATTR_SUPPORTED_FEATURES) or 0)


def has_update(state: State) -> bool:
    """Return whether an install without a version has something to install.

    The check of the `update.install` action itself: a latest version, and
    one that is not the installed version. A skipped version counts, as it
    can still be installed.
    """
    latest_version = state.attributes.get(UpdateEntityStateAttribute.LATEST_VERSION)
    return latest_version is not None and latest_version != state.attributes.get(
        UpdateEntityStateAttribute.INSTALLED_VERSION
    )


@callback
def async_get_update_entity(hass: HomeAssistant, entity_id: str) -> UpdateEntity | None:
    """Return the update entity itself, None when there is none to ask.

    The state can outlive the entity: restored after a restart, before its
    integration is back.
    """
    if (component := hass.data.get(DATA_COMPONENT)) is None:
        return None
    return component.get_entity(entity_id)


async def async_fetch_release_notes(entity: UpdateEntity) -> str | None:
    """Return the release notes of the entity, None when it has none.

    Raises a HomeAssistantError when they did not come. Also when the
    integration behind it failed in its own way: that is logged, as it is
    a bug there, and told the same way, as it is no fault of the caller.
    """
    try:
        return await entity.async_release_notes()
    except HomeAssistantError:
        raise
    # The integration's own code, which can fail in any way.
    # pylint: disable-next=broad-exception-caught
    except Exception as err:
        LOGGER.exception("Could not get the release notes of %s", entity.entity_id)
        msg = "the integration behind it failed, its log says more"
        raise HomeAssistantError(msg) from err
