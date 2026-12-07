"""Spook - Your homie. The person's own script that sends their notifications.

Plenty of houses send every notification through one script of their own:
it picks the phones, adds a sound, says it on a speaker too. A draft that
calls notify.mobile_app_* directly goes around all of that. So a script
whose name says it notifies, and that takes a message, comes first.

Kept simple on purpose: the name says notify, notification or melding, in
whole words, and it has a field called message. Nothing is guessed from
what the script does.
"""

from __future__ import annotations

from dataclasses import dataclass
import re
from typing import TYPE_CHECKING, Any, Final

from homeassistant.helpers.entity_component import DATA_INSTANCES

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_SCRIPT_DOMAIN: Final = "script"
MESSAGE: Final = "message"

# What a draft hands a notification script. One that requires anything
# else would run without it.
_HANDED: Final = frozenset({MESSAGE, "title"})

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
    """Return whether a script requires a field a draft does not hand it."""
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
