"""Reject unsafe YAML and recognizable credentials before sharing reviewed files."""

from __future__ import annotations

from dataclasses import dataclass
import re
from typing import Final

import yaml

_MAX_CHARACTERS: Final = 512 * 1024
_MAX_EVENTS: Final = 100_000
_MAX_DEPTH: Final = 64

# Never resolve tags or construct objects from shared content.
_CORE_TAGS: Final = frozenset(
    f"tag:yaml.org,2002:{name}"
    for name in ("str", "int", "float", "bool", "null", "seq", "map")
)
_INPUT_TAG: Final = "!input"

# Control characters (tab, newline and carriage return aside), C1 controls,
# lone surrogates, noncharacters, a byte order mark past the start, and the
# bidirectional overrides that make text read differently than it parses.
_UNSAFE_CHARACTERS: Final = re.compile(
    "[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f"
    "\u202a-\u202e\u2066-\u2069"
    "\ud800-\udfff\ufeff\ufffe\uffff]"
)

# The shapes of secrets that are recognizable on sight, wherever they are:
# in a value, a key, or a comment the parser never shows.
_SECRET_PATTERNS: Final = (
    re.compile(
        r"(?m)^\s*#\s*(?:password|passwd|api[_-]?key|access[_-]?token|secret)\s*[:=]\s*\S",
        re.IGNORECASE,
    ),
    re.compile(r"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----"),
    # JSON Web Tokens, which is what a Home Assistant long-lived token is.
    re.compile(r"\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,}"),
    # GitHub tokens.
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{36,}"),
    re.compile(r"\bgithub_pat_\w{22,}"),
    # AWS access keys.
    re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"),
    # Slack tokens and webhooks.
    re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}"),
    re.compile(r"hooks\.slack\.com/services/", re.IGNORECASE),
    # Discord webhooks.
    re.compile(r"discord(?:app)?\.com/api/webhooks/", re.IGNORECASE),
    # Google API keys.
    re.compile(r"\bAIza[\w-]{35}"),
    # Stripe keys.
    re.compile(r"\b[rs]k_(?:live|test)_[0-9A-Za-z]{16,}"),
    # OpenAI and Anthropic style keys.
    re.compile(r"\bsk-[\w-]{20,}"),
    # Telegram bot tokens.
    re.compile(r"\b\d{8,10}:[\w-]{35}\b"),
    # Credentials in an HTTP header.
    re.compile(r"\bbearer\s+[\w.~+/=-]{16,}", re.IGNORECASE),
    re.compile(r"\bbasic\s+[A-Za-z0-9+/]{20,}={0,2}", re.IGNORECASE),
    # A user (and maybe a password) in a URL, like `mqtt://user:pass@host`.
    re.compile(r"\b[a-z][a-z0-9+.-]*://[^\s/@?#]+@", re.IGNORECASE),
    # Credentials in a query string.
    re.compile(
        r"[?&](?:access_token|token|api_?key|key|auth|authsig|password|passwd"
        r"|secret|client_secret|signature|sig|x-amz-signature|code)"
        r"=[^&\s#\"']{4,}",
        re.IGNORECASE,
    ),
    # A Home Assistant webhook URL: its id is the only thing guarding it.
    re.compile(r"/api/webhook/[\w-]{8,}", re.IGNORECASE),
)

# Keys that hold a credential when their value is written out literally.
# Matched on the last word (or two) of the key, so `db_password` and
# `accessToken` count, but a theme's `token-color` does not.
_SENSITIVE_LAST_WORDS: Final = frozenset(
    {
        "apikey",
        "authorization",
        "bearer",
        "cookie",
        "credential",
        "credentials",
        "passphrase",
        "passwd",
        "password",
        "secret",
        "token",
    }
)
_SENSITIVE_LAST_TWO_WORDS: Final = frozenset(
    {
        ("access", "key"),
        ("api", "key"),
        ("auth", "key"),
        ("client", "secret"),
        ("encryption", "key"),
        ("private", "key"),
        ("secret", "key"),
        ("signing", "key"),
        ("webhook", "id"),
    }
)
_CAMEL_CASE_BOUNDARY: Final = re.compile(r"([a-z0-9])([A-Z])")
_WORD_SEPARATOR: Final = re.compile(r"[^a-z0-9]+")

# Values that say "nothing here", which a credential key may hold.
_EMPTY_VALUES: Final = frozenset({"", "~", "null"})


@dataclass(slots=True)
class _Collection:
    """A mapping or sequence the walk is inside of."""

    is_mapping: bool
    # Scalars directly in a sequence under a credential key are credentials.
    holds_credentials: bool = False
    # A mapping alternates key, value, key, value.
    expecting_key: bool = True
    key_is_sensitive: bool = False


_ASSIGNMENT: Final = re.compile(r"""\b([a-zA-Z_]\w*)["']?\s*[:=]""")


