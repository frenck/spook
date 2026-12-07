"""Spook - Your homie. The diagnostics of an integration, fit for an assistant.

The same data the download button on an integration's page hands out, asked
of the integration the way the diagnostics integration asks it. What goes to
a model is a copy without anything under a key that looks like a secret, on
top of what the integration redacted itself: an integration that forgot one
should not leak it to a chat. And it is capped, with a path to drill into a
part, as some integrations hand over megabytes.
"""

from __future__ import annotations

from collections.abc import Mapping
import dataclasses
from datetime import date, datetime, time
from enum import Enum
import json
import re
from typing import TYPE_CHECKING, Any, Final
from urllib.parse import (
    DefragResult,
    DefragResultBytes,
    ParseResult,
    ParseResultBytes,
    SplitResult,
    SplitResultBytes,
    unquote_plus,
    urlsplit,
)

from homeassistant.components.diagnostics import REDACTED
from homeassistant.loader import async_get_integration

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

# Contained anywhere in a key, whatever its case: `api_key`, `accessToken`
# and `client_secret` all match. That catches harmless keys too, like
# `author` or `translation_key`, and that is the right side to be wrong on.
SECRET_WORDS: Final = (
    "token",
    "password",
    "passwd",
    "passphrase",
    "secret",
    "key",
    "auth",
    "cookie",
    "credential",
    "private",
    "bearer",
)

# Too short to look for inside a word: `pin` is in `ping`, `mapping` and
# `spinner`. These only count as a whole part of a key, split on `_`, `-`
# and camelCase, so `wifi_psk` and `userPin` match and `mapping` does not.
SECRET_PARTS: Final = frozenset({"pin", "otp", "psk", "pwd"})

_KEY_PARTS: Final = re.compile(r"[A-Z]?[a-z0-9]+|[A-Z]+(?![a-z])")

# Not a key, but a value that is one: a JSON web token or an authorization
# header (Bearer, Basic, Digest), under a key nobody would think to look at.
_SECRET_VALUE: Final = re.compile(
    r"^((Bearer|Basic|Digest)\s+\S.*|eyJ[\w-]+\.[\w-]+\.[\w-]+)$", re.IGNORECASE
)

# The same, inside a text, like a logged request. A header keeps its name
# and loses the rest of its line. Bearer and Basic lose the word after
# them, whatever it looks like: a short token reads like any word, and a
# lost word in a sentence costs less than a leaked login. A Digest loses its
# parameters, when a `name=` follows. A JWT always goes.
_SECRET_IN_TEXT: Final = re.compile(
    r"(?P<lead>\b(?i:(?:proxy-)?authorization)\s*[:=]\s*)[^\r\n]+"
    r"|(?P<scheme>\b(?i:Bearer|Basic)\s+)[\w+/=.~-]+"
    r"|(?P<digest>\b(?i:Digest)\s+)(?=\w+=)[^\r\n]+"
    r"|\beyJ[\w-]+\.[\w-]+\.[\w-]+"
)

# A user and password in a URL, `http://admin:hunter2@192.168.1.2`. Up to
# the last `@` before the path: a password can hold an `@`, `?` or `#` of its
# own. An `@` in a query cuts away more than a login, which is the safe side.
# The scheme is optional: `//admin:hunter2@hub` is a URL too. A scheme only
# starts where a word does: tried at every letter of a long word, the match
# would take quadratic time.
_URL_LOGIN: Final = re.compile(
    r"(?P<scheme>(?:(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:)?//)[^/\s]*@", re.IGNORECASE
)

# A query value of a URL, `?access_token=abc`, or one in its fragment,
# `#access_token=abc`, where OAuth hands tokens back. Whether its name is a
# secret is up to the same check as a key.
_QUERY_VALUE: Final = re.compile(
    r"(?P<lead>[?&;#])(?P<name>[^=&;#\s]+)=(?P<value>[^&;#\s]*)"
)

