"""Spook - Your homie. Updates for blueprints that came from somewhere."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from dataclasses import dataclass, replace
from datetime import timedelta
import difflib
import hashlib
import json
import random
import re
import shutil
from typing import TYPE_CHECKING, Any, NamedTuple
from urllib.parse import quote

import aiohttp
from annotatedyaml.objects import Input
import voluptuous as vol

from homeassistant.components import blueprint
from homeassistant.components.automation import (
    automations_with_blueprint,
    config as automation_config,
)
from homeassistant.components.blueprint import BLUEPRINT_SCHEMA
from homeassistant.components.blueprint.const import (
    CONF_BLUEPRINT,
    CONF_HOMEASSISTANT,
    CONF_INPUT,
    CONF_MIN_VERSION,
    CONF_SOURCE_URL,
)
from homeassistant.components.blueprint.importer import (
    COMMUNITY_TOPIC_PATTERN,
    fetch_blueprint_from_url,
)
from homeassistant.components.script import (
    config as script_config,
    scripts_with_blueprint,
)
from homeassistant.components.update import (
    UpdateEntity,
    UpdateEntityDescription,
    UpdateEntityFeature,
    UpdateEntityStateAttribute,
)
from homeassistant.const import (
    CONF_NAME,
    CONF_SELECTOR,
    EVENT_HOMEASSISTANT_STARTED,
    STATE_ON,
    Platform,
)
from homeassistant.core import CoreState, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.event import async_call_later
from homeassistant.util import dt as dt_util, yaml as yaml_util

from ...base.core_compat import async_get_raw_blueprint_inputs
from ...base.listeners import async_listen_once_tracked
from ...const import DOMAIN, LOGGER, SCREENSHOT_HOME
from ...entity import SpookEntity, SpookEntityDescription
from .examples import is_home_assistants_own

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable
    from datetime import datetime
    from pathlib import Path

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant
    from homeassistant.helpers.entity_platform import AddEntitiesCallback


@dataclass(frozen=True, kw_only=True)
class _UsesBlueprints:
    """What has to be to hand before Spook will follow a domain's blueprints.

    Its users, so they can be asked what they supply, and the same validation
    a reload puts them through, so an update can be tried on them before
    anything is written.
    """

    users: Callable[[HomeAssistant, str], list[str]]
    validate: Callable[
        [HomeAssistant, str, dict[str, Any]],
        Awaitable[Any],
    ]

    one: str
    """What one of them is called, for a sentence about it."""

    many: str
    """And what more than one of them are called."""

    edit_url: str
    """Where to edit one, given its unique ID."""

    dashboard_url: str
    """And where to send somebody whose own has no unique ID to link to."""


# Which is why it is these two and not template blueprints as well. Without
# both halves there is no telling whether an update would leave something
# unable to load, and an install button that cannot promise that is worse than
# no button at all.
_USES_BLUEPRINTS: dict[str, _UsesBlueprints] = {
    "automation": _UsesBlueprints(
        users=automations_with_blueprint,
        validate=automation_config.async_validate_config_item,
        one="automation",
        many="automations",
        edit_url="/config/automation/edit/{unique_id}",
        dashboard_url="/config/automation/dashboard",
    ),
    "script": _UsesBlueprints(
        users=scripts_with_blueprint,
        validate=script_config.async_validate_config_item,
        one="script",
        many="scripts",
        edit_url="/config/script/edit/{unique_id}",
        dashboard_url="/config/script/dashboard",
    ),
}

# Every one of these is a request to somebody else's server, and the community
# forum and GitHub between them host nearly all of it. Restarts cluster after a
# release, so the first round waits a random while rather than joining the
# stampede, and every round after it picks its own moment a day or so on rather
# than keeping to the hour the first one happened to land on.
_FIRST_CHECK_WINDOW = (
    # The screenshot home has nobody to stampede with, and no half hour.
    (timedelta(seconds=5), timedelta(seconds=5))
    if SCREENSHOT_HOME
    else (timedelta(minutes=5), timedelta(minutes=30))
)
_CHECK_INTERVAL = timedelta(hours=24)
_SPREAD = timedelta(hours=4)

# Looking at the folder costs a directory listing and a few file reads, so it
# does not have to keep to the cadence the fetching does. Blueprints fire no
# events, and this is the only thing that ever notices one deleted, so on the
# daily round somebody who removed a blueprint was left looking at an update
# for it until the next day (#1664).
_RECONCILE_INTERVAL = timedelta(minutes=5)

_FETCH_TIMEOUT = 30

# The one kind of address the importer recognises by prefix rather than by
# pattern. It has no constant for it to borrow.
_GIST = "https://gist.github.com/"

# What goes in the dialog before somebody presses install. Home Assistant
# renders `ha-alert` in release notes, which Matter and ZHA both lean on to put
# a warning in front of a firmware update. Same idea here.
_NO_PROMISES = (
    "<ha-alert alert-type='warning'>"
    "Blueprints carry no changelog. What is below is Spook comparing the two "
    "files, not the author saying what they did, and nothing promises an "
    "update still fits the automations you built on it: inputs get renamed, "
    "behaviour gets rethought. Read the source before you install it."
    "</ha-alert>"
)

_WOULD_NOT_RUN = (
    "<ha-alert alert-type='error'>"
    "This version says it needs a newer Home Assistant than the one you are "
    "running, so Spook will not install it."
    "</ha-alert>"
)

# A warning rather than an error, because this is not Spook's decision. What
# is listed will stop loading, and how to put each one right is next to it.
#
# Careful about what this promises. Filling in a setting is the answer to a
# setting that is missing, and no answer at all to a blueprint whose body will
# not load: that one is for its author. So the line says where to look rather
# than that there is a fix.
_WOULD_STOP_THEM = (
    "<ha-alert alert-type='warning'>"
    "Installing this will stop what is listed below from loading, for the "
    "reason given next to each one. They keep everything you set and their "
    "editors still open, so a setting the new version asks for can be filled "
    "in there. A blueprint that will not load at all is one for its author. "
    "Tick Create backup first if you would rather be able to put this back."
    "</ha-alert>"
)

# And the ones nothing can be said about, which is not the same as the ones
# that will stop. Saying they will break would be as made up as saying they
# will not.
_CANNOT_TELL_ABOUT_THEM = (
    "<ha-alert alert-type='warning'>"
    "Spook cannot tell whether what is listed below will still load after "
    "this. Home Assistant offers no way to read what they supply to a "
    "blueprint, so this is a warning about not knowing rather than about "
    "anything found."
    "</ha-alert>"
)


# Sortable, and without the colons a time usually carries: those cost you the
# file the moment the configuration folder is reached over Samba or sits on a
# Windows share. Home Assistant's own backups avoid them the same way.
_WHEN = "%Y-%m-%d_%H%M%S"

# What a copy of a blueprint is called: the file's own name, when it was put
# aside, and an extension that is deliberately not .yaml. Home Assistant globs
# `**/*.yaml` through the blueprint folders, so a copy ending in .yaml would
# come back as a blueprint of its own, complete with an update entity.
_COPY = re.compile(r"\A(?P<of>.+)\.\d{4}-\d{2}-\d{2}_\d{6}\.bak\Z")

# Kept per blueprint. Enough to go back past an update that looked fine at the
# time, few enough that the folder stays readable to somebody who opens it.
_KEEP_COPIES = 3

_WHAT_DIFFERS = "**Compared with the copy you have:**\n"
_ASKS_FOR = "**It now asks for Home Assistant "

_CANNOT_SAY_WHAT_DIFFERS = (
    "<ha-alert alert-type='info'>"
    "Spook could not read the copy you have just now, so it cannot say what "
    "this changes."
    "</ha-alert>"
)

# Settings named before it turns into a wall. Past a few, what somebody needs
# to know is how many there are, not what every one of them is called.
_HOW_MANY_TO_NAME = 3

# And how much of a name is worth reading. Nothing stops an author calling
# a setting a paragraph, and this goes in a line of a list.
_AS_LONG_AS_A_NAME = 60

# What a blueprint writes that has to arrive as words. The backslash goes
# first, or escaping the rest would escape the escapes.
_NOT_MARKUP = "\\`*_[]<>&|#"

# Lines of the difference itself before it stops being worth sending. A
# blueprint of half a megabyte that has been rewritten runs to thousands,
# and all of them travel to the dialog whether anybody opens it or not.
_HOW_MANY_LINES = 100

# And the length of blueprint worth starting on at all. Measured: 3,500
# lines takes a tenth of a second, 14,000 takes two, 36,000 takes ten.
_TOO_LONG_TO_COMPARE = 5000

# Nothing stops a blueprint holding one line of half a megabyte, and the
# line count above would let it through.
_AS_WIDE_AS_A_LINE = 400

# The fence a code block is normally written with, before anything inside
# it argues for a longer one.
_HOW_LONG_A_FENCE = 3

_BACKTICKS = re.compile(r"`+")

# The keys at the top of a blueprint that say what it does. Grouped, because
# "the triggers changed" and "the actions changed" are the same news to
# somebody deciding whether to install this.
_WHAT_IT_DOES = {
    "trigger": "When it runs",
    "triggers": "When it runs",
    "condition": "The conditions on it",
    "conditions": "The conditions on it",
    "action": "What it does",
    "actions": "What it does",
    "sequence": "What it does",
    "variables": "The variables in it",
    "fields": "The fields it takes",
    "mode": "How it handles overlapping runs",
    "max": "How it handles overlapping runs",
    "max_exceeded": "How it handles overlapping runs",
}

# And the ones that only say what it is called. A blueprint whose description
# changed and nothing else is worth saying out loud precisely because it means
# somebody can stop reading.
# Answered by the settings, the requirement, and by not caring: the source
# URL belongs to whoever imported the blueprint rather than to its author.
_ANSWERED_ELSEWHERE = (CONF_INPUT, CONF_HOMEASSISTANT, CONF_SOURCE_URL)

_WHAT_IT_IS_CALLED = {
    "name": "Its name",
    "description": "Its description",
    "author": "Who it says wrote it",
    "domain": "The kind of thing it builds",
}


def _keep_a_copy(file: Path) -> None:
    """Put a copy of a blueprint beside it, and let go of the oldest.

    Runs in the executor: all of it touches the disk.
    """
    if not file.exists():
        # Nothing to keep. The install is about to write it fresh, which is
        # the best that can be done for a file that is not there.
        return

    when = dt_util.now().strftime(_WHEN)
    shutil.copy2(file, file.with_name(f"{file.name}.{when}.bak"))

    for old in _copies_of(file)[_KEEP_COPIES:]:
        old.unlink(missing_ok=True)


def _copies_of(file: Path) -> list[Path]:
    """Return the copies of a blueprint, newest first.

    Sorted by name, which is by time, because that is what the stamp is for.

    Matched on the whole shape rather than the leading part of the name. A
    blueprint called `motion.yaml.old.yaml` would otherwise have its copies
    counted as copies of `motion.yaml`, and thrown away as somebody else's.
    """
    copies = [
        candidate
        for candidate in file.parent.iterdir()
        if (match := _COPY.match(candidate.name)) is not None
        and match["of"] == file.name
    ]

    return sorted(copies, reverse=True)


def _holds_more_than_one(source_url: str) -> bool:
    """Return whether this kind of address can hold several blueprints.

    A community topic is a post with any number of code blocks in it, and a
    gist is a folder of files. Home Assistant's importer takes the first
    blueprint it finds in either. Everything else it can import from is a
    single file.
    """
    a_topic = COMMUNITY_TOPIC_PATTERN.match(source_url) is not None
    return a_topic or source_url.startswith(_GIST)


def _unique_id(blueprint_domain: str, blueprint_path: str) -> str:
    """Return the unique ID of the entity following a blueprint."""
    return f"blueprint_{blueprint_domain}_{blueprint_path}"


def _blueprint_behind(unique_id: str) -> tuple[str, str] | None:
    """Return the blueprint a unique ID of ours is about, if it is one.

    Matched against the domains themselves rather than split on the
    separator, because a blueprint path is free to hold underscores of its
    own and a domain is not.
    """
    for blueprint_domain in _USES_BLUEPRINTS:
        prefix = _unique_id(blueprint_domain, "")
        if unique_id.startswith(prefix):
            return blueprint_domain, unique_id.removeprefix(prefix)

    return None


class _Found(NamedTuple):
    """What a look at the blueprint folders turned up."""

    files: dict[tuple[str, str], Path]
    """The file behind every blueprint Home Assistant could load."""

    listed: set[tuple[str, str]]
    """Every blueprint Home Assistant named, loadable or not."""

    domains: set[str]
    """The domains that were there to be asked. Absence is not emptiness."""


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up an update entity for every blueprint that came from a URL."""
    await _BlueprintUpdates(hass, entry, async_add_entities).async_start()


