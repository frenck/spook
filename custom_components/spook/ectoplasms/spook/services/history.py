"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import SupportsResponse
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN
from ....controls.targets import async_ensure_may_read
from ....recorder_database.history import async_answer_from_recorder
from ....services import AbstractSpookService
from ..history_forms import CONF_STATE, CONF_WINDOW, window

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookService):
    """Spook action that answers every history question at once.

    An action can wait, so it asks the recorder directly, without a buffer.
    When the recorder cannot know, it says why instead of answering. Only
    for who may read the entity, like Home Assistant's own history.
    """

    domain = DOMAIN
    service = "history"
    supports_response = SupportsResponse.ONLY
    # The entity is the target, so the state field can offer its states:
    # the action form only filters states by the target, never by a field.
    schema = {
        vol.Required(ATTR_ENTITY_ID): vol.All(cv.entity_ids, vol.Length(min=1, max=1)),
        vol.Required(CONF_STATE): cv.string,
        vol.Required(CONF_WINDOW): window,
    }

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Answer the four questions about the window."""
        entity_id = call.data[ATTR_ENTITY_ID][0]
        await async_ensure_may_read(self.hass, call, [entity_id])

        answers, start, end = await async_answer_from_recorder(
            self.hass,
            entity_id,
            call.data[CONF_STATE],
            call.data[CONF_WINDOW],
        )
        return {
            "was": answers.was,
            "time_spent": round(answers.time_spent.total_seconds()),
            "how_often": answers.how_often,
            "last_time": answers.last_time.isoformat() if answers.last_time else None,
            "window_start": start.isoformat(),
            "window_end": end.isoformat(),
        }