# A header line in a logged request, `X-Api-Key: abc`. Whether its name is a
# secret is up to the same check as a key; the value goes to the end of
# the line.
_HEADER_LINE: Final = re.compile(
    r"^(?P<lead>[ \t]*(?P<name>[\w-]+)[ \t]*:[ \t]*)\S[^\r\n]*", re.MULTILINE
)

# A key inside a logged mapping or JSON, `{"password": "x"}` or
# `{'X-Api-Key': 'x'}`, up to where its value starts. Whether the key is a
# secret is up to the same check as a key.
_MAPPING_KEY: Final = re.compile(
    r"""(?P<quote>["'])(?P<name>[^"'\r\n]+)(?P=quote)\s*[:=]\s*"""
)

# A key of a key=value pair in a log line, `password=hunter2 user=admin`,
# up to where its value starts.
_PAIR_KEY: Final = re.compile(r"(?<![?&;#\w.-])(?P<name>[A-Za-z_][\w.-]*)=")

# Where an unquoted value ends: at a space, or what ends the item.
_MAPPING_UNQUOTED: Final = re.compile(r"[^\s,}\]]*")
_PAIR_UNQUOTED: Final = re.compile(r"[^\s,;&]*")

# A quoted value can come with the prefix Python logs bytes or a raw text
# with: `b"open sesame"`.
_STRING_PREFIX: Final = re.compile(r"""[bBrRuU]{0,2}(?=["'])""")

# What a scan inside a quoted value stops at: its quote, an escape, or the
# end of the line, which a quoted value in a log line does not run past.
_QUOTED_STOP: Final = {
    '"': re.compile(r'["\\\n]'),
    "'": re.compile(r"['\\\n]"),
}

# What a scan inside a mapping or a list stops at.
_CONTAINER_STOP: Final = re.compile(r"""[\[\]{}()"'\\]""")

# About 5,000 tokens. Big enough for most integrations whole, small enough
# that one with a device list of its own does not fill the conversation.
MAX_CHARACTERS: Final = 20_000


class NoDiagnostics(Exception):  # noqa: N818
    """Raised when an integration has no diagnostics for its config entries."""


def _is_secret_key(key: object) -> bool:
    """Return whether a key looks like it holds a secret."""
    text = str(key)
    folded = text.casefold()
    if any(word in folded for word in SECRET_WORDS):
        return True

    return any(part.casefold() in SECRET_PARTS for part in _KEY_PARTS.findall(text))


def is_secret_key(key: object) -> bool:
    """Return whether a key looks like it holds a secret, like `api_key`.

    The check every key of diagnostics goes through, for a tool that shows
    settings of its own and wants the same side to be wrong on.
    """
    return _is_secret_key(key)


def _secret_in_text(found: re.Match[str]) -> str:
    """Return what stays of a secret found in a text: its header or scheme."""
    kept = found["lead"] or found["scheme"] or found["digest"] or ""
    return f"{kept}{REDACTED}"


def _quoted_end(text: str, start: int) -> tuple[int, bool]:
    """Return where the quoted value at start ends, and whether it is closed.

    A backslash is taken together with what it escapes. Unclosed, it runs
    to the end of the line. Each character is looked at once.
    """
    stop = _QUOTED_STOP[text[start]]
    position = start + 1
    while (found := stop.search(text, position)) is not None:
        if found[0] == "\\":
            position = found.end() + 1
            continue
        if found[0] == "\n":
            return found.start(), False
        return found.end(), True
    return len(text), False