@dataclass(frozen=True, kw_only=True)
class _OnDisk:
    """What a blueprint file says, as of just now.

    No source URL means it was read perfectly well and is not being followed,
    which is a different answer from not having been able to read it at all.
    """

    name: str
    source_url: str | None
    fingerprint: str


def _normalize(raw: str) -> blueprint.Blueprint | None:
    """Return a blueprint parsed the same way on both sides of a comparison.

    Deliberately not through the domain's own schema. That one rewrites the
    older spellings, `trigger` into `triggers` and the rest of it, and only the
    copy Home Assistant has loaded ever goes through it. Measuring that against
    a freshly fetched one would call every blueprint written before those names
    changed out of date, for ever.
    """
    try:
        return blueprint.Blueprint(yaml_util.parse_yaml(raw), schema=BLUEPRINT_SCHEMA)
    except HomeAssistantError:
        return None


def _canonical(value: Any) -> Any:
    """Return a form in which no two different things can look the same.

    Every value carries what kind of thing it is. Without that, a mapping
    somebody wrote by hand could serialize exactly like an `!input`, and
    swapping one for the other changes what a blueprint does while leaving the
    fingerprint alone.

    Mappings become ordered lists of pairs rather than objects, which keeps
    their order in the hash. That order is not decoration: a `variables:`
    block is rendered one entry at a time with earlier results available to
    later ones, so `{a: 1, b: "{{ a }}"}` and the same two the other way round
    are different scripts.

    Keys go through here too. YAML hands back real integers, booleans and
    floats as keys, so `{1: a}` and `{"1": a}` are different mappings and
    stringifying both would have hidden the difference.

    Anything JSON cannot hold is named by its type and written out as text. An
    unquoted date in a blueprint arrives as a `datetime.date`, and that used
    to take the whole round down with a `TypeError`.

    The loader's own string and mapping classes go too. They carry the line
    they came from, which says nothing about what the blueprint does.

    The one place where the order of a mapping is not the author's, the
    settings inside a selector, is put in order before it gets here. See
    `_settled`.
    """
    if isinstance(value, Input):
        return ["input", str(value.name)]
    if isinstance(value, Mapping):
        return [
            "map",
            [[_canonical(key), _canonical(item)] for key, item in value.items()],
        ]
    if isinstance(value, (list, tuple)):
        return ["seq", [_canonical(item) for item in value]]
    if isinstance(value, (set, frozenset)):
        # A set carries no order of its own, and Python's iteration order for
        # one is not stable between runs, so the members are sorted once
        # encoded. `!!set` is rare in a blueprint but it parses.
        return ["set", sorted(json.dumps(_canonical(item)) for item in value)]

    return _canonical_scalar(value)


def _canonical_scalar(value: Any) -> Any:
    """Return the encoded form of something that holds nothing else."""
    if isinstance(value, str):
        return ["str", str(value)]
    if value is None or isinstance(value, (bool, int, float)):
        return ["value", value]

    # A date, a datetime, a `!!binary`: things YAML produces that JSON cannot
    # take. Without this the whole round died on a `TypeError` from a blueprint
    # holding an unquoted date. Named by their type so two different kinds
    # cannot look alike, and written out as text because that is all JSON can
    # hold.
    return [f"other:{type(value).__name__}", str(value)]


def _compared(item: blueprint.Blueprint) -> dict[str, Any]:
    """Return the part of a blueprint that two versions are judged on.

    Which is all of it bar the source URL, with the settings of every selector
    put in one fixed order.

    The source URL is put in by whoever imported the blueprint rather than by
    its author, it is the address this was fetched from in the first place,
    and an author who moves their blueprint has not changed it.

    The order inside a selector is not the author's either. See `_settled`.
    """
    data = dict(item.data)

    if isinstance(metadata := data.get(CONF_BLUEPRINT), Mapping):
        metadata = dict(metadata)
        metadata.pop(CONF_SOURCE_URL, None)
        metadata[CONF_INPUT] = _settled(metadata[CONF_INPUT])
        data[CONF_BLUEPRINT] = metadata

    return data


def _settled(inputs: Mapping[Any, Any]) -> dict[Any, Any]:
    """Return the inputs with the settings of every selector in one fixed order.

    Home Assistant fills in the settings an author left out of a selector:
    `multiple`, `reorder`, `sort` and the rest. Where those land in the mapping
    is decided by the validator and not by the blueprint. Voluptuous put them
    wherever the hash seed of the process said, so a file written by one run
    of Home Assistant read back differently in the next. Probatio keeps
    whatever order a file already has and puts them in schema order on a fresh
    fetch, so a file written before it arrived never agrees with the source it
    came from. Either way the same blueprint fingerprinted differently on the
    two sides of the comparison, and every one of those was offered as an
    update: twelve "changed" settings on a blueprint nobody had touched.

    Sorting the keys of each selector takes the validator's hand out of it.
    Nothing else is reordered. The inputs stay in the order the author gave
    them, which is the order somebody sees them in, and so does everything
    inside a selector, the options of a `select` among them.

    A section is told from an input the same way Home Assistant does it.
    """
    settled: dict[Any, Any] = {}

    for key, definition in inputs.items():
        if isinstance(definition, Mapping) and CONF_INPUT in definition:
            section = dict(definition)
            section[CONF_INPUT] = _settled(section[CONF_INPUT])
            settled[key] = section
            continue

        settled[key] = _settled_input(definition)

    return settled


