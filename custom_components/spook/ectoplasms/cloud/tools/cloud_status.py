"""Spook - Your homie."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....assist.tools import STATUS_NOTES, assistant_status
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....llm_tools.cloud import (
    ALEXA,
    CLOUD_DOMAIN,
    CLOUD_INTERNALS,
    GOOGLE,
    NOT_SIGNED_IN_NOTE,
    get_cloud,
    subscription,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


def _not_read(err: Exception) -> JsonObjectType:
    """Return a section that could not be read, and why."""
    return {"read": False, "reason": f"Could not be read: {type(err).__name__}"}


def _from_timestamp(timestamp: Any) -> str | None:
    """Return a time the payments API gives in seconds, as ISO 8601."""
    if not isinstance(timestamp, int | float):
        return None
    return datetime.fromtimestamp(timestamp, UTC).isoformat()


async def _async_plan(cloud: Any) -> JsonObjectType:
    """Return the plan, as Nabu Casa tells it, without what pays for it.

    The same request the account page of the cloud makes. Never the email,
    the billing address or the payment method it also answers with.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.cloud.subscription import (  # noqa: PLC0415
        async_subscription_info,
    )

    if (info := await async_subscription_info(cloud)) is None:
        return {
            "read": False,
            "reason": "Nabu Casa did not answer, or answered with an error.",
        }

    running = info.get("subscription") or {}
    return {
        "read": True,
        "description": info.get("human_description"),
        "plan_type": info.get("billing_plan_type"),
        "provider": info.get("provider"),
        "amount": info.get("amount"),
        "currency": info.get("currency"),
        "renews": info.get("renewal_active"),
        "renewal_date": _from_timestamp(info.get("plan_renewal_date")),
        "status": running.get("status"),
        "trial_ends": _from_timestamp(running.get("trial_end")),
        "cancels_at_period_end": running.get("cancel_at_period_end"),
        "period_ends": _from_timestamp(running.get("current_period_end")),
        "account_deletion_requested": info.get("delete_requested"),
    }


def _remote(cloud: Any) -> JsonObjectType:
    """Return remote access: whether it is on, up, and at which address."""
    prefs = cloud.client.prefs
    remote = cloud.remote
    address = remote.instance_domain
    certificate_status = remote.certificate_status
    return {
        "enabled": bool(prefs.remote_enabled),
        "connected": bool(remote.is_connected),
        "url": f"https://{address}" if address else None,
        "custom_domain": prefs.remote_domain,
        "certificate_status": (
            None if certificate_status is None else str(certificate_status)
        ),
        # Whether Nabu Casa may switch remote access on from its website.
        "remote_enable_allowed": bool(prefs.remote_allow_remote_enable),
    }


async def _async_alexa(hass: HomeAssistant, cloud: Any) -> JsonObjectType:
    """Return Alexa: on or off, reporting state, and whether the skill is linked."""
    prefs = cloud.client.prefs
    status = assistant_status(hass, ALEXA)
    alexa: JsonObjectType = {
        "status": status,
        "enabled": bool(prefs.alexa_enabled),
        "report_state": bool(prefs.alexa_report_state),
    }
    if note := STATUS_NOTES.get(status):
        alexa["note"] = note

    try:
        alexa_config = await cloud.client.get_alexa_config()
        alexa["skill_linked"] = bool(alexa_config.authorized)
    except CLOUD_INTERNALS as err:
        alexa["skill_linked"] = None
        alexa["skill_linked_reason"] = _not_read(err)["reason"]
    return alexa


async def _async_google(hass: HomeAssistant, cloud: Any) -> JsonObjectType:
    """Return Google Assistant: on or off, reporting state, linked, the PIN."""
    prefs = cloud.client.prefs
    status = assistant_status(hass, GOOGLE)
    google: JsonObjectType = {
        "status": status,
        "enabled": bool(prefs.google_enabled),
        "report_state": bool(prefs.google_report_state),
        # Whether one is set, never the PIN itself.
        "secure_devices_pin_set": bool(prefs.google_secure_devices_pin),
    }
    if note := STATUS_NOTES.get(status):
        google["note"] = note

    try:
        google_config = await cloud.client.get_google_config()
        google["account_linked"] = bool(google_config.has_registered_user_agent)
        google["local_connected"] = bool(google_config.is_local_connected)
    except CLOUD_INTERNALS as err:
        google["account_linked"] = None
        google["local_connected"] = None
        google["account_linked_reason"] = _not_read(err)["reason"]
    return google


