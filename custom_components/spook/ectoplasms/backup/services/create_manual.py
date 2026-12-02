"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

import voluptuous as vol

from homeassistant.core import SupportsResponse
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.hassio import is_hassio

from ....backups import BACKUP_DOMAIN
from ....const import DOMAIN
from ....services import AbstractSpookAdminService
from ..managing import get_manager, raise_if_busy

if TYPE_CHECKING:
    from homeassistant.components.backup.manager import BackupManager
    from homeassistant.core import ServiceCall, ServiceResponse

# The folders a Supervisor can put in a backup, by the value of the backup
# integration's `Folder`: importing it needs the integration's libraries.
FOLDERS: Final = ("share", "addons/local", "ssl", "media")

# The Supervisor's location on this machine. Not one of the manager's local
# locations: those are Home Assistant's own, which is off with a Supervisor.
# The backup page and the manager itself know it by this ID, too.
SUPERVISOR_LOCAL: Final = "hassio.local"


def _default_locations(manager: BackupManager) -> list[str]:
    """Return where a backup goes when the action does not say.

    Where the automatic backups go, once they are set up: the places the
    user picked for their backups. Leaving out one that is not there right
    now, as the automatic backup does. Otherwise the first location on this
    machine, as Home Assistant's own `backup.create` does, or the
    Supervisor's, as the backup page picks on Home Assistant Operating System.
    """
    config = manager.config.data
    if config.automatic_backups_configured and config.create_backup.agent_ids:
        if available := [
            agent_id
            for agent_id in config.create_backup.agent_ids
            if agent_id in manager.backup_agents
        ]:
            return available

        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="backup_locations_not_available",
            translation_placeholders={
                "locations": ", ".join(config.create_backup.agent_ids)
            },
        )

    if (local := next(iter(manager.local_backup_agents), None)) is not None:
        return [local]

    if SUPERVISOR_LOCAL in manager.backup_agents:
        return [SUPERVISOR_LOCAL]

    raise HomeAssistantError(
        translation_domain=DOMAIN,
        translation_key="backup_no_location",
    )


class SpookService(AbstractSpookAdminService):
    """Backup service to make a backup, choosing what goes in and where.

    Home Assistant's own `backup.create` takes no options at all, and is
    not there with a Supervisor. `backup.create_automatic` takes the
    automatic backup settings. This makes what the backup page calls a
    manual backup, from an automation. An admin action: a backup holds
    everything of the home.
    """

    domain = BACKUP_DOMAIN
    service = "create_manual"
    schema = {
        vol.Optional("name"): cv.string,
        vol.Optional("locations"): vol.All(
            cv.ensure_list, [cv.string], vol.Length(min=1)
        ),
        vol.Optional("include_database", default=True): cv.boolean,
        vol.Optional("include_all_apps", default=False): cv.boolean,
        vol.Optional("include_apps", default=list): vol.All(
            cv.ensure_list, [cv.string]
        ),
        vol.Optional("include_folders", default=list): vol.All(
            cv.ensure_list, [vol.In(FOLDERS)]
        ),
        vol.Optional("encrypted"): cv.boolean,
    }
    supports_response = SupportsResponse.OPTIONAL

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call.

        As the `backup/generate` websocket command of the backup page makes
        one, and waiting for it to be done, as `backup.create` does.
        """
        manager = get_manager(self.hass)
        self._check_contents(call)
        raise_if_busy(manager)

        locations = self._locations(manager, call)
        password = self._password(manager, call)

        # The manager does not hand back the ID of the new backup: with a
        # Supervisor, it only knows it once the backup is done. It does keep
        # track of every backup it made, so the new one is the one it did
        # not know before.
        known_before = {known["backup_id"] for known in manager.known_backups.to_list()}

        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.backup.models import Folder  # noqa: PLC0415

        try:
            await manager.async_create_backup(
                agent_ids=locations,
                include_addons=call.data["include_apps"] or None,
                include_all_addons=call.data["include_all_apps"],
                include_database=call.data["include_database"],
                include_folders=[
                    Folder(folder) for folder in call.data["include_folders"]
                ]
                or None,
                include_homeassistant=True,
                name=call.data.get("name"),
                password=password,
            )
        except HomeAssistantError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="backup_create_failed",
                translation_placeholders={"error": str(err) or type(err).__name__},
            ) from err

        backup_id = next(
            (
                known["backup_id"]
                for known in manager.known_backups.to_list()
                if known["backup_id"] not in known_before
            ),
            None,
        )

        # The manager does not raise when the backup could not be stored:
        # the backup page shows it, an automation would not know.
        known = None if backup_id is None else manager.known_backups.get(backup_id)
        if known is not None and known.failed_agent_ids:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="backup_not_stored",
                translation_placeholders={
                    "backup_id": known.backup_id,
                    "locations": ", ".join(known.failed_agent_ids),
                },
            )

        # With a Supervisor, an app or folder that could not be backed up
        # leaves it out, and the backup is made all the same. Not a backup
        # to update on.
        if known is not None and (known.failed_addons or known.failed_folders):
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="backup_incomplete",
                translation_placeholders={
                    "backup_id": known.backup_id,
                    "missing": ", ".join(
                        [addon.name or addon.slug for addon in known.failed_addons]
                        + [str(folder) for folder in known.failed_folders]
                    ),
                },
            )

        if not call.return_response:
            return None

        backup = None
        if backup_id is not None:
            backup, _ = await manager.async_get_backup(backup_id)

        return {
            "backup_id": backup_id,
            "name": None if backup is None else backup.name,
        }

    def _check_contents(self, call: ServiceCall) -> None:
        """Refuse contents this Home Assistant cannot put in a backup.

        Apps and folders are the Supervisor's to back up. Without one, Home
        Assistant only backs up itself, and says so only once the backup
        started. This says it before.
        """
        if call.data["include_all_apps"] and call.data["include_apps"]:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="backup_all_apps_and_apps",
            )

        if is_hassio(self.hass):
            return

        if (
            call.data["include_all_apps"]
            or call.data["include_apps"]
            or call.data["include_folders"]
        ):
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="backup_apps_and_folders_need_supervisor",
            )

    @staticmethod
    def _locations(manager: BackupManager, call: ServiceCall) -> list[str]:
        """Return where the backup goes, or refuse a location there is not."""
        if (locations := call.data.get("locations")) is None:
            return _default_locations(manager)

        locations = list(dict.fromkeys(locations))
        if unknown := [
            agent_id for agent_id in locations if agent_id not in manager.backup_agents
        ]:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="backup_location_unknown",
                translation_placeholders={
                    "locations": ", ".join(unknown),
                    "available": ", ".join(manager.backup_agents),
                },
            )

        return locations

    @staticmethod
    def _password(manager: BackupManager, call: ServiceCall) -> str | None:
        """Return what the backup is encrypted with, None for no encryption.

        The key of the automatic backup settings, as the backup page uses
        for a manual backup. Home Assistant makes one when the automatic
        backups are set up. A location the settings keep unencrypted still
        gets its copy unencrypted: the manager decides that per location.

        Left out, the key when there is one, and no encryption otherwise.
        Without the automatic backups set up, the backup goes to this machine
        unless the call says otherwise, so nothing unencrypted leaves it.
        """
        if (encrypted := call.data.get("encrypted")) is False:
            return None

        # The backup page takes an empty key as none, too.
        password = manager.config.data.create_backup.password or None
        if password is None and encrypted:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="backup_no_encryption_key",
            )

        return password