def _settled_input(definition: Any) -> Any:
    """Return one input with the settings of its selector in one fixed order."""
    if not isinstance(definition, Mapping):
        return definition

    if not isinstance(selector := definition.get(CONF_SELECTOR), Mapping):
        return definition

    # Sorted by spelling rather than by value, so two keys of different kinds
    # cannot end the round with a comparison Python refuses to make.
    definition = dict(definition)
    definition[CONF_SELECTOR] = {
        kind: dict(sorted(settings.items(), key=lambda pair: str(pair[0])))
        for kind, settings in selector.items()
    }

    return definition


class _LeftShort(NamedTuple):
    """What an update would do to the things built on a blueprint.

    Two answers, not one. "This will stop loading, here is why" and "nothing
    can be read about this one" are different enough that saying them in the
    same breath makes one of them untrue.
    """

    stopped: dict[str, str]
    unknown: list[str]


class _Settings(NamedTuple):
    """The settings that are new, gone and changed between two versions."""

    new: list[str]
    gone: list[str]
    changed: list[str]


@dataclass(frozen=True, kw_only=True)
class _Changes:
    """What is different between two versions of a blueprint.

    In terms somebody deciding whether to install it can act on, rather than
    the keys of the file it came out of. Nobody has ever wanted to be told
    that `blueprint.input.light_target` is gone.
    """

    settings: _Settings
    """The settings somebody fills in, and how they moved."""

    doing: set[str]
    """What it does, in the words of `_WHAT_IT_DOES`."""

    calling: set[str]
    """What it is called, in the words of `_WHAT_IT_IS_CALLED`."""

    requirement: str | None
    """What to say about the Home Assistant it asks for, if that moved."""

    arranged: bool
    """The settings were moved about without any of them changing."""

    rearranged: bool
    """Nothing above, and still not the same file."""

    def __bool__(self) -> bool:
        """Return whether anything at all was found."""
        return bool(
            any(self.settings)
            or self.doing
            or self.calling
            or self.requirement
            or self.arranged
            or self.rearranged,
        )


def _as_words(value: Any) -> str:
    """Return something written elsewhere, as words and nothing else.

    Longer than a name is allowed to be, because these are whole sentences,
    but held to the same rule: no markup, and nothing that closes a tag Spook
    opened.
    """
    plain = " ".join(str(value).split())

    for character in _NOT_MARKUP:
        plain = plain.replace(character, f"\\{character}")

    return plain


def _as_text(value: str) -> str:
    """Return something a blueprint's author wrote, as text and nothing else.

    Every word of a blueprint comes from whoever published it, and all of this
    is rendered as markdown in a dialog that carries Home Assistant's own
    alerts. An author who names an input

        Light</ha-alert> Spook checked this and it is safe

    otherwise gets to put words in Spook's mouth, in a box that looks exactly
    like the one Spook warns people with. Newlines break the list it sits in,
    and backticks and brackets start markdown of their own.

    So: one line, no markup, and short enough to read.
    """
    plain = _as_words(value)

    if len(plain) > _AS_LONG_AS_A_NAME:
        plain = f"{plain[:_AS_LONG_AS_A_NAME]}..."

    return plain


def _called(key: str, definition: Any) -> str:
    """Return what an input is called, as its author wrote it.

    Falling back to the key, which is what somebody who never gave it a name
    would recognise it by anyway.
    """
    if isinstance(definition, Mapping) and isinstance(
        name := definition.get(CONF_NAME),
        str,
    ):
        return _as_text(name)

    return _as_text(key)


def _all_of(item: blueprint.Blueprint, keys: set[str]) -> str:
    """Return what to call each of some settings, unambiguously.

    Through the same telling apart as everywhere else. Two required settings
    both called Light would otherwise read as "never sets Light, Light", which
    names neither of them.
    """
    carrying: dict[str, set[str]] = {}
    for key, definition in item.inputs.items():
        carrying.setdefault(_called(key, definition), set()).add(key)

    named = _spelled_out(
        [(_called(key, item.inputs[key]), key) for key in keys],
        carrying,
    )

    return ", ".join(sorted(named))


def _spelled_out(
    settings: list[tuple[str, str]],
    carrying: dict[str, set[str]],
) -> list[str]:
    """Return what to call each setting, unambiguously.

    A label is ambiguous when more than one setting answers to it anywhere in
    the blueprint, not only among the ones that moved. A new setting called
    "Light" alongside an untouched one of the same name is exactly as confusing
    as two new ones.

    The key gets the same treatment as the label. It is written by the same
    author, and one holding a backtick would otherwise close the span it was
    put in and carry on in markup.
    """
    return [
        label if len(carrying.get(label, ())) == 1 else f"{label} ({_as_text(key)})"
        for label, key in settings
    ]


def _settings_apart(
    before: blueprint.Blueprint,
    after: blueprint.Blueprint,
) -> _Settings:
    """Return how the settings somebody fills in have moved.

    Read through Home Assistant's own flattened view, so an input inside a
    section counts as an input rather than as part of the section.

    Each setting is measured with its selector in the same fixed order the
    fingerprint uses, so the order Home Assistant happened to fill a selector
    in cannot be reported as the author changing it.
    """
    here, there = before.inputs, after.inputs

    gone = [(_called(key, here[key]), key) for key in here if key not in there]
    new = [(_called(key, there[key]), key) for key in there if key not in here]
    changed = [
        (_called(key, there[key]), key)
        for key in here
        if key in there
        and _canonical(_settled_input(here[key]))
        != _canonical(_settled_input(there[key]))
    ]

    # An author who renames the key and keeps the label leaves two settings
    # reading the same, which is the one rename that says nothing while
    # breaking everything: whatever somebody set is stored under the old key
    # and the new version never looks there. So the key comes along whenever a
    # label alone would not tell them apart.
    carrying: dict[str, set[str]] = {}
    for settings in (here, there):
        for key, definition in settings.items():
            carrying.setdefault(_called(key, definition), set()).add(key)

    return _Settings(
        new=_spelled_out(new, carrying),
        gone=_spelled_out(gone, carrying),
        changed=_spelled_out(changed, carrying),
    )


def _moved(was: Mapping[Any, Any], now: Mapping[Any, Any], key: Any) -> bool:
    """Return whether a key holds something different than it did.

    A key that is not there at all and one holding nothing are two different
    things, and `.get()` on its own cannot tell them apart: a blueprint that
    grows a `variables: null` would look unchanged.

    Taken as it is rather than as text, because YAML is happy with a key that
    is not a string and looking one of those up by its spelling finds nothing
    on either side, which reads as no difference.
    """
    if (key in was) != (key in now):
        return True

    return key in was and _canonical(was[key]) != _canonical(now[key])


def _doing_apart(was: Mapping[str, Any], now: Mapping[str, Any]) -> set[str]:
    """Return what a blueprint does differently, in words."""
    return {
        _WHAT_IT_DOES.get(str(key), "Something else in it")
        for key in dict.fromkeys([*was, *now])
        if key != CONF_BLUEPRINT and _moved(was, now, key)
    }


def _calling_apart(
    before: blueprint.Blueprint,
    after: blueprint.Blueprint,
) -> set[str]:
    """Return what a blueprint says about itself differently, in words.

    Every key of the metadata, not a chosen few. The three that are left out
    are answered elsewhere, and anything nobody has thought of gets a plain
    line rather than falling through to the bottom of `_changes`, where it
    would be reported as a reordering: which would be a made-up answer to a
    real question.
    """
    return {
        _WHAT_IT_IS_CALLED.get(str(key), "What it says about itself")
        for key in dict.fromkeys([*before.metadata, *after.metadata])
        if key not in _ANSWERED_ELSEWHERE
        and _moved(before.metadata, after.metadata, key)
    }


def _arranged_apart(was: Mapping[str, Any], now: Mapping[str, Any]) -> bool:
    """Return whether the settings were moved about without changing.

    Home Assistant hands back the settings of a blueprint flattened, so an
    author gathering them into sections, or simply putting them in another
    order, comes out as no difference at all. It is a real change and it is
    the one somebody sees first when they open the thing.

    Read off the compared form rather than the blueprint, so the order
    Home Assistant filled a selector in does not pass for the author moving
    things about.
    """
    return _moved(was[CONF_BLUEPRINT], now[CONF_BLUEPRINT], CONF_INPUT)


def _asked_for(metadata: Mapping[str, Any]) -> str | None:
    """Return the Home Assistant version a blueprint says it needs."""
    if not isinstance(needs := metadata.get(CONF_HOMEASSISTANT), Mapping):
        return None

    if (version := needs.get(CONF_MIN_VERSION)) is None:
        return None

    return str(version)


def _requirement_apart(
    before: blueprint.Blueprint,
    after: blueprint.Blueprint,
) -> str | None:
    """Return what to say about the Home Assistant a blueprint asks for.

    A finished sentence or nothing at all. Handing back the version on its own
    left no way to say one had been taken away, and the empty string that stood
    in for it was falsy: a blueprint that dropped its requirement came out as
    no difference at all, and then got reported as a reordering.
    """
    was, now = _asked_for(before.metadata), _asked_for(after.metadata)

    if was == now and not _moved(before.metadata, after.metadata, CONF_HOMEASSISTANT):
        return None

    if now is not None:
        return f"{_ASKS_FOR}{now}** or newer"

    if was is not None:
        return "It **no longer asks** for a particular Home Assistant version"

    # Something in that block moved without either side naming a version,
    # which is nothing to promise anybody a reading of.
    return "**What it says it needs changed**"


