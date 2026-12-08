"""Spook - Your homie. What the tools about apps share.

Apps, called add-ons before, run next to Home Assistant and are managed by
the Supervisor. These tools ask it through the client Home Assistant's own
Supervisor integration holds, never over a connection of their own. Kept
here rather than in one of the tools, so none of them imports another.

Only what both supported versions of the client have is used: the client
of Home Assistant 2026.11 (aiohasupervisor 0.8.1) has no logs, for one.
"""

from __future__ import annotations

from abc import abstractmethod
from difflib import get_close_matches
import re
from typing import TYPE_CHECKING, Any, Final, override

from aiohasupervisor import SupervisorError
from aiohasupervisor.models import AddonBoot, AddonBootConfig

from homeassistant.helpers.llm import ToolResult

from ..llm_tools.base import AbstractSpookTool, error

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator, Mapping, Sequence

    from aiohasupervisor import SupervisorClient
    from aiohasupervisor.models import (
        InstalledAddon,
        InstalledAddonComplete,
        StoreAddon,
    )

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

DOMAIN: Final = "hassio"

# What a secret is shown as. A tool that writes options takes it back as
# "keep the secret that is there", never as the secret itself.
MASK: Final = "**********"

# A value that points into `secrets.yaml` is a name, not the secret, and
# the Supervisor fills it in when the app starts. Shown as it is.
_SECRET_REFERENCE = re.compile(r"^!secret\s+\S+$")

# Words in an option's name that say it holds a secret, also when the app's
# schema calls it a plain string. Many apps take a token as `str`. Masking
# one too many costs a person a look at the app's page; one too few puts a
# password in a conversation. A plural counts too: `tokens`, `keys`.
_SECRET_WORDS: Final = frozenset(
    {
        "apikey",
        "credential",
        "key",
        "pass",
        "passphrase",
        "passwd",
        "password",
        "pin",
        "psk",
        "pwd",
        "secret",
        "token",
    }
)

# The ones long enough to count inside a word too, like `mqttpassword`. A
# short one does not: `key` is in `keyboard`, `pass` in `bypass`.
_SECRET_PARTS: Final = frozenset(
    {"apikey", "credential", "passphrase", "passwd", "password", "secret", "token"}
)

# A last word that makes an option about a secret, not the secret itself:
# `password_length`, `key_layout`, `token_file`.
_ABOUT_WORDS: Final = frozenset(
    {
        "count",
        "dir",
        "expiry",
        "file",
        "format",
        "id",
        "layout",
        "length",
        "max",
        "min",
        "mode",
        "name",
        "path",
        "size",
        "ttl",
        "type",
        "url",
    }
)

# Words that make a key one that is meant to be handed out:
# `authorized_keys` and `public_key` are what an SSH app shows anyway.
_PUBLIC_WORDS: Final = frozenset({"authorized", "pub", "public"})

# Where a camelCased name starts a new word: `apiToken`, `APIKey`.
_CAMEL_CASE = re.compile(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])")

# The Supervisor words a refused option with voluptuous' `humanize_error`:
# the reason, then ` Got ` and the repr of what it checked. For an app's
# options that is all of them, passwords too. Several reasons come one per
# line, each with its own.
_GOT: Final = " Got "

# A secret shorter than this is not looked for in a Supervisor's message:
# masking every `a` in it breaks the message more than it hides. The cut at
# ` Got ` is what keeps the values out; this is the second line.
_MIN_SECRET_LENGTH: Final = 4

# How many close matches an unknown app is answered with.
_SUGGESTIONS: Final = 5

# Byte units, as the Supervisor's own panel counts them: by 1024.
_BYTE_UNITS: Final = ("B", "KiB", "MiB", "GiB", "TiB")
_KIBI: Final = 1024


