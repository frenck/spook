"""Spook - Your homie. What the tools that save and delete automations share.

Automations, scripts and scenes made in the UI live in `automations.yaml`,
`scripts.yaml` and `scenes.yaml`. The editor saves them through Home
Assistant's config views, which validate, write the file and reload. These
tools go through the very same views, so the file looks exactly like the
editor left it: same key order, same IDs, same validation.

Not through the views over HTTP, which want a request: their own methods,
on the very view the config integration registered. Its lock is what keeps
two saves in the editor from writing over each other, and the final read
and write here hold it too, so a save in the editor in between is not lost.

Anything written by hand elsewhere, in `configuration.yaml`, a package or
another included file, is left alone and reported with where it is.
"""

from __future__ import annotations

import asyncio
from contextlib import suppress
from copy import copy, deepcopy
from dataclasses import dataclass, field
from functools import partial
from io import StringIO
import json
from pathlib import Path, PurePath
import re
import time
from typing import TYPE_CHECKING, Any, Final

import probatio

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.blueprint import (
    CONF_USE_BLUEPRINT,
    DOMAIN as BLUEPRINT_DOMAIN,
    is_blueprint_instance_config,
)
from homeassistant.components.scene import DOMAIN as SCENE_DOMAIN
from homeassistant.components.script import DOMAIN as SCRIPT_DOMAIN
from homeassistant.config import (
    AUTOMATION_CONFIG_PATH,
    SCENE_CONFIG_PATH,
    SCRIPT_CONFIG_PATH,
    async_hass_config_yaml,
    config_per_platform,
)
from homeassistant.const import CONF_ID, CONF_PATH, SERVICE_RELOAD, STATE_UNAVAILABLE
from homeassistant.core import (
    DOMAIN as HOMEASSISTANT_DOMAIN,
    HassJob,
    callback,
    split_entity_id,
)
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er, issue_registry as ir
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.event import async_call_later
from homeassistant.helpers.json import JSONEncoder
from homeassistant.helpers.llm import ToolResult
from homeassistant.util import slugify
from homeassistant.util.file import write_utf8_file_atomic
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.yaml import dump, parse_yaml

from ..base.core_compat import async_set_raw_blueprint_inputs
from ..base.garbage_collection import GARBAGE_COLLECTION
from ..const import DOMAIN
from ..llm_tools.base import error
from ..runs.trace_errors import safe_error_message
from ..usage.finding import async_find_usages, reference_types_for
from .config_views import async_validate_config, editor_view
from .draft_checking import DraftError, async_check_draft
from .draft_findings import async_only_new
from .last_writes import note_write
from .revisions import InvalidDraftError, config_revision

if TYPE_CHECKING:
    from collections.abc import Callable
    from datetime import datetime

    from homeassistant.core import CALLBACK_TYPE, Context, HomeAssistant

KINDS: Final = (AUTOMATION_DOMAIN, SCRIPT_DOMAIN, SCENE_DOMAIN)

SAVE_ANYWAY_DESCRIPTION: Final = (
    "Save even though the check found something that does not exist. Only "
    "when the person said so."
)

# Past this, a configuration as it was is not handed back to save again:
# the same cap Spook's diagnostics hand over by.
_BEFORE_CHARACTERS: Final = 20_000

_WRITING: HassKey[asyncio.Lock] = HassKey("spook_config_writing")


@dataclass(frozen=True, slots=True)
class Kind:
    """One kind of thing the editor saves, and where."""

    domain: str
    #: The file the editor keeps them in.
    file: str
    #: The integration that makes their entities, in the entity registry.
    platform: str


_KINDS: Final = {
    AUTOMATION_DOMAIN: Kind(
        AUTOMATION_DOMAIN, AUTOMATION_CONFIG_PATH, AUTOMATION_DOMAIN
    ),
    SCRIPT_DOMAIN: Kind(SCRIPT_DOMAIN, SCRIPT_CONFIG_PATH, SCRIPT_DOMAIN),
    SCENE_DOMAIN: Kind(SCENE_DOMAIN, SCENE_CONFIG_PATH, HOMEASSISTANT_DOMAIN),
}


def kind_of(domain: str) -> Kind:
    """Return the kind by its domain, one of `KINDS`."""
    return _KINDS[domain]


def without_id(config: dict[str, Any]) -> dict[str, Any]:
    """Return a configuration without its ID, which Spook picks and keeps."""
    return {key: value for key, value in config.items() if key != CONF_ID}


