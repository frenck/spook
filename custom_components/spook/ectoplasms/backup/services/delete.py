"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.core import SupportsResponse
from homeassistant.helpers import config_validation as cv

from ....services import AbstractSpookAdminService
from ....system.backups import BACKUP_DOMAIN
from ..managing import async_delete_backups, get_manager

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookAdminService):
    """Backup service to delete backups.

    Home Assistant only ever deletes the automatic backups, by the number or
    the age its settings keep. Every other backup stays until somebody
    deletes it on the backup page, one at a time. An admin action: a backup
    is what brings the home back.
    """

    domain = BACKUP_DOMAIN
    service = "delete"
    schema = {
        vol.Required("backup_id"): vol.All(
            cv.ensure_list, [cv.string], vol.Length(min=1)
        ),
    }
    supports_response = SupportsResponse.OPTIONAL

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""
        manager = get_manager(self.hass)
        backup_ids: list[str] = list(dict.fromkeys(call.data["backup_id"]))

        if not call.return_response:
            await async_delete_backups(manager, backup_ids)
            return None

        # Only to tell what was there, which asks every location for its
        # list. The delete asks every location anyway, as the backup page
        # does, also one that could not be listed just now.
        backups, errors = await manager.async_get_backups()
        await async_delete_backups(manager, backup_ids)

        # Missing from a list with a location missing is not known to be
        # nowhere: it could be in that location.
        missing = [backup_id for backup_id in backup_ids if backup_id not in backups]
        return {
            "deleted": [backup_id for backup_id in backup_ids if backup_id in backups],
            "not_found": [] if errors else missing,
            "not_listed": missing if errors else [],
        }
