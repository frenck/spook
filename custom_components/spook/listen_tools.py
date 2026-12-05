"""Spook - Your homie. What the tools that listen for a while share.

They hold the call for a window, and hand back what came by meanwhile:
events on Home Assistant's event bus, or messages on the MQTT broker. What
came by is whatever was sent, so it is made plain, cleaned of what looks
like a secret, and cut short before it goes to a model.
"""

from __future__ import annotations

from typing import Any, Final

import probatio

from homeassistant.components.diagnostics import REDACTED

from .house_diagnostics import short_key, without_secrets

DEFAULT_SECONDS: Final = 10

# Long enough to walk to the front door and open it. Shorter than the
# minute an MCP client commonly gives a call before it gives up, with room
# for subscribing first. And a conversation waits for the answer, and so
# does the person in it.
MAX_SECONDS: Final = 45

SECONDS_ARGUMENT: Final = probatio.All(
    probatio.Coerce(float),
    probatio.Range(min=0, min_included=False, max=MAX_SECONDS),
)

# A text longer than this is cut, a list or object with more than this
# many items too, and anything deeper than this is only said to be there.
# Enough to read what happened; a full device list in a payload is not.
_LONG_TEXT: Final = 200
_MANY_ITEMS: Final = 20
_DEEP: Final = 4

# A lock or an alarm takes its code as `code`, and the call carrying it is
# on the event bus like any other. It is not a word the secrets check
# knows: there, `code` is mostly a country or an error.
_CODE: Final = "code"


def _shortened_text(text: str) -> str:
    """Return a text cut to a length that fits in a list of many."""
    if len(text) <= _LONG_TEXT:
        return text
    return f"{text[:_LONG_TEXT]}... ({len(text)} characters)"


def _shortened(value: Any, depth: int) -> Any:
    """Return plain data cut short: long texts, long lists, deep nesting."""
    if isinstance(value, str):
        return _shortened_text(value)

    if isinstance(value, dict):
        if depth >= _DEEP:
            return f"<object with {len(value)} keys>"

        items = list(value.items())
        shortened = {
            short_key(key): REDACTED
            if key.casefold() == _CODE and item is not None
            else _shortened(item, depth + 1)
            for key, item in items[:_MANY_ITEMS]
        }
        if len(items) > _MANY_ITEMS:
            shortened["..."] = f"{len(items) - _MANY_ITEMS} more keys"
        return shortened

    if isinstance(value, list):
        if depth >= _DEEP:
            return f"<list of {len(value)}>"

        shortened_list = [_shortened(item, depth + 1) for item in value[:_MANY_ITEMS]]
        if len(value) > _MANY_ITEMS:
            shortened_list.append(f"... {len(value) - _MANY_ITEMS} more")
        return shortened_list

    return value


def compact(value: Any) -> Any:
    """Return what was heard as plain JSON, without secrets, and cut short.

    Cleaned first, by the check diagnostics go through, so an object
    becomes its fields and is judged key by key. Cut after, so a secret
    is never half shown.
    """
    return _shortened(without_secrets(value), 0)
