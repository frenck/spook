"""A Home Assistant that bans, and the actions that list and lift its bans."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.http.ban import KEY_BAN_MANAGER
from homeassistant.core import Context
from homeassistant.setup import async_setup_component
import pytest

from custom_components.spook.ectoplasms.http.services import list_bans, unban_ip

if TYPE_CHECKING:
    from pathlib import Path

    from aiohttp.test_utils import TestClient
    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import ClientSessionGenerator

    from homeassistant.components.http.ban import IpBanManager
    from homeassistant.core import HomeAssistant, ServiceResponse

# Two failed logins, and the address is banned.
THRESHOLD = 2


@pytest.fixture(name="ban_file")
def fixture_ban_file(hass: HomeAssistant, tmp_path: Path) -> Path:
    """Return where Home Assistant keeps its bans, in a folder of the test's own."""
    hass.config.config_dir = str(tmp_path)
    return tmp_path / "ip_bans.yaml"


async def async_set_up_http(
    hass: HomeAssistant,
    make_client: ClientSessionGenerator,
    *,
    ip_ban_enabled: bool = True,
) -> TestClient:
    """Set up the web server and the actions. Return a client to knock with.

    Home Assistant reads the ban file when the web server starts, which
    making the client does.
    """
    assert await async_setup_component(
        hass,
        "http",
        {
            "http": {
                "ip_ban_enabled": ip_ban_enabled,
                "login_attempts_threshold": THRESHOLD,
            }
        },
    )
    # For an address on the API that takes a login to get anything from.
    assert await async_setup_component(hass, "api", {})
    client = await make_client()

    assert list_bans.SpookService(hass).async_register()
    assert unban_ip.SpookService(hass).async_register()

    return client


@pytest.fixture(name="client")
async def fixture_client(
    hass: HomeAssistant,
    hass_client_no_auth: ClientSessionGenerator,
    ban_file: Path,
) -> TestClient:
    """Return a client for a web server that bans, set up after the ban file."""
    _ = ban_file
    return await async_set_up_http(hass, hass_client_no_auth)


def ban_manager(hass: HomeAssistant) -> IpBanManager:
    """Return Home Assistant's ban manager."""
    return hass.http.app[KEY_BAN_MANAGER]


async def async_call(
    hass: HomeAssistant,
    service: str,
    user: MockUser,
    *,
    return_response: bool = True,
    **data: Any,
) -> ServiceResponse:
    """Call one of the actions as this user."""
    return await hass.services.async_call(
        "http",
        service,
        data,
        blocking=True,
        return_response=return_response,
        context=Context(user_id=user.id),
    )
