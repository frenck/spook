"""Spook - Your homie. How a house sends its notifications.

Plenty of houses send every notification through one script of their own:
it picks the phones, adds a sound, says it on a speaker too. An automation
that calls notify.mobile_app_* directly goes around all of that. So a
script whose name says it notifies, and that takes a message, comes first.
Without one, the phones of the people of the house, and without those,
Home Assistant's own notifications in its sidebar.

Kept simple on purpose: the name says notify, notification or melding, in
whole words, and it has a field called message. Nothing is guessed from
what the script does.
"""

from __future__ import annotations

from dataclasses import dataclass
import re
from typing import TYPE_CHECKING, Any, Final

from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.util import slugify

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_SCRIPT_DOMAIN: Final = "script"
MESSAGE: Final = "message"

# What an automation hands a notification script, as a rule. One that
# requires anything else would run without it.
_HANDED: Final = frozenset({MESSAGE, "title"})

# What sends a notification when no phone has the companion app: the
# notification in Home Assistant's own sidebar, which every house has.
FALLBACK_NOTIFY: Final = "persistent_notification.create"

_MOBILE_APP_PREFIX: Final = "mobile_app_"

# Where the companion app keeps the name of the phone, which names its
# notify action. Not imported: that would set up the companion app's
# integration in a house that has none.
_MOBILE_APP: Final = "mobile_app"
_DEVICE_NAME: Final = "device_name"

# What a notification script is called, in whole words. In English, Dutch
# and German, like the rest of the ideas.
_WORDS: Final = (
    "notify",
    "notification",
    "notifications",
    "melding",
    "meldingen",
    "notificatie",
    "notificaties",
    "benachrichtigung",
    "benachrichtigungen",
)


@dataclass(frozen=True, slots=True)
class NotificationScript:
    """A script of the house that sends a notification.

    Its entity ID is the action that runs it, and waits for it to finish.
    """

    entity_id: str
    name: str
    #: The fields it takes: message always, title and others maybe.
    fields: frozenset[str]


def named_as_notifying(text: str) -> bool:
    """Return whether a name or ID says it sends a notification, in whole words."""
    text = text.casefold().replace("_", " ")
    return any(re.search(rf"\b{re.escape(word)}\b", text) for word in _WORDS)


def _fields(entity: Any) -> dict[str, Any]:
    """Return the fields a script takes, or none when it cannot be read.

    The fields as the script entity holds them, or as written in its
    configuration. Both are Home Assistant's own, so read with care.
    """
    try:
        fields = getattr(entity, "fields", None)
        if not isinstance(fields, dict):
            raw = getattr(entity, "raw_config", None) or {}
            fields = raw.get("fields")
        return fields if isinstance(fields, dict) else {}
    except AttributeError, KeyError, TypeError:
        return {}


def _requires_more(fields: dict[str, Any]) -> bool:
    """Return whether a script requires more than a message and a title."""
    return any(
        isinstance(field, dict) and field.get("required") is True
        for name, field in fields.items()
        if name not in _HANDED
    )


def notification_script(hass: HomeAssistant) -> NotificationScript | None:
    """Return the script the house sends its notifications with, or None.

    The first by entity ID when there are several, so the answer is the same
    every time. A script that takes no message cannot be handed one, and
    one that requires more, like who to send it to, would go without it.
    """
    try:
        component = hass.data.get(DATA_INSTANCES, {}).get(_SCRIPT_DOMAIN)
        entities = list(component.entities) if component is not None else []
    except AttributeError, KeyError, TypeError:
        return None

    found = []
    for entity in entities:
        entity_id = getattr(entity, "entity_id", None)
        if not isinstance(entity_id, str):
            continue
        name = str(getattr(entity, "name", None) or "")
        if not (named_as_notifying(entity_id) or named_as_notifying(name)):
            continue
        fields = _fields(entity)
        if MESSAGE not in fields or _requires_more(fields):
            continue
        found.append(
            NotificationScript(entity_id, name or entity_id, frozenset(fields))
        )

    return min(found, key=lambda script: script.entity_id, default=None)


def notify_actions(hass: HomeAssistant) -> list[str]:
    """Return the actions that notify a phone, or the one every house has.

    The phones of people first. The companion app runs on a wall tablet or
    a display at a desk too, and a warning on one of those reaches nobody
    who is out. A phone that follows a person goes where that person goes.
    """
    of_people = _notify_actions_of_people(hass)
    phones = sorted(
        (
            f"notify.{service}"
            for service in hass.services.async_services_for_domain("notify")
            if service.startswith(_MOBILE_APP_PREFIX)
        ),
        key=lambda action: (action not in of_people, action),
    )
    return phones or [FALLBACK_NOTIFY]


def _notify_actions_of_people(hass: HomeAssistant) -> set[str]:
    """Return the notify actions of the companion apps that follow a person.

    A person follows device trackers. One of the companion app belongs to
    the entry of that app, whose device name names its notify action.
    """
    entity_registry = er.async_get(hass)
    actions = set()
    for person in hass.states.async_all("person"):
        for tracker in person.attributes.get("device_trackers") or ():
            entry = entity_registry.async_get(tracker)
            if (
                entry is None
                or entry.platform != _MOBILE_APP
                or entry.config_entry_id is None
                or (
                    config_entry := hass.config_entries.async_get_entry(
                        entry.config_entry_id
                    )
                )
                is None
                or not (device_name := config_entry.data.get(_DEVICE_NAME))
            ):
                continue
            actions.add(f"notify.{slugify(f'{_MOBILE_APP_PREFIX}{device_name}')}")
    return actions
