"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.script import DOMAIN
from homeassistant.const import ATTR_ENTITY_ID, ENTITY_MATCH_ALL
from homeassistant.core import SupportsResponse
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.service import async_extract_entity_ids

from ....base.core_compat import async_extract_excluded_entity_ids
from ....runs.scheduled_runs import async_get_scheduled_runs
from ....services import AbstractSpookService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookService):
    """Script service that drops the run `script.run_in` or `run_at` scheduled.

    Checks as much as `script.turn_on` does about who may, which is nothing:
    whoever may schedule a run may also call it off.

    A script that is out of reach still has its run dropped. Home Assistant
    passes over an unavailable one when starting scripts, but cancelling a
    run is the opposite of starting one.
    """

    domain = DOMAIN
    service = "cancel_scheduled_run"
    supports_response = SupportsResponse.OPTIONAL
    schema = cv.make_entity_service_schema({})

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Drop the run of every script the call is aimed at, if it has one."""
        scheduled_runs = async_get_scheduled_runs(self.hass)

        if call.data.get(ATTR_ENTITY_ID) == ENTITY_MATCH_ALL:
            # Every script with a run, less what the target excludes, the
            # way Home Assistant takes those off `all` itself.
            entity_ids = set(scheduled_runs.async_runs()) - (
                async_extract_excluded_entity_ids(call)
            )
        else:
            entity_ids = {
                entity_id
                for entity_id in await async_extract_entity_ids(call)
                if entity_id.partition(".")[0] == DOMAIN
            }

        return {
            entity_id: {"cancelled": await scheduled_runs.async_cancel(entity_id)}
            for entity_id in sorted(entity_ids)
        }
