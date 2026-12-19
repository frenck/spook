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
from ....recorder_database.value_history import (
    COMPARED_TO,
    async_values_from_recorder,
    values_response,
)
from ....services import AbstractSpookService
from ..history_forms import CONF_WINDOW, async_history_targets, window
from ..value_history_forms import CONF_COMPARED_TO

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookService):
    """Spook action that answers every value history question at once.

    For each sensor: the highest, lowest, average and usage of the window,
    from the long-term statistics, and with Compared to the same for the
    earlier window and the differences. An action can wait, so it asks the
    recorder directly. Who may read what goes the way of `spook.history`:
    a sensor named outright that the caller may not read refuses the call,
    one that only comes along with an area, a device or a label is left out.
    """

    domain = DOMAIN
    service = "value_history"
    supports_response = SupportsResponse.ONLY
    schema = cv.make_entity_service_schema(
        {
            vol.Required(CONF_WINDOW): window,
            vol.Optional(CONF_COMPARED_TO): vol.In(COMPARED_TO),
        }
    )

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Answer the numbers of the window, for each sensor."""
        if call.data.get(ATTR_ENTITY_ID) == ENTITY_MATCH_ALL:
            # The statistics of every sensor in the house are a database
            # dump, not an answer.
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

        values = await async_values_from_recorder(
            self.hass,
            named | picked_up,
            call.data[CONF_WINDOW],
            call.data.get(CONF_COMPARED_TO),
        )
        return {
            "entities": {
                entity_id: values_response(values_or_error)
                for entity_id, values_or_error in sorted(values.items())
            },
        }