def safe_to_share(text: str, *, workspace: bool = False, jinja: bool = False) -> bool:
    """Screen file contents without loading or rendering templates."""
    if not isinstance(text, str):
        return False

    # PyYAML takes a byte order mark at the start, nowhere else.
    text = text.removeprefix("\ufeff")
    if not text.strip() or len(text) > _MAX_CHARACTERS:
        # Explorer creates a zero-byte file before the first edit.
        return workspace and not text

    if _UNSAFE_CHARACTERS.search(text) or any(
        pattern.search(text) for pattern in _SECRET_PATTERNS
    ):
        return False

    if jinja:
        # Jinja source is not YAML. Screen literal assignments, macro
        # defaults and mapping keys in addition to the shared text checks.
        return workspace and not any(
            _is_sensitive_key(match[1]) for match in _ASSIGNMENT.finditer(text)
        )

    try:
        return _structure_is_safe(text, workspace=workspace)
    except yaml.YAMLError, ValueError:
        # Malformed, so nobody can say what it means. The message would quote
        # the file, so it goes nowhere.
        return False


def _structure_is_safe(text: str, *, workspace: bool) -> bool:
    """Walk the parser events and turn down anything out of policy."""
    stack: list[_Collection] = []
    documents = 0

    for count, event in enumerate(yaml.parse(text, Loader=yaml.SafeLoader)):
        if count >= _MAX_EVENTS:
            return False

        if isinstance(event, yaml.AliasEvent):
            return False

        if isinstance(event, yaml.DocumentStartEvent):
            documents += 1
            # One file, one document. A `%TAG` directive can rename tags, so
            # it is turned down rather than reasoned about.
            if documents > 1 or event.tags:
                return False
            continue

        if isinstance(event, (yaml.MappingEndEvent, yaml.SequenceEndEvent)):
            stack.pop()
            continue

        if not isinstance(event, yaml.NodeEvent):
            continue

        if not _node_is_safe(event, stack, workspace=workspace):
            return False

        if len(stack) > _MAX_DEPTH:
            return False

    return documents == 1


def _node_is_safe(
    event: yaml.NodeEvent, stack: list[_Collection], *, workspace: bool
) -> bool:
    """Check one scalar or collection start, and track where the walk is."""
    if event.anchor is not None or not _tag_is_allowed(event, workspace=workspace):
        return False

    tag = getattr(event, "tag", None)
    is_scalar = isinstance(event, yaml.ScalarEvent)
    parent = stack[-1] if stack else None

    if parent is not None and parent.is_mapping and parent.expecting_key:
        # Keys are plain strings here: a collection or a tag as a key is
        # nothing a theme, dashboard or blueprint needs.
        if not is_scalar or tag is not None:
            return False

        parent.expecting_key = False
        # A blueprint may declare a password selector without supplying a
        # credential. A literal default for that input must stay private.
        parent.key_is_sensitive = _is_sensitive_key(event.value) or (
            parent.holds_credentials and event.value.lower() in {"default", "value"}
        )
        return True

    holds_credential = False
    if parent is not None and parent.is_mapping:
        holds_credential = parent.key_is_sensitive
        parent.expecting_key = True
        parent.key_is_sensitive = False
    elif parent is not None:
        holds_credential = parent.holds_credentials

    if is_scalar:
        # A blueprint input stands in for the value; it is not the value.
        if not holds_credential or tag in {_INPUT_TAG, "!secret"}:
            return True

        return event.value.strip().lower() in _EMPTY_VALUES

    stack.append(
        _Collection(
            is_mapping=isinstance(event, yaml.MappingStartEvent),
            holds_credentials=holds_credential,
        )
    )
    return True


def _tag_is_allowed(event: yaml.NodeEvent, *, workspace: bool) -> bool:
    """Return whether a node's tag is one of YAML's own, or a blueprint input."""
    tag = getattr(event, "tag", None)
    if tag is None or tag in _CORE_TAGS:
        return True

    # Configuration references stay literal. Never load the target.
    if workspace and tag in {
        "!include",
        "!include_dir_named",
        "!include_dir_merge_named",
        "!include_dir_list",
        "!include_dir_merge_list",
        "!secret",
    }:
        return isinstance(event, yaml.ScalarEvent)
    # `!input` names one input, so it only makes sense on a scalar.
    return tag == _INPUT_TAG and isinstance(event, yaml.ScalarEvent)


def _is_sensitive_key(key: str) -> bool:
    """Return whether a key names a credential."""
    words = [
        word
        for word in _WORD_SEPARATOR.split(
            _CAMEL_CASE_BOUNDARY.sub(r"\1_\2", key).lower()
        )
        if word
    ]
    if not words:
        return False

    if words[-1] in _SENSITIVE_LAST_WORDS:
        return True

    return tuple(words[-2:]) in _SENSITIVE_LAST_TWO_WORDS
