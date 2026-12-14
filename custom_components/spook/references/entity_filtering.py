"""Spook - Your homie. Entity, registry, and template filtering helpers."""

from __future__ import annotations

from dataclasses import dataclass
import re
from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components import automation, script
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import (
    CONF_CHOOSE,
    CONF_DEFAULT,
    CONF_ELSE,
    CONF_ENABLED,
    CONF_PARALLEL,
    CONF_REPEAT,
    CONF_SEQUENCE,
    CONF_SERVICE,
    CONF_SERVICE_DATA,
    CONF_SERVICE_DATA_TEMPLATE,
    CONF_SERVICE_TEMPLATE,
    CONF_THEN,
    ENTITY_MATCH_ALL,
    ENTITY_MATCH_NONE,
    EVENT_COMPONENT_LOADED,
    EVENT_HOMEASSISTANT_START,
    EVENT_STATE_CHANGED,
    Platform,
)
from homeassistant.core import (
    callback,
    valid_entity_id,
)
from homeassistant.helpers import (
    area_registry as ar,
    config_validation as cv,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.template.helpers import resolve_area_id
from homeassistant.util.hass_dict import HassKey

from ..base.configuration_cache import per_configuration, reading_for
from ..base.core_compat import async_get_child_device_ids, async_get_device_entries
from ..base.listeners import async_listen_once_tracked
from ..const import LOGGER
from .entity_renames import async_get_entity_renames

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Mapping, Sequence

    from homeassistant.core import Event, HomeAssistant


# Entity domains whose missing entities are left alone when filtering unknown
# entities. A group or a device tracker can be made on the fly: `group.set`
# and `device_tracker.see` do it, and so do Node-RED, AppDaemon and Python
# scripts setting a state. A reference to one that does not exist yet is not
# necessarily broken.
#
# Unless there is evidence it existed and is gone: Home Assistant deleted it,
# or Spook saw it being renamed. Then it is reported like any other entity,
# see `REPORTED_WHEN_GONE_DOMAINS`. Notifications are never reported, evidence
# or not: Home Assistant does not give a notification a state any more, so a
# reference to one names nothing either way.
#
# Scenes used to be in here as well. They are not any more: a scene created by
# an action is found by scanning for `scene.create` instead. That does not work
# for groups and trackers, as too much of what makes those is outside of
# anything Spook can read.
IGNORED_ENTITY_DOMAINS = (
    "device_tracker.",
    "group.",
    "persistent_notification.",
)

# Of the domains above, those reported after all once they are gone on record,
# see `async_is_gone_on_record`.
REPORTED_WHEN_GONE_DOMAINS = (
    "device_tracker.",
    "group.",
)

# Where a config entry is while Home Assistant still tries to set it up: in
# between attempts, and during one. An entry that keeps retrying goes from
# one to the other and back on every attempt. Leaving the attempt out would
# have a look that lands in the middle of one report what the moments around
# it do not, and nothing would come along to take that back. A very first
# attempt counts as well: wherever it ends up, loaded or failed, is a change
# the repairs look again for, see `_config_entry_fingerprint`.
SETTING_UP_STATES = frozenset(
    {ConfigEntryState.SETUP_RETRY, ConfigEntryState.SETUP_IN_PROGRESS}
)

# The domains a plain value has to be in to be taken for an entity ID, past
# the ones of the entity platforms: integrations with entities of their own.
ADDITIONAL_DOMAINS = [
    "alert",
    "automation",
    "counter",
    "group",
    "input_boolean",
    "input_button",
    "input_datetime",
    "input_number",
    "input_select",
    "input_text",
    "person",
    "plant",
    "proximity",
    "schedule",
    "script",
    "sun",
    "tag",
    "timer",
    "zone",
]

KNOWN_DOMAINS = [platform.value for platform in Platform] + ADDITIONAL_DOMAINS

# Core's own pattern of an entity ID (`homeassistant/core.py`), with the
# domain narrowed down to the known ones.
_OBJECT_ID = r"(?!_)[\da-z_]+(?<!_)"
_DOMAIN = r"(?:" + "|".join(KNOWN_DOMAINS) + r")"
ENTITY_ID_PATTERN = _DOMAIN + r"\." + _OBJECT_ID

# The keys that hold the name of a file, in the data of an action. Every
# action of Home Assistant that takes a `filename` means a file by it, and
# the `content_id` of an attachment (`smtp.send_message`) is often named
# after one. `doorbell.jpg` is shaped like an entity ID, and `camera.jpg`
# even has the domain of one. The key tells them apart, the extension does
# not: an entity may well be called `sensor.pdf`.
KEYS_NAMING_A_FILE = frozenset({"content_id", "filename"})

# `scene.create` builds a scene at runtime, named after its `scene_id`.
_SCENE_CREATE_ACTIONS = ("scene.create",)
_CONF_SCENE_ID = "scene_id"

# Placeholders Home Assistant keeps for configurations it could not validate.
_UNAVAILABLE_ENTITY_CLASSES = (
    automation.UnavailableAutomationEntity,
    script.UnavailableScriptEntity,
)

# Home Assistant's legacy time_date platform can create these entity IDs without
# entity-registry entries. Treat them as known so references to configured
# time/date sensors are not reported as unknown when they are not in the state
# machine during an inspection.
KNOWN_TIME_DATE_ENTITY_IDS = {
    "sensor.time",
    "sensor.date",
    "sensor.date_time",
    "sensor.date_time_utc",
    "sensor.date_time_iso",
    "sensor.time_date",
    "sensor.time_utc",
}


@dataclass
class EntityIDsCache:
    """Per Home Assistant instance cache of all known entity IDs."""

    entity_ids: set[str] | None = None
    entity_ids_by_domain: dict[str, list[str]] | None = None
    # The scenes automations and scripts create, and the configurations that
    # was read from: the answer holds for as long as those are the very same.
    created_scene_ids: frozenset[str] = frozenset()
    created_scenes_read_from: tuple[dict[str, Any], ...] | None = None
    rename_suggestions: dict[str, str | None] | None = None
    deleted_entities: dict[str, er.DeletedRegistryEntry] | None = None
    unsubscribe: Callable[[], None] | None = None


DATA_ALL_ENTITY_IDS_CACHE: HassKey[EntityIDsCache] = HassKey(
    "spook_all_entity_ids_cache",
)


@callback
def _async_get_cache(hass: HomeAssistant) -> EntityIDsCache:
    """Return the entity IDs cache container for this instance."""
    if DATA_ALL_ENTITY_IDS_CACHE not in hass.data:
        hass.data[DATA_ALL_ENTITY_IDS_CACHE] = EntityIDsCache()
    return hass.data[DATA_ALL_ENTITY_IDS_CACHE]


@callback
def _forget_rename_suggestions_in(cache: EntityIDsCache, domain: str) -> None:
    """Forget the rename suggestions for unknown entities in one domain.

    A suggestion is only ever drawn from the unknown entity's own domain, so
    an entity coming or going in another one cannot change it. A house with
    an integration still adding sensors keeps its suggestions for lights,
    scripts and everything else.
    """
    if (suggestions := cache.rename_suggestions) is None:
        return

    for entity_id in [
        entity_id
        for entity_id in suggestions
        if entity_id.lower().split(".", 1)[0] == domain
    ]:
        del suggestions[entity_id]


def async_setup_all_entity_ids_cache_invalidation(
    hass: HomeAssistant,
) -> Callable[[], None]:
    """Set up event listeners to invalidate the all_entity_ids cache.

    Returns a callable to unsubscribe the listeners.
    """
    cache = _async_get_cache(hass)

    if cache.unsubscribe is not None:
        LOGGER.debug(
            "Spook's entity ID cache invalidation already set up. Skipping.",
        )
        return cache.unsubscribe

    LOGGER.debug("Setting up Spook's all_entity_ids cache invalidation listeners.")

    @callback
    def _clear_cache(*_args: Any) -> None:
        """Clear the cached set of all entity IDs."""
        LOGGER.debug("Clearing all_entity_ids cache.")
        cache.entity_ids = None
        cache.entity_ids_by_domain = None

    @callback
    def _clear_cache_and_suggestions(*_args: Any) -> None:
        """Clear the entity IDs and the rename suggestions worked out from them.

        Kept apart from `_clear_cache` because the two cost wildly different
        amounts to rebuild. The entity IDs are a couple of set unions. A
        suggestion is a fuzzy comparison against every entity in its domain,
        and there is one per broken reference in the house, so throwing them
        away is tens of seconds of solid work on a large installation. #1667.
        """
        _clear_cache()
        cache.rename_suggestions = None
        cache.deleted_entities = None

    @callback
    def _state_entity_changed(event_data: Mapping[str, Any]) -> bool:
        """Return if a state was added or removed."""
        return (
            event_data.get("old_state") is None or event_data.get("new_state") is None
        )

    @callback
    def _registry_updated(event: Event[er.EventEntityRegistryUpdatedData]) -> None:
        """Handle a registry entry being created, removed or changed.

        The suggestions only go when the pool they were drawn from moves:
        an entity registered, unregistered, or renamed. Registry entries are
        written for plenty of other reasons (an icon, a category, a device
        being reassigned), and none of those change what an entity is called.
        And then only those in its domain: a rename cannot change the domain,
        Home Assistant refuses that.
        """
        data = event.data
        _clear_cache()

        if data["action"] == "update" and "entity_id" not in data["changes"]:
            return

        cache.deleted_entities = None
        _forget_rename_suggestions_in(cache, data["entity_id"].split(".", 1)[0])

    # Listen for entity registry updates
    unsub_registry_update = hass.bus.async_listen(
        er.EVENT_ENTITY_REGISTRY_UPDATED, _registry_updated
    )
    # Listen for Home Assistant start to ensure cache is clear then
    unsub_hass_start = async_listen_once_tracked(
        hass, EVENT_HOMEASSISTANT_START, _clear_cache_and_suggestions
    )
    # Listen for components loading. The suggestions are left standing: a
    # component loading does not name anything itself. Whatever entities it
    # brings register, which is handled above, or arrive as states only, which
    # is handled below. Throwing them all away here had the next inspection
    # work every one of them out again, for every integration still loading
    # after a start. #1898.
    unsub_component_loaded = hass.bus.async_listen(EVENT_COMPONENT_LOADED, _clear_cache)
    # Listen for state-only entities being added or removed. The suggestions
    # are left standing here: an entity arriving or leaving the state machine
    # without touching the registry is the noisiest event in the house, and a
    # suggestion that is a few minutes out of date is a sentence in an issue
    # description, not a wrong answer about what is missing.
    unsub_state_changed = hass.bus.async_listen(
        EVENT_STATE_CHANGED,
        _clear_cache,
        event_filter=_state_entity_changed,
    )

    # Perform an initial clear, just in case.
    _clear_cache_and_suggestions()

    def _unsubscribe_listeners() -> None:
        LOGGER.debug(
            "Unsubscribing from Spook's all_entity_ids cache invalidation listeners.",
        )
        unsub_registry_update()
        unsub_hass_start()
        unsub_component_loaded()
        unsub_state_changed()
        _clear_cache_and_suggestions()
        cache.unsubscribe = None  # Mark as unsubscribed

    cache.unsubscribe = _unsubscribe_listeners
    return _unsubscribe_listeners


def _find_created_scene_ids(config: Any) -> set[str]:
    """Find scene IDs a configuration creates, at any nesting depth.

    Walks arbitrary nesting rather than the script grammar, because a
    ``scene.create`` step is recognizable on its own and can sit inside any
    branch, repeat or parallel block.
    """
    scene_ids: set[str] = set()

    if isinstance(config, list):
        for item in config:
            scene_ids |= _find_created_scene_ids(item)
        return scene_ids

    if not isinstance(config, dict):
        return scene_ids

    if config.get(CONF_ENABLED) is False:
        return scene_ids

    if config.get("action", config.get(CONF_SERVICE)) in _SCENE_CREATE_ACTIONS:
        # This walks raw configuration, where the legacy `data_template` key
        # has not been folded into `data` yet. Home Assistant accepts both and
        # merges them, so read both rather than preferring one.
        data = {
            key: value
            for payload in (
                config.get(CONF_SERVICE_DATA),
                config.get(CONF_SERVICE_DATA_TEMPLATE),
            )
            if isinstance(payload, dict)
            for key, value in payload.items()
        }
        if data:
            scene_id = data.get(_CONF_SCENE_ID)
            # A templated scene_id cannot be resolved, so it is left alone and
            # the scene it builds stays reportable.
            if isinstance(scene_id, str) and scene_id:
                scene_ids.add(f"{Platform.SCENE}.{scene_id}")

    for value in config.values():
        if isinstance(value, (dict, list)):
            scene_ids |= _find_created_scene_ids(value)

    return scene_ids


def scene_ids_created_in(config: Any) -> set[str]:
    """Return the scene entity IDs a configuration creates with `scene.create`.

    For a configuration that is not an automation or a script, like a template
    entity whose actions build a scene. Those are not in the scenes
    `async_get_created_scene_ids` knows about.
    """
    return _find_created_scene_ids(config)


@per_configuration
def _scene_ids_created_by(config: dict[str, Any]) -> frozenset[str]:
    """Return the scene IDs one automation or script creates.

    Remembered per configuration, so this follows a reload by itself: Home
    Assistant keeps the configuration of an automation that did not change,
    and hands a changed one a new one. Frozen, because what is remembered is
    shared with whoever asks next.
    """
    return frozenset(_find_created_scene_ids(config))


@callback
def async_get_created_scene_ids(hass: HomeAssistant) -> set[str]:
    """Return scene entity IDs that configured actions create at runtime.

    ``scene.create`` builds a scene while an automation or script runs, so
    nothing in the registry knows about it until then, and after a restart it
    is gone again until the action runs once more. Referencing one is not a
    broken reference, so collect them and treat them as known.

    Not cached with the entity IDs. A reload that adds or removes a
    `scene.create` adds or removes no entity, so nothing would tell that
    cache. What tells is the configuration itself: Home Assistant keeps the
    one of an automation that did not change, and hands a changed one a new
    one. So the answer is kept for as long as every configuration is still
    the very same, which is cheap to see, and this is asked a lot: once for
    every issue that is written.
    """
    configured: list[tuple[Any, dict[str, Any]]] = []
    instances = hass.data.get(DATA_INSTANCES, {})

    for domain in (automation.DOMAIN, script.DOMAIN):
        if (entity_component := instances.get(domain)) is None:
            continue

        for entity in entity_component.entities:
            if isinstance(entity, _UNAVAILABLE_ENTITY_CLASSES):
                # Kept around for a configuration Home Assistant rejected.
                # It cannot run, so it creates nothing.
                continue

            raw_config = getattr(entity, "raw_config", None)
            if isinstance(raw_config, dict):
                configured.append((entity, raw_config))

    cache = _async_get_cache(hass)
    read_from = cache.created_scenes_read_from
    if (
        read_from is not None
        and len(read_from) == len(configured)
        and all(
            raw_config is known
            for (_, raw_config), known in zip(configured, read_from, strict=True)
        )
    ):
        return set(cache.created_scene_ids)

    scene_ids: set[str] = set()
    for entity, raw_config in configured:
        # Kept with the automation or script it was read from, so a
        # reload that drops one drops what was read from it too.
        with reading_for(entity):
            scene_ids |= _scene_ids_created_by(raw_config)

    cache.created_scene_ids = frozenset(scene_ids)
    cache.created_scenes_read_from = tuple(raw_config for _, raw_config in configured)

    return scene_ids


@callback
def _async_get_existing_entity_ids(hass: HomeAssistant) -> set[str]:
    """Return the cached entity IDs that exist, without the created scenes.

    The cache itself, not a copy: whoever asks here reads it and never
    changes it.
    """
    cache = _async_get_cache(hass)

    if (entity_ids := cache.entity_ids) is None:
        LOGGER.debug(
            "Spook's all_entity_ids cache is empty, populating...",
        )
        entity_registry = er.async_get(hass)
        entity_ids_from_registry = {
            entity.entity_id for entity in entity_registry.entities.values()
        }
        entity_ids_from_states = hass.states.async_entity_ids()

        # The ignored domains are in here too: a group that exists is known,
        # and only one that is missing gets asked about its domain.
        entity_ids = entity_ids_from_registry.union(
            entity_ids_from_states,
            KNOWN_TIME_DATE_ENTITY_IDS,
        )
        cache.entity_ids = entity_ids
        LOGGER.debug(
            "Spook's all_entity_ids cache populated with %s entities",
            len(entity_ids),
        )

    return entity_ids


@callback
def async_get_all_entity_ids(
    hass: HomeAssistant, *, include_all_none: bool = False
) -> set[str]:
    """Return entity IDs known to Home Assistant or treated as known by Spook."""
    # A copy from the cache, with the scenes created right now. Optionally
    # adding ALL/NONE.
    known_entity_ids = _async_get_existing_entity_ids(hass).union(
        async_get_created_scene_ids(hass)
    )
    if include_all_none:
        known_entity_ids |= {ENTITY_MATCH_ALL, ENTITY_MATCH_NONE}
    return known_entity_ids


@callback
def async_get_all_entity_ids_by_domain(hass: HomeAssistant) -> dict[str, list[str]]:
    """Return the known entity IDs, grouped by domain.

    Looking for a similarly named entity only makes sense within a domain, and
    comparing against every entity in the instance is the expensive way to
    find that out.
    """
    cache = _async_get_cache(hass)

    if (by_domain := cache.entity_ids_by_domain) is None:
        by_domain = {}
        for entity_id in _async_get_existing_entity_ids(hass):
            by_domain.setdefault(entity_id.split(".", 1)[0], []).append(entity_id)
        cache.entity_ids_by_domain = by_domain

    # The created scenes follow their configuration, not this cache, so they
    # are added on the way out. Into a new mapping: the cached one is handed
    # to a thread as it is, and is never changed in place.
    existing_scene_ids = by_domain.get(Platform.SCENE, [])
    created_scene_ids = async_get_created_scene_ids(hass).difference(existing_scene_ids)
    if not created_scene_ids:
        return by_domain

    return {
        **by_domain,
        Platform.SCENE: [*existing_scene_ids, *sorted(created_scene_ids)],
    }


@callback
def async_get_rename_suggestion_cache(hass: HomeAssistant) -> dict[str, str | None]:
    """Return the per-instance cache of rename suggestions.

    One missing entity is usually referenced from several automations, and each
    of those builds its own issue description. Without this, the same string
    comparison runs once per reference instead of once per entity.
    """
    cache = _async_get_cache(hass)

    if cache.rename_suggestions is None:
        cache.rename_suggestions = {}

    return cache.rename_suggestions


@callback
def async_name_helper_in_the_registry(hass: HomeAssistant, entry_id: str) -> str:
    """Return how to find the helper behind a config entry, by ID.

    A helper is reported by its title, which is the only name anybody gave
    it, and a title is not something Home Assistant can be searched by. When
    the helper has gone strange the title is all somebody has, and it takes
    them to a Helpers page that does not show it. #1633.

    So: the entity IDs it registered, which is what they were looking for.
    Failing that the config entry ID, because a helper with nothing in the
    entity registry is exactly the one that cannot be found by looking, and
    that ID is the handle it is stored under.
    """
    registry = er.async_get(hass)
    entity_ids = sorted(
        entity.entity_id
        for entity in er.async_entries_for_config_entry(registry, entry_id)
    )

    return ", ".join(entity_ids) if entity_ids else entry_id


@callback
def async_get_deleted_entities(
    hass: HomeAssistant,
) -> dict[str, er.DeletedRegistryEntry]:
    """Return the deleted entity registry entries, keyed by entity ID.

    Cached, because the description of one broken reference is built per
    reference and every one of them wants this same map. Home Assistant keeps
    deleted entries around for a long while, so on an old installation there
    are thousands of them to walk.
    """
    cache = _async_get_cache(hass)

    if cache.deleted_entities is None:
        entity_registry = er.async_get(hass)
        cache.deleted_entities = {
            deleted.entity_id: deleted
            for deleted in entity_registry.deleted_entities.values()
        }

    return cache.deleted_entities


@callback
def async_get_all_area_ids(hass: HomeAssistant) -> set[str]:
    """Return all area IDs, known to Home Assistant."""
    area_registry = ar.async_get(hass)
    return set(area_registry.areas)


@callback
def async_filter_known_area_ids(
    hass: HomeAssistant, *, area_ids: set[str], known_area_ids: set[str] | None = None
) -> set[str]:
    """Filter out known area IDs."""
    if known_area_ids is None:
        known_area_ids = async_get_all_area_ids(hass)
    return {
        area_id for area_id in area_ids - known_area_ids if isinstance(area_id, str)
    }


@callback
def async_get_all_device_ids(
    hass: HomeAssistant, *, include_split_ids: bool = True
) -> set[str]:
    """Return all device IDs, known to Home Assistant.

    Without ``include_split_ids``, only the devices the registry lists: what
    the frontend has, and looks a device up in.
    """
    device_registry = dr.async_get(hass)

    device_ids: set[str] = set()
    for device in async_get_device_entries(device_registry):
        device_ids.add(device.id)

        # Home Assistant Core 2026.8 split devices that belonged to multiple
        # config entries into one device per config entry. The pre-split device
        # ID is no longer registered, but it still resolves to those new
        # devices, so anything targeting it keeps working. Those IDs are known,
        # just not enumerated.
        # Can be removed when Core drops composite devices in 2027.8.
        if include_split_ids and device.composite_device_id is not None:
            device_ids.add(device.composite_device_id)

    # Child devices arrived in Home Assistant Core 2026.9. They are not part of
    # the device list above, but can be targeted like any other device.
    return device_ids | async_get_child_device_ids(device_registry)


# A device ID is a `uuid4().hex`, which the registry hands out itself: nothing
# else can set one. Home Assistant has no equivalent of `valid_entity_id` for
# these, so the shape is written out here.
#
# Worth checking because `device_id` is not always a Home Assistant device.
# Integrations take a field of that name meaning their own hardware, and RFLink
# is one: `device_id: ev1527_0ddf80_0e` is a protocol address. Home Assistant's
# own reference extraction reads `device_id` out of every action's data and
# hands it over regardless, so without this the address comes back as a device
# that has gone missing. #1536.
#
# A real device that was removed still leaves a `uuid4().hex` behind, so this
# gives up nothing that matters: the references worth reporting are all shaped
# like one.
_DEVICE_ID_SHAPE = re.compile(r"\A[0-9a-f]{32}\Z")


@callback
def is_device_id_shaped(value: str) -> bool:
    """Return whether this could be a device ID Home Assistant handed out."""
    return bool(_DEVICE_ID_SHAPE.match(value))


@callback
def async_filter_known_device_ids(
    hass: HomeAssistant,
    *,
    device_ids: set[str],
    known_device_ids: set[str] | None = None,
) -> set[str]:
    """Filter out known device IDs."""
    if known_device_ids is None:
        known_device_ids = async_get_all_device_ids(hass)
    return {
        device_id
        for device_id in device_ids - known_device_ids
        if device_id and isinstance(device_id, str) and is_device_id_shaped(device_id)
    }


@callback
def async_drop_existing_action_names(
    hass: HomeAssistant,
    candidates: set[str],
) -> set[str]:
    """Return the candidates with existing action names removed.

    An action name has the same shape as an entity ID, and some of them reach
    a reference check as if they were one. A legacy notify group is the common
    case: `notify.my_phone` is an action and no entity at all, and Home
    Assistant reports it as a referenced entity when an automation uses it as
    a legacy target. Scanning action payloads turns up the same thing, in
    third-party actions that take a list of notifier names.

    Nothing is dangling in either case, so an existing action is not an
    unknown entity. Reporting it sends people looking for an entity that was
    never supposed to exist.

    Asks the registry per candidate rather than building the set of every
    action in the instance, because this runs once per inspected item while
    the candidates are only ever the handful that looked broken.
    """
    if not candidates:
        return candidates

    return {
        candidate
        for candidate in candidates
        # Guarded: an exception here would abort the whole inspection, and not
        # every caller has already checked the shape.
        if "." not in candidate
        or not hass.services.has_service(*candidate.split(".", 1))
    }


# Placeholders that read exactly like an entity ID and are not one. `trigger`
# is what a triggered automation is handed, `this` is what a template entity is
# handed. Reported as unknown entities twice, #823 and #1468.
#
# Everything Home Assistant hands out goes here. A placeholder belonging to one
# kind of configuration does not: this set is read by nine repairs, and what is
# meaningless in a dashboard can be a real dangling reference in a scene. Those
# live next to the extraction that knows about them.
#
# What they share is how they get this far. Written without the braces, as
# `entity_id: trigger.entity_id` rather than `{{ trigger.entity_id }}`, they are
# plain configuration values, so they pass everything here that reads
# configuration. The last gate before an issue is raised asks `valid_entity_id`,
# which answers whether a string is shaped like an entity ID rather than whether
# anything answers to it, and both are shaped exactly right.
#
# Which is why these reports went nowhere for so long: everybody was looking at
# the templates, and the templates were never it. Written *inside* a template
# they are safe already, since `states(trigger.entity_id)` is a variable and
# not a quoted string, and nothing here reads one. Safe, that is, only because
# neither `trigger` nor `this` is a domain Home Assistant knows, off a list that
# grows every release and was never chosen with these in mind. Named here so
# that it is a decision.
#
# Prefixes rather than the two exact strings, because a card can number them:
# easy-layout-card hands mini-graph-card `this.entity_id1`, `this.entity_id2`
# and so on, one per entity. Anything starting with these is the same variable
# with a number on it, and no domain ever will be. #1606.
#
# `browser_entities` is browser_mod's: a dictionary of the entities of the
# browser looking at the dashboard, only there in its own cards, frontend
# templates and browser calls. `browser_entities.browserID` reads like an
# entity ID, and is the browser's own sensor, whichever browser it is. #1982.
NEVER_AN_ENTITY_PREFIXES = ("trigger.entity_id", "this.entity_id", "browser_entities.")


@callback
def async_is_gone_on_record(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether there is evidence an entity existed and is gone.

    The evidence is the entity registry's record of deleting it, or Spook's
    own record of it being renamed. Never for an entity ID that something
    carries right now: Home Assistant hands the ID of a deleted entity to the
    next one that asks, and `group.set` takes one without asking the registry
    at all.
    """
    registry = er.async_get(hass)
    if (
        registry.async_get(entity_id) is not None
        or hass.states.get(entity_id) is not None
    ):
        return False

    if async_get_entity_renames(hass).async_renamed_to(entity_id) is not None:
        return True

    if (remembered := async_get_deleted_entities(hass).get(entity_id)) is None:
        return False

    # Checked against the registry as it is now. Home Assistant forgetting a
    # deleted entity raises no event, so the cached map can still name one it
    # let go of, and the description of the issue asks the registry too.
    deleted = registry.deleted_entities.get(
        (remembered.domain, remembered.platform, remembered.unique_id)
    )
    return deleted is not None and deleted.entity_id == entity_id


@callback
def async_is_ignored_entity_id(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether a missing entity ID is left alone for its domain.

    Only asked about one that is not known, so the registry lookups behind
    the evidence are left for the rare group or tracker that is missing.
    """
    if not entity_id.startswith(IGNORED_ENTITY_DOMAINS):
        return False

    return not (
        entity_id.startswith(REPORTED_WHEN_GONE_DOMAINS)
        and async_is_gone_on_record(hass, entity_id)
    )


@callback
def async_filter_known_entity_ids(
    hass: HomeAssistant,
    entity_ids: Iterable[str],
    known_entity_ids: set[str] | None = None,
) -> set[str]:
    """Filter out known entity IDs, and names that are actions.

    This callback version skips template processing. For template support,
    use `action_extraction.async_unknown_entity_ids` instead.
    """
    if known_entity_ids is None:
        known_entity_ids = async_get_all_entity_ids(hass)

    result = set()
    for entity_id_raw in entity_ids:
        if not isinstance(entity_id_raw, str):
            continue

        # Process any comma-separated entity lists
        for entity_id in split_comma_separated_entity_ids(entity_id_raw):
            if (
                not entity_id.startswith(NEVER_AN_ENTITY_PREFIXES)
                and entity_id not in known_entity_ids
                and valid_entity_id(entity_id)
                and not async_is_ignored_entity_id(hass, entity_id)
            ):
                result.add(entity_id)

    return async_drop_existing_action_names(hass, result)


@callback
def async_miscased_entity_ids(
    hass: HomeAssistant, entity_ids: Iterable[str]
) -> set[str]:
    """Return the entity IDs written with capitals, exactly as written.

    The frontend looks an entity up exactly as the card names it, and every
    entity Home Assistant has is lower case. So `light.Kitchen` is never
    found, not even when `light.kitchen` exists, and the card shows it as
    unavailable. Reported as written, so the repair shows what was typed.

    Only one that is an entity ID once lower cased counts, and it passes the
    same checks as any other; anything else was never meant as one.
    """
    written_as: dict[str, set[str]] = {}
    for entity_id in entity_ids:
        if (lower_cased := entity_id.lower()) != entity_id:
            written_as.setdefault(lower_cased, set()).add(entity_id)

    # Nothing counts as known here: whether the lower case one exists or
    # not, the card names something that does not.
    return {
        entity_id
        for lower_cased in async_filter_known_entity_ids(
            hass, entity_ids=written_as, known_entity_ids=set()
        )
        for entity_id in written_as[lower_cased]
    }


@callback
def async_get_all_floor_ids(hass: HomeAssistant) -> set[str]:
    """Return all floor IDs, known to Home Assistant."""
    floor_registry = fr.async_get(hass)
    return {floor.floor_id for floor in floor_registry.floors.values()}


@callback
def async_filter_known_floor_ids(
    hass: HomeAssistant,
    *,
    floor_ids: set[str],
    known_floor_ids: set[str] | None = None,
) -> set[str]:
    """Filter out known floor IDs."""
    if known_floor_ids is None:
        known_floor_ids = async_get_all_floor_ids(hass)
    return {
        floor_id
        for floor_id in floor_ids - known_floor_ids
        if floor_id and isinstance(floor_id, str)
    }


@callback
def async_get_all_label_ids(hass: HomeAssistant) -> set[str]:
    """Return all label IDs, known to Home Assistant."""
    label_registry = lr.async_get(hass)
    return {label.label_id for label in label_registry.labels.values()}


@callback
def async_filter_known_label_ids(
    hass: HomeAssistant,
    *,
    label_ids: set[str],
    known_label_ids: set[str] | None = None,
) -> set[str]:
    """Filter out known label IDs."""
    if known_label_ids is None:
        known_label_ids = async_get_all_label_ids(hass)
    return {
        label_id
        for label_id in label_ids - known_label_ids
        if label_id and isinstance(label_id, str)
    }


@callback
def async_template_areas_not_found(hass: HomeAssistant, values: set[str]) -> set[str]:
    """Return the values `area_entities` and `area_devices` find no area for.

    They take an area ID, or an area name or alias in any case and spacing.
    Nothing else: an entity or device ID in an area is taken as an area ID
    (`area_name` finds an area for it), which no area has, and one without
    an area finds none either. The way to get there is
    `area_entities(area_id('light.x'))`. A name that is also an entity or
    device ID in an area finds nothing too, but is not worth telling apart.
    """
    area_registry = ar.async_get(hass)
    return {
        value
        for value in values
        if area_registry.async_get_area(value) is None
        and area_registry.async_get_area_by_name(value) is None
        and not area_registry.async_get_areas_by_alias(value)
    }


@callback
def async_template_floors_not_found(hass: HomeAssistant, values: set[str]) -> set[str]:
    """Return the values `floor_areas` and `floor_entities` find no floor for.

    They take a floor ID, or a floor name or alias in any case and spacing.
    Before the name, they ask `floor_name`, which finds a floor for an area
    too: when the value resolves to an area on a floor, by name, alias,
    entity or device ID, it is taken as a floor ID. So a floor called
    `Attic` finds nothing as long as an area on a floor is called that as
    well, and an entity or device ID never finds a floor.
    """
    area_registry = ar.async_get(hass)
    floor_registry = fr.async_get(hass)

    def _finds_a_floor(value: str) -> bool:
        if floor_registry.async_get_floor(value) is not None:
            return True
        if floor_registry.async_get_floor_by_name(
            value
        ) is None and not floor_registry.async_get_floors_by_alias(value):
            return False

        # The name only counts when `floor_name` did not take it first.
        if (area_id := resolve_area_id(hass, value)) is None or (
            area := area_registry.async_get_area(area_id)
        ) is None:
            return True
        return not (area.floor_id and floor_registry.async_get_floor(area.floor_id))

    return {value for value in values if not _finds_a_floor(value)}


@callback
def async_template_floors_or_areas_not_found(
    hass: HomeAssistant, values: set[str]
) -> set[str]:
    """Return the values `floor_id` and `floor_name` find neither a floor nor an area for.

    `floor_id` takes a floor name or alias, `floor_name` a floor ID, and
    both then what `area_id` takes: an area name or alias, an entity ID, a
    device ID. A value any floor or area has, in any of those ways, is
    left out, whichever of the two it was handed to: handed the wrong one
    it finds nothing, but calling it an unknown floor would be wrong too.
    An area on no floor is left out as well: the area is there.
    """
    area_registry = ar.async_get(hass)
    floor_registry = fr.async_get(hass)
    return {
        value
        for value in values
        if floor_registry.async_get_floor(value) is None
        and floor_registry.async_get_floor_by_name(value) is None
        and not floor_registry.async_get_floors_by_alias(value)
        and area_registry.async_get_area(value) is None
        and resolve_area_id(hass, value) is None
    }


@callback
def async_template_labels_not_found(hass: HomeAssistant, values: set[str]) -> set[str]:
    """Return the values the label lookups find no label for.

    `label_areas`, `label_devices` and `label_entities` take a label ID, or
    a label name in any case and spacing. Labels have no aliases.
    """
    label_registry = lr.async_get(hass)
    return {
        value
        for value in values
        if label_registry.async_get_label(value) is None
        and label_registry.async_get_label_by_name(value) is None
    }


@callback
def async_get_all_services(hass: HomeAssistant) -> set[str]:
    """Return all services, known to Home Assistant."""
    return {
        f"{domain}.{service}"
        for domain, services in hass.services.async_services().items()
        for service in services
    }


@callback
def async_get_disabled_integrations(hass: HomeAssistant) -> set[str]:
    """Return the integrations whose config entries are all disabled.

    Turning off an integration takes its actions with it. Its config entries
    are still there, which is how this tells "switched off on purpose" apart
    from "gone".
    """
    entries = hass.config_entries.async_entries()
    with_entries = {entry.domain for entry in entries}
    with_enabled_entries = {
        entry.domain for entry in entries if entry.disabled_by is None
    }

    return with_entries - with_enabled_entries


@callback
def async_get_retrying_integrations(hass: HomeAssistant) -> set[str]:
    """Return the integrations still trying to set up, with nothing loaded yet.

    An integration whose setup is retried is installed and configured, and
    Home Assistant keeps trying on its own. Its actions come back the moment
    it loads. The outage is real, but it is not the automation that is
    broken, and Spook already shows it with the integrations that failed.

    Only with none of its config entries loaded. One that is loaded has the
    integration's actions registered already, so an action still missing
    then is missing for real, usually a typo.
    """
    entries = hass.config_entries.async_entries()
    with_loaded_entries = {
        entry.domain for entry in entries if entry.state is ConfigEntryState.LOADED
    }

    return {
        entry.domain for entry in entries if entry.state in SETTING_UP_STATES
    } - with_loaded_entries


@callback
def async_filter_known_services(
    hass: HomeAssistant,
    *,
    services: set[str],
    known_services: set[str] | None = None,
    made_from_blueprint: bool = False,
) -> set[str]:
    """Filter out known services.

    An action of an integration that is disabled is not unknown, it is
    switched off, sometimes by Spook's own `homeassistant.disable_config_entry`.
    Those are left out too. A typo in such an action only shows up once the
    integration is enabled again, which is when it would break anyway.

    The same goes for an action of an integration Home Assistant is still
    trying to set up, see `async_get_retrying_integrations`. One that gave up,
    with a setup or migration error, stays reported: that one does not come
    back on its own.

    With `made_from_blueprint`, an action of an integration that is not
    loaded at all is left out as well. A blueprint written for several
    integrations calls each of them in a branch of its own, and only the
    branch for what is installed ever runs. Whoever uses the blueprint cannot
    edit the others, so a repair about them asks for something they cannot
    do. An action that is missing from an integration that is loaded is still
    reported: that one does break when its branch runs. In configuration
    somebody wrote themselves, all of it is reported, since there it can be
    fixed. #2068, #2019.
    """
    if known_services is None:
        known_services = async_get_all_services(hass)

    integrations_left_out = async_get_disabled_integrations(hass)
    integrations_left_out |= async_get_retrying_integrations(hass)

    unknown = {
        service.lower()
        for service in services - known_services
        if isinstance(service, str)
        and service
        and service.lower().split(".", 1)[0] not in integrations_left_out
    }
    if not unknown or not made_from_blueprint:
        return unknown

    # Loaded, or with actions all the same: some come from a platform of
    # another integration, like the notifiers of `notify`.
    loaded = hass.config.components | {
        service.partition(".")[0] for service in known_services
    }
    return {service for service in unknown if service.partition(".")[0] in loaded}


def split_comma_separated_entity_ids(entity_id: str) -> list[str]:
    """Split comma-separated entity IDs into a list of individual entity IDs.

    Handles both comma-separated entity IDs like "light.living_room,light.kitchen"
    and single entity IDs. Returns a list containing all individual entity IDs.
    """
    if not entity_id or not isinstance(entity_id, str):
        return []

    # Check if the string contains commas
    if "," in entity_id:
        # Split by comma and strip whitespace
        items = [item.strip() for item in entity_id.split(",") if item.strip()]
        if len(items) > 1:
            LOGGER.debug(
                "Split comma-separated entity IDs: %s into %s", entity_id, items
            )
        return items

    # Return the original entity ID in a list if it's not comma-separated
    return [entity_id]


# Filled in by something before it is used: Jinja, or a card's own
# placeholders, like button-card's `[[[ ]]]` and decluttering-card's
# `[[entity]]`, or config-template-card's `${ }`. No entity ID or area ID has
# a brace or a bracket in it, so neither is one that is wrong.
FILLED_IN_LATER = ("{", "[")


def is_not_an_entity_id(value: str) -> bool:
    """Return whether a value where an entity ID goes is no entity ID at all.

    Like `cover.blind.current_position`: no lookup ever finds that. An entity
    ID with capitals is one, since Home Assistant lower cases it first, and
    is reported as written elsewhere. What the entity readers let go on
    purpose is let go here too: `all` and `none`, the variables that are
    never an entity, the domains they skip, patterns and placeholders.
    """
    lower_cased = value.lower()
    return not (
        # Left empty by an editor halfway through.
        not value.strip()
        or valid_entity_id(lower_cased)
        or lower_cased in (ENTITY_MATCH_ALL, ENTITY_MATCH_NONE)
        # The ignored domains whatever the evidence: an entity gone on record
        # had a valid entity ID, and this value is not one.
        or lower_cased.startswith((*NEVER_AN_ENTITY_PREFIXES, *IGNORED_ENTITY_DOMAINS))
        # A pattern, like `light.*`, is never meant as one entity.
        or "*" in value
        or any(mark in value for mark in FILLED_IN_LATER)
    )


@callback
def async_find_services_in_sequence(  # noqa: C901
    sequence: Sequence[dict[str, Any]],
    *,
    include_disabled: bool = False,
) -> set[str]:
    """Find all services called in a sequence.

    Steps carrying `enabled: false` are skipped unless `include_disabled` is
    set: a repair cares about what runs, a search for where an action is
    named cares about the step somebody may switch back on.
    """
    called_services: set[str] = set()
    for step in sequence:
        if step.get(CONF_ENABLED) is False and not include_disabled:
            continue

        action = cv.determine_script_action(step)

        # Validation turns a templated `service_template` into a Template,
        # which the known-services filter drops. A plain name stays text, and
        # Home Assistant calls it like `action`.
        if action == cv.SCRIPT_ACTION_CALL_SERVICE:
            called_services.update(
                step[key]
                for key in (CONF_SERVICE, "action", CONF_SERVICE_TEMPLATE)
                if key in step
            )

        if action == cv.SCRIPT_ACTION_CHOOSE:
            for choice in step[CONF_CHOOSE]:
                called_services |= async_find_services_in_sequence(
                    choice[CONF_SEQUENCE], include_disabled=include_disabled
                )
            if nested_sequence := step.get(CONF_DEFAULT):
                called_services |= async_find_services_in_sequence(
                    nested_sequence, include_disabled=include_disabled
                )

        if action == cv.SCRIPT_ACTION_IF:
            called_services |= async_find_services_in_sequence(
                step[CONF_THEN], include_disabled=include_disabled
            )
            if nested_sequence := step.get(CONF_ELSE):
                called_services |= async_find_services_in_sequence(
                    nested_sequence, include_disabled=include_disabled
                )

        if action == cv.SCRIPT_ACTION_PARALLEL:
            for nested_sequence in step[CONF_PARALLEL]:
                called_services |= async_find_services_in_sequence(
                    nested_sequence[CONF_SEQUENCE], include_disabled=include_disabled
                )

        if action == cv.SCRIPT_ACTION_REPEAT:
            called_services |= async_find_services_in_sequence(
                step[CONF_REPEAT][CONF_SEQUENCE], include_disabled=include_disabled
            )

        # The editor's "sequence" building block: a step that is nothing but
        # a nested list of steps, run in order like any other.
        if action == cv.SCRIPT_ACTION_SEQUENCE:
            called_services |= async_find_services_in_sequence(
                step[CONF_SEQUENCE], include_disabled=include_disabled
            )

    return called_services


def find_services_in_helper_options(
    options: Mapping[str, Any], *, include_disabled: bool = False
) -> set[str]:
    """Find all services the actions in a helper's options call.

    Which options hold actions grows with every new template helper type, so
    ask Home Assistant instead of keeping a list of keys.

    Validating is not just a shape check. The walker reads keys that only
    exist after validation, so raw options make it raise on shapes the action
    editor writes every day, a `parallel` block among them. Validation
    normalizes those, and turns a templated action name into a Template,
    which is not a string and so falls out of the known-services filter on
    its own.
    """
    services: set[str] = set()
    for option in options.values():
        try:
            sequence = cv.SCRIPT_SCHEMA(option)
        except vol.Invalid:
            continue

        services.update(
            async_find_services_in_sequence(sequence, include_disabled=include_disabled)
        )

    return services
