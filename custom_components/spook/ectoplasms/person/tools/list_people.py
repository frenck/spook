"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup
from ....llm_tools.people import (
    ATTR_DEVICE_TRACKERS,
    ATTR_SOURCE,
    ATTR_SOURCE_TYPE,
    ATTR_USER_ID,
    PERSON_DOMAIN,
    location,
    person_row,
    user_by_id,
)

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


def _tracker(hass: HomeAssistant, entity_id: str, *, in_use: bool) -> JsonObjectType:
    """Return a device tracker of a person, and where it says they are.

    A tracker the person still lists can be gone, removed with its
    integration. It stays listed, without a state, so that shows.
    """
    if (state := hass.states.get(entity_id)) is None:
        return {
            ATTR_ENTITY_ID: entity_id,
            "name": None,
            "state": None,
            "zone": None,
            "source_type": None,
            "in_use": in_use,
        }

    return {
        ATTR_ENTITY_ID: entity_id,
        "name": state.name,
        **location(hass, state),
        "source_type": state.attributes.get(ATTR_SOURCE_TYPE),
        "in_use": in_use,
    }


def _row(
    hass: HomeAssistant, state: State, users: Mapping[str, User]
) -> JsonObjectType:
    """Return a person: who, where, and what says so."""
    source = state.attributes.get(ATTR_SOURCE)
    return {
        **person_row(hass, state),
        "user": user_by_id(users, state.attributes.get(ATTR_USER_ID)),
        "trackers": [
            _tracker(hass, entity_id, in_use=entity_id == source)
            for entity_id in state.attributes.get(ATTR_DEVICE_TRACKERS) or []
        ],
    }


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List the people of this house, and where they are."""

    domain = PERSON_DOMAIN
    name = "spook__list_people"
    group = ToolGroup.PEOPLE_AND_ACCESS
    icon = "mdi:home-account"
    title = "List people"
    description = (
        "List the people of the house, by name, and where each is right "
        "now: home, away (not_home), or the zone they are in. "
        "Use it when someone asks who is home, where someone is, whether "
        "the house is empty, or why presence or location tracking is wrong. "
        "For the accounts that sign in, use spook__list_users instead. "
        "With the user "
        "each signs in as, if any, and the device trackers that tell where "
        "they are: the state of each, its kind (gps, router, bluetooth), "
        "and which one Home Assistant goes by now (in_use). Answers 'who is "
        "home' and 'why does Home Assistant think I am away'. Use "
        "spook__list_zones for the zones themselves, spook__whoami for who "
        "is asking."
    )
    annotations = READ_ONLY
    about_people = True

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List the people, by name, from the state machine.

        People from YAML are there too, which the person settings page
        lists apart.
        """
        users = {user.id: user for user in await hass.auth.async_get_users()}
        people = sorted(
            hass.states.async_all(PERSON_DOMAIN),
            key=lambda state: (state.name.casefold(), state.entity_id),
        )

        return ToolResult(
            data={
                "total": len(people),
                "people": [_row(hass, state, users) for state in people],
            }
        )