def as_it_was(config: Any) -> dict[str, Any]:
    """Return a configuration as it was, for an assistant to save back.

    That is the undo: no journal, the conversation holds it. Without its
    ID, which a save leaves out anyway. One too big to hand back whole is
    left out, and that is said: cut short, it cannot be saved back.
    """
    # A hand-edited file can hold something that is not a mapping at all.
    before = without_id(config) if isinstance(config, dict) else config
    # Measured with the encoder the tool result goes through, and nothing
    # more lenient: what it cannot encode, like `!!binary` bytes or a key
    # YAML loaded as a date, fails the result after the write happened.
    try:
        characters = len(json.dumps(before, ensure_ascii=False, cls=JSONEncoder))
    except TypeError, ValueError:
        return {
            "before_left_out": (
                "It holds something that cannot be handed back as JSON. "
                "A backup of Home Assistant made before holds it, if there is one."
            )
        }
    if characters <= _BEFORE_CHARACTERS:
        return {"before": before}

    return {
        "before_left_out": (
            f"It was {characters} characters, too big to hand back whole. "
            "A backup of Home Assistant made before holds it, if there is one."
        )
    }


def writing(hass: HomeAssistant) -> asyncio.Lock:
    """Return the lock these tools hold from looking up to writing."""
    return hass.data.setdefault(_WRITING, asyncio.Lock())


def _view(hass: HomeAssistant, kind: Kind) -> Any:
    """Return the editor's view for this kind, its lock shared with the editor."""
    return editor_view(hass, kind.domain)


async def async_read(hass: HomeAssistant, kind: Kind) -> Any | ToolResult:
    """Return what the editor's file holds now, or why it could not be read."""
    try:
        return await _view(hass, kind).read_config(hass)
    except HomeAssistantError as err:
        return error(f"Could not read {kind.file}: {err}. Nothing changed.")


def stored(hass: HomeAssistant, kind: Kind, current: Any, key: str) -> Any:
    """Return the one stored under this key in the file, None if it is not there."""
    # pylint: disable-next=protected-access
    return _view(hass, kind)._get_value(hass, current, key)  # noqa: SLF001


def _write(path: str, current: Any) -> str:
    """Dump the file contents to YAML and write them, the way the editor does.

    Dumped before the file is opened, so a dump that fails leaves the file
    as it was. A big file takes a while to dump, so both run off the event
    loop. Returns the text that is in the file now.
    """
    contents = dump(current)
    write_utf8_file_atomic(path, contents)
    return contents


async def async_until_done[ResultT](
    hass: HomeAssistant, job: Callable[[], ResultT]
) -> ResultT:
    """Do something in the executor, and never leave before it is done.

    Home Assistant cancels a request when it stops, but no thread stops for
    that. Whoever holds a turn or a lock around this keeps it until the disk is
    left alone.
    """
    # Not through Home Assistant: it would cancel this future as well, which
    # then says it is done while the thread still writes.
    working = hass.loop.run_in_executor(None, job)
    cancelled: asyncio.CancelledError | None = None

    while not working.done():
        try:
            await asyncio.wait([working])
        except asyncio.CancelledError as err:
            cancelled = err

    if cancelled is not None:
        # Looked at, or asyncio logs an error that nobody asked about.
        working.exception()
        raise cancelled

    return working.result()


async def async_write(hass: HomeAssistant, kind: Kind, current: Any) -> None:
    """Write the file back, the way the editor's view writes it."""
    contents = await async_until_done(
        hass, partial(_write, hass.config.path(kind.file), current)
    )

    # Whoever reads the file next only has to parse what changed. Without a
    # source there is nothing to compare with, like for a file that is too large.
    snapshot = hass.data.get(_SNAPSHOTS, {}).get(kind)
    if snapshot is not None and snapshot.source is not None:
        snapshot.written = contents


def mutation_lock(hass: HomeAssistant, kind: Kind) -> asyncio.Lock:
    """Return the lock the editor holds while it reads and writes the file."""
    return _view(hass, kind).mutation_lock


def put(hass: HomeAssistant, kind: Kind, current: Any, key: str, config: Any) -> None:
    """Put one in the file contents, the way the editor's view does.

    Except for one thing: that view also gives every other one without an ID
    an ID. Spook changes the one it was asked to change, and leaves the rest.
    """
    others = (
        [item for item in current if CONF_ID not in item]
        if kind.domain != SCRIPT_DOMAIN
        else []
    )
    # pylint: disable-next=protected-access
    _view(hass, kind)._write_value(hass, current, key, config)  # noqa: SLF001
    for item in others:
        item.pop(CONF_ID, None)


