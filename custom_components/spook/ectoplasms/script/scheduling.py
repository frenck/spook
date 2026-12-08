"""Spook - Your homie. What the actions that start a script later share."""

from __future__ import annotations

from abc import abstractmethod
from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.script import DOMAIN
from homeassistant.core import SupportsResponse
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.entity_component import DATA_INSTANCES

from ...const import DOMAIN as SPOOK_DOMAIN
from ...runs.scheduled_runs import (
    ATTR_VARIABLES,
    ScheduledRun,
    as_written_down,
    async_get_scheduled_runs,
    unstorable,
)
from ...services import AbstractSpookService

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.core import ServiceCall, ServiceResponse

ATTR_SKIP_IF_MISSED = "skip_if_missed"

# What `script.run_in` and `script.run_at` take next to their time. The
# variables the way `script.turn_on` takes them.
SCHEDULE_FIELDS: dict[vol.Marker, Any] = {
    vol.Optional(ATTR_VARIABLES, default=dict): {str: cv.match_all},
    vol.Optional(ATTR_SKIP_IF_MISSED, default=False): cv.boolean,
}


def nonexistent_time() -> ServiceValidationError:
    """Return the error for a run at a time past the end of the calendar."""
    return ServiceValidationError(
        translation_domain=SPOOK_DOMAIN,
        translation_key="script_run_nonexistent_time",
    )


class AbstractScheduleRunService(AbstractSpookService):
    """Shared half of the actions that start a script once, later.

    A plain action that finds its own scripts, the way `script.turn_on` is
    one. That also means it checks the same as `script.turn_on` does about
    who may start which script, which is nothing: Home Assistant lets
    anybody who may call an action start any script.
    """

    domain = DOMAIN
    supports_response = SupportsResponse.OPTIONAL

    @abstractmethod
    def _when(self, call: ServiceCall) -> datetime:
        """Return when the scripts start, in UTC, or refuse."""

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Schedule a run for every script the call is aimed at."""
        at = self._when(call)

        variables = call.data[ATTR_VARIABLES]
        if names := unstorable(variables):
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="script_variables_not_storable",
                translation_placeholders={"variables": ", ".join(names)},
            )

        written_down = as_written_down(variables)
        scheduled_runs = async_get_scheduled_runs(self.hass)
        response: dict[str, Any] = {}

        # The same scripts `script.turn_on` would start right now: the ones
        # that are there, and not out of reach.
        component = self.hass.data[DATA_INSTANCES][DOMAIN]
        for script in await component.async_extract_from_service(call):
            await scheduled_runs.async_schedule(
                script.entity_id,
                ScheduledRun(
                    at=at,
                    variables=dict(written_down),
                    user_id=call.context.user_id,
                    skip_if_missed=call.data[ATTR_SKIP_IF_MISSED],
                ),
            )
            response[script.entity_id] = {"runs_at": at.isoformat()}

        return response
