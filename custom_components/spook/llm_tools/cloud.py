"""Spook - Your homie. What the tools about Home Assistant Cloud share.

The cloud's modules are imported where they are used, not here: they need
its library (hass_nabucasa), which is only there once the cloud is, and
Spook loads its tools on every Home Assistant.

Everything read here goes the way the cloud's own websocket commands read
it, for its settings page. None of it is a promise Home Assistant made, so
every read is fenced: a cloud that moved something gives a note, not a
crash.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util

from ..assist.tools import YAML_FILTER, assistant_status, exposed_entities, is_exposed

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

CLOUD_DOMAIN: Final = "cloud"
ALEXA: Final = "cloud.alexa"
GOOGLE: Final = "cloud.google_assistant"

# The option of an entity that has Google skip the PIN of secure devices.
DISABLE_2FA: Final = "disable_2fa"

# What a fence around the cloud catches: something Home Assistant moved,
# renamed or did not fill in.
CLOUD_INTERNALS: Final = (ImportError, AttributeError, KeyError, TypeError)

NOT_SIGNED_IN_NOTE: Final = (
    "Home Assistant Cloud is not signed in. Signing in happens on the Home "
    "Assistant Cloud page of the settings, it takes a password, so not here."
)

SECURE_DEVICES: Final = (
    "Google Assistant treats locks, alarms and covers like garage doors and "
    "gates as secure devices. Before it unlocks, disarms or opens one, it "
    "asks for the secure devices PIN set in Home Assistant Cloud. Without a "
    "PIN set, it refuses to. An entity with disable_2fa on skips that "
    "question: anyone who can talk to Google can open it."
)


def get_cloud(hass: HomeAssistant) -> Any | None:
    """Return Home Assistant Cloud, None when it is not loaded."""
    if CLOUD_DOMAIN not in hass.config.components:
        return None

    try:
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.cloud.const import DATA_CLOUD  # noqa: PLC0415
    except ImportError:
        return None

    return hass.data.get(DATA_CLOUD)


def signed_in_cloud(hass: HomeAssistant) -> tuple[Any, str | None]:
    """Return Home Assistant Cloud, or why it cannot be used for this.

    The cloud's own commands for Alexa, Google and its settings ask for a
    signed in cloud first, and so do these.
    """
    if (cloud := get_cloud(hass)) is None:
        return None, "Home Assistant Cloud is not set up in this house."

    try:
        signed_in = bool(cloud.is_logged_in)
    except CLOUD_INTERNALS as err:
        return None, (
            f"Home Assistant Cloud could not be read: {type(err).__name__}. "
            "Its settings page has the answer."
        )

    if not signed_in:
        return None, f"{NOT_SIGNED_IN_NOTE} Nothing was read or changed."
    return cloud, None


def subscription(cloud: Any) -> JsonObjectType:
    """Return whether the subscription runs, and until when.

    Read from what the sign in carries, without asking Nabu Casa. The cloud
    keeps serving a week past the date, and only calls the subscription
    expired after that week, as its own status does.
    """
    if not cloud.is_logged_in:
        return {"active": None, "expires": None, "reason": "not_signed_in"}

    try:
        expires = cloud.expiration_date
        expired = bool(cloud.subscription_expired)
    except (*CLOUD_INTERNALS, ValueError) as err:
        return {
            "active": None,
            "expires": None,
            "reason": f"Could not be read: {type(err).__name__}",
        }

    return {
        "active": not expired,
        "expires": expires.isoformat(),
        # Past the date, but inside the week the cloud keeps going.
        "in_grace_period": not expired and dt_util.utcnow() > expires,
    }


def cloud_exposed(
    hass: HomeAssistant, cloud: Any, assistant: str, entity_id: str
) -> bool:
    """Return whether an assistant of the cloud gets an entity.

    A YAML filter decides for the assistant when there is one, as the cloud
    checks it. Otherwise the exposure settings, read without storing the
    default the way Home Assistant's own check does.
    """
    if assistant_status(hass, assistant) == YAML_FILTER:
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.cloud.const import CONF_FILTER  # noqa: PLC0415

        client = cloud.client
        user_config = (
            client.alexa_user_config
            if assistant == ALEXA
            else client.google_user_config
        )
        return bool(user_config[CONF_FILTER](entity_id))

    return is_exposed(hass, assistant, entity_id)


def disable_2fa_entities(hass: HomeAssistant) -> list[str]:
    """Return the entities Google may open without asking for the PIN.

    Stored with the exposure settings, by entity. The setting stays when
    an entity is hidden from Google again, so this is every entity it is
    on for, exposed or not.
    """
    settings = exposed_entities(hass).async_get_assistant_settings(GOOGLE)
    return sorted(
        entity_id
        for entity_id, options in settings.items()
        if options.get(DISABLE_2FA) is True
    )


def entity_exists(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether an entity has a state or a registry entry."""
    return (
        hass.states.get(entity_id) is not None
        or er.async_get(hass).async_get(entity_id) is not None
    )


def entity_name(hass: HomeAssistant, entity_id: str) -> str | None:
    """Return the name of an entity, from its state or else its registry entry."""
    if (state := hass.states.get(entity_id)) is not None:
        return state.name
    if (entry := er.async_get(hass).async_get(entity_id)) is not None:
        return entry.name or entry.original_name
    return None