def _escaped_quoted_end(text: str, start: int, quote: str) -> tuple[int, bool]:
    r"""Return where a value in JSON that was encoded twice ends, and if it does.

    The text is read in two layers. The outer one turns `\x` into `x`. The
    inner one sees those characters: a backslash escapes what follows it, and
    an unescaped quote closes the value. So `\\\"` is a quote inside the
    value, and `\"` is the end. One pass, forward only.
    """
    escaping = False
    position = start
    length = len(text)
    while position < length:
        character = text[position]
        if character == "\\" and position + 1 < length:
            character = text[position + 1]
            position += 2
        else:
            position += 1

        if escaping:
            escaping = False
        elif character == "\\":
            escaping = True
        elif character == quote:
            return position, True

    return length, False


def _container_end(text: str, start: int) -> int:
    """Return where the mapping, list or tuple that opens at start ends.

    Brackets inside a quoted value do not count. Unclosed, it runs to the
    end of the text: the rest is what it holds.
    """
    depth = 0
    position = start
    while (found := _CONTAINER_STOP.search(text, position)) is not None:
        character = found[0]
        position = found.end()
        if character in "[{(":
            depth += 1
        elif character in "]})":
            depth -= 1
            if depth == 0:
                return position
        elif character == "\\":
            escaped = text[position : position + 1]
            if escaped not in ('"', "'"):
                position += 1
                continue

            # A string in JSON that was encoded twice: a bracket in it does
            # not count either.
            position, closed = _escaped_quoted_end(text, position + 1, escaped)
            if not closed:
                return len(text)
        else:
            position, closed = _quoted_end(text, found.start())
            if not closed:
                return len(text)
    return len(text)


def _without_secret_values(
    text: str,
    key: re.Pattern[str],
    unquoted: re.Pattern[str],
    is_secret: Callable[[str], bool],
) -> str:
    """Return a text with the value of every key named like a secret redacted.

    A quoted value goes whole, and a mapping or a list goes whole too. The
    keys inside a quoted value, a mapping or a list under a key that is no
    secret are judged on their own. Every scan moves forward only, so a text takes linear time,
    however its quotes and backslashes fall.
    """
    kept: list[str] = []
    position = 0
    while (found := key.search(text, position)) is not None:
        start = found.end()
        kept.append(text[position:start])
        position = start
        # An escaped key, `\"code\"`, is read with the backslash before its
        # closing quote; the name is what comes before it.
        secret = is_secret(found["name"].rstrip("\\"))

        if (prefix := _STRING_PREFIX.match(text, start)) is not None:
            quote_at = prefix.end()
            if not secret:
                # The quoted text of a key that is no secret can hold a key
                # that is, like `message="login password=hunter2"`: keep
                # only its opening, and judge what is inside on its own.
                position = quote_at + 1
                kept.append(text[start:position])
                continue

            position, closed = _quoted_end(text, quote_at)
            if closed:
                quote = text[quote_at]
                kept.append(f"{text[start:quote_at]}{quote}{REDACTED}{quote}")
            else:
                kept.append(REDACTED)
            continue

        # A value in JSON that was encoded twice, `{\"password\": \"a b\"}`:
        # its quotes are escaped, and it ends at the escaped quote that
        # closes it, not one that is part of the value.
        escaped = text[start : start + 2]
        if secret and escaped in ('\\"', "\\'"):
            position, closed = _escaped_quoted_end(text, start + 2, escaped[1])
            kept.append(f"{escaped}{REDACTED}{escaped}" if closed else REDACTED)
            continue

        if text[start : start + 1] in ("{", "[", "("):
            if secret:
                kept.append(REDACTED)
                position = _container_end(text, start)
            continue

        position = unquoted.match(text, start).end()  # type: ignore[union-attr]
        if secret and position > start:
            kept.append(REDACTED)
        else:
            kept.append(text[start:position])

    kept.append(text[position:])
    return "".join(kept)


