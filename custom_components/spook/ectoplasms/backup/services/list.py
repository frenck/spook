"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.core import SupportsResponse

from ....services import AbstractSpookAdminService
from ....system.backups import BACKUP_DOMAIN, newest_first, row
from ..managing import get_manager

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookAdminService):
    """Backup service to list the backups.

    The backup page lists them, an automation cannot: not to check a backup
    was made, nor to pick which to delete. An admin action: a backup holds
    everything of the home.
    """

    domain = BACKUP_DOMAIN
    service = "list"
    supports_response = SupportsResponse.ONLY

    async def async_handle_service(
        self,
        call: ServiceCall,  # noqa: ARG002
    ) -> ServiceResponse:
        """Handle the service call.

        As the `backup/info` websocket command of the backup page lists
        them: from every location, with what failed for each. A location
        that could not be asked leaves the rest standing, so it is told
        rather than raised.
        """
        manager = get_manager(self.hass)
        backups, errors = await manager.async_get_backups()

        return {
            "backups": [
                row(manager, backup) for backup in newest_first(backups.values())
            ],
            "locations_not_reached": {
                agent_id: str(err) or type(err).__name__
                for agent_id, err in errors.items()
            },
        }
