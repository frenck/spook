"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import CONF_DOMAIN
from homeassistant.core import SupportsResponse
from homeassistant.helpers import config_validation as cv

from ....services import AbstractSpookService

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import ServiceCall, ServiceResponse
    from homeassistant.util.json import JsonObjectType

CONF_STATE = "state"

_STATES = [state.value for state in ConfigEntryState]


def _entry_row(entry: ConfigEntry) -> JsonObjectType:
    """Return what the integrations dashboard shows of an integration entry.

    Never its data or options: those hold the passwords, tokens and API keys
    the integration logs in with.
    """
    return {
        "entry_id": entry.entry_id,
        "domain": entry.domain,
        "title": entry.title,
        "source": entry.source,
        "state": entry.state.value,
        "reason": entry.reason,
        "disabled_by": entry.disabled_by.value if entry.disabled_by else None,
        "pref_disable_new_entities": entry.pref_disable_new_entities,
        "pref_disable_polling": entry.pref_disable_polling,
        "created_at": entry.created_at.isoformat(),
        "modified_at": entry.modified_at.isoformat(),
    }


class SpookService(AbstractSpookService):
    """Home Assistant service to list the integration entries.

    For an automation that wants to know which integration failed to set up,
    or is waiting to retry. Open to every user, like Home Assistant's own
    listing the integrations dashboard is built on.
    """

    domain = DOMAIN
    service = "list_config_entries"
    schema = {
        vol.Optional(CONF_DOMAIN): vol.All(cv.ensure_list, [cv.string]),
        vol.Optional(CONF_STATE): vol.All(cv.ensure_list, [vol.In(_STATES)]),
    }
    supports_response = SupportsResponse.ONLY

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""
        # An empty list is a field left out, the way a blueprint passes an
        # input nobody filled in.
        domains = set(call.data.get(CONF_DOMAIN, []))
        states = set(call.data.get(CONF_STATE, []))

        # Ignored entries are in, as they are in Home Assistant's own listing.
        # Their source says what they are.
        entries = [
            entry
            for entry in self.hass.config_entries.async_entries()
            if (not domains or entry.domain in domains)
            and (not states or entry.state.value in states)
        ]
        entries.sort(
            key=lambda entry: (entry.domain, entry.title.casefold(), entry.entry_id)
        )

        return {"config_entries": [_entry_row(entry) for entry in entries]}