def _without_secrets_in_text(
    text: str, also_secret: Callable[[str], bool] | None = None
) -> str:
    """Return a text without the secrets it can carry in a URL, or as a whole.

    Also secret adds names to judge as a secret, on top of the usual check.
    """
    if _SECRET_VALUE.match(text.strip()):
        return REDACTED

    def _is_secret(name: str) -> bool:
        return _is_secret_key(name) or (also_secret is not None and also_secret(name))

    text = _SECRET_IN_TEXT.sub(_secret_in_text, text)
    text = _URL_LOGIN.sub(rf"\g<scheme>{REDACTED}@", text)

    def _header_line(found: re.Match[str]) -> str:
        if not _is_secret(found["name"]):
            return found[0]
        return f"{found['lead']}{REDACTED}"

    text = _HEADER_LINE.sub(_header_line, text)

    def _query_value(found: re.Match[str]) -> str:
        # Judged decoded: `p%61ssword` is a password all the same.
        if not _is_secret(unquote_plus(found["name"])):
            return found[0]
        return f"{found['lead']}{found['name']}={REDACTED}"

    text = _QUERY_VALUE.sub(_query_value, text)
    text = _without_secret_values(text, _MAPPING_KEY, _MAPPING_UNQUOTED, _is_secret)
    return _without_secret_values(text, _PAIR_KEY, _PAIR_UNQUOTED, _is_secret)


def text_without_secrets(
    text: str, also_secret: Callable[[str], bool] | None = None
) -> str:
    """Return a text, like a log line, without the secrets it can carry.

    The check a text value of diagnostics goes through: logins in URLs,
    authorization headers, tokens, and query values, mapping keys and
    key=value pairs named like a secret. Also secret adds names of its own
    to that check, like the names a lock takes a code under.
    """
    return _without_secrets_in_text(text, also_secret)


def _key_without_secrets(key: object, taken: Mapping[str, Any]) -> str:
    """Return a key as text that is safe to show, and not taken yet.

    A key can carry a secret as well as a value can, like a URL with a login
    in it, so a text key is cleaned the same way. A number is its digits.
    Any other object only its type, never its text. Two keys that come out
    the same get a number, so neither is lost and a path can pick each.
    """
    if isinstance(key, str):
        name = _without_secrets_in_text(key)
    elif key is None or isinstance(key, (bool, int, float)):
        name = str(key)
    else:
        name = f"<{type(key).__name__}>"

    if name not in taken:
        return name

    number = 2
    while f"{name} ({number})" in taken:
        number += 1
    return f"{name} ({number})"


def _is_named_tuple(value: Any) -> bool:
    """Return whether this is a named tuple, which has field names to judge."""
    return isinstance(value, tuple) and callable(getattr(value, "_asdict", None))


_PARSED_URLS: Final = (
    DefragResult,
    DefragResultBytes,
    ParseResult,
    ParseResultBytes,
    SplitResult,
    SplitResultBytes,
)


def _named_tuple_as_plain(value: Any) -> Any:
    """Return a named tuple by its fields, a parsed URL as its URL.

    A parsed URL is a named tuple too, but its login sits inside the
    `netloc` field, which no key check catches. It goes here, before the
    URL is put back together: the text check finds a login only after a
    scheme, and `//alice:secret@host` has none.
    """
    if isinstance(value, _PARSED_URLS):
        # A URL split from its fragment holds no login field: split it
        # again, so its login goes the same way.
        if isinstance(value, DefragResult):
            value = urlsplit(value.geturl())
        netloc = getattr(value, "netloc", None)
        if isinstance(netloc, str) and "@" in netloc:
            # pylint: disable-next=protected-access
            value = value._replace(netloc=f"{REDACTED}@{netloc.rpartition('@')[2]}")
        return value.geturl()

    # The public API of a named tuple, despite the underscore.
    # pylint: disable-next=protected-access
    return value._asdict()


