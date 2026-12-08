"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.person import DOMAIN
from homeassistant.components.person.const import CONF_DEVICE_TRACKERS, CONF_USER_ID
from homeassistant.exceptions import ServiceValidationError

from ....const import DOMAIN as SPOOK_DOMAIN
from ....ui_helpers.managing import AbstractSpookUpdateHelperService, with_changes
from ..fields import PERSON_FIELDS
from ..rules import async_check_user, check_device_trackers

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.core import ServiceCall
    from homeassistant.helpers.entity import Entity


class SpookService(AbstractSpookUpdateHelperService):
    """Person service to change a person made in the UI, and keep the change."""

    domain = DOMAIN
    # The fields a person is made with, not Home Assistant's own update
    # fields: those make the name one that can be taken away, and
    # `name: null` would then fail the check for a blank name with an
    # error nobody can read.
    fields = PERSON_FIELDS

    async def async_handle_service(
        self,
        entities: list[Entity],
        call: ServiceCall,
    ) -> None:
        """Handle the service call, once the user and device trackers check out."""
        if (user_id := call.data.get(CONF_USER_ID)) is not None:
            # Home Assistant links a user to one person only.
            if len(entities) > 1:
                raise ServiceValidationError(
                    translation_domain=SPOOK_DOMAIN,
                    translation_key="person_user_one_person",
                    translation_placeholders={"user_id": user_id},
                )

            await async_check_user(
                self.hass,
                user_id,
                keeping={entity.unique_id for entity in entities if entity.unique_id},
            )

        check_device_trackers(self.hass, call.data.get(CONF_DEVICE_TRACKERS, ()))
        await super().async_handle_service(entities, call)

    def _changed(
        self,
        entity_id: str,  # noqa: ARG002
        stored: Mapping[str, Any],
        data: Mapping[str, Any],
    ) -> dict[str, Any]:
        """Return the person with the given fields on top of what is stored.

        A user or picture given as `null` is stored as `null`, the way the
        person dialog stores a person without one.
        """
        return with_changes(stored, data)
