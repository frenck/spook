"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.core import SupportsResponse
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.util import dt as dt_util

from ....const import DOMAIN
from ....services import AbstractSpookAdminService
from ....system.backups import BACKUP_DOMAIN, made_at, newest_first
from ..managing import (
    async_delete_backups,
    get_manager,
    location_errors,
    raise_if_busy,
)

if TYPE_CHECKING:
    from datetime import datetime, timedelta

    from homeassistant.components.backup.manager import ManagerBackup
    from homeassistant.core import ServiceCall, ServiceResponse
    from homeassistant.util.json import JsonObjectType


def _summary(backup: ManagerBackup) -> JsonObjectType:
    """Return a backup the way the response names it."""
    return {"backup_id": backup.backup_id, "name": backup.name, "date": backup.date}


def _goes(
    position: int,
    backup: ManagerBackup,
    keep: int,
    made_before: datetime | None,
) -> bool:
    """Return whether a backup goes, by its position among the newest first.

    With both rules, it goes only when both say so. A date that cannot be
    read is never old enough: nobody knows how old it is.
    """
    if position < keep:
        return False

    if made_before is None:
        return True

    when = made_at(backup)
    return when is not None and when < made_before


class SpookService(AbstractSpookAdminService):
    """Backup service to delete backups by a rule.

    Home Assistant's own settings only ever delete the automatic backups.
    A backup made by hand, before an update or from an automation, stays
    until somebody deletes it, and they pile up. This deletes them by the
    number to keep, by age, or both. An admin action: a backup is what
    brings the home back.
    """

    domain = BACKUP_DOMAIN
    service = "purge"
    schema = {
        vol.Optional("keep"): vol.All(vol.Coerce(int), vol.Range(min=1)),
        vol.Optional("older_than"): cv.positive_time_period,
        vol.Optional("automatic"): cv.boolean,
        vol.Optional("dry_run", default=False): cv.boolean,
    }
    supports_response = SupportsResponse.OPTIONAL

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""
        older_than: timedelta | None = call.data.get("older_than")
        if "keep" not in call.data and older_than is None:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="backup_purge_without_a_rule",
            )

        # The newest stays, always. A backup schedule that broke weeks ago
        # makes every backup old, and an age rule alone would then delete
        # the last one there is.
        keep: int = call.data.get("keep", 1)

        manager = get_manager(self.hass)

        # A backup being made would be missing from the count of the newest
        # to keep, and one being restored is not one to delete under it.
        raise_if_busy(manager)

        backups, errors = await manager.async_get_backups()

        # Listing asks every location, and that takes a while. A backup can
        # start to be made or restored in the meantime.
        raise_if_busy(manager)

        # A backup kept only in a location that could not be listed is
        # missing from the count. The newest to keep could be that one, and
        # then an older one counts as the newest, while the rule deletes
        # the actual newest elsewhere.
        if errors:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="backup_purge_locations_not_listed",
                translation_placeholders={"locations": location_errors(errors)},
            )

        # None is a backup of another installation, or from before Home
        # Assistant kept track. Not known as either, so in neither choice.
        automatic: bool | None = call.data.get("automatic")
        considered = [
            backup
            for backup in newest_first(backups.values())
            if automatic is None or backup.with_automatic_settings is automatic
        ]

        made_before = None if older_than is None else dt_util.utcnow() - older_than
        going: list[ManagerBackup] = []
        kept: list[ManagerBackup] = []
        for position, backup in enumerate(considered):
            if _goes(position, backup, keep, made_before):
                going.append(backup)
            else:
                kept.append(backup)

        if not call.data["dry_run"]:
            # The oldest first, as Home Assistant's own settings delete them.
            await async_delete_backups(
                manager, [backup.backup_id for backup in reversed(going)]
            )

        if not call.return_response:
            return None

        return {
            "deleted": [_summary(backup) for backup in going],
            "kept": [_summary(backup) for backup in kept],
        }
