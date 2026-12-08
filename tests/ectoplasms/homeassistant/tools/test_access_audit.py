"""Tests for the spook__access_audit tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from ipaddress import ip_address
import json
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.auth import auth_mfa_module_from_config
from homeassistant.auth.models import TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN
from homeassistant.components import webhook
from homeassistant.components.homeassistant.exposed_entities import (
    async_expose_entity,
    async_set_assistant_option,
)
from homeassistant.components.http.ban import KEY_BAN_MANAGER, IpBan
from homeassistant.helpers.entityfilter import FILTER_SCHEMA
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.ectoplasms.homeassistant.tools.access_audit import (
    LATEST_BANS,
    STALE_AFTER,
)

import pytest
from tests.ectoplasms.cloud.tools.cloud_stand_in import (
    BACK_DOOR,
    FRONT_DOOR,
    KITCHEN,
    PIN,
    make_cloud,
    set_up_cloud,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__access_audit"
GOOGLE = "cloud.google_assistant"

# A webhook ID as Home Assistant makes them: the secret of the webhook.
WEBHOOK_ID = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
LOCAL_WEBHOOK_ID = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210"
CLIENT_SECRET = "very-secret-client-secret"  # noqa: S105

# Failed logins before an address is banned.
THRESHOLD = 5

# Addresses banned, the latest first.
BANNED = [
    "203.0.113.1",
    "203.0.113.2",
    "203.0.113.3",
    "203.0.113.4",
    "203.0.113.5",
    "203.0.113.6",
    "2001:db8::1",
]


async def _handler(*_: Any) -> None:
    """Take a webhook, and do nothing with it."""


def _risks(result: Any) -> dict[str, int]:
    """Return the risks of an audit, by kind, with their counts."""
    return {risk["risk"]: risk["count"] for risk in result.data["risks"]}


async def _set_up_http(hass: HomeAssistant, **conf: Any) -> None:
    """Set up the web server, the way the house has it."""
    assert await async_setup_component(hass, "http", {"http": conf})


async def _long_lived_token(
    hass: HomeAssistant, user: User | MockUser, client_name: str
) -> Any:
    """Return a new long-lived access token of the user."""
    return await hass.auth.async_create_refresh_token(
        user,
        client_name=client_name,
        token_type=TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN,
        access_token_expiration=timedelta(days=3650),
    )


async def test_a_house_on_the_home_network_only(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a house without an external address faces nothing to the internet.

    The administrator without multi-factor authentication is still a risk:
    a forwarded port is nothing Home Assistant hears about.
    """
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["addresses"]["reachable_from_internet"] is False
    assert result.data["addresses"]["reachable_through"] == []
    assert result.data["addresses"]["external_https"] is None
    assert result.data["addresses"]["home_assistant_cloud"] is None
    assert "note" in result.data
    assert _risks(result) == {"admin_without_mfa": 1}
    assert result.data["risks"][0]["why"]
    assert "spook__next_steps" in result.data["what_else"]