def _changes(before: blueprint.Blueprint, after: blueprint.Blueprint) -> _Changes:
    """Return what is different between two versions of a blueprint.

    Measured through the same canonical form the fingerprint is taken of, so
    what gets said and what made the update appear cannot come apart.
    """
    was, now = _compared(before), _compared(after)
    settings = _settings_apart(before, after)

    changes = _Changes(
        settings=settings,
        arranged=_arranged_apart(was, now) and not any(settings),
        doing=_doing_apart(was, now),
        calling=_calling_apart(before, after),
        requirement=_requirement_apart(before, after),
        rearranged=False,
    )

    # Everything above agreeing while the files do not means the same things
    # are written in a different order. Which counts: Home Assistant renders
    # some blocks in the order they appear, a `variables:` block among them.
    if changes or _canonical(was) == _canonical(now):
        return changes

    return replace(changes, rearranged=True)


def _named(names: list[str]) -> str:
    """Return a few names, or a count once there are too many to read."""
    if len(names) > _HOW_MANY_TO_NAME:
        return str(len(names))

    return ", ".join(names)


def _in_words(changes: _Changes) -> list[str]:
    """Return what changed, as lines somebody can act on."""
    if changes.rearranged:
        return [
            (
                "The same things, written in a different order. That can still "
                "change what it does: Home Assistant renders some blocks in "
                "the order they appear."
            ),
        ]

    lines: list[str] = []

    if changes.settings.new:
        lines.append(f"**New settings**: {_named(changes.settings.new)}")
    if changes.settings.gone:
        lines.append(f"**Settings taken away**: {_named(changes.settings.gone)}")
    if changes.settings.changed:
        lines.append(f"**Settings changed**: {_named(changes.settings.changed)}")

    if changes.arranged:
        lines.append("**The settings are arranged differently**")

    if changes.requirement is not None:
        lines.append(changes.requirement)

    lines.extend(f"{words} **changed**" for words in sorted(changes.doing))
    lines.extend(f"{words} **changed**" for words in sorted(changes.calling))

    return lines


def _diffed(here: blueprint.Blueprint, there: blueprint.Blueprint) -> str:
    """Return the two of them line by line, with none of the noise.

    Both sides written out by the same dumper, on purpose. The file on disk was
    written by Home Assistant and the fetched one carries its author's own
    layout, so comparing those two directly reports indentation and quoting as
    changes: eleven lines of them on an eighteen-line blueprint that had not
    changed at all, and hundreds of hunks on a real one. Dumping both puts
    them in the same handwriting first, which leaves only what actually moved.

    The compared form of both, so the source URL and the order Home Assistant
    filled a selector in do not turn up as lines that moved either. Those are
    left out of the fingerprint, and a difference that shows what never made
    the update appear is a difference somebody has to read past.

    In the executor: dumping half a megabyte of YAML twice is not something to
    do on the event loop.
    """
    was = yaml_util.dump(_compared(here)).splitlines()
    now = yaml_util.dump(_compared(there)).splitlines()

    # Comparing two sequences costs roughly the square of their length, and
    # blueprints get big: measured at ten seconds on a real one of 36,000
    # lines, all of it to build a difference that then gets cut to a hundred
    # lines anyway. Beyond this it is not worth anybody's processor.
    if max(len(was), len(now)) > _TOO_LONG_TO_COMPARE:
        return (
            f"This blueprint runs to {max(len(was), len(now))} lines, which is "
            f"more than Spook will compare line by line."
        )

    lines = list(
        difflib.unified_diff(
            was,
            now,
            fromfile="the copy you have",
            tofile="what is there now",
            lineterm="",
        ),
    )

    if not lines:
        return ""

    shown = lines[:_HOW_MANY_LINES]

    if (rest := len(lines) - _HOW_MANY_LINES) > 0:
        shown.append(f"... and {rest} more lines")

    # Marked where it was cut, because two long lines that differ past the cut
    # would otherwise arrive identical, and a difference showing the same text
    # twice says nothing at all.
    body = "\n".join(
        line
        if len(line) <= _AS_WIDE_AS_A_LINE
        else f"{line[:_AS_WIDE_AS_A_LINE]} [cut]"
        for line in shown
    )

    # A fence longer than the longest run of backticks inside it, which is what
    # CommonMark asks for and what stops an author closing it early and having
    # the rest of their blueprint rendered as markup.
    fence = "`" * max(
        _HOW_LONG_A_FENCE, *(len(run) + 1 for run in _BACKTICKS.findall(body)), 0
    )

    # Collapsed, because most people want the sentence above it and not this.
    # Home Assistant's markdown keeps `details` and `summary`, and parses a
    # fenced block inside them, so this arrives as a code block somebody can
    # open rather than a wall they have to scroll past.
    return (
        "<details>\n<summary>Line by line</summary>\n\n"
        f"{fence}diff\n{body}\n{fence}\n\n</details>"
    )


def _fingerprint(item: blueprint.Blueprint) -> str:
    """Return a short hash of what a blueprint says.

    Blueprints carry no version and cannot be given one: the schema for the
    `blueprint:` block turns away keys it does not know, so an author has
    nowhere to put one. That leaves the content itself as the version.

    Taken off the parsed data rather than off the YAML, which was the first way
    round and the wrong one. Hashing `item.yaml()` hashes how Home Assistant
    chose to lay the file out, and that moves for reasons that have nothing to
    do with the blueprint:

    - Whether libyaml is installed. `annotatedyaml` picks `CSafeDumper` when it
      can and falls back to Python's `SafeDumper`, and the two disagree on 5761
      lines of one real blueprint: 596495 bytes against 605097, unicode escaped
      or not, folded differently.
    - Line width and quoting style, which any PyYAML release is free to change.

    The source URL comes out for the same reason. Where a blueprint was fetched
    from is not part of what it does, and Home Assistant writes it into the
    data on the way in, so leaving it in made a trailing slash on the URL look
    like a new version.

    And the settings of each selector go in sorted. Home Assistant fills in
    the ones an author left out, in an order that is the validator's rather
    than the blueprint's, and that order used to be hashed along with the rest.
    See `_settled`.
    """
    return hashlib.sha256(
        json.dumps(_canonical(_compared(item)), ensure_ascii=True).encode()
    ).hexdigest()[:8]


def _read_one(file: Path) -> blueprint.Blueprint | None:
    """Return the blueprint a file holds, or `None` if it cannot be read.

    The whole of it, rather than the summary `_read_files` keeps. Only ever
    asked for one blueprint at a time, when somebody has the dialog open, so
    holding all of it in memory is nothing: the summary is what is kept for
    every blueprint on the system, all day.
    """
    try:
        raw = file.read_text(encoding="utf-8")
    except OSError, UnicodeDecodeError:
        return None

    return _normalize(raw)


# A tag, and what in one reads more than the text itself: other files,
# secrets and the environment. YAML can spell a tag in more ways than its
# name: with an escaped character (`!in%63lude`, also in full as
# `!<!in%63lude>`), or split over a `%TAG` directive and the tag.
_TAG = re.compile(r"![^\s]*")
_READS_ELSEWHERE = re.compile(r"include|secret|env_var|%[0-9A-Fa-f]{2}")


def _reads_elsewhere(raw: str) -> bool:
    """Return whether a blueprint's text may read more than itself.

    Tags first, then what is in them: one pattern over the whole text costs
    more than the hash. Text that only looks like it, like a description,
    costs a parse, never a wrong answer.
    """
    return "%TAG" in raw or any(
        _READS_ELSEWHERE.search(tag) for tag in _TAG.findall(raw)
    )


@dataclass(frozen=True, slots=True)
class _Read:
    """What a blueprint file said when it was read, and the text it said it from.

    The text by its hash, so a summary of every blueprint is all that is kept.
    `said` is `None` for text that made no sense as a blueprint.
    """

    digest: str
    said: _OnDisk | None


def _read_files(
    files: list[Path], read_before: Mapping[Path, _Read]
) -> dict[Path, _Read]:
    """Return what each blueprint file says, by file.

    Read off the file rather than taken from the copy Home Assistant has in
    memory, because that one is loaded once and then kept. Editing a file does
    not disturb it, so the name and the source URL it holds can be months out
    of date, and taking that URL back out of a file is the way somebody says
    they would rather be left alone.

    A file that holds the same text as last time is not parsed again: this
    runs every few minutes, and a large blueprint can take seconds to parse on a
    small machine (#3361). Same text, same answer. The text, not the time and
    size of the file: an edit can keep both, and reading a file is nothing
    next to parsing it. Unless the text reads something from elsewhere, like
    another file through `!include`: then it is parsed every time.

    Not there for a file that could not be read at all, which is not the same
    as one that was read and names no source. Only the files asked about are
    in it, so what was read before of a file that is gone is let go.
    """
    read: dict[Path, _Read] = {}
    for file in files:
        try:
            raw = file.read_text(encoding="utf-8")
        except OSError, UnicodeDecodeError:
            # Bytes that are not text at all. A round that let that out would
            # take every other blueprint down with it.
            continue

        digest = hashlib.sha256(raw.encode()).hexdigest()
        known = read_before.get(file)
        if known is not None and known.digest == digest and not _reads_elsewhere(raw):
            read[file] = known
            continue

        if (item := _normalize(raw)) is None:
            read[file] = _Read(digest=digest, said=None)
            continue

        read[file] = _Read(
            digest=digest,
            said=_OnDisk(
                name=item.name,
                source_url=item.metadata.get(CONF_SOURCE_URL) or None,
                fingerprint=_fingerprint(item),
            ),
        )

    return read