def _services(hass: HomeAssistant, cloud: Any) -> JsonObjectType:
    """Return what else the cloud does: its entities, voice, webhooks.

    Its entities say which services it set up: speech to text, text to
    speech, a conversation agent, an AI task. Cloudhooks are counted only:
    each URL is as much a secret as the webhook ID behind it.
    """
    prefs = cloud.client.prefs
    entities: dict[str, list[str]] = {}
    for entry in er.async_get(hass).entities.values():
        if entry.platform == CLOUD_DOMAIN:
            entities.setdefault(entry.domain, []).append(entry.entity_id)

    language, voice = prefs.tts_default_voice
    return {
        "entities": {domain: sorted(ids) for domain, ids in sorted(entities.items())},
        "default_voice": {"language": language, "voice": voice},
        "cloudhooks": len(prefs.cloudhooks),
        "webrtc_ice_servers": bool(prefs.cloud_ice_servers_enabled),
    }


async def _async_signed_in(
    hass: HomeAssistant, cloud: Any, *, with_plan: bool, llm_context: LLMContext
) -> JsonObjectType:
    """Return the state of a signed in cloud, section by section.

    A section that cannot be read says so, and leaves the others standing.
    """
    data: JsonObjectType = {
        "signed_in": True,
        "subscription": subscription(cloud),
    }

    # Only to someone who signed in: the tools refuse anyone else who
    # is not an administrator already. A request without a user, like a
    # voice satellite, does not hear whose account it is.
    if llm_context.context is not None and llm_context.context.user_id:
        try:
            data["account"] = {"email": cloud.claims["email"]}
        except (*CLOUD_INTERNALS, ValueError) as err:
            data["account"] = _not_read(err)

    if with_plan:
        try:
            data["plan"] = await _async_plan(cloud)
        except CLOUD_INTERNALS as err:
            data["plan"] = _not_read(err)

    for section, read in (
        ("connection", lambda: str(cloud.iot.state)),
        ("remote_access", lambda: _remote(cloud)),
        ("services", lambda: _services(hass, cloud)),
    ):
        try:
            data[section] = read()
        except CLOUD_INTERNALS as err:
            data[section] = _not_read(err)

    for section, async_read in (
        ("alexa", _async_alexa),
        ("google_assistant", _async_google),
    ):
        try:
            data[section] = await async_read(hass, cloud)
        except CLOUD_INTERNALS as err:
            data[section] = _not_read(err)

    return data


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell how Home Assistant Cloud is doing."""

    domain = CLOUD_DOMAIN
    name = "spook__cloud_status"
    group = ToolGroup.VOICE_AND_AI
    icon = "mdi:cloud-check-outline"
    title = "Home Assistant Cloud status"
    description = (
        "The state of Home Assistant Cloud (Nabu Casa): signed in or not, "
        "whether the subscription runs and until when, remote access (on or "
        "off, connected, its remote URL, custom domain, certificate), Alexa "
        "and Google Assistant (on or off, report state, linked, whether a "
        "secure devices PIN is set), and the cloud services: its speech to "
        "text, text to speech, conversation and AI task entities, the "
        "default voice, how many cloudhooks, and WebRTC ICE servers. Use it "
        "when someone asks about Home Assistant Cloud, Nabu Casa, their "
        "subscription, plan, renewal or expiry, remote access or the remote "
        "UI, or whether Alexa or Google Assistant through the cloud work. "
        "Set with_plan to also ask Nabu Casa for the plan, price and renewal "
        "date, which takes a request over the internet. Never a token, PIN "
        "or payment detail. Read only. To switch remote access, Alexa, "
        "Google or report state on or off, use spook__update_cloud_settings; "
        "for what Alexa and Google may do per entity, "
        "spook__cloud_entity_settings."
    )
    # Asked for the plan, it asks Nabu Casa.
    annotations = ToolAnnotations(
        read_only=True, destructive=False, idempotent=True, open_world=True
    )
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "with_plan",
                description=(
                    "Also ask Nabu Casa for the plan, price and renewal date "
                    "(default: false)."
                ),
                default=False,
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the cloud the way its own settings page does."""
        if (cloud := get_cloud(hass)) is None:
            return error("Home Assistant Cloud is not set up in this house.")

        try:
            signed_in = bool(cloud.is_logged_in)
        except CLOUD_INTERNALS as err:
            return error(
                "Home Assistant Cloud could not be read: "
                f"{type(err).__name__}. Its settings page has the answer."
            )

        if not signed_in:
            return ToolResult(
                data={
                    "signed_in": False,
                    "subscription": subscription(cloud),
                    "note": NOT_SIGNED_IN_NOTE,
                }
            )

        return ToolResult(
            data=await _async_signed_in(
                hass, cloud, with_plan=args["with_plan"], llm_context=llm_context
            )
        )