def remove(hass: HomeAssistant, kind: Kind, current: Any, key: str) -> None:
    """Take one out of the file contents, the way the editor's view does."""
    # pylint: disable-next=protected-access
    _view(hass, kind)._delete_value(hass, current, key)  # noqa: SLF001


async def async_validate(
    hass: HomeAssistant, kind: Kind, key: str, config: dict[str, Any]
) -> str | None:
    """Return why Home Assistant would not take this, None if it would.

    The checks the editor's view runs before it writes anything, the same
    spook__check_draft holds a draft to.
    """
    return await async_validate_config(hass, kind.domain, key, config)


@dataclass(frozen=True, slots=True)
class Save:
    """One save, worked out and ready to check and write."""

    kind: Kind
    #: The ID it is stored under.
    key: str
    #: What is stored under that ID now, None for a new one.
    before: Any
    #: What it is saved as.
    config: dict[str, Any]

    @property
    def unchanged(self) -> bool:
        """Return whether the file holds this already."""
        return isinstance(self.before, dict) and without_id(self.before) == self.config


class ConfigConflictError(Exception):
    """The stored item changed or disappeared before the write."""


class ConfigStorageError(Exception):
    """The editor file could not be read or written."""


_MAX_SNAPSHOT_CHARACTERS: Final = 2_000_000
# How long a file nobody asks for any more is kept, in seconds.
_KEEPS_SNAPSHOT: Final = 600
# Include escaped and verbatim tags. Only where YAML can start a value:
# exclamations like "Motion!!" and Jinja's inequality operator are common in
# messages and templates. It looks for the exclamation mark first and then at
# what is in front of it, which is ten times as fast in a large file.
_YAML_TAG: Final = re.compile(r"!(?<![^\s\[{,:\ufeff]!)[a-zA-Z%<!]")

# Where an item starts in a dump: `- id: …` in a list, `wake_up:` in a mapping.
# Everything inside an item is indented, and what looks like an item in a text is
# in quotes. Only a list right in a mapping is not indented.
_LIST_ITEM: Final = re.compile(r"^(?=- )", re.MULTILINE)
_MAPPING_ITEM: Final = re.compile(r"^(?=[^ \n])(?!- )", re.MULTILINE)
# The dump makes an anchor for something that two items share.
_ANCHOR: Final = re.compile(r"[&*]id\d")


def _parse_changes(written: str, source: str, parsed: Any) -> Any:
    """Return what was written, parsing only the items that `source` does not have.

    Both are dumps. An item with the same text is the same item. Any other is
    read back, also the one that was just saved: YAML can make something else of
    a value than what went in. None when it cannot be done per item.
    """
    is_list = isinstance(parsed, list)
    start = _LIST_ITEM if is_list else _MAPPING_ITEM
    before, after = start.split(source)[1:], start.split(written)[1:]
    items = parsed if is_list else parsed.items()
    # A long name, or one with a line end, takes two lines: `? name` and `: item`.
    # Then there are more starts than items, never fewer.
    if _ANCHOR.search(source) or len(before) != len(items):
        return None

    # Handed out once, so two items with the same text do not become one.
    known = dict(zip(before, items, strict=True))
    found = [known.pop(text, None) for text in after]
    changed = [text for text, item in zip(after, found, strict=True) if item is None]
    if changed:
        read = parse_yaml("".join(changed))
        if len(read) != len(changed):
            return None
        fresh = iter(read if is_list else read.items())
        found = [next(fresh) if item is None else item for item in found]

    return found if is_list else dict(found)