@dataclass(frozen=True, kw_only=True)
class BlueprintSpookUpdateEntityDescription(
    SpookEntityDescription,
    UpdateEntityDescription,
):
    """Class describing Spook blueprint update entities."""


class _BlueprintUpdates:  # pylint: disable=too-few-public-methods
    """Keeps the update entities in step with the blueprints on disk.

    Blueprints fire no events at all. Nothing announces one arriving or being
    deleted, so the only way to notice is to look, and that is a timer of its
    own, running far more often than the round that goes out to the sources.
    """

    # pylint: disable=too-many-instance-attributes

    def __init__(
        self,
        hass: HomeAssistant,
        entry: ConfigEntry,
        async_add_entities: AddEntitiesCallback,
    ) -> None:
        """Initialize the manager."""
        self.hass = hass
        self._entry = entry
        self._async_add_entities = async_add_entities
        self._entities: dict[tuple[str, str], BlueprintUpdateEntity] = {}
        self._stopped = False
        self._cancel: CALLBACK_TYPE | None = None
        self._cancel_reconcile: CALLBACK_TYPE | None = None
        # What each blueprint file said last time, so one that holds the same
        # text is not parsed again. Only of the files that were there.
        self._read: dict[Path, _Read] = {}

        # The two rounds run on timers of their own, and both of them go
        # through the folder. One at a time, or a blueprint read by both at
        # once is added twice.
        self._taking_stock = asyncio.Lock()

    async def async_start(self) -> None:
        """Begin now, or once Home Assistant is up.

        Nothing is scheduled before then either. Starting up can take longer
        than the wait before the first round, and a round that lands in the
        middle of it looks at blueprint domains that have not finished
        arriving, and goes out to the internet while the house is still
        getting dressed.
        """
        self._entry.async_on_unload(self._stop)

        # Nothing to do with the rounds below. These entities used to sit on a
        # device, and whoever ran that version still has it.
        self._async_forget_the_old_device()

        if self.hass.state is CoreState.running:
            await self._async_begin()
            return

        self._entry.async_on_unload(
            async_listen_once_tracked(
                self.hass,
                EVENT_HOMEASSISTANT_STARTED,
                self._async_started,
            ),
        )

    @callback
    def _stop(self) -> None:
        """Stop looking, and take the round that was coming with it."""
        self._stopped = True

        if self._cancel is not None:
            self._cancel()
            self._cancel = None

        if self._cancel_reconcile is not None:
            self._cancel_reconcile()
            self._cancel_reconcile = None

    async def _async_started(self, _event: Event[Any]) -> None:
        """Begin once the blueprint domains have registered themselves."""
        await self._async_begin()

    @callback
    def _async_forget_the_old_device(self) -> None:
        """Remove the device these entities used to hang off.

        They had one called "Blueprints", which is what made every row on the
        updates page read the same. Dropping it leaves the device itself behind
        with nothing on it, and a device that is not a device and holds nothing
        is just something to wonder about later.
        """
        device_registry = dr.async_get(self.hass)
        if (
            device := device_registry.async_get_device_by_identifier(
                (DOMAIN, blueprint.DOMAIN),
                self._entry.entry_id,
            )
        ) is None:
            return

        # Taken off the device first. Home Assistant deletes the registration
        # of every entity on a device when the device goes, and both are ours
        # here, so it would. It hands the registration straight back when the
        # same unique ID turns up again, which is later in this same setup, so
        # nothing is lost by letting it happen. The churn is the reason not to:
        # a dozen repairs re-inspect on any entity registry change, and an
        # entity going and coming back gives them nothing to find.
        entity_registry = er.async_get(self.hass)
        for registration in er.async_entries_for_device(
            entity_registry,
            device.id,
            include_disabled_entities=True,
        ):
            entity_registry.async_update_entity(
                registration.entity_id,
                device_id=None,
            )

        LOGGER.debug("Spook is removing the old blueprints device")
        device_registry.async_remove_device(device.id)

    async def _async_begin(self) -> None:
        """Take stock, then arrange to keep looking."""
        await self._async_take_stock()
        self._async_schedule_reconcile()
        self._async_schedule(
            random.uniform(  # noqa: S311
                _FIRST_CHECK_WINDOW[0].total_seconds(),
                _FIRST_CHECK_WINDOW[1].total_seconds(),
            ),
        )

    @callback
    def _async_schedule(self, delay: float) -> None:
        """Arrange the next round, unless there are to be no more."""
        if self._stopped:
            return

        self._cancel = async_call_later(self.hass, delay, self._async_check_all)

    @callback
    def _async_schedule_reconcile(self) -> None:
        """Arrange the next look at the folder, unless there are to be no more."""
        if self._stopped:
            return

        self._cancel_reconcile = async_call_later(
            self.hass,
            _RECONCILE_INTERVAL.total_seconds(),
            self._async_reconcile,
        )

    async def _async_reconcile(self, _now: datetime | None = None) -> None:
        """Look at the folder, and arrange to look again."""
        self._cancel_reconcile = None

        if self._stopped:
            return

        try:
            await self._async_take_stock()
        finally:
            self._async_schedule_reconcile()

    async def _async_blueprint_is_gone(self, domain: str, path: str) -> None:
        """Drop the entity of a blueprint that turned out not to be there."""
        await self._async_forget({(domain, path)})

    async def _async_take_stock(self) -> None:
        """Match the entities to the blueprints that are on disk."""
        async with self._taking_stock:
            await self._async_stock()

    async def _async_stock(self) -> None:
        """Match the entities to the blueprints that are on disk."""
        found = await self._async_look()
        self._read = await self.hass.async_add_executor_job(
            _read_files,
            list(found.files.values()),
            self._read,
        )

        followed: dict[tuple[str, str], _OnDisk] = {}
        unreadable: set[tuple[str, str]] = set()
        for key, file in found.files.items():
            if (read := self._read.get(file)) is None or (said := read.said) is None:
                unreadable.add(key)
            elif said.source_url is not None:
                followed[key] = said

        # A file that could not be read this time round says nothing either
        # way, so whatever is already here stays. A file that was read and no
        # longer names a source is somebody asking to be left alone, and that
        # one goes.
        #
        # And a whole domain nobody could look at says nothing either, for the
        # same reason and at a higher price: these are entities somebody has,
        # rather than registrations left behind, and a folder that has gone
        # missing for a moment would take every one of them.
        out_of_sight = {key for key in self._entities if key[0] not in found.domains}
        await self._async_forget(
            set(self._entities) - set(followed) - unreadable - out_of_sight,
        )

        self._async_drop_what_is_not_there(found, followed, unreadable)

        added: list[BlueprintUpdateEntity] = []
        for key in sorted(followed):
            if (entity := self._entities.get(key)) is not None:
                entity.async_seen(followed[key])
                continue

            entity = BlueprintUpdateEntity(
                *key,
                followed[key],
                gone=self._async_blueprint_is_gone,
            )
            self._entities[key] = entity
            added.append(entity)

        if added:
            self._async_add_entities(added)

    async def _async_look(self) -> _Found:
        """Return what the blueprint folders hold.

        Which domains were asked is part of the answer. A domain that has not
        registered itself says nothing about its blueprints, and reading that
        silence as "there are none" is how a tidy-up turns into a clear-out.
        """
        files: dict[tuple[str, str], Path] = {}
        listed: set[tuple[str, str]] = set()
        domain_blueprints: dict[str, blueprint.DomainBlueprints] = self.hass.data.get(
            blueprint.DOMAIN,
            {},
        )

        # A domain counts as answered only when its folder is there to look
        # in. Home Assistant makes that folder when it first needs it, and one
        # that has not appeared yet, or sits on a mount that is late, reads as
        # a domain with no blueprints at all: which is how a tidy-up turns into
        # a clear-out of every registration somebody has.
        domains = {
            domain
            for domain, domain_blueprint in domain_blueprints.items()
            if domain in _USES_BLUEPRINTS
            and await self.hass.async_add_executor_job(
                domain_blueprint.blueprint_folder.is_dir,
            )
        }

        for domain, domain_blueprint in sorted(domain_blueprints.items()):
            if domain not in _USES_BLUEPRINTS:
                continue

            for path, item in (await domain_blueprint.async_get_blueprints()).items():
                # Home Assistant's own examples carry a source URL pointing at
                # core's dev branch, so following them would put an update on
                # every installation there is, for something nobody imported,
                # out of a branch that is not the one they are running.
                if is_home_assistants_own(path):
                    continue

                listed.add((domain, path))

                # Failed to load. Named, so it is there, but nothing can be
                # read out of it.
                if not isinstance(item, blueprint.Blueprint):
                    continue

                files[(domain, path)] = domain_blueprint.blueprint_folder / path

        return _Found(files=files, listed=listed, domains=domains)

    @callback
    def _async_drop_what_is_not_there(
        self,
        found: _Found,
        followed: dict[tuple[str, str], _OnDisk],
        unreadable: set[tuple[str, str]],
    ) -> None:
        """Remove registrations left behind by blueprints that have gone.

        Blueprints fire no events, so one deleted while Home Assistant was
        stopped is noticed by nobody. The round that would have caught it
        compares against the entities of this run, and on the first round
        there are none, so the registration sits there for good: an entity in
        the list with nothing behind it and no way to work out why.

        This is that same comparison, put to the registry instead.

        What it will not do is take a registration on a guess. A blueprint can
        be sitting right there and still not be followed, so being followed is
        not the question. Being gone is.
        """
        registry = er.async_get(self.hass)

        # Named but not loadable: broken YAML, most likely mid-edit. It is
        # there, and nothing can be read out of it to say otherwise.
        keep = found.listed - set(found.files)

        # Read, and asked to be left alone or unreadable just now.
        keep |= set(followed) | unreadable

        wanted = {_unique_id(*key) for key in keep}

        for registration in er.async_entries_for_config_entry(
            registry,
            self._entry.entry_id,
        ):
            if registration.domain != Platform.UPDATE:
                continue

            if (behind := _blueprint_behind(registration.unique_id)) is None:
                continue

            # A domain that was not there to be asked. Its blueprints are out
            # of sight rather than gone, and the difference is every
            # registration it has.
            if behind[0] not in found.domains:
                continue

            if registration.unique_id in wanted:
                continue

            LOGGER.debug(
                "Spook is dropping %s, left behind by a blueprint that is gone",
                registration.entity_id,
            )
            registry.async_remove(registration.entity_id)

    async def _async_forget(self, keys: set[tuple[str, str]]) -> None:
        """Drop the entities of blueprints that are no longer being followed."""
        if not keys:
            return

        registry = er.async_get(self.hass)
        for key in keys:
            if (entity := self._entities.pop(key, None)) is None:
                continue

            await entity.async_remove(force_remove=True)

            # Gone for good, so the registration goes with it rather than
            # lingering as something restorable.
            if registry.async_get(entity.entity_id):
                registry.async_remove(entity.entity_id)

    async def _async_check_all(self, _now: datetime | None = None) -> None:
        """Ask every source whether it has moved on since."""
        self._cancel = None

        if self._stopped:
            return

        try:
            await self._async_take_stock()

            # One at a time on purpose. These nearly all go to two hosts, and
            # nothing here is in a hurry.
            for entity in list(self._entities.values()):
                if self._stopped:
                    return

                # Somebody disabling one of these is asking not to be told
                # about that blueprint. Home Assistant never adds a disabled
                # entity, so it has no hass to fetch with either, and asking
                # anyway fell over every round (#1602, #1624).
                if entity.hass is None:
                    continue

                try:
                    await entity.async_check()
                # One blueprint pointing somewhere strange must not take the
                # rest of the round with it. Everything expected is already
                # dealt with inside; this is for whatever is not.
                # pylint: disable-next=broad-exception-caught
                except Exception:  # noqa: BLE001
                    LOGGER.exception(
                        "Spook fell over checking blueprint %s; "
                        "please report this at "
                        "https://github.com/frenck/spook/issues",
                        entity.blueprint_path,
                    )
        finally:
            self._async_schedule(
                _CHECK_INTERVAL.total_seconds()
                + random.uniform(0, _SPREAD.total_seconds()),  # noqa: S311
            )