def entity_row(hass: HomeAssistant, entity_id: str) -> JsonObjectType:
    """Return what tells an entity apart."""
    return {ATTR_ENTITY_ID: entity_id, "name": entity_name(hass, entity_id)}


def _secure_action(*, secure: bool, disable_2fa: bool, pin_set: bool) -> str | None:
    """Return what Google does before it opens a secure device, None if not one."""
    if not secure:
        return None
    if disable_2fa:
        return "opens_without_pin"
    return "asks_for_pin" if pin_set else "refuses_no_pin_set"


def google_row(
    hass: HomeAssistant, cloud: Any, google_config: Any, entity_id: str
) -> JsonObjectType:
    """Return what Google Assistant does with an entity, as the cloud page shows it.

    What `cloud/google_assistant/entities/get` answers: the traits, whether
    it is a secure device, and whether it skips the PIN. Plus the name and
    nicknames Google gets, which are the entity's own name and aliases.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.google_assistant.helpers import (  # noqa: PLC0415
        GoogleEntity,
    )

    # pylint: disable-next=import-outside-toplevel
    from homeassistant.helpers.intent import async_get_entity_aliases  # noqa: PLC0415

    options = (
        exposed_entities(hass).async_get_assistant_settings(GOOGLE).get(entity_id, {})
    )
    disable_2fa = options.get(DISABLE_2FA) is True
    row: JsonObjectType = {
        "exposed": cloud_exposed(hass, cloud, GOOGLE, entity_id),
        "disable_2fa": disable_2fa,
    }

    if (state := hass.states.get(entity_id)) is None:
        row["supported"] = None
        row["reason"] = "The entity has no state right now, so its traits are unknown."
        return row

    entity = GoogleEntity(hass, google_config, state)
    row["supported"] = bool(entity.is_supported())
    if not row["supported"]:
        return row

    secure = bool(entity.might_2fa_traits())
    entry = er.async_get(hass).async_get(entity_id)
    name, *nicknames = async_get_entity_aliases(
        hass, entry, state=state, allow_empty=False
    )
    row.update(
        {
            "traits": [trait.name for trait in entity.traits()],
            "secure_device": secure,
            "secure_action": _secure_action(
                secure=secure,
                disable_2fa=disable_2fa,
                pin_set=bool(cloud.client.prefs.google_secure_devices_pin),
            ),
            "google_name": name,
            "nicknames": nicknames,
        }
    )
    return row


def alexa_row(
    hass: HomeAssistant, cloud: Any, alexa_config: Any, entity_id: str
) -> JsonObjectType:
    """Return what Alexa does with an entity: its categories and interfaces.

    What `cloud/alexa/entities` lists. Home Assistant Cloud keeps nothing
    else for Alexa per entity: the categories come from the kind of entity,
    and only YAML can change them.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.alexa.entities import (  # noqa: PLC0415
        ENTITY_ADAPTERS,
    )

    row: JsonObjectType = {"exposed": cloud_exposed(hass, cloud, ALEXA, entity_id)}
    state = hass.states.get(entity_id)
    if state is None or state.domain not in ENTITY_ADAPTERS:
        row["supported"] = None if state is None else False
        return row

    # Alexa itself logs and skips an entity it cannot describe, rather than
    # failing the whole list. Same here, for the one entity.
    try:
        entity = ENTITY_ADAPTERS[state.domain](hass, alexa_config, state)
        interfaces = [interface.name() for interface in entity.interfaces()]
        categories = entity.display_categories()
    # pylint: disable-next=broad-exception-caught
    except Exception as err:  # noqa: BLE001
        row["supported"] = None
        row["reason"] = f"Alexa could not describe it: {type(err).__name__}"
        return row

    row["supported"] = bool(interfaces)
    if interfaces:
        row["display_categories"] = categories
        row["interfaces"] = interfaces
    return row


def google_secure_devices(
    hass: HomeAssistant, cloud: Any, google_config: Any
) -> list[JsonObjectType]:
    """Return the entities exposed to Google that it treats as secure devices.

    Each with what Google does before it opens one: ask for the PIN, open
    it without, or refuse because no PIN is set.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.google_assistant.helpers import (  # noqa: PLC0415
        GoogleEntity,
    )

    pin_set = bool(cloud.client.prefs.google_secure_devices_pin)
    settings = exposed_entities(hass).async_get_assistant_settings(GOOGLE)

    rows = []
    for state in hass.states.async_all():
        if not cloud_exposed(hass, cloud, GOOGLE, state.entity_id):
            continue

        entity = GoogleEntity(hass, google_config, state)
        if not entity.is_supported() or not entity.might_2fa_traits():
            continue

        disable_2fa = settings.get(state.entity_id, {}).get(DISABLE_2FA) is True
        rows.append(
            {
                ATTR_ENTITY_ID: state.entity_id,
                "name": state.name,
                "disable_2fa": disable_2fa,
                "secure_action": _secure_action(
                    secure=True, disable_2fa=disable_2fa, pin_set=pin_set
                ),
            }
        )
    return rows