@dataclass(slots=True)
class _EditorSnapshot:
    """One parsed file per home and kind, shared only by read-only operations."""

    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    source: str | None = None
    parsed: Any = None
    #: Whether Spook wrote `source`. A file from anyone else is parsed whole.
    dumped: bool = False
    #: What Spook wrote to the file last, until it is read back.
    written: str | None = None
    #: Calls off that it is forgotten.
    keep: CALLBACK_TYPE | None = None

    def read(self, path: Path) -> tuple[str | None, Any, bool]:
        """Compare actual text, even for replacements preserving size and mtime."""
        if not path.is_file():
            return None, None, False
        with path.open(encoding="utf-8") as stream:
            text = stream.read(_MAX_SNAPSHOT_CHARACTERS + 1)
        # Let the editor resolve includes, environment variables and other
        # YAML tags afresh. Bound the amount retained for large homes.
        if len(text) > _MAX_SNAPSHOT_CHARACTERS or _YAML_TAG.search(text):
            return None, None, False
        if text == self.source:
            return text, self.parsed, self.dumped

        dumped, parsed = text == self.written, None
        # Garbage collection in the middle of it holds up all of Home Assistant,
        # for up to half a second in a large home.
        with GARBAGE_COLLECTION.paused(), StringIO(text) as stream:
            stream.name = str(path)
            if dumped and self.dumped:
                parsed = _parse_changes(text, self.source, self.parsed)
            if parsed is None:
                parsed = parse_yaml(stream)
        return text, parsed, dumped


_SNAPSHOTS: HassKey[dict[Kind, _EditorSnapshot]] = HassKey("spook_editor_snapshots")


@callback
def _async_snapshot(hass: HomeAssistant, kind: Kind) -> _EditorSnapshot:
    """Return the snapshot of a file, and keep it for a while from now."""
    if (snapshots := hass.data.get(_SNAPSHOTS)) is None:
        snapshots = hass.data[_SNAPSHOTS] = {}
        # From here, and not while Spook sets up: an older Home Assistant
        # cannot load this module, and Spook runs there too.
        for entry in hass.config_entries.async_loaded_entries(DOMAIN):
            entry.async_on_unload(partial(async_forget_snapshots, hass))

    snapshot = snapshots.setdefault(kind, _EditorSnapshot())
    if snapshot.keep is not None:
        snapshot.keep()

    @callback
    def forget(_: datetime) -> None:
        """Let go of it. Whoever still reads it has it in hand."""
        snapshots.pop(kind, None)

    snapshot.keep = async_call_later(
        hass, _KEEPS_SNAPSHOT, HassJob(forget, cancel_on_shutdown=True)
    )
    return snapshot


@callback
def async_forget_snapshots(hass: HomeAssistant) -> None:
    """Let go of every file, once Spook is gone and nobody asks for one."""
    for snapshot in hass.data.pop(_SNAPSHOTS, {}).values():
        if snapshot.keep is not None:
            snapshot.keep()


async def async_current(
    hass: HomeAssistant, kind: Kind, *, snapshot: bool = False
) -> Any:
    """Read the editor file. Mutations always go through the editor view.

    A `snapshot` is shared with everybody else who reads the file: only look at
    it, and copy what you change. A copy of a large file for everybody who asks
    is what makes a list of names slow.
    """
    if snapshot:
        cache = _async_snapshot(hass, kind)
        async with cache.lock:
            try:
                # A cancelled executor job must never publish an older snapshot.
                read = await hass.async_add_executor_job(
                    cache.read, Path(hass.config.path(kind.file))
                )
                cache.source, cache.parsed, cache.dumped = read
                if cache.source in (None, cache.written):
                    cache.written = None
            except (OSError, UnicodeError, HomeAssistantError) as err:
                message = f"Could not read {kind.file}: {err}. Nothing changed."
                raise ConfigStorageError(message) from err
            if cache.source is not None:
                return cache.parsed or ({} if kind.domain == SCRIPT_DOMAIN else [])
    current = await async_read(hass, kind)
    if isinstance(current, ToolResult):
        raise ConfigStorageError(current.data["error"])
    return current


async def async_current_to_change(hass: HomeAssistant, kind: Kind) -> Any:
    """Read the editor file to put one item in it, or to take one out.

    Only the list or mapping around the items is a copy. The view replaces an
    item as a whole and leaves the others alone, except that it gives an ID to
    those without one. Then nothing of it is shared.
    """
    current = await async_current(hass, kind, snapshot=True)
    if isinstance(current, list) and any(
        isinstance(item, dict) and CONF_ID not in item for item in current
    ):
        return await async_current(hass, kind)
    return copy(current)