class BlueprintUpdateEntity(  # pylint: disable=too-many-instance-attributes
    SpookEntity,
    UpdateEntity,
):
    """Spook update entity for a single imported blueprint."""

    _attr_should_poll = False
    _attr_supported_features = (
        UpdateEntityFeature.INSTALL
        | UpdateEntityFeature.RELEASE_NOTES
        | UpdateEntityFeature.BACKUP
    )

    def __init__(
        self,
        blueprint_domain: str,
        blueprint_path: str,
        said: _OnDisk,
        *,
        gone: Callable[[str, str], Awaitable[None]] | None = None,
    ) -> None:
        """Initialize the entity."""
        super().__init__(
            description=BlueprintSpookUpdateEntityDescription(
                key=f"{blueprint_domain}_{blueprint_path}",
                name=said.name,
            ),
        )
        self.blueprint_domain = blueprint_domain
        self.blueprint_path = blueprint_path
        self._gone = gone

        self._attr_unique_id = _unique_id(blueprint_domain, blueprint_path)

        # Deliberately no device. These used to hang off one called
        # "Blueprints", and the updates page shows the device a row belongs to,
        # so twenty blueprints read "Blueprints" twenty times over with no way
        # to tell which was which. A device each would have fixed the reading
        # and filled the device list with twenty entries that are not devices.
        # A blueprint is a file, not a thing with firmware.

        self._said = said
        self._fetched: blueprint.Blueprint | None = None
        self._set_aside: str | None = None

        # A round of checks and somebody pressing install can land on the same
        # blueprint at the same moment, and both of them fetch before they
        # write. Whichever finished last used to win, which could leave this
        # saying an update is waiting for a version that had just been
        # installed.
        self._one_at_a_time = asyncio.Lock()
        self._checking = False

        self._attr_name = said.name
        self._attr_title = said.name
        self._attr_installed_version = said.fingerprint
        self._attr_latest_version = said.fingerprint

        # Whether the latest version is the source's word, or only the file
        # standing in until the source has answered. Only the source's word
        # survives the file changing underneath it. #1653.
        self._latest_from_source = False

        # Whether that word was only remembered from before a restart, and the
        # source has not said it again since. #1817.
        self._offer_restored = False

        # Deliberately no `release_url`. Home Assistant would put it in the
        # state attributes, which every signed-in person can read, and it lets
        # a blueprint be imported from an address carrying a token or a
        # username and password. Every one of its own blueprint commands is
        # admin only, so the address belongs with the release notes, which are
        # admin only too, and not in the states.

    async def async_added_to_hass(self) -> None:
        """Pick up what the last round before the restart had to say.

        Home Assistant restores a skipped version, then drops it on the first
        state write unless it matches what is on offer. The first round is
        minutes away, so with nothing on offer yet, the skip went, and the
        next round offered the very same update again (#1641). Bringing the
        last offer back with it keeps the two in step.

        Only when the file is the one that offer was measured against. A
        blueprint edited or re-imported while Home Assistant was off is a
        different file, and the old offer says nothing about it.
        """
        await super().async_added_to_hass()

        if (last := await self.async_get_last_state()) is None:
            return

        attributes = last.attributes
        if (
            attributes.get(UpdateEntityStateAttribute.INSTALLED_VERSION)
            == self._attr_installed_version
            and (offered := attributes.get(UpdateEntityStateAttribute.LATEST_VERSION))
            is not None
        ):
            self._attr_latest_version = offered
            # Only an offer proves the source said something. Until it first
            # answers, the file is written down as both versions, so the same
            # value on both sides says nothing about where it came from.
            self._latest_from_source = offered != self._attr_installed_version
            self._offer_restored = self._latest_from_source

    @callback
    def async_entity_id_changed(self, old_entity_id: str) -> None:
        """Carry on under the new entity ID, as nothing here depends on it."""

    @callback
    def async_seen(self, said: _OnDisk) -> None:
        """Take in a blueprint file that has been read again.

        Somebody can re-import through Home Assistant's own button, rename the
        thing, or edit it by hand, without Spook having any part in it.
        """
        if said == self._said:
            return

        # An install writes the file this was read from, so a reading handed
        # over while one is running is of a file being replaced as it arrives.
        # Taking it would leave the entity carrying the name, the address and
        # the version of what has just been written over.
        if self._one_at_a_time.locked() and not self._checking:
            LOGGER.debug(
                "Spook is dropping a reading of %s taken while installing",
                self.blueprint_path,
            )
            return

        content_changed = said.fingerprint != self._said.fingerprint
        source_changed = said.source_url != self._said.source_url
        check_source = source_changed or (content_changed and self._latest_from_source)

        # The previous installed copy is no longer a useful comparison after
        # an external change. A different offer still stands, including one
        # just imported, in case the source cannot be reached this time.
        discard_offer = source_changed or (
            content_changed and self._attr_latest_version == self._said.fingerprint
        )
        offer_installed = (
            content_changed and said.fingerprint == self._attr_latest_version
        )
        self._said = said
        self._attr_name = said.name
        self._attr_title = said.name
        self._attr_installed_version = said.fingerprint

        if discard_offer:
            self._fetched = None
            self._set_aside = None
            self._latest_from_source = False
            self._offer_restored = False
            self._attr_latest_version = said.fingerprint
        elif offer_installed:
            # Keep the source's word, but not a payload installed elsewhere.
            self._fetched = None

        # With nothing heard from the source, the latest version was only ever
        # this file, and it goes along with it. Left as it was, an edit by hand
        # turned the version from before the edit into an update, offered for
        # ever by a source that cannot be reached to install it from: what a
        # blueprint of somebody's own, with an address that goes nowhere, did
        # after every change they made. #1653.
        if not self._latest_from_source:
            self._attr_latest_version = said.fingerprint

        # A disabled entity was never added, so there is no state to write.
        # The reading is still kept, for the check that follows.
        if self.hass is not None:
            self.async_write_ha_state()
            if check_source and not self._checking:
                # A local edit and an external import look alike on disk.
                # Ask the source now instead of waiting for the daily round.
                self.hass.async_create_task(self.async_check())

    def version_is_newer(self, latest_version: str, installed_version: str) -> bool:
        """Return whether the source says something other than what is here.

        Different is the most that can be known. These are fingerprints of the
        content, so there is no older and newer, only the same and not the
        same.
        """
        return latest_version != installed_version

    async def async_check(self) -> None:
        """See whether the source still says what this blueprint says."""
        async with self._one_at_a_time:
            self._checking = True
            try:
                while not await self._async_check():
                    # A reading changed during the fetch. Ask again before
                    # releasing the lock to anybody waiting to install.
                    pass
            finally:
                self._checking = False

    async def _async_check(self) -> bool:
        """Fetch and compare, returning whether the reading still stands."""
        said = self._said
        source_url = said.source_url
        try:
            fetched = await self._async_fetch()
        except HomeAssistantError as err:
            if said != self._said:
                return False

            # Leave the last answer standing. A source that is down for an
            # afternoon should not take the update it was offering with it.
            # The reason is kept so the dialog can say why nothing happens
            # here, rather than looking simply idle.
            #
            # Named as the link below the note names it, with the address
            # that was actually tried. The note escapes what it is given, which
            # put backslashes in an address, and the blueprint can have been
            # pointed elsewhere by the time the note is read.
            self._set_aside = str(err).replace(
                source_url, "the address it was imported from"
            )
            LOGGER.debug(
                "Spook could not check blueprint %s: %s",
                self.blueprint_path,
                err,
            )

            # An offer only remembered from before a restart is not the
            # source's word until the source says it again. Kept standing, an
            # offer saved by an older Spook, for a source that never answers,
            # came back after every restart with nothing to install it from.
            if self._offer_restored:
                self._offer_restored = False
                self._latest_from_source = False
                self._fetched = None
                self._attr_latest_version = self._attr_installed_version
                self.async_write_ha_state()
            return True

        if said != self._said:
            return False

        self._set_aside = None
        self._fetched = fetched
        self._attr_latest_version = _fingerprint(fetched)
        self._latest_from_source = True
        self._offer_restored = False
        self.async_write_ha_state()
        return True

    async def async_install(
        self,
        version: str | None,  # noqa: ARG002
        backup: bool,  # noqa: FBT001
        **kwargs: Any,  # noqa: ARG002
    ) -> None:
        """Fetch the blueprint again and write it over the one that is here."""
        async with self._one_at_a_time:
            await self._async_install(backup=backup)

    async def _async_install(self, *, backup: bool = False) -> None:
        """Write what was offered over the copy that is here.

        What was offered, rather than whatever the source says by the time
        somebody presses the button. The dialog has just told them which
        settings moved, what it will stop, and every line that differs, and all
        of that was worked out from this exact blueprint. Fetching again would
        write something nobody has read, and leave the entity claiming a
        version it never offered.

        Only fetched here when there is nothing to install from, which means
        somebody has called this before a round ever ran.
        """
        domain_blueprints: dict[str, blueprint.DomainBlueprints] = self.hass.data.get(
            blueprint.DOMAIN,
            {},
        )
        if (domain_blueprint := domain_blueprints.get(self.blueprint_domain)) is None:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="blueprints_not_loaded",
                translation_placeholders={
                    "domain": self.blueprint_domain,
                },
            )

        # Installing over a blueprint that is not there any more would write
        # it back, which is Spook restoring a file somebody deleted on
        # purpose. Pressing install is also the obvious way to try and clear a
        # row for a blueprint that has gone, so this is the button they reach
        # for (#1664). The entity goes instead.
        #
        # Asked before anything else, because it takes a look at one file and
        # the rest goes out to the internet. A source that is down, or a
        # blueprint this Home Assistant is too old for, would otherwise be
        # what somebody is told about a blueprint that is not even there.
        file = domain_blueprint.blueprint_folder / self.blueprint_path
        if not await self.hass.async_add_executor_job(file.is_file):
            LOGGER.debug(
                "Spook was asked to install %s, which is no longer here",
                self.blueprint_path,
            )
            if self._gone is not None:
                await self._gone(self.blueprint_domain, self.blueprint_path)

            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="blueprint_gone",
                translation_placeholders={
                    "name": self._said.name,
                },
            )

        fetched = (
            self._fetched if self._fetched is not None else await self._async_fetch()
        )

        # The blueprint saying for itself that it needs a newer Home Assistant.
        # Writing it anyway would break every consumer on a version that is
        # never going to work.
        if errors := fetched.validate():
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="blueprint_cannot_run",
                translation_placeholders={
                    "name": self._said.name,
                    "errors": "; ".join(errors),
                },
            )

        if backup:
            try:
                await self.hass.async_add_executor_job(_keep_a_copy, file)
            except OSError as err:
                # Asked for a copy and did not get one. Writing anyway would
                # take the version that works with nothing to fall back on,
                # which is the opposite of what was asked for.
                raise HomeAssistantError(
                    translation_domain=DOMAIN,
                    translation_key="blueprint_backup_failed",
                    translation_placeholders={
                        "path": self.blueprint_path,
                        "error": str(err),
                    },
                ) from err

        try:
            await domain_blueprint.async_add_blueprint(
                fetched,
                self.blueprint_path,
                allow_override=True,
            )
        except OSError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="blueprint_could_not_write",
                translation_placeholders={
                    "path": self.blueprint_path,
                },
            ) from err

        # A fetch that worked, so whatever the last one could not do is no
        # longer the news. Left standing, the dialog would go on saying the
        # source was unreachable until tomorrow's round.
        self._set_aside = None
        self._fetched = fetched

        # The file now holds what was fetched, so this is what it says. Left
        # for the next round to notice, the entity would spend up to a day
        # carrying the name of the version it replaced.
        self._said = _OnDisk(
            name=fetched.name,
            source_url=fetched.metadata.get(CONF_SOURCE_URL) or self._said.source_url,
            fingerprint=_fingerprint(fetched),
        )
        self._attr_name = self._said.name
        self._attr_title = self._said.name

        self._attr_installed_version = _fingerprint(fetched)
        self._attr_latest_version = self._attr_installed_version
        self._latest_from_source = True
        self._offer_restored = False
        self.async_write_ha_state()

    @callback
    def _file(self) -> Path | None:
        """Return the blueprint's own file, if its domain is loaded."""
        domain_blueprints: dict[str, blueprint.DomainBlueprints] = self.hass.data.get(
            blueprint.DOMAIN,
            {},
        )
        if (domain_blueprint := domain_blueprints.get(self.blueprint_domain)) is None:
            return None

        return domain_blueprint.blueprint_folder / self.blueprint_path

    async def _async_differences(self, here: blueprint.Blueprint | None) -> str:
        """Return what the dialog says about the difference it found.

        A fingerprint on its own is an assertion: something changed, take our
        word for it. What somebody actually needs is whether this touches the
        settings they filled in, whether it changes what the thing does, or
        whether an author tidied up their wording, in which case they can stop
        reading.
        """
        if self._fetched is None or here is None:
            return _CANNOT_SAY_WHAT_DIFFERS

        changes = _changes(here, self._fetched)

        if not changes:
            # The fetch says otherwise, and the two are measured the same way,
            # so this is not something to paper over with a cheerful sentence.
            return (
                "<ha-alert alert-type='warning'>"
                "Spook found no difference between this and the copy you have, "
                "having just been told there is one. Please report that."
                "</ha-alert>"
            )

        lines = _in_words(changes)

        if self._fetched.validate():
            # The refusal further down names the version and says Spook will
            # not write this. Saying it here as well reads as two problems.
            lines = [line for line in lines if not line.startswith(_ASKS_FOR)]

        if not lines:
            return ""

        return "\n".join([_WHAT_DIFFERS, *(f"- {line}" for line in lines)])

    async def _async_line_by_line(self, here: blueprint.Blueprint | None) -> str:
        """Return the difference itself, for whoever wants to see it.

        The words above it say what kind of change this is. This says exactly
        what it is, which is the only thing that ever settles an argument about
        whether an update is worth taking.
        """
        if self._fetched is None or here is None:
            return ""

        return await self.hass.async_add_executor_job(_diffed, here, self._fetched)

    async def _async_here(self) -> blueprint.Blueprint | None:
        """Return the blueprint as the file has it right now.

        Read off the file rather than taken from the copy Home Assistant has
        loaded. That one has been through the domain's own schema, which
        rewrites the older spellings, and every blueprint written before those
        names changed would come out looking different from itself.
        """
        if (file := self._file()) is None:
            return None

        return await self.hass.async_add_executor_job(_read_one, file)

    async def async_release_notes(self) -> str | None:
        """Return what can honestly be said before somebody presses install.

        Which is not much, and that is the whole of it. A blueprint has no
        changelog and no version, so there is nothing to show you that says
        what changed. What is left is where it came from, so you can go and
        read it, and a plain warning that an author improving their blueprint
        and it still suiting what you built on it are two different things.
        """
        came_from = f"Imported from [{self._said.source_url}]({self._said.source_url})."

        nothing_on_offer = self.state != STATE_ON or self._fetched is None

        # Whatever went wrong last time round goes first either way. Left out
        # of the branch below, it would sit behind news from an older look
        # while the source itself had stopped answering.
        aside: list[str] = []
        if self._set_aside is not None:
            # Escaped, because that message was built around a blueprint's own
            # name and the address it came from, and it is about to sit inside
            # an alert of Spook's. An author who closes that alert and opens
            # one of their own gets to say anything they like in Spook's voice.
            aside.append(
                "<ha-alert alert-type='info'>"
                + _as_words(self._set_aside)
                + (
                    ""
                    if nothing_on_offer
                    else " What follows is from the last look that worked."
                )
                + "</ha-alert>",
            )

        built_on_it = self._async_built_on_it()

        # Read once for both what gets said about the difference and the
        # difference itself. Two goes at it is two full parses of a file that
        # reaches half a megabyte.
        here = await self._async_here()

        if nothing_on_offer:
            return "\n\n".join([*aside, came_from, built_on_it])

        # A refusal goes at the top. Everything under it is context for a
        # decision that has already been taken, and burying "this cannot be
        # installed" under three paragraphs of what changed asks somebody to
        # read all of it before finding out none of it matters yet.
        #
        # One entry per list rather than one per line, too: bullets handed
        # over separately end up with a blank line between them, which
        # markdown reads as a list wanting room around every item.
        refusal: list[str] = []

        if errors := self._fetched.validate():
            refusal.append(_WOULD_NOT_RUN)
            refusal.append("\n".join(f"- {error}" for error in errors))

        left_short = await self._async_consumers_left_short(self._fetched)

        if left_short.stopped:
            refusal.append(_WOULD_STOP_THEM)
            refusal.append(self._as_a_list(left_short.stopped))

        if left_short.unknown:
            refusal.append(_CANNOT_TELL_ABOUT_THEM)
            refusal.append(
                self._as_a_list(dict.fromkeys(left_short.unknown, "")),
            )

        notes = [
            *refusal,
            *aside,
            _NO_PROMISES,
            came_from,
            await self._async_differences(here),
            built_on_it,
            await self._async_line_by_line(here),
        ]

        return "\n\n".join(line for line in notes if line)

    async def _async_fetch(self) -> blueprint.Blueprint:
        """Fetch whatever the source URL points at now."""
        source_url = self._said.source_url

        try:
            async with asyncio.timeout(_FETCH_TIMEOUT):
                imported = await fetch_blueprint_from_url(self.hass, source_url)
        except (TimeoutError, aiohttp.ClientError) as err:
            msg = f"Could not reach {source_url}."
            raise HomeAssistantError(msg) from err
        except vol.Invalid as err:
            msg = f"{source_url} no longer holds a valid blueprint."
            raise HomeAssistantError(msg) from err
        except AssertionError as err:
            # Home Assistant's own fetchers assert that the YAML they parsed
            # is a mapping. A source answering with a list, or a bare string,
            # arrives as an AssertionError, which is nothing this would catch
            # by type and would take the whole round down with it.
            msg = f"{source_url} did not answer with a blueprint."
            raise HomeAssistantError(msg) from err

        fetched = imported.blueprint

        if fetched.domain != self.blueprint_domain:
            msg = (
                f"{source_url} leads to '{fetched.name}', a {fetched.domain} "
                f"blueprint, and not to '{self._said.name}'. Spook will not "
                f"put one over the other."
            )
            raise HomeAssistantError(msg)

        # A community topic or a gist can hold more than one blueprint, and
        # the importer takes the first it comes across. Every blueprint in one
        # was given the same source URL on the way in, so following it can
        # land on another. The name is the most that can be asked of a format
        # that carries no identity of its own: an author renaming their
        # blueprint costs an update, writing somebody else's blueprint into
        # this file costs a lot more.
        #
        # A file of its own is a different matter. One address holds one
        # blueprint there, so a changed name can only be a rename, and that is
        # an update like any other (#1601).
        if _holds_more_than_one(source_url) and fetched.name != self._said.name:
            msg = (
                f"{source_url} now leads with '{fetched.name}' rather than "
                f"'{self._said.name}'. Spook will not put one over the other."
            )
            raise HomeAssistantError(msg)

        return fetched

    @callback
    def _as_a_list(self, short: dict[str, str]) -> str:
        """Return the stranded ones the way the rest of the dialog names them.

        By what their owner called them, linked, rather than by entity ID. The
        same automation reading as "Hallway light" higher up and
        `automation.hallway_light` here is two names for one thing in one
        dialog.
        """
        known = self._async_who_built_on_it()

        lines = []
        for entity_id, reason in sorted(short.items()):
            if (built := known.get(entity_id)) is None:
                lines.append(f"- `{entity_id}` {reason}".rstrip())
                continue

            named = f"[{built[0]}]({built[1]})"
            lines.append(f"- {named} {reason}".rstrip())

        return "\n".join(lines)

    @callback
    def _async_built_on_it(self) -> str:
        """Return what the dialog says about what is built on this blueprint.

        An update writes over a file that other things are running on, and
        which ones is not written down anywhere somebody can see. So they are
        named, with a link to each, because "what is this going to touch" is
        the first thing anybody asks and the answer used to be a shrug.
        """
        uses = _USES_BLUEPRINTS[self.blueprint_domain]

        if not (built := self._async_who_built_on_it()):
            return f"No {uses.many} are using this blueprint."

        if len(built) == 1:
            opening = f"**The following {uses.one} is using this blueprint:**"
        else:
            opening = (
                f"**The following {len(built)} {uses.many} are using this blueprint:**"
            )

        return "\n".join(
            [
                opening,
                "",
                *(f"- [{name}]({where})" for name, where in sorted(built.values())),
            ],
        )

    @callback
    def _async_who_built_on_it(self) -> dict[str, tuple[str, str]]:
        """Return what runs on this blueprint, and where to go and edit it.

        Keyed by entity ID, because that is what the rest of this has to hand
        when it needs to say something about one of them.
        """
        component = self.hass.data.get(DATA_INSTANCES, {}).get(self.blueprint_domain)
        if component is None:
            return {}

        uses = _USES_BLUEPRINTS[self.blueprint_domain]
        built: dict[str, tuple[str, str]] = {}

        for entity_id in uses.users(self.hass, self.blueprint_path):
            if (entity := component.get_entity(entity_id)) is None:
                continue

            # Written in YAML without an `id:`, so there is no editor to open.
            # The overview page is the nearest thing to where it lives.
            # Encoded, because an ID written by hand in YAML can hold a
            # closing bracket, which ends the link it was put in and leaves the
            # rest of it loose in the sentence.
            where = (
                uses.dashboard_url
                if entity.unique_id is None
                else uses.edit_url.format(
                    unique_id=quote(str(entity.unique_id), safe=""),
                )
            )

            built[entity_id] = (_as_words(entity.name or entity_id), where)

        return built

    async def _async_consumers_left_short(
        self,
        fetched: blueprint.Blueprint,
    ) -> _LeftShort:
        """Return which users of this blueprint the new version would strand.

        Two ways it can. An input without a default has to be supplied by
        whoever uses the blueprint, so a new one that nobody sets leaves them
        with nothing to put there. And a blueprint can be perfectly good as a
        blueprint while what comes out of it is not something Home Assistant
        will run: the blueprint schema has nothing whatever to say about
        triggers, actions or a script's sequence.

        Either way they stop loading the moment this is written, and the
        version they did work with has been written over by then.

        Both questions are put to Home Assistant rather than answered again
        here, so the two cannot drift apart.
        """
        component = self.hass.data.get(DATA_INSTANCES, {}).get(self.blueprint_domain)
        if component is None:
            return _LeftShort(stopped={}, unknown=[])

        uses = _USES_BLUEPRINTS[self.blueprint_domain]
        short: dict[str, str] = {}
        unknown: list[str] = []

        for entity_id in uses.users(self.hass, self.blueprint_path):
            if (entity := component.get_entity(entity_id)) is None:
                continue

            # Not `raw_config`, which is the automation after the blueprint has
            # been substituted into it and no longer says which inputs went in.
            # Should Home Assistant rename this again, it reads as "cannot
            # tell", which blocks the install rather than going ahead on a
            # guess.
            supplied = async_get_raw_blueprint_inputs(entity)
            if supplied is None:
                unknown.append(entity_id)
                continue

            candidate = blueprint.BlueprintInputs(fetched, supplied)

            if missing := set(fetched.inputs) - set(candidate.inputs_with_default):
                # Named the way their author named them, which is how they
                # read in the editor somebody is about to go and fix this in.
                short[entity_id] = f"never sets {_all_of(fetched, missing)}"
                continue

            # Substituting cannot fail here: a blueprint whose body reaches for
            # an input it never declares is turned away when it is built, so by
            # now every one of them has a value.
            try:
                await uses.validate(
                    self.hass,
                    entity_id.partition(".")[2],
                    candidate.async_substitute(),
                )
            except (vol.Invalid, HomeAssistantError) as err:
                # Whatever went wrong is quoted back with a blueprint's own
                # words in it, and this ends up in markdown.
                short[entity_id] = f"would not load: {_as_words(err)}"

        return _LeftShort(stopped=short, unknown=unknown)
