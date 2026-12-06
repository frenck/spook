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
from copy import deepcopy
from dataclasses import dataclass
import inspect
import json
from pathlib import PurePath
import time
from typing import TYPE_CHECKING, Any, Final

import probatio

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.automation.config import (
    async_validate_config_item as async_validate_automation,
)
from homeassistant.components.blueprint import (
    CONF_USE_BLUEPRINT,
    DOMAIN as BLUEPRINT_DOMAIN,
    is_blueprint_instance_config,
)
from homeassistant.components.config.automation import EditAutomationConfigView
from homeassistant.components.config.scene import EditSceneConfigView
from homeassistant.components.config.script import EditScriptConfigView
from homeassistant.components.config.view import BaseEditConfigView
from homeassistant.components.scene import DOMAIN as SCENE_DOMAIN
from homeassistant.components.script import DOMAIN as SCRIPT_DOMAIN
from homeassistant.components.script.config import (
    async_validate_config_item as async_validate_script,
)
from homeassistant.config import (
    AUTOMATION_CONFIG_PATH,
    SCENE_CONFIG_PATH,
    SCRIPT_CONFIG_PATH,
    async_hass_config_yaml,
    config_per_platform,
)
from homeassistant.const import CONF_ID, CONF_PATH, SERVICE_RELOAD, STATE_UNAVAILABLE
from homeassistant.core import DOMAIN as HOMEASSISTANT_DOMAIN, split_entity_id
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import (
    config_validation as cv,
    entity_registry as er,
    issue_registry as ir,
)
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.json import JSONEncoder
from homeassistant.util import slugify
from homeassistant.util.file import write_utf8_file_atomic
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.yaml import dump

# Home Assistant Core 2027.1 renamed the scene editor's schema, and made it
# turn down a platform config or a list of scenes. Before, it is the scene
# platform schema itself. Can go once Spook requires Core 2027.1 or later.
try:
    from homeassistant.components.config.scene import SCENE_SCHEMA
except ImportError:
    from homeassistant.components.config.scene import (
        PLATFORM_SCHEMA as SCENE_SCHEMA,
    )

from .core_compat import async_set_raw_blueprint_inputs
from .draft_checking import DraftError, async_check_draft
from .draft_findings import async_only_new
from .llm_tools import error
from .trace_errors import safe_error_message
from .usage_finding import async_find_usages, reference_types_for

if TYPE_CHECKING:
    from homeassistant.core import Context, HomeAssistant
    from homeassistant.helpers.llm import ToolResult

KINDS: Final = (AUTOMATION_DOMAIN, SCRIPT_DOMAIN, SCENE_DOMAIN)

SAVE_ANYWAY_DESCRIPTION: Final = (
    "Save even though the check found something that does not exist. Only "
    "when the person said so."
)

# Past this, a configuration as it was is not handed back to save again:
# the same cap Spook's diagnostics hand over by.
_BEFORE_CHARACTERS: Final = 20_000

_WRITING: HassKey[asyncio.Lock] = HassKey("spook_config_writing")
_VIEWS: HassKey[dict[str, BaseEditConfigView[Any]]] = HassKey("spook_config_views")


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


def registered_view(hass: HomeAssistant, kind: Kind) -> BaseEditConfigView[Any] | None:
    """Return the view the config integration registered for this kind.

    Home Assistant keeps no reference to it but the route it serves: its
    handler is a closure over the view. Read with `inspect`, which is what
    reading a closure is for, and only taken when it is the editor's view.
    """
    if (http := getattr(hass, "http", None)) is None:
        return None

    url = f"/api/config/{kind.domain}/config/{{config_key}}"
    for route in http.app.router.routes():
        if route.method != "POST" or route.resource is None:
            continue
        if route.resource.canonical != url:
            continue
        with suppress(TypeError):
            view = inspect.getclosurevars(route.handler).nonlocals.get("view")
            if isinstance(view, BaseEditConfigView):
                return view
    return None


def _view(hass: HomeAssistant, kind: Kind) -> BaseEditConfigView[Any]:
    """Return the editor's view for this kind.

    The one the config integration registered, so its lock is shared with
    the editor. Without the config integration there is no editor to share
    it with, and a view set up the way it would be does the same work.
    """
    if (view := registered_view(hass, kind)) is not None:
        return view

    views = hass.data.setdefault(_VIEWS, {})
    if (view := views.get(kind.domain)) is not None:
        return view

    if kind.domain == AUTOMATION_DOMAIN:
        view = EditAutomationConfigView(
            AUTOMATION_DOMAIN,
            "config",
            AUTOMATION_CONFIG_PATH,
            cv.string,
            data_validator=async_validate_automation,
        )
    elif kind.domain == SCRIPT_DOMAIN:
        view = EditScriptConfigView(
            SCRIPT_DOMAIN,
            "config",
            SCRIPT_CONFIG_PATH,
            cv.slug,
            data_validator=async_validate_script,
        )
    else:
        view = EditSceneConfigView(
            SCENE_DOMAIN,
            "config",
            SCENE_CONFIG_PATH,
            cv.string,
            data_schema=SCENE_SCHEMA,
        )

    views[kind.domain] = view
    return view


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


def _write(path: str, current: Any) -> None:
    """Dump the file contents to YAML and write them, the way the editor does.

    Dumped before the file is opened, so a dump that fails leaves the file
    as it was. A big file takes a while to dump, so both run off the event
    loop.
    """
    contents = dump(current)
    write_utf8_file_atomic(path, contents)


async def async_write(hass: HomeAssistant, kind: Kind, current: Any) -> None:
    """Write the file back, the way the editor's view writes it."""
    await hass.async_add_executor_job(_write, hass.config.path(kind.file), current)


def mutation_lock(hass: HomeAssistant, kind: Kind) -> asyncio.Lock:
    """Return the lock the editor holds while it reads and writes the file."""
    return _view(hass, kind).mutation_lock


def put(hass: HomeAssistant, kind: Kind, current: Any, key: str, config: Any) -> None:
    """Put one in the file contents, the way the editor's view does."""
    # pylint: disable-next=protected-access
    _view(hass, kind)._write_value(hass, current, key, config)  # noqa: SLF001


def remove(hass: HomeAssistant, kind: Kind, current: Any, key: str) -> None:
    """Take one out of the file contents, the way the editor's view does."""
    # pylint: disable-next=protected-access
    _view(hass, kind)._delete_value(hass, current, key)  # noqa: SLF001


async def async_validate(
    hass: HomeAssistant, kind: Kind, key: str, config: dict[str, Any]
) -> str | None:
    """Return why Home Assistant would not take this, None if it would.

    The checks the editor's view runs before it writes anything.
    """
    view = _view(hass, kind)
    try:
        view.key_schema(key)
        if view.data_validator is not None:
            await view.data_validator(hass, key, config)
        elif view.data_schema is not None:
            view.data_schema(config)
    except (probatio.Invalid, HomeAssistantError) as err:
        return str(err)
    return None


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