async def async_commit(
    hass: HomeAssistant,
    save: Save,
    *,
    guard: Callable[[Any], None] | None = None,
) -> None:
    """Apply one change to the latest file while holding the editor's lock."""
    kind = save.kind
    async with mutation_lock(hass, kind):
        current = await async_current_to_change(hass, kind)
        if guard is not None:
            guard(current)
        if stored(hass, kind, current, save.key) != save.before:
            raise ConfigConflictError
        put(hass, kind, current, save.key, save.config)
        try:
            await async_write(hass, kind, current)
        except (HomeAssistantError, OSError) as err:
            message = f"Could not write {kind.file}: {err}. Nothing was saved."
            raise ConfigStorageError(message) from err
        note_config_write(hass, kind, save.key, save.before, current)


def note_config_write(
    hass: HomeAssistant, kind: Kind, key: str, before: Any, current: Any
) -> None:
    """Remember who wrote this one, after `current` was written to the file."""
    after = stored(hass, kind, current, key)
    # What has no revision never opens in an editor that could ask about it.
    with suppress(InvalidDraftError):
        note_write(
            hass,
            config_revision(kind.domain, key, before) if before is not None else None,
            config_revision(kind.domain, key, after),
        )


def new_key(kind: Kind, config: dict[str, Any]) -> str | None:
    """Return the ID a new one is stored under, None if it cannot have one.

    An automation and a scene get a number, like the editor gives them. A
    script is stored by its object ID, made from its alias like the editor
    does, so a script without an alias cannot be made here.
    """
    if kind.domain != SCRIPT_DOMAIN:
        return str(int(time.time() * 1000))
    if not isinstance(alias := config.get("alias"), str) or not alias.strip():
        return None
    return slugify(alias)


def entity_id_of(hass: HomeAssistant, kind: Kind, key: str) -> str | None:
    """Return the entity of the one stored under this key, if there is one."""
    return er.async_get(hass).async_get_entity_id(kind.domain, kind.platform, key)


def domain_of(entity_id: str) -> str | None:
    """Return the kind an entity ID is of, None if it is none of them."""
    try:
        domain = split_entity_id(entity_id)[0]
    except ValueError:
        return None
    return domain if domain in KINDS else None


def _relative(file: str, config_dir: str) -> str:
    """Return a file the way a person finds it: from the configuration folder."""
    try:
        return str(PurePath(file).relative_to(config_dir))
    except ValueError:
        return file


async def async_where_written(hass: HomeAssistant, kind: Kind, key: str) -> str:
    """Return where the one stored under this key is written by hand.

    Read from the configuration Home Assistant itself loads, packages and
    includes and all, which remembers the file and line of everything in it.
    """
    try:
        config = await async_hass_config_yaml(hass)
    except HomeAssistantError:
        return "in YAML Home Assistant could not read just now"

    for _, block in config_per_platform(config, kind.domain):
        # Scripts are a mapping by their object ID, the others a list.
        items = (
            block.items()
            if kind.domain == SCRIPT_DOMAIN and isinstance(block, dict)
            else [(block.get(CONF_ID), block)]
            if isinstance(block, dict)
            else []
        )
        for item_key, item in items:
            if item_key != key or not (file := getattr(item, "__config_file__", None)):
                continue
            where = _relative(file, hass.config.config_dir)
            if (line := getattr(item, "__line__", None)) is not None:
                return f"in {where}, line {line}"
            return f"in {where}"

    return "in YAML, in a file Home Assistant does not say"


async def async_stored_key(
    hass: HomeAssistant, kind: Kind, entity_id: str, current: Any
) -> str | ToolResult:
    """Return the ID an entity is stored under in the editor's file.

    Or why it is not there, saying only what Home Assistant knows: there is
    no such entity, another integration provides it, or it is written by
    hand, and then where.
    """
    entry = er.async_get(hass).async_get(entity_id)
    if entry is None:
        return _without_registry_entry(hass, kind, entity_id)

    if entry.platform != kind.platform:
        return error(
            f"{entity_id} comes from the {entry.platform} integration, not "
            f"from the {kind.domain} editor. Only that integration changes "
            "it. Nothing changed."
        )

    if stored(hass, kind, current, entry.unique_id) is None:
        where = await async_where_written(hass, kind, entry.unique_id)
        return hand_written(entity_id, where)
    return entry.unique_id


