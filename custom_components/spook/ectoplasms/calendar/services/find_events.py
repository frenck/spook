"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.calendar import DOMAIN, CalendarEntity
from homeassistant.core import SupportsResponse
from homeassistant.helpers import config_validation as cv

from ....services import AbstractSpookEntityComponentService
from .. import ATTR_SEARCH, WINDOW_SCHEMA, async_search_events, describe_in_full

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookEntityComponentService[CalendarEntity]):
    """Calendar service that finds events, with what it takes to change them.

    `calendar.get_events` lists what is in a stretch of time, but leaves out
    the uid of each event: what `calendar.update_event` and
    `calendar.delete_event` take to know which event is meant. This hands it
    back, and searches too.

    Every calendar can be read, so this asks for no feature: one that can
    only be read still answers "is there anything about the bins this week".
    """

    domain = DOMAIN
    service = "find_events"
    supports_response = SupportsResponse.ONLY
    schema = {
        vol.Optional(ATTR_SEARCH): cv.string,
        **WINDOW_SCHEMA,
    }

    async def async_handle_service(
        self,
        entity: CalendarEntity,
        call: ServiceCall,
    ) -> ServiceResponse:
        """Handle the service call."""
        return {
            "events": [
                describe_in_full(event)
                for event in await async_search_events(entity, call)
            ]
        }