def _as_plain(value: Any) -> Any:
    """Return what an object holds as plain data, or None when it cannot say.

    A dataclass by its fields, anything else by its own `as_dict`. Both are
    then judged key by key like any other part, which their text would not
    be: the text of a dataclass shows every field, a password included.
    """
    # A named tuple has field names, and they are judged like keys: as a
    # plain list its password would be just another value.
    if _is_named_tuple(value):
        return _named_tuple_as_plain(value)

    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        try:
            return dataclasses.asdict(value)
        # pylint: disable-next=broad-exception-caught
        except Exception:  # noqa: BLE001
            return None

    if callable(as_dict := getattr(value, "as_dict", None)):
        try:
            return as_dict()
        # An integration's own code, which can fail in any way it likes.
        # pylint: disable-next=broad-exception-caught
        except Exception:  # noqa: BLE001
            return None

    return None


# What `_plain_leaf` returns for a value that is not one it knows.
_NOT_A_LEAF: Final = object()


def _plain_leaf(value: Any) -> Any:
    """Return a value that holds nothing further as plain JSON.

    A moment as its ISO text, bytes only as how many there are. Anything
    else is no leaf, and says so with `_NOT_A_LEAF`.
    """
    if isinstance(value, str):
        return _without_secrets_in_text(value)

    if value is None or isinstance(value, (bool, int, float)):
        return value

    if isinstance(value, (datetime, date, time)):
        return value.isoformat()

    if isinstance(value, (bytes, bytearray)):
        return f"<bytes of {len(value)}>"

    return _NOT_A_LEAF


def without_secrets(value: Any) -> Any:
    """Return a copy that is plain JSON, with what looks secret redacted.

    Sets and tuples become lists. Any other object gives its fields when it
    can, and otherwise only the name of its type: never its text, which can
    hold anything.
    """
    if isinstance(value, Mapping):
        cleaned: dict[str, Any] = {}
        for key, item in value.items():
            name = _key_without_secrets(key, cleaned)
            cleaned[name] = (
                REDACTED
                if isinstance(key, str) and _is_secret_key(key)
                else without_secrets(item)
            )
        return cleaned

    if isinstance(value, (list, tuple, set, frozenset)) and not _is_named_tuple(value):
        return [without_secrets(item) for item in value]

    if (leaf := _plain_leaf(value)) is not _NOT_A_LEAF:
        return leaf

    if isinstance(value, Enum):
        return without_secrets(value.value)

    if (plain := _as_plain(value)) is not None:
        return without_secrets(plain)

    return f"<{type(value).__name__}>"


def fitted(part: Any) -> dict[str, Any]:
    """Return a part as it fits the cap, and what to say when it did not.

    Whole when it fits. A text is cut, as there is nothing in it to go into.
    Anything else is outlined, with the way down.
    """
    if (characters := size(part)) <= MAX_CHARACTERS:
        return {"diagnostics": part}

    if isinstance(part, str):
        cut = _longest_fitting_start(part)
        return {
            "diagnostics": cut,
            "note": (
                f"Cut at {len(cut)} of its {len(part)} characters, too long "
                "to hand over whole."
            ),
        }

    return {
        "outline": outline(part),
        "next": (
            f"This part is {characters} characters, too big to hand over "
            "whole. The outline shows what is in it. Ask again with a path "
            "one step further down."
        ),
    }


def _longest_fitting_start(text: str, cap: int = MAX_CHARACTERS) -> str:
    """Return the longest start of a text that fits a cap as JSON.

    Measured as JSON, not in characters: a quote or a control character
    takes two or six once written out, so a cut by characters can still
    be twice the cap, or more.
    """
    fits, too_long = 0, len(text)
    while fits < too_long:
        middle = (fits + too_long + 1) // 2
        if size(text[:middle]) <= cap:
            fits = middle
        else:
            too_long = middle - 1
    return text[:fits]


# A key longer than this is cut in an answer that lists keys, so a key of
# any length cannot push that answer past the size cap.
_LONG_KEY: Final = 80


def short_key(key: str) -> str:
    """Return a key cut to a length that fits in a list of keys."""
    if len(key) <= _LONG_KEY:
        return key
    return f"{key[:_LONG_KEY]}... ({len(key)} characters)"