def _without_registry_entry(
    hass: HomeAssistant, kind: Kind, entity_id: str
) -> ToolResult:
    """Return why an entity without a registry entry is not changed here.

    Without a unique ID it is not one the editor made. A scene can also be
    made by `scene.create`, which leaves no trace of where it came from, so
    that is said as one of two, not as fact.
    """
    if hass.states.get(entity_id) is None:
        return error(f"There is no {kind.domain} {entity_id}. Nothing changed.")

    if kind.domain == SCENE_DOMAIN:
        return error(
            f"{entity_id} has no ID, so the editor did not make it. Either it "
            "was made with scene.create, and is gone after a restart, or it "
            "is written by hand in YAML without an ID. Home Assistant does "
            "not say which. Spook leaves both alone. Nothing changed."
        )
    return hand_written(
        entity_id,
        "without an ID, in configuration.yaml or a file it includes "
        "(Home Assistant does not say which)",
    )


def hand_written(entity_id: str, where: str) -> ToolResult:
    """Return why a hand-written one is left alone, and where it is."""
    return error(
        f"{entity_id} is written by hand, {where}. Spook leaves hand-written "
        "YAML alone: only that file changes it, and a reload then picks it "
        "up. Nothing changed."
    )


async def async_as_run(
    hass: HomeAssistant, kind: Kind, key: str, config: dict[str, Any]
) -> tuple[dict[str, Any], str | None]:
    """Return the configuration the way it runs, and the blueprint it is from.

    One made from a blueprint holds only the blueprint and its inputs, no
    steps of its own to check. Home Assistant's validation fills them in,
    the way it does when it loads one. Anything else, or one that does not
    validate, is returned as it is.
    """
    view = _view(hass, kind)
    if view.data_validator is None or not is_blueprint_instance_config(config):
        return config, None

    try:
        validated = await view.data_validator(hass, key, config)
    except probatio.Invalid, HomeAssistantError:
        return config, None

    if not isinstance(filled_in := getattr(validated, "raw_config", None), dict):
        return config, None
    return filled_in, config[CONF_USE_BLUEPRINT][CONF_PATH]


async def async_new_findings(
    hass: HomeAssistant, kind: Kind, key: str, before: Any, after: dict[str, Any]
) -> dict[str, list[Any]] | ToolResult:
    """Return what the new configuration names that does not exist.

    With the reference check spook__check_draft runs, the way the repairs look
    at a saved one. Only what is new: a ghost it had already is not the
    caller's doing. One made from a blueprint is checked filled in, while
    the file keeps it the way it was given.
    """
    after, blueprint = await async_as_run(hass, kind, key, after)
    try:
        found = await async_check_draft(hass, kind.domain, after, blueprint=blueprint)
    except DraftError as err:
        return error(f"{err}. Nothing was saved.")

    # What is stored now may not validate at all: that is what the save may
    # be fixing. It then had no references worth holding against the fix.
    had: dict[str, list[str]] = {}
    if isinstance(before, dict):
        # A copy: validating the steps rewrites an old `service` to `action`
        # in place. Done to what was read, that read would no longer match
        # the file, and the save would be refused as changed meanwhile.
        before, blueprint = await async_as_run(hass, kind, key, deepcopy(before))
        with suppress(DraftError):
            had = await async_check_draft(
                hass, kind.domain, before, blueprint=blueprint
            )

    return await async_only_new(hass, found, had)


def _blueprint_of(config: Any) -> str | None:
    """Return the path of the blueprint a config is made from, if any."""
    if isinstance(config, dict) and is_blueprint_instance_config(config):
        return str(config[CONF_USE_BLUEPRINT][CONF_PATH])
    return None


def _running(hass: HomeAssistant, kind: Kind, key: str) -> Any | None:
    """Return the automation or script running for this key, if there is one."""
    if (entity_id := entity_id_of(hass, kind, key)) is None:
        return None
    if (component := hass.data.get(DATA_INSTANCES, {}).get(kind.domain)) is None:
        return None
    return component.get_entity(entity_id)