def supervisor_client(hass: HomeAssistant) -> SupervisorClient:
    """Return the Supervisor client of Home Assistant's own integration.

    Imported here: importing the integration imports all of it, and the
    tools are only ever called once it is loaded. A test swaps the one on
    the module, and this picks that up.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components import hassio  # noqa: PLC0415

    return hassio.get_supervisor_client(hass)


def supervisor_message(text: str, secrets: Iterable[str] = ()) -> str:
    """Return a message of the Supervisor, safe to hand to an assistant.

    Every message of the Supervisor goes through here. Each line is cut
    where ` Got ` starts: what follows is the options it was checking, raw.
    `secrets` are the raw secret values at hand; any still in what is left
    is masked anyway.
    """
    reasons = [
        line.split(_GOT, 1)[0].strip().rstrip(".").strip() for line in text.splitlines()
    ]
    message = "; ".join(reason for reason in reasons if reason)

    for secret in sorted(set(secrets), key=len, reverse=True):
        if len(secret) >= _MIN_SECRET_LENGTH:
            message = message.replace(secret, MASK)
    return message


def supervisor_failure(
    err: SupervisorError, doing: str, secrets: Iterable[str] = ()
) -> ToolResult:
    """Return the answer for a Supervisor that did not answer.

    `doing` says what was asked, like "list the installed apps". Not being
    able to look is an answer too: it is never passed off as there being
    nothing. `secrets` are masked in what the Supervisor said, see
    `supervisor_message`.
    """
    reason = supervisor_message(str(err), secrets) or type(err).__name__
    return error(
        f"The Supervisor could not {doing}: {reason}. Nothing is known about "
        "it until it answers. Try again in a moment; if the Supervisor keeps "
        "failing, Settings > System > Repairs and its log say more."
    )


class UnknownAppError(Exception):
    """An app a person named that is not there, with what is close to it."""

    def __init__(self, reference: str, suggestions: list[JsonObjectType]) -> None:
        """Keep the name asked for, and the apps named like it."""
        super().__init__(reference)
        self.reference = reference
        self.suggestions = suggestions


def find_app[AppT: (InstalledAddon, StoreAddon)](
    apps: Iterable[AppT], reference: str
) -> AppT | None:
    """Return the app a person or a model names, None if none goes by it.

    By its slug, the stable ID the Supervisor keeps it under, else by its
    name as people see it, whatever its case. A slug wins over a name.
    """
    reference = reference.strip()
    folded = reference.casefold()
    apps = list(apps)

    for app in apps:
        if app.slug == reference:
            return app
    for app in apps:
        if app.slug.casefold() == folded or app.name.casefold() == folded:
            return app
    return None


def close_matches(
    apps: Iterable[InstalledAddon | StoreAddon], reference: str
) -> list[JsonObjectType]:
    """Return the apps whose slug or name is close to what was asked for.

    Close by spelling, and any that has every word of it in its name: a
    person says "mosquitto", the app is "Mosquitto broker".
    """
    apps = list(apps)
    folded = reference.strip().casefold()
    by_key: dict[str, InstalledAddon | StoreAddon] = {}
    for app in apps:
        by_key.setdefault(app.slug.casefold(), app)
        by_key.setdefault(app.name.casefold(), app)

    found: dict[str, InstalledAddon | StoreAddon] = {}
    for key in get_close_matches(folded, by_key, n=_SUGGESTIONS, cutoff=0.6):
        found.setdefault(by_key[key].slug, by_key[key])

    asked = folded.split()
    for app in apps:
        if asked and all(word in app.name.casefold() for word in asked):
            found.setdefault(app.slug, app)

    return [{"slug": app.slug, "name": app.name} for app in found.values()][
        :_SUGGESTIONS
    ]


async def async_installed_apps(client: SupervisorClient) -> list[InstalledAddon]:
    """Return the installed apps. Raises SupervisorError when it fails."""
    return await client.addons.list()


async def async_resolve_installed_app(
    client: SupervisorClient, reference: str
) -> InstalledAddon:
    """Return the installed app a person or a model names.

    Raises UnknownAppError, with the installed apps named like it, when no
    installed app goes by it. Raises SupervisorError when the Supervisor
    does not answer.
    """
    apps = await async_installed_apps(client)
    if (app := find_app(apps, reference)) is None:
        raise UnknownAppError(reference, close_matches(apps, reference))
    return app


async def async_store(
    client: SupervisorClient,
) -> tuple[list[StoreAddon], dict[str, str]]:
    """Return every app in the app store, and its repositories' names by slug.

    One question, as Home Assistant's own Supervisor integration asks it.
    An app knows its repository by slug only, like `core` or `a0d7b954`.
    Raises SupervisorError when it fails.
    """
    store = await client.store.info()
    return list(store.addons), {
        repository.slug: repository.name for repository in store.repositories
    }


def store_row(app: StoreAddon, repositories: Mapping[str, str]) -> JsonObjectType:
    """Return what a list says about an app in the store."""
    return {
        "slug": app.slug,
        "name": app.name,
        "description": app.description,
        "repository": repositories.get(app.repository, app.repository),
        "installed": app.installed,
        "installed_version": app.version if app.installed else None,
        "latest_version": app.version_latest,
        "update_available": app.installed and app.update_available,
        "available": app.available,
    }


def unknown_app(err: UnknownAppError, *, installed_only: bool = True) -> ToolResult:
    """Return the answer for an app nothing goes by, with what is close.

    Never an empty answer: an app that is not found is said to be not
    found, and the model gets the closest names to ask the person about.
    """
    where = "installed" if installed_only else "installed or in the app store"
    message = f"No app {where} goes by {err.reference!r}."
    if err.suggestions:
        names = ", ".join(
            f"{suggestion['name']} ({suggestion['slug']})"
            for suggestion in err.suggestions
        )
        message = f"{message} Close to it: {names}."
    else:
        message = f"{message} No app is named anything like it."

    return ToolResult(
        data={"error": message, "did_you_mean": err.suggestions}, error=True
    )


def _option_words(name: str) -> list[str]:
    """Return the words of an option's name: `api_key` and `apiKey` both."""
    split = _CAMEL_CASE.sub("_", name).casefold()
    return [word for word in re.split(r"[^a-z0-9]+", split) if word]