# More digits than any list has items. A longer number is no position, and
# int() refuses one of thousands of digits.
_LONGEST_POSITION: Final = 18


def _position(step: str) -> int | None:
    """Return the list position a step names, None when it names none.

    Only the digits 0 to 9: `isdigit` also takes a superscript two, which
    no int() reads.
    """
    if step.isascii() and step.isdigit() and len(step) <= _LONGEST_POSITION:
        return int(step)
    return None


def at_path(value: Any, path: list[str]) -> Any:
    """Return the part of the diagnostics the path points at.

    Each step is a key of an object, or the position of an item in a list,
    counted from 0. Raises `KeyError` with the step that went nowhere, and
    what was there to pick from.
    """
    for depth, step in enumerate(path):
        if isinstance(value, dict) and step in value:
            value = value[step]
            continue

        position = _position(step)
        if isinstance(value, list) and position is not None and position < len(value):
            value = value[position]
            continue

        where = "/".join(path[:depth]) or "the top"
        if isinstance(value, dict):
            choices = (
                f"its keys are: {', '.join(short_key(key) for key in list(value)[:50])}"
            )
        elif isinstance(value, list):
            choices = f"it is a list of {len(value)}, pick one by its position"
        else:
            choices = "it is a single value, there is nothing below it"
        msg = f"There is no {short_key(step)!r} at {short_key(where)}: {choices}."
        # Keys full of characters JSON escapes grow once handed over. Half
        # the cap leaves room for what the answer wraps around it.
        raise KeyError(_longest_fitting_start(msg, MAX_CHARACTERS // 2))

    return value


# A text longer than this is said to be there, not shown, in an outline.
_LONG_TEXT: Final = 200

# An outline of a part with thousands of keys is too big all the same.
_OUTLINE_ITEMS: Final = 100


def outline(value: Any) -> Any:
    """Return what is in a part, one level deep, instead of all of it.

    As many keys or items as fit in the cap, halving until they do. The
    size of the part, which `_shape` gives one level up, says when there
    are more.
    """
    if not isinstance(value, (dict, list)):
        return _shape(value)

    shown = _OUTLINE_ITEMS
    while True:
        if isinstance(value, dict):
            result: Any = {
                key: _shape(item) for key, item in list(value.items())[:shown]
            }
        else:
            result = [_shape(item) for item in value[:shown]]

        if size(result) <= MAX_CHARACTERS:
            return result

        # Not even one item fits, by a key of its own that is too long.
        # Only what the part is, then.
        if shown <= 1:
            return _shape(value)
        shown //= 2


def _shape(value: Any) -> Any:
    """Return a value as it is when small, or what it is when not."""
    if isinstance(value, dict):
        return f"object with {len(value)} keys"
    if isinstance(value, list):
        return f"list of {len(value)}"
    if isinstance(value, str) and len(value) > _LONG_TEXT:
        return f"text of {len(value)} characters"
    return value


def size(value: Any) -> int:
    """Return how many characters the value is, as JSON."""
    return len(json.dumps(value, ensure_ascii=False))


async def async_entry_diagnostics(
    hass: HomeAssistant, entry: ConfigEntry
) -> Mapping[str, Any]:
    """Return the diagnostics of a config entry, as its integration gives them.

    Through the integration's own diagnostics platform, the way the
    diagnostics integration finds it. Raises `NoDiagnostics` when it has
    none, and passes on whatever the integration raised itself.
    """
    integration = await async_get_integration(hass, entry.domain)
    if not integration.platforms_exists(("diagnostics",)):
        raise NoDiagnostics

    platform = await integration.async_get_platform("diagnostics")
    if (
        get_diagnostics := getattr(platform, "async_get_config_entry_diagnostics", None)
    ) is None:
        raise NoDiagnostics

    return await get_diagnostics(hass, entry)
