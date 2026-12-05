"""Spook - Your homie."""

from __future__ import annotations

from ipaddress import ip_address
from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.http import DOMAIN
from homeassistant.core import SupportsResponse
from homeassistant.helpers import config_validation as cv

from ....services import AbstractSpookAdminService
from ..bans import async_forget_bans, async_get_ban_manager, async_lift_bans

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse

    from ..bans import IPAddress


def _ip_address(value: Any) -> IPAddress:
    """Validate an IP address."""
    try:
        return ip_address(cv.string(value).strip())
    except ValueError as err:
        msg = f"Invalid IP address: {value}"
        raise vol.Invalid(msg) from err


class SpookService(AbstractSpookAdminService):
    """HTTP service to lift the ban on IP addresses.

    Home Assistant bans an address after too many failed logins, and has no
    way to lift it again short of editing `ip_bans.yaml` and restarting.
    This lifts it right away, and takes it out of that file so it stays
    lifted after a restart. An admin action: this is who gets in.
    """

    domain = DOMAIN
    service = "unban_ip"
    schema = {
        vol.Required("ip_address"): vol.All(
            cv.ensure_list, [_ip_address], vol.Length(min=1)
        ),
    }
    supports_response = SupportsResponse.OPTIONAL

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""
        app, ban_manager = async_get_ban_manager(self.hass)
        addresses: list[IPAddress] = list(dict.fromkeys(call.data["ip_address"]))

        # Lifted before the file is touched: whatever happens to the file,
        # the address is no longer turned away.
        lifted = async_lift_bans(app, ban_manager, addresses)
        forgotten = await async_forget_bans(self.hass, ban_manager, set(addresses))

        if not call.return_response:
            return None

        unbanned = set(lifted) | forgotten
        return {
            "unbanned": [str(address) for address in addresses if address in unbanned]
        }