def _secret_word(word: str) -> bool:
    """Return whether a word of a name says it holds a secret."""
    if word in _SECRET_WORDS or word.removesuffix("s") in _SECRET_WORDS:
        return True
    return any(part in word for part in _SECRET_PARTS)


def named_secret(name: str) -> bool:
    """Return whether an option is named like one that holds a secret.

    Not when its last word makes it about one: `password_length` is a
    number, `key_layout` a keyboard. Nor a key meant to be handed out, like
    `authorized_keys`.
    """
    words = _option_words(name)
    if not words or words[-1] in _ABOUT_WORDS or _PUBLIC_WORDS & set(words):
        return False
    return any(_secret_word(word) for word in words)


def _text(value: Any) -> bool:
    """Return whether a value is text, or nothing, or a list of text."""
    if value is None or isinstance(value, str):
        return True
    if isinstance(value, list):
        return all(isinstance(item, str) for item in value)
    return False


def _group(value: Any) -> bool:
    """Return whether a value is a group of options, or a list holding one."""
    if isinstance(value, dict):
        return True
    return isinstance(value, list) and any(isinstance(item, dict) for item in value)


def is_secret(name: str, node: Mapping[str, Any] | None, value: Any = None) -> bool:
    """Return whether an option holds a secret.

    The app's schema says so with the format `password`, whatever the
    value. A name says so for text only: `require_password` is a switch,
    and a `pin` that is a number is a GPIO pin far more often than a code.
    """
    if node is not None and node.get("format") == "password":
        return True
    if node is not None and node.get("type") in ("boolean", "integer", "float"):
        return False
    return named_secret(name) and _text(value)


