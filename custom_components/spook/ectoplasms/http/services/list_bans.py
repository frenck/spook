"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.http import DOMAIN
from homeassistant.core import SupportsResponse
from homeassistant.util import dt as dt_util

from ....services import AbstractSpookAdminService
from ..bans import async_get_ban_manager

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookAdminService):
    """HTTP service to list the IP addresses Home Assistant has banned.

    Home Assistant bans an address after too many failed logins, and the
    only place to see that is `ip_bans.yaml`. An admin action: who got
    banned, and when, says something about who tries to get in.
    """

    domain = DOMAIN
    service = "list_bans"
    supports_response = SupportsResponse.ONLY

    async def async_handle_service(
        self,
        call: ServiceCall,  # noqa: ARG002
    ) -> ServiceResponse:
        """Handle the service call."""
        _, ban_manager = async_get_ban_manager(self.hass)

        # A ban written by hand can lack a time zone. Home Assistant takes it
        # as is, and comparing it with one that has a time zone would fail.
        bans = sorted(
            (dt_util.as_utc(ban.banned_at), str(ban.ip_address))
            for ban in ban_manager.ip_bans_lookup.values()
        )

        return {
            "bans": [
                {"ip_address": address, "banned_at": banned_at.isoformat()}
                for banned_at, address in bans
            ]
        }
