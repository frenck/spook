"""Spook - Your homie."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any, Final, override
from urllib.parse import urlparse

import probatio

from homeassistant.auth.models import TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN
from homeassistant.components.homeassistant import DOMAIN
from homeassistant.components.http.ban import KEY_BAN_MANAGER, KEY_LOGIN_THRESHOLD
from homeassistant.helpers.llm import ToolResult
from homeassistant.util import dt as dt_util

from ....assist.tools import IN_USE, STATUS_NOTES, YAML_FILTER, assistant_status
from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    WHAT_ELSE,
    AbstractSpookTool,
    ToolGroup,
)
from ....llm_tools.cloud import (
    ALEXA,
    CLOUD_INTERNALS,
    GOOGLE,
    cloud_exposed,
    disable_2fa_entities,
    entity_row,
    get_cloud,
    subscription,
)
from ....llm_tools.people import user_row
from ....system.sessions import (
    async_users_who_sign_in,
    describe_token,
    is_shown,
    last_use,
)

if TYPE_CHECKING:
    from homeassistant.auth.models import RefreshToken, User
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# A long-lived access token not used for this long is taken as forgotten.
STALE_AFTER: Final = timedelta(days=90)

# How many of the latest IP bans to show. The count says how many there are.
LATEST_BANS: Final = 5

# What each risk is, and why it matters. The order is the order of the
# summary: the worst first.
RISKS: Final[dict[str, str]] = {
    "admin_without_mfa": (
        "An administrator can change everything in this house. Reachable from "
        "the internet with only a password, one leaked or guessed password "
        "hands it all over."
    ),
    "external_url_not_https": (
        "The external address is plain HTTP: passwords and tokens travel "
        "readable for anyone between the device and the house."
    ),
    "webhook_reachable_from_internet": (
        "A webhook takes requests without anyone signing in. Whoever has its "
        "URL can set off what it does: its ID is the only secret."
    ),
    "google_opens_without_pin": (
        "Google Assistant unlocks, opens or disarms this entity without "
        "asking for the secure devices PIN: anyone who can talk to a Google "
        "speaker, display or phone linked to this house can. "
        "spook__update_cloud_entity_settings has it ask again."
    ),
    "user_without_mfa": (
        "Reachable from the internet with only a password: a leaked or "
        "guessed one is all it takes to sign in as this user."
    ),
    "no_login_banning": (
        "Home Assistant is reachable from the internet, and nothing bans an "
        "address after failed logins: it can guess passwords for as long as "
        "it likes. The HTTP server's login attempts threshold turns that on."
    ),
    "stale_long_lived_token": (
        "A long-lived access token never expires. One that has not been used "
        f"in over {STALE_AFTER.days} days is a key left lying around. "
        "spook__sign_out removes it, by its ID."
    ),
    "long_lived_token_without_use": (
        "Home Assistant has no use of this long-lived access token on record. "
        "It may be forgotten, or used only by something that has not called "
        "since Home Assistant started keeping track. Worth asking about "
        "before spook__sign_out removes it."
    ),
}


def _id_prefix(webhook_id: str) -> str:
    """Return the start of a webhook ID, enough to tell it apart.

    The ID is the secret of a webhook: whoever has it can call it. Some
    are short words people typed themselves, so a quarter at most.
    """
    return f"{webhook_id[: min(6, len(webhook_id) // 4)]}..."


def _cloud(cloud: Any | None) -> dict[str, Any] | None:
    """Return what Home Assistant Cloud opens up, None if it is not loaded.

    Remote access is on when it is switched on and the cloud is signed in.
    Connected says whether the tunnel is up right now.
    """
    if cloud is None:
        return None

    signed_in = bool(cloud.is_logged_in)
    remote_enabled = bool(cloud.client.prefs.remote_enabled)
    return {
        "signed_in": signed_in,
        "remote_access": signed_in and remote_enabled,
        "remote_connected": bool(cloud.remote.is_connected),
        "remote_address": cloud.remote.instance_domain,
        # The webhooks the cloud passes on. Only which: each holds a URL
        # that is as much a secret as the webhook ID itself.
        "cloudhooks": set(cloud.client.cloudhooks) if signed_in else set(),
    }


def _voice_assistant(hass: HomeAssistant, cloud: Any, assistant: str) -> JsonObjectType:
    """Return what an assistant of the cloud reaches: a count, or why none.

    Counted the way spook__exposure_audit counts: what the exposure settings
    allow, only for an assistant in use. One that is not reaches nothing
    now, and says why.
    """
    status = assistant_status(hass, assistant)
    if status != IN_USE:
        return {"status": status, "exposed": None, "note": STATUS_NOTES[status]}

    return {
        "status": status,
        "exposed": sum(
            1
            for state in hass.states.async_all()
            if cloud_exposed(hass, cloud, assistant, state.entity_id)
        ),
    }


def _google_serves(cloud: Any, status: str) -> bool:
    """Return whether Google gets what it is given now.

    A YAML filter only decides what it is given. Google still has to be on,
    signed in and paid for, the same checks the cloud makes itself.
    """
    if status == IN_USE:
        return True
    return (
        status == YAML_FILTER
        and bool(cloud.is_logged_in)
        and not cloud.subscription_expired
        and bool(cloud.client.prefs.google_enabled)
    )


def _home_assistant_cloud(hass: HomeAssistant) -> JsonObjectType | None:
    """Return the cloud's subscription and assistants, and who skips the PIN.

    Google opens an entity without the PIN when it is exposed to it while
    it is in use. The setting on an entity that is hidden is no way in now,
    but listed apart, as it is one again once exposed.
    """
    if (cloud := get_cloud(hass)) is None:
        return None

    try:
        google = _voice_assistant(hass, cloud, GOOGLE)
        google["secure_devices_pin_set"] = bool(
            cloud.client.prefs.google_secure_devices_pin
        )
        section: JsonObjectType = {
            "subscription": subscription(cloud),
            "alexa": _voice_assistant(hass, cloud, ALEXA),
            "google_assistant": google,
        }
        without_pin = disable_2fa_entities(hass)
        serves = _google_serves(cloud, google["status"])
        reached = [
            entity_row(hass, entity_id)
            for entity_id in without_pin
            if serves and cloud_exposed(hass, cloud, GOOGLE, entity_id)
        ]
    except CLOUD_INTERNALS as err:
        return {"read": False, "reason": f"Could not be read: {type(err).__name__}"}

    reached_ids = {row["entity_id"] for row in reached}
    google["opens_without_pin"] = reached
    google["disable_2fa_but_not_reached"] = [
        entity_row(hass, entity_id)
        for entity_id in without_pin
        if entity_id not in reached_ids
    ]
    return section


def _opens_without_pin(cloud_section: JsonObjectType | None) -> list[Any]:
    """Return the entities Google opens without the PIN, from the cloud section."""
    if not cloud_section or "google_assistant" not in cloud_section:
        return []
    return cloud_section["google_assistant"]["opens_without_pin"]


def _addresses(hass: HomeAssistant, cloud: dict[str, Any] | None) -> JsonObjectType:
    """Return the addresses of this house, and whether it faces the internet.

    Home Assistant cannot see whether a router forwards a port to it. What
    it was told is all there is: an external address, or remote access.
    """
    external_url = hass.config.external_url
    internal_url = hass.config.internal_url
    reachable_through: list[str] = []
    if external_url:
        reachable_through.append("external_url")
    if cloud and cloud["remote_access"]:
        reachable_through.append("home_assistant_cloud")

    return {
        "external_url": external_url,
        "external_https": (
            None if not external_url else urlparse(external_url).scheme == "https"
        ),
        "internal_url": internal_url,
        "served_over_https": hass.config.api.use_ssl if hass.config.api else None,
        "home_assistant_cloud": (
            None
            if cloud is None
            else {key: value for key, value in cloud.items() if key != "cloudhooks"}
        ),
        "reachable_from_internet": bool(reachable_through),
        "reachable_through": reachable_through,
    }


def _ip_bans(hass: HomeAssistant) -> JsonObjectType:
    """Return the addresses banned, and whether failed logins ban at all.

    Read from what the HTTP server holds, which is what ip_bans.yaml had
    when it started plus every ban since.
    """
    if hass.http is None or (manager := hass.http.app.get(KEY_BAN_MANAGER)) is None:
        return {
            "ip_ban_enabled": False,
            "login_attempts_threshold": None,
            "bans_on_failed_logins": False,
            "total": 0,
            "latest": [],
        }

    threshold = hass.http.app.get(KEY_LOGIN_THRESHOLD)

    # A ban read from ip_bans.yaml can carry a time without a zone, next to
    # bans made since with one. Both in UTC, or sorting them raises.
    bans = sorted(
        manager.ip_bans_lookup.values(),
        key=lambda ban: dt_util.as_utc(ban.banned_at),
        reverse=True,
    )
    return {
        "ip_ban_enabled": True,
        "login_attempts_threshold": threshold,
        # Below one, an address is never banned, however often it fails.
        "bans_on_failed_logins": threshold is not None and threshold >= 1,
        "total": len(bans),
        "latest": [
            {"ip_address": str(ban.ip_address), "banned_at": ban.banned_at.isoformat()}
            for ban in bans[:LATEST_BANS]
        ],
    }


def _webhooks(
    hass: HomeAssistant, cloud: dict[str, Any] | None, *, reachable: bool
) -> list[JsonObjectType]:
    """Return the webhooks, the ones the internet can reach first.

    The webhook integration keeps them by ID, the way its own list for the
    frontend reads them. A local only webhook turns away whatever comes
    through the cloud or from outside the home network.
    """
    # Imported here: the webhook integration is only there once loaded.
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.webhook import DOMAIN as WEBHOOK  # noqa: PLC0415

    if WEBHOOK not in hass.config.components:
        return []

    cloudhooks = cloud["cloudhooks"] if cloud else set()
    rows = []
    for webhook_id, webhook in hass.data.get(WEBHOOK, {}).items():
        through_cloud = webhook_id in cloudhooks
        rows.append(
            {
                "id_prefix": _id_prefix(webhook_id),
                "domain": webhook.domain,
                "name": webhook.name,
                "local_only": webhook.local_only,
                "allowed_methods": sorted(webhook.allowed_methods),
                "cloudhook": through_cloud,
                "reachable_from_internet": not webhook.local_only
                and (reachable or through_cloud),
            }
        )

    rows.sort(
        key=lambda row: (
            not row["reachable_from_internet"],
            row["domain"],
            str(row["name"]).casefold(),
        )
    )
    return rows


async def _async_user(hass: HomeAssistant, user: User) -> JsonObjectType:
    """Return how a user signs in, and from where."""
    mfa = await hass.auth.async_get_enabled_mfa(user)
    return {
        **user_row(user),
        "active": user.is_active,
        "local_only": user.local_only,
        "from_internet": user.is_active and not user.local_only,
        "sign_in_with": sorted(
            {credential.auth_provider_type for credential in user.credentials}
        ),
        "mfa": sorted(mfa.values()),
    }


def _long_lived_token(user: User, token: RefreshToken) -> JsonObjectType:
    """Return a long-lived access token, whose it is, and how used it is."""
    last_used_at, _ = last_use(token)
    if last_used_at is None:
        status = "no_use_on_record"
    elif dt_util.utcnow() - last_used_at > STALE_AFTER:
        status = "stale"
    else:
        status = "in_use"

    return {
        **describe_token(token),
        "user_id": user.id,
        "user_name": user.name,
        "status": status,
    }


def _application_credentials(hass: HomeAssistant) -> list[JsonObjectType]:
    """Return which integrations have application credentials, by name only.

    Never the client ID or secret. In use means a config entry of the
    integration signs in with it.
    """
    if "application_credentials" not in hass.config.components:
        return []

    # Imported here: only there once loaded.
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.application_credentials import (  # noqa: PLC0415
        DATA_COMPONENT,
    )

    if (collection := hass.data.get(DATA_COMPONENT)) is None:
        return []

    rows = []
    for item in collection.async_items():
        auth_domain = item.get("auth_domain", item["id"])
        rows.append(
            {
                "domain": item["domain"],
                "name": item.get("name"),
                "in_use": any(
                    entry.data.get("auth_implementation") == auth_domain
                    for entry in hass.config_entries.async_entries(item["domain"])
                ),
            }
        )
    rows.sort(key=lambda row: (row["domain"], str(row["name"])))
    return rows


def _long_lived_tokens(users: list[User]) -> list[JsonObjectType]:
    """Return the long-lived access tokens, the most forgotten first."""
    return sorted(
        (
            _long_lived_token(user, token)
            for user in users
            for token in user.refresh_tokens.values()
            if is_shown(token)
            and token.token_type == TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN
        ),
        key=lambda token: (token["last_used_at"] or "", token["created_at"]),
    )


def _found(
    addresses: JsonObjectType,
    ip_bans: JsonObjectType,
    webhooks: list[JsonObjectType],
    users: list[JsonObjectType],
    tokens: list[JsonObjectType],
) -> dict[str, list[Any]]:
    """Return what runs each risk, apart from the ones of the cloud."""
    reachable = addresses["reachable_from_internet"]

    # Only who can sign in from the internet runs that risk. An account
    # that is local only, or switched off, does not. Asked even when the
    # house says it is not reachable: a forwarded port or a reverse proxy
    # is something Home Assistant never hears about.
    without_mfa = [user for user in users if user["from_internet"] and not user["mfa"]]

    return {
        "admin_without_mfa": [user for user in without_mfa if user["administrator"]],
        "external_url_not_https": (
            [addresses["external_url"]] if addresses["external_https"] is False else []
        ),
        "webhook_reachable_from_internet": [
            webhook for webhook in webhooks if webhook["reachable_from_internet"]
        ],
        "user_without_mfa": [user for user in without_mfa if not user["administrator"]],
        "no_login_banning": (
            ["http"] if reachable and not ip_bans["bans_on_failed_logins"] else []
        ),
        "stale_long_lived_token": [
            token for token in tokens if token["status"] == "stale"
        ],
        "long_lived_token_without_use": [
            token for token in tokens if token["status"] == "no_use_on_record"
        ],
    }


def _without_mfa(found: dict[str, list[Any]]) -> list[JsonObjectType]:
    """Return who signs in from the internet with a password only."""
    return found["admin_without_mfa"] + found["user_without_mfa"]


def _risk(kind: str, rows: list[Any]) -> JsonObjectType:
    """Return one line of the summary."""
    return {"risk": kind, "count": len(rows), "why": RISKS[kind]}


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell how this house can be reached from outside, and by whom."""

    domain = DOMAIN
    name = "spook__access_audit"
    group = ToolGroup.PEOPLE_AND_ACCESS
    icon = "mdi:shield-search"
    title = "Who can get in"
    description = (
        "Check how this Home Assistant can be reached from outside, and by "
        "whom. Use it when someone asks who can get in, whether the house "
        "is safe, secure or open to the internet, about remote access, "
        "webhooks, tokens or two-factor authentication, or wants a security "
        "check, or whether Google can unlock a door without a PIN. Starts "
        "with risks: a summary of what stands open, worst "
        "first, each with a count and why it matters. Then per section: "
        "addresses (external and internal URL, whether the external one is "
        "HTTPS, Home Assistant Cloud remote access, and whether the house "
        "is reachable from the internet as far as Home Assistant was told); "
        "ip_bans (whether failed logins ban an address, how many are banned, "
        "the latest few); webhooks (each with its integration, name, "
        "whether it is local only, has a cloudhook, and can be reached from "
        "the internet, which need no sign in; only the start of the webhook "
        "ID, never all of it); users (administrators, the owner, who can "
        "sign in from the internet, and with which multi-factor "
        "authentication, if any; users Home Assistant made for itself are "
        "left out); long_lived_tokens (when made and last used, stale when "
        f"not used in over {STALE_AFTER.days} days, never the token itself); "
        "application_credentials (which integrations have them, never "
        "the client secret); and home_assistant_cloud, when it is set up "
        "(whether the subscription runs and until when, how many entities "
        "Alexa and Google Assistant reach through it, and the entities "
        "Google opens without asking for the secure devices PIN, a risk "
        "when exposed). Read only: it changes nothing and fixes "
        "nothing. To remove a forgotten long-lived access token, use "
        "spook__sign_out with its ID; to change a user, spook__update_user; "
        "to have Google ask for the PIN again, "
        "spook__update_cloud_entity_settings."
    )
    annotations = READ_ONLY
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of rows per list "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    # Every way in is one more thing to read: they are listed, not nested.
    @override
    # pylint: disable-next=too-many-locals
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read every way in, then put the worst on top."""
        limit: int = args["limit"]

        cloud = _cloud(get_cloud(hass))
        cloud_section = _home_assistant_cloud(hass)
        addresses = _addresses(hass, cloud)
        ip_bans = _ip_bans(hass)
        webhooks = _webhooks(
            hass, cloud, reachable=bool(addresses["reachable_from_internet"])
        )

        users_who_sign_in = await async_users_who_sign_in(hass)
        users = [await _async_user(hass, user) for user in users_who_sign_in]
        tokens = _long_lived_tokens(users_who_sign_in)
        credentials = _application_credentials(hass)
        found = _found(addresses, ip_bans, webhooks, users, tokens)
        found["google_opens_without_pin"] = _opens_without_pin(cloud_section)

        data: JsonObjectType = {
            # In the order of RISKS, the worst first.
            "risks": [_risk(kind, found[kind]) for kind in RISKS if found[kind]],
            "addresses": addresses,
            "ip_bans": ip_bans,
            "webhooks": {
                "total": len(webhooks),
                "reachable_from_internet": len(
                    found["webhook_reachable_from_internet"]
                ),
                "webhooks": webhooks[:limit],
            },
            "users": {
                "total": len(users),
                "administrators": sum(1 for user in users if user["administrator"]),
                "from_internet": sum(1 for user in users if user["from_internet"]),
                "without_mfa_from_internet": [
                    {"user_id": user["user_id"], "name": user["name"]}
                    for user in _without_mfa(found)[:limit]
                ],
                "users": users[:limit],
            },
            "long_lived_tokens": {
                "total": len(tokens),
                "stale_after_days": STALE_AFTER.days,
                "tokens": tokens[:limit],
            },
            "application_credentials": credentials[:limit],
            "home_assistant_cloud": cloud_section,
        }
        if not addresses["reachable_from_internet"]:
            data["note"] = (
                "Home Assistant has no external address and no remote access "
                "set, so as far as it knows the internet cannot reach it. It "
                "cannot see a port forwarded on the router, or a reverse proxy."
            )
        if any(
            len(rows) > limit
            for rows in (webhooks, users, _without_mfa(found), tokens, credentials)
        ):
            data["cut_short"] = True

        data["what_else"] = WHAT_ELSE
        return ToolResult(data=data)
