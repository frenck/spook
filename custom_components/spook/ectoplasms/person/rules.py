"""Spook - Your homie. What a person has to be, checked before it is stored.

Home Assistant checks a user when a person is stored: one that exists,
and that no other person has. The person dialog checks more: it only
offers a user that is not one Home Assistant made for itself, and only
device trackers that are there. The actions that make and change a person
check the same, before anything is stored, and say why in words.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.person.const import CONF_USER_ID, DATA_PERSON
from homeassistant.const import CONF_ID, CONF_NAME
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import entity_registry as er

from ...const import DOMAIN as SPOOK_DOMAIN

if TYPE_CHECKING:
    from collections.abc import Collection, Iterable

    from homeassistant.core import HomeAssistant


async def async_check_user(
    hass: HomeAssistant, user_id: str | None, *, keeping: Collection[str] = ()
) -> None:
    """Raise when a person cannot be linked to this user.

    `keeping` are the IDs of the persons this user may already be linked
    to: the one being changed, which keeps its own user.
    """
    if user_id is None:
        return

    if (user := await hass.auth.async_get_user(user_id)) is None:
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="user_not_found",
            translation_placeholders={"user_id": user_id},
        )

    # Like the Supervisor, or the one that reads the content of the
    # dashboards. Nobody logs in as one of those.
    if user.system_generated:
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="person_user_system_generated",
            translation_placeholders={"user": user.name or user_id},
        )

    # Home Assistant looks through both, so a person from YAML counts too.
    persons = hass.data[DATA_PERSON]
    for person in (
        *persons.storage_collection.async_items(),
        *persons.yaml_collection.async_items(),
    ):
        if person.get(CONF_USER_ID) == user_id and person[CONF_ID] not in keeping:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="person_user_taken",
                translation_placeholders={
                    "user": user.name or user_id,
                    "person": person[CONF_NAME],
                },
            )


def check_device_trackers(hass: HomeAssistant, entity_ids: Iterable[str]) -> None:
    """Raise for a device tracker that is not there.

    There when the entity registry knows it, or when it has a state: a
    device tracker from `known_devices.yaml` or MQTT never gets into the
    registry. The same as the repair for a person tracking one that is gone.
    """
    entity_registry = er.async_get(hass)
    for entity_id in entity_ids:
        if entity_registry.async_get(entity_id) is None and (
            hass.states.get(entity_id) is None
        ):
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="person_device_tracker_not_found",
                translation_placeholders={"entity_id": entity_id},
            )
