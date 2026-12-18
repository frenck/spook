"""Spook - Your homie. What the tools about users and people share.

Who is who in Home Assistant lives in three places: the users, who sign in;
the people, who are tracked; and the zones they are in. These tools put
those back together. Kept here rather than in one of the tools, so none of
them imports another.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

from homeassistant.components.zone import (
    DOMAIN as ZONE_DOMAIN,
    ENTITY_ID_HOME,
    ZoneEntityStateAttribute,
)
from homeassistant.const import (
    ATTR_ENTITY_ID,
    STATE_HOME,
    STATE_NOT_HOME,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
)

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant, State
    from homeassistant.util.json import JsonObjectType

# By value: importing the person integration pulls in the image upload one,
# and its libraries. Every tool module is imported when Spook sets up,
# whether the person integration is there or not.
PERSON_DOMAIN: Final = "person"

# The state attributes of a person, as the person integration sets them.
ATTR_DEVICE_TRACKERS: Final = "device_trackers"
ATTR_IN_ZONES: Final = "in_zones"
ATTR_SOURCE: Final = "source"
ATTR_SOURCE_TYPE: Final = "source_type"
ATTR_USER_ID: Final = "user_id"

# States that say where someone is not, or that nobody knows.
_NOT_A_ZONE: Final = frozenset({STATE_NOT_HOME, STATE_UNAVAILABLE, STATE_UNKNOWN})


def _zone(state: State) -> JsonObjectType:
    """Return a zone the way a model reads it: by ID and by name."""
    return {ATTR_ENTITY_ID: state.entity_id, "name": state.name}


def zone_of(hass: HomeAssistant, state: State) -> State | None:
    """Return the zone a person or tracker is in by its state, if any.

    A tracker in the home zone reports home, and one in any other zone
    reports the name of that zone. So home is looked up by its entity ID,
    and the rest by name, preferring the zones it says it is in: two zones
    can carry the same name.

    Away, unknown and unavailable are never a zone, even when a zone is
    named like one. A passive zone is never one either: it is only for
    automations, and never what a person's state says.
    """
    if state.state == STATE_HOME:
        return hass.states.get(ENTITY_ID_HOME)

    if state.state in _NOT_A_ZONE:
        return None

    in_zones = state.attributes.get(ATTR_IN_ZONES) or []
    candidates = [
        zone
        for zone in hass.states.async_all(ZONE_DOMAIN)
        if zone.name == state.state
        and not zone.attributes.get(ZoneEntityStateAttribute.PASSIVE)
    ]
    return next(
        (zone for zone in candidates if zone.entity_id in in_zones),
        next(iter(candidates), None),
    )


def location(hass: HomeAssistant, state: State) -> JsonObjectType:
    """Return where a person or tracker is, as its state and its zone.

    The state is what Home Assistant shows: home, not_home, or the name of a
    zone. The zone is that same place as an entity, when it is one. Away
    from every zone, or unknown, there is none.
    """
    zone = zone_of(hass, state)
    return {
        "state": state.state,
        "zone": None if zone is None else _zone(zone),
    }


def person_row(hass: HomeAssistant, state: State) -> JsonObjectType:
    """Return a person, and where they are now."""
    return {
        ATTR_ENTITY_ID: state.entity_id,
        "name": state.name,
        **location(hass, state),
    }


def person_of_user(hass: HomeAssistant, user_id: str) -> State | None:
    """Return the person a user is linked to, None when there is none.

    The person integration allows one person per user, so the first is the
    only one.
    """
    return next(
        (
            state
            for state in hass.states.async_all(PERSON_DOMAIN)
            if state.attributes.get(ATTR_USER_ID) == user_id
        ),
        None,
    )


def user_row(user: User) -> JsonObjectType:
    """Return who a user is, without anything they sign in with."""
    return {
        "user_id": user.id,
        "name": user.name,
        "administrator": user.is_admin,
        "owner": user.is_owner,
    }


def user_by_id(users: Mapping[str, User], user_id: str | None) -> JsonObjectType | None:
    """Return the user behind a person, None when there is none.

    A person can point at a user that was removed since. Home Assistant
    unlinks it when that happens, but a person from YAML keeps the ID.
    """
    if user_id is None or (user := users.get(user_id)) is None:
        return None
    return {"user_id": user.id, "name": user.name}
