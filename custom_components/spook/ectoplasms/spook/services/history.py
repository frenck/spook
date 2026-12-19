"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.const import ATTR_ENTITY_ID, ENTITY_MATCH_ALL
from homeassistant.core import SupportsResponse
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN
from ....controls.targets import async_permission_check
from ....recorder_database.history import async_answers_from_recorder
from ....services import AbstractSpookService
from ..history_forms import (
    CONF_STATE,
    CONF_WINDOW,
    async_history_targets,
    history_response,
    window,
)

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookService):
    """Spook action that answers every history question at once.

    An action can wait, so it asks the recorder directly, without a buffer.
    Each entity of the target gets its own answers, or why they are not
    known. Who may read what goes the way of Home Assistant's own history:
    an entity named outright that the caller may not read refuses the call,
    one that only comes along with an area, a device or a label is left out.
    """

    domain = DOMAIN
    service = "history"
    supports_response = SupportsResponse.ONLY
    # The entities are the target, so the state field can offer their
    # states: the action form only filters states by the target.
    schema = cv.make_entity_service_schema(
        {
            vol.Required(CONF_STATE): cv.string,
            vol.Required(CONF_WINDOW): window,
        }
    )

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Answer the four questions about the window, for each entity."""
        if call.data.get(ATTR_ENTITY_ID) == ENTITY_MATCH_ALL:
            # The history of every entity in the house is the recorder's
            # whole database, not an answer.
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="history_everything",
            )

        named, picked_up = async_history_targets(self.hass, call.data)
        if (may_read := await async_permission_check(self.hass, call)) is not None:
            for entity_id in sorted(named):
                if not may_read(entity_id, POLICY_READ):
                    raise Unauthorized(
                        context=call.context,
                        entity_id=entity_id,
                        permission=POLICY_READ,
                    )
            picked_up = {
                entity_id for entity_id in picked_up if may_read(entity_id, POLICY_READ)
            }

        answers, start, end = await async_answers_from_recorder(
            self.hass,
            named | picked_up,
            call.data[CONF_STATE],
            call.data[CONF_WINDOW],
        )
        return {
            "window_start": start.isoformat(),
            "window_end": end.isoformat(),
            "entities": {
                entity_id: history_response(answers_or_error)
                for entity_id, answers_or_error in sorted(answers.items())
            },
        }