def _mask_value(value: Any) -> Any:
    """Return a secret's value as it may be shown.

    Empty stays empty, so a missing password is seen as missing. A list of
    secrets shows how many there are.
    """
    if value is None or value == "":
        return value
    if isinstance(value, str) and _SECRET_REFERENCE.match(value):
        return value
    if isinstance(value, list):
        return [_mask_value(item) for item in value]
    return MASK


def _mask_all(value: Any) -> Any:
    """Return everything in a group that holds secrets, masked.

    Its shape stays, and a switch stays a switch: under `credentials`, the
    user name is as much a secret as the password.
    """
    if isinstance(value, dict):
        return {name: _mask_all(item) for name, item in value.items()}
    if isinstance(value, list):
        return [_mask_all(item) for item in value]
    if isinstance(value, bool):
        return value
    return _mask_value(value)


def _schema_by_name(
    schema: Sequence[Mapping[str, Any]] | None,
) -> dict[str, Mapping[str, Any]]:
    """Return the nodes of a schema by the name of their option."""
    return {
        node["name"]: node
        for node in schema or ()
        if isinstance(node, dict) and "name" in node
    }


def mask_value(
    name: str,
    value: Any,
    node: Mapping[str, Any] | None,
    *,
    inside_secret: bool = False,
) -> Any:
    """Return the value of one option for showing, its secrets masked.

    A group of options, or a list of them, is masked option by option, by
    its own schema when there is one. One named like a secret, or inside
    one (`inside_secret`), is masked whole.
    """
    if inside_secret or (named_secret(name) and _group(value)):
        return _mask_all(value)

    nested = node.get("schema") if node is not None else None
    if isinstance(value, dict):
        return mask_options(value, nested)
    if isinstance(value, list) and any(isinstance(item, dict) for item in value):
        return [
            mask_options(item, nested) if isinstance(item, dict) else item
            for item in value
        ]
    if is_secret(name, node, value):
        return _mask_value(value)
    return value


def mask_options(
    values: Mapping[str, Any], schema: Sequence[Mapping[str, Any]] | None
) -> dict[str, Any]:
    """Return an app's options for showing, every secret in them masked.

    A new dictionary: what was read stays as it was, for anything that has
    to write options back. Only ever show this one, never save it.
    """
    nodes = _schema_by_name(schema)
    return {
        name: mask_value(name, value, nodes.get(name)) for name, value in values.items()
    }


def contains_mask(value: Any) -> bool:
    """Return whether a value holds a masked secret anywhere in it."""
    if isinstance(value, str):
        return value == MASK
    if isinstance(value, dict):
        return any(contains_mask(item) for item in value.values())
    if isinstance(value, list):
        return any(contains_mask(item) for item in value)
    return False


def _masked_values(value: Any, shown: Any) -> Iterator[str]:
    """Return the raw values that `shown`, the masked one, has a mask for."""
    if shown == MASK and isinstance(value, str | int | float):
        yield str(value)
    elif isinstance(value, dict) and isinstance(shown, dict):
        for name, item in value.items():
            yield from _masked_values(item, shown.get(name))
    elif isinstance(value, list) and isinstance(shown, list):
        for item, shown_item in zip(value, shown, strict=False):
            yield from _masked_values(item, shown_item)


def secret_values(
    values: Mapping[str, Any], schema: Sequence[Mapping[str, Any]] | None
) -> set[str]:
    """Return every raw secret in an app's options: what masking hides.

    For masking them in what the Supervisor says, see `supervisor_message`.
    """
    return set(_masked_values(values, mask_options(values, schema)))


