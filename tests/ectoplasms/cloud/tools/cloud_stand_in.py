"""A stand-in Home Assistant Cloud, for the tests of Spook's tools about it.

Nabu Casa cannot be reached from a test. This has the parts Spook reads,
under the names Home Assistant's cloud integration gives them: its
preferences, the remote connection, the Alexa and Google configurations.
"""

from __future__ import annotations

from datetime import timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock

from homeassistant.helpers.entityfilter import FILTER_SCHEMA
from homeassistant.util import dt as dt_util

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

EMAIL = "frenck@example.com"
# Never a run of hex digits: the tests check it leaks nowhere, and a random
# ID like a user ID may hold "1234" by chance.
PIN = "ghost-pin"
CLOUDHOOK_URL = "https://hooks.nabu.casa/very-secret"
REMOTE_DOMAIN = "abc123.ui.nabu.casa"

# A lock, as its integration would give it: unlocking it is what Google
# asks the PIN for.
FRONT_DOOR = "lock.front_door"
BACK_DOOR = "lock.back_door"
KITCHEN = "light.kitchen"


# A stand-in has only what is read of it.
# pylint: disable-next=too-few-public-methods
class Prefs(SimpleNamespace):
    """The cloud's preferences: read as attributes, written with an update."""

    async def async_update(self, **changes: Any) -> None:
        """Take the changes the way the cloud's preferences do."""
        self.updates.append(changes)
        for key, value in changes.items():
            setattr(self, key, value)


def make_cloud(*, logged_in: bool = True, **prefs: Any) -> SimpleNamespace:
    """Return a stand-in Home Assistant Cloud, signed in with both assistants on."""
    expires = dt_util.utcnow() + timedelta(days=30)
    alexa_config = SimpleNamespace(
        entity_config={},
        authorized=True,
        async_get_access_token=AsyncMock(return_value="token"),
        set_authorized=AsyncMock(),
    )
    google_config = SimpleNamespace(
        has_registered_user_agent=True, is_local_connected=False
    )
    return SimpleNamespace(
        is_logged_in=logged_in,
        subscription_expired=False,
        expiration_date=expires,
        claims={"email": EMAIL, "custom:sub-exp": expires.date().isoformat()},
        iot=SimpleNamespace(state="connected"),
        remote=SimpleNamespace(
            is_connected=False,
            instance_domain=REMOTE_DOMAIN,
            certificate_status="ready",
        ),
        client=SimpleNamespace(
            prefs=Prefs(
                **{
                    "updates": [],
                    "remote_enabled": False,
                    "remote_domain": None,
                    "remote_allow_remote_enable": True,
                    "alexa_enabled": True,
                    "alexa_report_state": False,
                    "google_enabled": True,
                    "google_report_state": True,
                    "google_secure_devices_pin": PIN,
                    "tts_default_voice": ("en-US", "JennyNeural"),
                    "cloudhooks": {"abc": {"cloudhook_url": CLOUDHOOK_URL}},
                    "cloud_ice_servers_enabled": True,
                    **prefs,
                }
            ),
            # The cloud's client hands out the cloudhooks of its preferences.
            cloudhooks={"abc": {"cloudhook_url": CLOUDHOOK_URL}},
            alexa_user_config={"filter": FILTER_SCHEMA({})},
            google_user_config={"filter": FILTER_SCHEMA({})},
            get_alexa_config=AsyncMock(return_value=alexa_config),
            get_google_config=AsyncMock(return_value=google_config),
        ),
    )


def set_up_cloud(hass: HomeAssistant, cloud: SimpleNamespace) -> SimpleNamespace:
    """Put the stand-in where Home Assistant keeps its cloud."""
    hass.config.components.add("cloud")
    hass.data["cloud"] = cloud
    return cloud