async def test_an_external_address_over_plain_http(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test plain HTTP outside, and no banning on failed logins, are risks."""
    await _set_up_http(hass)
    await hass.config.async_update(external_url="http://home.example.com:8123")

    result = await call(_NAME, hass_admin_user)

    addresses = result.data["addresses"]
    assert addresses["external_url"] == "http://home.example.com:8123"
    assert addresses["external_https"] is False
    assert addresses["reachable_through"] == ["external_url"]
    assert "note" not in result.data

    # Home Assistant bans no address by default, it takes a threshold.
    assert result.data["ip_bans"]["ip_ban_enabled"] is True
    assert result.data["ip_bans"]["bans_on_failed_logins"] is False

    # The worst first.
    assert [risk["risk"] for risk in result.data["risks"]] == [
        "admin_without_mfa",
        "external_url_not_https",
        "no_login_banning",
    ]


async def test_https_and_a_threshold_are_no_risk(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the bans come latest first, and a threshold bans failed logins."""
    await _set_up_http(hass, login_attempts_threshold=THRESHOLD)
    await hass.config.async_update(external_url="https://home.example.com")
    now = dt_util.utcnow()
    manager = hass.http.app[KEY_BAN_MANAGER]
    for days, address in enumerate(BANNED):
        ban = IpBan(address, now - timedelta(days=days))
        manager.ip_bans_lookup[ip_address(address)] = ban

    result = await call(_NAME, hass_admin_user)

    assert result.data["addresses"]["external_https"] is True
    bans = result.data["ip_bans"]
    assert bans["login_attempts_threshold"] == THRESHOLD
    assert bans["bans_on_failed_logins"] is True
    assert bans["total"] == len(BANNED)
    assert [ban["ip_address"] for ban in bans["latest"]] == BANNED[:LATEST_BANS]
    assert "external_url_not_https" not in _risks(result)
    assert "no_login_banning" not in _risks(result)


async def test_a_ban_without_a_time_zone_sorts_with_the_rest(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a ban read without a time zone sorts next to bans with one.

    Comparing the two raises, so it is taken as UTC.
    """
    await _set_up_http(hass, login_attempts_threshold=THRESHOLD)
    now = dt_util.utcnow()
    manager = hass.http.app[KEY_BAN_MANAGER]
    manager.ip_bans_lookup[ip_address(BANNED[0])] = IpBan(BANNED[0], now)
    naive = (now - timedelta(days=1)).replace(tzinfo=None)
    manager.ip_bans_lookup[ip_address(BANNED[1])] = IpBan(BANNED[1], naive)
    older = now - timedelta(days=2)
    manager.ip_bans_lookup[ip_address(BANNED[2])] = IpBan(BANNED[2], older)

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    latest = [ban["ip_address"] for ban in result.data["ip_bans"]["latest"]]
    assert latest == BANNED[:3]


async def test_no_ban_manager_bans_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test banning switched off is said, and a risk on the internet."""
    await _set_up_http(hass, ip_ban_enabled=False, login_attempts_threshold=5)
    await hass.config.async_update(external_url="https://home.example.com")

    result = await call(_NAME, hass_admin_user)

    assert result.data["ip_bans"]["ip_ban_enabled"] is False
    assert result.data["ip_bans"]["bans_on_failed_logins"] is False
    assert "no_login_banning" in _risks(result)


async def test_webhooks_reachable_from_the_internet(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a webhook that is not local only is open once the house is."""
    await _set_up_http(hass)
    assert await async_setup_component(hass, "webhook", {})
    webhook.async_register(hass, "zeta", "Open hook", WEBHOOK_ID, _handler)
    webhook.async_register(
        hass, "alpha", "Local hook", LOCAL_WEBHOOK_ID, _handler, local_only=True
    )

    result = await call(_NAME, hass_admin_user)

    # Not reachable yet: no external address, and no cloud.
    assert result.data["webhooks"]["reachable_from_internet"] == 0
    assert "webhook_reachable_from_internet" not in _risks(result)

    await hass.config.async_update(external_url="https://home.example.com")
    result = await call(_NAME, hass_admin_user)

    webhooks = result.data["webhooks"]
    assert webhooks["total"] == len(webhooks["webhooks"])
    assert webhooks["reachable_from_internet"] == 1
    # The open one first, whatever its integration is called.
    assert webhooks["webhooks"][0] == {
        "id_prefix": "012345...",
        "domain": "zeta",
        "name": "Open hook",
        "local_only": False,
        "allowed_methods": ["POST", "PUT"],
        "cloudhook": False,
        "reachable_from_internet": True,
    }
    assert webhooks["webhooks"][1]["local_only"] is True
    assert webhooks["webhooks"][1]["reachable_from_internet"] is False
    assert _risks(result)["webhook_reachable_from_internet"] == 1


async def test_a_short_webhook_id_shows_little(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a webhook ID somebody typed gives away a quarter at most."""
    assert await async_setup_component(hass, "webhook", {})
    webhook.async_register(hass, "automation", "Garage", "garage", _handler)

    result = await call(_NAME, hass_admin_user)

    assert result.data["webhooks"]["webhooks"][0]["id_prefix"] == "g..."
    assert "garage" not in json.dumps(result.data)


async def test_home_assistant_cloud(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test remote access opens the house, and a cloudhook its webhook.

    The cloud is made up: only what Home Assistant's cloud integration
    exposes of itself, which is what is read.
    """
    assert await async_setup_component(hass, "webhook", {})
    webhook.async_register(hass, "zeta", "Open hook", WEBHOOK_ID, _handler)
    webhook.async_register(
        hass, "alpha", "Local hook", LOCAL_WEBHOOK_ID, _handler, local_only=True
    )
    hass.config.components.add("cloud")
    cloudhook = {"cloudhook_url": "https://hooks.nabu.casa/very-secret"}
    hass.data["cloud"] = SimpleNamespace(
        is_logged_in=True,
        client=SimpleNamespace(
            prefs=SimpleNamespace(remote_enabled=False),
            cloudhooks={WEBHOOK_ID: cloudhook, LOCAL_WEBHOOK_ID: cloudhook},
        ),
        remote=SimpleNamespace(is_connected=False, instance_domain="abc.ui.nabu.casa"),
    )

    result = await call(_NAME, hass_admin_user)

    # Without remote access the house is not reachable, but the cloudhook
    # still passes requests on. Not to a local only webhook: it turns
    # away whatever comes through the cloud.
    assert result.data["addresses"]["home_assistant_cloud"] == {
        "signed_in": True,
        "remote_access": False,
        "remote_connected": False,
        "remote_address": "abc.ui.nabu.casa",
    }
    assert result.data["addresses"]["reachable_from_internet"] is False
    rows = {row["domain"]: row for row in result.data["webhooks"]["webhooks"]}
    assert rows["zeta"]["cloudhook"] is True
    assert rows["zeta"]["reachable_from_internet"] is True
    assert rows["alpha"]["cloudhook"] is True
    assert rows["alpha"]["reachable_from_internet"] is False
    assert "hooks.nabu.casa" not in json.dumps(result.data)

    # This stand-in has no assistants or subscription: a cloud that moved
    # them is told, not a crash.
    assert result.data["home_assistant_cloud"]["read"] is False

    hass.data["cloud"].client.prefs.remote_enabled = True
    result = await call(_NAME, hass_admin_user)

    assert result.data["addresses"]["reachable_through"] == ["home_assistant_cloud"]


async def test_home_assistant_cloud_assistants(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the cloud's subscription, what its assistants reach, and the PIN.

    A lock Google opens without the PIN is a risk while it is exposed. One
    that is hidden is listed apart: it is one again once exposed.
    """
    set_up_cloud(hass, make_cloud(alexa_enabled=False))
    hass.states.async_set(FRONT_DOOR, "locked", {"friendly_name": "Front door"})
    hass.states.async_set(BACK_DOOR, "locked", {"friendly_name": "Back door"})
    hass.states.async_set(KITCHEN, "on", {"friendly_name": "Kitchen"})
    for entity_id in (FRONT_DOOR, KITCHEN):
        async_expose_entity(hass, GOOGLE, entity_id, should_expose=True)
    async_expose_entity(hass, GOOGLE, BACK_DOOR, should_expose=False)
    for entity_id in (FRONT_DOOR, BACK_DOOR):
        async_set_assistant_option(hass, GOOGLE, entity_id, "disable_2fa", True)  # noqa: FBT003

    result = await call(_NAME, hass_admin_user)

    cloud = result.data["home_assistant_cloud"]
    assert cloud["subscription"]["active"] is True
    assert cloud["alexa"]["status"] == "switched_off"
    assert cloud["alexa"]["exposed"] is None
    google = cloud["google_assistant"]
    assert google["status"] == "in_use"
    # The front door and the kitchen; the back door is hidden.
    assert google["exposed"] == len((FRONT_DOOR, KITCHEN))
    assert google["secure_devices_pin_set"] is True
    assert [row["entity_id"] for row in google["opens_without_pin"]] == [FRONT_DOOR]
    assert [row["entity_id"] for row in google["disable_2fa_but_not_reached"]] == [
        BACK_DOOR
    ]
    assert _risks(result)["google_opens_without_pin"] == 1
    assert PIN not in json.dumps(result.data)


async def test_a_yaml_filter_still_opens_without_the_pin(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a lock a YAML filter gives Google is a risk without the PIN.

    The filter decides what Google gets, not whether it is on: the PIN
    setting is read from the entity all the same.
    """
    cloud = make_cloud()
    cloud.client.google_user_config = {
        "filter": FILTER_SCHEMA({"include_entities": [FRONT_DOOR]})
    }
    set_up_cloud(hass, cloud)
    hass.states.async_set(FRONT_DOOR, "locked", {"friendly_name": "Front door"})
    hass.states.async_set(BACK_DOOR, "locked", {"friendly_name": "Back door"})
    for entity_id in (FRONT_DOOR, BACK_DOOR):
        async_set_assistant_option(hass, GOOGLE, entity_id, "disable_2fa", True)  # noqa: FBT003

    result = await call(_NAME, hass_admin_user)

    google = result.data["home_assistant_cloud"]["google_assistant"]
    assert google["status"] == "yaml_filter"
    assert [row["entity_id"] for row in google["opens_without_pin"]] == [FRONT_DOOR]
    assert [row["entity_id"] for row in google["disable_2fa_but_not_reached"]] == [
        BACK_DOOR
    ]
    assert _risks(result)["google_opens_without_pin"] == 1

    # Switched off, the filter gives Google nothing.
    cloud.client.prefs.google_enabled = False
    result = await call(_NAME, hass_admin_user)
    google = result.data["home_assistant_cloud"]["google_assistant"]
    assert google["opens_without_pin"] == []
    assert "google_opens_without_pin" not in _risks(result)


async def test_no_cloud_no_cloud_section(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test without Home Assistant Cloud the section is empty, not made up."""
    result = await call(_NAME, hass_admin_user)

    assert result.data["home_assistant_cloud"] is None
    assert "google_opens_without_pin" not in _risks(result)


async def test_users_sign_in_from_where_and_how(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    paulus: User,
    system_user: User,
    call: CallTool,
) -> None:
    """Test who signs in from the internet, and who has a second factor."""
    module = await auth_mfa_module_from_config(
        hass,
        {
            "type": "insecure_example",
            "data": [{"user_id": hass_admin_user.id, "pin": "123456"}],
        },
    )
    # pylint: disable-next=protected-access
    hass.auth._mfa_modules[module.id] = module  # noqa: SLF001
    local = await hass.auth.async_create_user("Kid", local_only=True)
    switched_off = await hass.auth.async_create_user("Gone")
    await hass.auth.async_deactivate_user(switched_off)

    result = await call(_NAME, hass_admin_user)

    users = {user["user_id"]: user for user in result.data["users"]["users"]}
    assert system_user.id not in users
    assert users[hass_admin_user.id]["mfa"] == ["Insecure Personal Identify Number"]
    assert users[paulus.id] == {
        "user_id": paulus.id,
        "name": "Paulus",
        "administrator": False,
        "owner": False,
        "active": True,
        "local_only": False,
        "from_internet": True,
        "sign_in_with": ["homeassistant"],
        "mfa": [],
    }
    assert users[local.id]["from_internet"] is False
    assert users[switched_off.id]["from_internet"] is False

    # The owner, made for paulus, is the other one without a second factor.
    owner = next(user for user in users.values() if user["owner"])
    assert result.data["users"]["without_mfa_from_internet"] == sorted(
        [
            {"user_id": owner["user_id"], "name": owner["name"]},
            {"user_id": paulus.id, "name": "Paulus"},
        ],
        key=lambda user: user["name"].casefold(),
    )
    assert _risks(result) == {"admin_without_mfa": 1, "user_without_mfa": 1}


async def test_long_lived_tokens(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    paulus: User,
    call: CallTool,
    freezer: Any,
) -> None:
    """Test forgotten tokens come first, and the token itself never comes."""
    old = await _long_lived_token(hass, paulus, "Grafana")
    access_token = hass.auth.async_create_access_token(old, "192.168.1.42")
    freezer.tick(timedelta(days=91))
    used = await _long_lived_token(hass, hass_admin_user, "Node-RED")
    hass.auth.async_create_access_token(used, "192.168.1.43")
    never = await _long_lived_token(hass, paulus, "Old script")

    result = await call(_NAME, hass_admin_user)

    tokens = result.data["long_lived_tokens"]
    assert tokens["total"] == len(tokens["tokens"])
    assert tokens["stale_after_days"] == STALE_AFTER.days
    assert [(token["id"], token["status"]) for token in tokens["tokens"]] == [
        (never.id, "no_use_on_record"),
        (old.id, "stale"),
        (used.id, "in_use"),
    ]
    assert tokens["tokens"][1]["user_name"] == "Paulus"
    assert _risks(result)["stale_long_lived_token"] == 1
    assert _risks(result)["long_lived_token_without_use"] == 1

    dumped = json.dumps(result.data)
    for token in (old, used, never):
        assert token.token not in dumped
        assert token.jwt_key not in dumped
    assert access_token not in dumped


async def test_application_credentials_by_name_only(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    hass_storage: dict[str, Any],
    call: CallTool,
) -> None:
    """Test which integrations have credentials, and never the secret."""
    hass_storage["application_credentials"] = {
        "key": "application_credentials",
        "version": 1,
        "data": {
            "items": [
                {
                    "id": "spotify.client",
                    "domain": "spotify",
                    "client_id": "client",
                    "client_secret": CLIENT_SECRET,
                    "name": "My Spotify",
                },
                {
                    "id": "google.client",
                    "domain": "google",
                    "client_id": "other-client",
                    "client_secret": CLIENT_SECRET,
                },
            ]
        },
    }
    assert await async_setup_component(hass, "application_credentials", {})
    MockConfigEntry(
        domain="spotify", data={"auth_implementation": "spotify.client"}
    ).add_to_hass(hass)

    result = await call(_NAME, hass_admin_user)

    assert result.data["application_credentials"] == [
        {"domain": "google", "name": None, "in_use": False},
        {"domain": "spotify", "name": "My Spotify", "in_use": True},
    ]
    dumped = json.dumps(result.data)
    assert CLIENT_SECRET not in dumped
    assert "other-client" not in dumped


async def test_limit_cuts_lists_short(
    hass_admin_user: MockUser, paulus: User, call: CallTool
) -> None:
    """Test a list longer than the limit is cut, and says so."""
    _ = paulus
    result = await call(_NAME, hass_admin_user, limit=1)

    assert len(result.data["users"]["users"]) == 1
    # The owner and Paulus sign in without a second factor: one shown.
    assert len(result.data["users"]["without_mfa_from_internet"]) == 1
    assert {risk["risk"]: risk["count"] for risk in result.data["risks"]} == {
        "admin_without_mfa": 2,
        "user_without_mfa": 1,
    }
    # The owner, the administrator and Paulus.
    assert result.data["users"]["total"] == len(["owner", "admin", "paulus"])
    assert result.data["cut_short"] is True


async def test_only_for_an_administrator(
    hass_admin_user: MockUser, paulus: User, call: CallTool
) -> None:
    """Test somebody who is not an administrator, or nobody, learns nothing."""
    _ = hass_admin_user
    result = await call(_NAME, paulus)
    assert result.error
    assert set(result.data) == {"error"}

    result = await call(_NAME, None)
    assert result.error
    assert "signed-in administrator" in result.data["error"]


async def test_limit_is_checked(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test the limit is checked before anything is read."""
    with pytest.raises(Exception, match="value must be at most"):
        await call(_NAME, hass_admin_user, limit=1000)