def app_translations(
    translations: Mapping[str, Any] | None, language: str
) -> Mapping[str, Any]:
    """Return the app's own words for its options, in the language asked.

    The app ships them per language, as `configuration` with a name and a
    description per option. Per option: the language itself, else its base
    (`nl` for `nl-BE`), else English, else nothing. A translation that is
    not done yet still has the English for what it is missing.
    """
    if not translations:
        return {}

    words: dict[str, Any] = {}
    base = language.partition("-")[0]
    for candidate in dict.fromkeys(("en", base, language)):
        found = translations.get(candidate)
        configuration = found.get("configuration") if isinstance(found, dict) else None
        if isinstance(configuration, dict):
            words.update(configuration)
    return words


def _is_empty(value: Any) -> bool:
    """Return whether an option has nothing set."""
    return value is None or value in ("", [], {})


def _number(value: Any) -> Any:
    """Return a bound as the number it is: `10.0` from the schema is `10`."""
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return value


def _allowed(node: Mapping[str, Any]) -> JsonObjectType:
    """Return what a value of an option may be: its format, choices or bounds.

    The Supervisor puts both bounds under the same names: a range for a
    number, a length for text.
    """
    allowed: JsonObjectType = {}
    if fmt := node.get("format"):
        allowed["format"] = fmt
    if (choices := node.get("options")) is not None:
        allowed["choices"] = choices

    numeric = node.get("type") in ("integer", "float")
    if (low := node.get("lengthMin")) is not None:
        allowed["min" if numeric else "min_length"] = _number(low)
    if (high := node.get("lengthMax")) is not None:
        allowed["max" if numeric else "max_length"] = _number(high)
    return allowed


# What it reads, and where it is, are its arguments: kept apart to read on
# its own rather than in one long loop.
# pylint: disable-next=too-many-arguments
def _describe_option(  # noqa: PLR0913
    name: str,
    node: Mapping[str, Any] | None,
    value: Any,
    *,
    words: Mapping[str, Any],
    path: str,
    required_but_empty: list[str],
    inside_secret: bool,
) -> JsonObjectType:
    """Return one option: what it is, what it may be, and what it is now.

    `inside_secret` is for an option in a group named like a secret, like
    the user name under `credentials`: masked as much as the password.
    """
    own_words = words.get(name)
    if not isinstance(own_words, dict):
        own_words = {}

    row: JsonObjectType = {"name": name}
    if title := own_words.get("name"):
        row["title"] = title
    if description := own_words.get("description"):
        row["description"] = description

    if node is None:
        # The app takes it, its schema does not say what it is.
        row["in_schema"] = False
        row["value"] = mask_value(name, value, None, inside_secret=inside_secret)
        return row

    row["type"] = node.get("type")
    row["required"] = bool(node.get("required"))
    if node.get("multiple"):
        row["multiple"] = True

    if node.get("type") == "schema":
        # A group of options of its own. The Supervisor marks a group
        # optional always; its options say for themselves.
        row["required"] = False
        row["fields"] = _describe_group(
            node,
            value,
            own_words.get("fields") or {},
            path,
            required_but_empty,
            inside_secret=inside_secret or named_secret(name),
        )
        return row

    row.update(_allowed(node))
    if inside_secret or is_secret(name, node, value):
        row["secret"] = True
    row["value"] = mask_value(name, value, node, inside_secret=inside_secret)

    if row["required"] and _is_empty(value):
        required_but_empty.append(path)
    return row


# pylint: disable-next=too-many-arguments
def _describe_group(  # noqa: PLR0913
    node: Mapping[str, Any],
    value: Any,
    words: Mapping[str, Any],
    path: str,
    required_but_empty: list[str],
    *,
    inside_secret: bool,
) -> list[JsonObjectType] | list[list[JsonObjectType]]:
    """Return the options of a group: once, or once per item of a list."""
    nested = node.get("schema")
    if node.get("multiple"):
        items = value if isinstance(value, list) else []
        return [
            describe_options(
                item if isinstance(item, dict) else {},
                nested,
                words,
                prefix=f"{path}[{index}].",
                required_but_empty=required_but_empty,
                inside_secret=inside_secret,
            )
            for index, item in enumerate(items)
        ]
    return describe_options(
        value if isinstance(value, dict) else {},
        nested,
        words,
        prefix=f"{path}.",
        required_but_empty=required_but_empty,
        inside_secret=inside_secret,
    )