async def _async_follow_blueprint(
    hass: HomeAssistant, kind: Kind, key: str, saved: dict[str, Any]
) -> None:
    """Have the running one come from where the saved one comes from.

    Home Assistant keeps one running on a reload when what it runs did not
    change. Taking control of a blueprint, saving its blueprint config back,
    or moving it to another blueprint that fills in the same, changes only
    where it comes from: kept as it was, it would still count as made from
    the blueprint it was, until a restart, and a delete of a blueprint would
    be let through or refused for the wrong one. So the one kept running is
    told, the way Home Assistant tells a new one: by its blueprint inputs.
    Nothing else of it changes. It stays on or off, keeps running what it
    runs, and a reload that failed leaves it alone.
    """
    if kind.domain == SCENE_DOMAIN or (entity := _running(hass, kind, key)) is None:
        return

    # Compared with what runs, not with what the file held: that is what
    # Home Assistant counts a blueprint's users by.
    if entity.referenced_blueprint == (wanted := _blueprint_of(saved)):
        return

    inputs: dict[str, Any] | None = None
    if wanted is not None:
        if (blueprints := hass.data.get(BLUEPRINT_DOMAIN, {}).get(kind.domain)) is None:
            return
        try:
            filled_in = await blueprints.async_inputs_from_config(deepcopy(saved))
        except HomeAssistantError:
            return
        inputs = filled_in.config_with_inputs

    # The editor's lock is let go before the reload, so a newer save can
    # have landed, and loaded, since. Only while the file still holds what
    # was saved is it the saved one that runs. Under the lock, with nothing
    # awaited between the look and the change, no save lands in between.
    async with mutation_lock(hass, kind):
        current = await async_read(hass, kind)
        if not isinstance(current, dict | list) or not isinstance(
            now := stored(hass, kind, current, key), dict
        ):
            return
        if without_id(now) != without_id(saved):
            return
        if (entity := _running(hass, kind, key)) is not None:
            async_set_raw_blueprint_inputs(entity, inputs)


async def async_reload(
    hass: HomeAssistant,
    kind: Kind,
    key: str,
    context: Context,
    *,
    saved: dict[str, Any] | None = None,
) -> None:
    """Reload what changed, the way the editor's view does after a save.

    Waited for, unlike the view, to say whether it loaded. Given what was
    saved, one kept running that now comes from another blueprint, or
    from none, is told so. Without it, like after a reference fix that
    cannot move one to another blueprint, Home Assistant's own reload
    decides alone.
    """
    data = {CONF_ID: key} if kind.domain == AUTOMATION_DOMAIN else {}
    await hass.services.async_call(
        kind.domain, SERVICE_RELOAD, data, blocking=True, context=context
    )

    if saved is not None:
        await _async_follow_blueprint(hass, kind, key, saved)


def load_error(hass: HomeAssistant, kind: Kind, entity_id: str) -> str | None:
    """Return why Home Assistant could not set this one up, if it says.

    An automation or script that does not validate is set up unavailable,
    with a repair issue of Home Assistant's own that holds the error.
    """
    for (domain, _), issue in ir.async_get(hass).issues.items():
        placeholders = issue.translation_placeholders or {}
        if (
            domain == kind.domain
            and issue.active
            and placeholders.get("entity_id") == entity_id
            and "error" in placeholders
        ):
            # The error can quote a template of it, and what it read.
            return safe_error_message(str(placeholders["error"]))
    return None


def loaded(hass: HomeAssistant, kind: Kind, key: str) -> dict[str, Any]:
    """Return whether the one under this key runs now, and if not, why not."""
    if (entity_id := entity_id_of(hass, kind, key)) is None:
        return {
            "loaded": False,
            "load_error": (
                f"Home Assistant did not set it up. Check that "
                f"configuration.yaml includes {kind.file} under "
                f"'{kind.domain}:', and the log."
            ),
        }

    state = hass.states.get(entity_id)
    answer: dict[str, Any] = {
        "entity_id": entity_id,
        "state": state.state if state is not None else None,
        "loaded": state is not None and state.state != STATE_UNAVAILABLE,
    }
    if not answer["loaded"]:
        answer["load_error"] = load_error(hass, kind, entity_id) or (
            "Home Assistant did not say why. Check the log."
        )
    return answer


async def async_used_by(
    hass: HomeAssistant,
    entity_id: str,
    *,
    unreadable_dashboards: set[str] | None = None,
) -> list[dict[str, str]]:
    """Return what uses this one, the way spook__find_usages finds it.

    A script is used as an entity and as an action, `script.wake_up` both.
    What it uses itself, like an automation turning itself off, goes with it.
    Given `unreadable_dashboards`, the URL path of a dashboard that would not
    load goes in it, so whoever asked can say it was not read.
    """
    used_by: dict[tuple[str, str], dict[str, str]] = {}
    for usage in await async_find_usages(
        hass,
        entity_id,
        reference_types_for(entity_id),
        unreadable_dashboards=unreadable_dashboards,
    ):
        if usage.id != entity_id:
            used_by.setdefault((usage.kind, usage.id), usage.as_dict())
    return list(used_by.values())
