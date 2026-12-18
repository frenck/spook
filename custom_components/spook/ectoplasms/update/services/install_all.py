"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

import voluptuous as vol

from homeassistant.components.update import (
    DOMAIN as UPDATE_DOMAIN,
    UpdateEntityFeature,
    UpdateEntityStateAttribute,
    UpdateService,
    UpdateServiceArgument,
)
from homeassistant.const import (
    ATTR_ENTITY_ID,
    STATE_OFF,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
)
from homeassistant.core import SupportsResponse
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv, entity_registry as er

from ....const import DOMAIN, LOGGER
from ....services import AbstractSpookAdminService
from ....system.updates import async_get_update_entity, features
from ..targeting import async_update_entity_ids

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse, State
    from homeassistant.util.json import JsonObjectType

# Why an update was not installed, as the response says it.
REASON_UNAVAILABLE: Final = "unavailable"
REASON_UNKNOWN: Final = "unknown"
REASON_IN_PROGRESS: Final = "in_progress"
REASON_SKIPPED_VERSION: Final = "skipped_version"
REASON_UP_TO_DATE: Final = "up_to_date"
REASON_CANNOT_INSTALL: Final = "cannot_install"
REASON_HOME_ASSISTANT: Final = "home_assistant"

# The updates of Home Assistant itself, its operating system and the
# Supervisor, by the unique ID the Supervisor integration gives them. An
# entity ID can be renamed by anyone, these cannot. By value: importing the
# Supervisor integration needs its libraries, which are not there on every
# installation.
_SUPERVISOR_DOMAIN: Final = "hassio"
_HOME_ASSISTANT_ITSELF: Final = frozenset(
    {
        "home_assistant_core_version_latest",
        "home_assistant_os_version_latest",
        "home_assistant_supervisor_version_latest",
    }
)


def _is_home_assistant_itself(registry: er.EntityRegistry, entity_id: str) -> bool:
    """Return whether this updates Home Assistant, its system or Supervisor."""
    entry = registry.async_get(entity_id)
    return (
        entry is not None
        and entry.platform == _SUPERVISOR_DOMAIN
        and entry.unique_id in _HOME_ASSISTANT_ITSELF
    )


def _reason_to_skip(  # noqa: PLR0911 # pylint: disable=too-many-return-statements
    registry: er.EntityRegistry, state: State
) -> str | None:
    """Return why this update is not installed, None when it is."""
    if state.state == STATE_UNAVAILABLE:
        return REASON_UNAVAILABLE

    # No installed or no latest version known.
    if state.state == STATE_UNKNOWN:
        return REASON_UNKNOWN

    if state.attributes.get(UpdateEntityStateAttribute.IN_PROGRESS):
        return REASON_IN_PROGRESS

    # Off is up to date, or the latest version skipped. Installing it
    # would install the skipped version, which somebody chose not to.
    if state.state == STATE_OFF:
        if state.attributes.get(UpdateEntityStateAttribute.SKIPPED_VERSION) is not None:
            return REASON_SKIPPED_VERSION
        return REASON_UP_TO_DATE

    # It only tells an update is out: the device updates itself elsewhere.
    if UpdateEntityFeature.INSTALL not in features(state):
        return REASON_CANNOT_INSTALL

    # It restarts Home Assistant or reboots the machine halfway, which
    # cuts this action off with the rest still to do.
    if _is_home_assistant_itself(registry, state.entity_id):
        return REASON_HOME_ASSISTANT

    return None


class SpookService(AbstractSpookAdminService):
    """Update service to install every update in a target that has one.

    Home Assistant's own `update.install` refuses the whole call for one
    update in it that is up to date, so it cannot be aimed at a label, let
    alone at everything. Aimed at an area or a device, it passes over the
    updates in it: those only bring their primary entities along, and an
    update entity is a configuration or diagnostic one. This installs what
    has an update, one at a time, and tells what it left alone and why.

    An admin action, as Home Assistant's own install is. Each install goes
    through that one, with its own checks.
    """

    domain = UPDATE_DOMAIN
    service = "install_all"
    schema = cv.make_entity_service_schema(
        {vol.Optional(UpdateServiceArgument.BACKUP, default=False): cv.boolean}
    )
    supports_response = SupportsResponse.OPTIONAL

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call.

        One at a time, sorted by entity ID, so the same call goes the same
        way every time. And so two installs never fight over a restart, or
        over the bandwidth of a small machine.
        """
        backup: bool = call.data[UpdateServiceArgument.BACKUP]

        installed: list[JsonObjectType] = []
        failed: list[JsonObjectType] = []
        skipped: list[JsonObjectType] = []

        registry = er.async_get(self.hass)

        for entity_id in async_update_entity_ids(self.hass, call):
            # Read right before its turn: an install before it can take a
            # while, and change how this one stands.
            state = self.hass.states.get(entity_id)
            if state is None:
                skipped.append({"entity_id": entity_id, "reason": REASON_UNAVAILABLE})
                continue

            if (reason := _reason_to_skip(registry, state)) is not None:
                skipped.append({"entity_id": entity_id, "reason": reason})
                continue

            # The state can outlive the entity: restored after a restart,
            # before its integration is back. Home Assistant's install then
            # passes over it without a word, and this would call it done.
            entity = async_get_update_entity(self.hass, entity_id)
            if entity is None or not entity.available:
                skipped.append({"entity_id": entity_id, "reason": REASON_UNAVAILABLE})
                continue

            with_backup = backup and UpdateEntityFeature.BACKUP in features(state)
            action_data: dict[str, Any] = {ATTR_ENTITY_ID: entity_id}
            if with_backup:
                action_data[UpdateServiceArgument.BACKUP] = True

            try:
                await self.hass.services.async_call(
                    UPDATE_DOMAIN,
                    UpdateService.INSTALL,
                    action_data,
                    blocking=True,
                    context=call.context,
                )
            # The integration's own code, which can fail in any way. One
            # failing is no reason to leave the rest alone.
            # pylint: disable-next=broad-exception-caught
            except Exception as err:  # noqa: BLE001
                # Refused or failed the way Home Assistant expects is told.
                # Anything else is a bug in the integration, for its log.
                if not isinstance(err, HomeAssistantError):
                    LOGGER.exception("Installing the update of %s failed", entity_id)
                failed.append(
                    {"entity_id": entity_id, "error": str(err) or type(err).__name__}
                )
                continue

            installed.append(
                {
                    "entity_id": entity_id,
                    "from_version": state.attributes.get(
                        UpdateEntityStateAttribute.INSTALLED_VERSION
                    ),
                    "to_version": state.attributes.get(
                        UpdateEntityStateAttribute.LATEST_VERSION
                    ),
                    "backup": with_backup,
                }
            )

        if call.return_response:
            return {"installed": installed, "failed": failed, "skipped": skipped}

        # Nobody reads a response, so a failure would go unseen. Raised
        # only now, once everything else had its turn.
        if failed:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="update_install_all_failed",
                translation_placeholders={
                    "failures": ", ".join(
                        f"{failure['entity_id']} ({failure['error']})"
                        for failure in failed
                    )
                },
            )

        return None