# pylint: disable-next=too-many-arguments
def describe_options(  # noqa: PLR0913
    values: Mapping[str, Any],
    schema: Sequence[Mapping[str, Any]] | None,
    words: Mapping[str, Any],
    *,
    prefix: str = "",
    required_but_empty: list[str] | None = None,
    inside_secret: bool = False,
) -> list[JsonObjectType]:
    """Return every option of an app, for an assistant to read.

    In the order of the app's schema, then whatever is set that the schema
    does not name. Each with its value, every secret masked, its type,
    whether it is required, the choices or bounds the schema has, and the
    app's own name and description of it from `app_translations`. A
    required option without a value is added to `required_but_empty`, by
    its path, like `mqtt.password` or `users[0].password`. Everything
    `inside_secret` is masked, see `_describe_option`.
    """
    if required_but_empty is None:
        required_but_empty = []

    nodes = _schema_by_name(schema)
    rows = [
        _describe_option(
            name,
            node,
            values.get(name),
            words=words,
            path=f"{prefix}{name}",
            required_but_empty=required_but_empty,
            inside_secret=inside_secret,
        )
        for name, node in nodes.items()
    ]
    rows.extend(
        _describe_option(
            name,
            None,
            value,
            words=words,
            path=f"{prefix}{name}",
            required_but_empty=required_but_empty,
            inside_secret=inside_secret,
        )
        for name, value in values.items()
        if name not in nodes
    )
    return rows


def describe_app_options(
    info: InstalledAddonComplete, language: str
) -> tuple[list[JsonObjectType], list[str]]:
    """Return the options of an installed app, and the required ones empty."""
    required_but_empty: list[str] = []
    rows = describe_options(
        info.options,
        info.schema,
        app_translations(info.translations, language),
        required_but_empty=required_but_empty,
    )
    return rows, required_but_empty


def start_on_boot(info: InstalledAddonComplete) -> JsonObjectType:
    """Return whether the app starts with the system, and whether that can change.

    An app can fix it to by hand only, for an app that is meant to be run
    once in a while.
    """
    return {
        "enabled": info.boot == AddonBoot.AUTO,
        "app_default": str(info.boot_config),
        "can_change": info.boot_config != AddonBootConfig.MANUAL_ONLY,
    }


def human_bytes(count: float) -> str:
    """Return a number of bytes as people read it, like `1.5 GiB`."""
    size = float(count)
    for unit in _BYTE_UNITS[:-1]:
        if abs(size) < _KIBI:
            return f"{size:.0f} {unit}" if unit == "B" else f"{size:.1f} {unit}"
        size /= _KIBI
    return f"{size:.1f} {_BYTE_UNITS[-1]}"


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class AbstractSpookAppTool(AbstractSpookTool):
    """What every app tool shares: the Supervisor, and what it can not do.

    Only on offer while Home Assistant's Supervisor integration is loaded,
    which it only is on a system with a Supervisor.
    """

    domain = DOMAIN

    #: What the tool asks the Supervisor, for when it does not answer, like
    #: "list the installed apps".
    doing: str

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Get the Supervisor's client, and say so when it does not answer."""
        client = supervisor_client(hass)
        try:
            return await self._async_run_with(hass, client, args, llm_context)
        except UnknownAppError as err:
            return unknown_app(err)
        except SupervisorError as err:
            return supervisor_failure(err, self.doing)

    @abstractmethod
    async def _async_run_with(
        self,
        hass: HomeAssistant,
        client: SupervisorClient,
        args: dict[str, Any],
        llm_context: LLMContext,
    ) -> ToolResult:
        """Do what the tool does, with the Supervisor at hand.

        A SupervisorError or UnknownAppError raised here is answered for it.
        """
