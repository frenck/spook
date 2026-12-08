"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.script import DOMAIN
from homeassistant.core import SupportsResponse

from ....runs.scheduled_runs import async_get_scheduled_runs
from ....services import AbstractSpookAdminService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookAdminService):
    """Script service that lists the runs `script.run_in` and `run_at` scheduled.

    An admin action: it shows every run in the house, who asked for each,
    and what each one hands its script.
    """

    domain = DOMAIN
    service = "list_scheduled_runs"
    supports_response = SupportsResponse.ONLY

    async def async_handle_service(
        self,
        call: ServiceCall,  # noqa: ARG002
    ) -> ServiceResponse:
        """List the scheduled runs, the first one first."""
        runs = async_get_scheduled_runs(self.hass).async_runs()

        return {
            "scheduled_runs": {
                entity_id: {
                    "runs_at": run.at.isoformat(),
                    "variables": run.variables,
                    "user_id": run.user_id,
                    "skip_if_missed": run.skip_if_missed,
                }
                for entity_id, run in runs.items()
            }
        }
