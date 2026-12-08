"""Spook - Your homie. Finding where something is used.

The other side of what the unknown-reference repairs do. They read every
automation, script, scene and dashboard and ask what in there is missing;
this reads the same things, the same way, and asks where one thing turns up.
Same readers on purpose: an answer that disagreed with a repair about what an
automation names would be worse than no answer.

The repairs that offer to remove an empty area, an empty floor or an unused
label ask the same question about every one of them, before they offer to,
so they read the areas, floors and labels named anywhere with the very same
readers too. See `async_registry_names_everywhere`.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field, replace
from datetime import timedelta
from functools import partial
import re
from typing import TYPE_CHECKING, Any, Final, Literal, NamedTuple

from homeassistant.components import automation, lovelace, script
from homeassistant.const import ENTITY_MATCH_ALL
from homeassistant.core import HassJob, callback
from homeassistant.helpers import (
    area_registry as ar,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.event import async_call_later
from homeassistant.helpers.normalized_name_base_registry import normalize_name
from homeassistant.helpers.template import Template
from homeassistant.util.hass_dict import HassKey

from ..base.configuration_cache import read_once, reading_dashboard, reading_for
from ..dashboards.extraction import (
    cards_of_type,
    extract_actions_from_dashboard_node,
    extract_areas_from_dashboard_node,
    extract_entities_from_dashboard_node,
    extract_floors_from_dashboard_node,
    extract_labels_from_dashboard_node,
    extract_markdown_registry_lookups_from_dashboard_node,
    read_markdown_templates,
    unsure_in_markdown,
)
from ..ectoplasms.automation.repairs.unknown_entity_references import (
    extract_entities_from_automation_config,
)
from ..ectoplasms.lovelace.dashboards import (
    async_dashboard_configs,
    async_last_change_of_dashboard,
    async_last_dashboard_change,
)
from ..ectoplasms.template.configuration import (
    async_get_yaml_template_entities,
    async_yaml_template_sources,
    options_to_read,
)
from ..references.action_extraction import (
    async_extract_entities_from_action_config,
    async_extract_entities_from_helper_actions,
)
from ..references.devices import (
    device_ids_in_raw_config,
    device_ids_named_in,
    event_trigger_device_ids,
)
from ..references.entity_filtering import (
    async_find_services_in_sequence,
    async_get_all_services,
    async_name_helper_in_the_registry,
    find_services_in_helper_options,
)
from ..references.extraction import (
    collect_mentioned_strings,
    core_references,
    extract_targets_from_config,
    names_given_to_templates,
    without_never_rendered,
)
from ..repairs import INSPECTION_YIELD_INTERVAL, CouldNotLook
from ..templates.doubt import unsure_in_configuration
from ..templates.reading import (
    async_entity_ids_in_configuration,
    is_template_string,
    registry_lookups_in_configuration,
    registry_lookups_in_reading,
)
from ..ui_helpers.sources import (
    SOURCE_OPTION_KEYS,
    async_group_members,
    async_helper_sources,
    min_max_members,
)
from .roles import Role, automation_parts, script_parts
from .target_touching import (
    NOTHING_KNOWN,
    StepTouches,
    Touches,
    async_get_step_touches,
    generic_action_domains,
    touched_through,
)

if TYPE_CHECKING:
    from collections.abc import (
        AsyncIterator,
        Awaitable,
        Callable,
        Hashable,
        Iterable,
        Iterator,
        Mapping,
        Set as AbstractSet,
    )

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from ..ectoplasms.lovelace.dashboards import Dashboard
    from ..ectoplasms.template.configuration import YamlTemplateEntity
    from ..references.extraction import CoreReferenceKind

type ReferenceType = Literal["entity", "action", "area", "floor", "label"]

REFERENCE_TYPES: tuple[ReferenceType, ...] = (
    "entity",
    "action",
    "area",
    "floor",
    "label",
)

# A template helper keeps its templates in its options, which is exactly the
# kind of configuration the template reader walks.
_TEMPLATE_HELPER_DOMAIN = "template"

# Not one of the source helpers: it keeps its members under a key of its own.
_MIN_MAX_HELPER_DOMAIN = "min_max"

# Where Home Assistant keeps the scenes made in the UI and in YAML.
_SCENES = "homeassistant_scene"

# Which template lookups name each of them, and where the targets of each are
# kept. `floor_id()` and `floor_name()` take the name of an area as well as
# that of a floor (`template_reading._REGISTRY_LOOKUPS`), so what they are
# handed counts for both. `labels()` takes an area, so that counts for one.
_TEMPLATE_LOOKUPS: dict[ReferenceType, tuple[str, ...]] = {
    "area": ("areas", "floors_or_areas"),
    "floor": ("floors", "floors_or_areas"),
    "label": ("labels",),
}
_REGISTRY_REFERENCE_TYPES: tuple[ReferenceType, ...] = ("area", "floor", "label")

# The template lookups that only take a name or an alias, by what they find.
# See `template_reading._REGISTRY_LOOKUPS`.
_LOOKUPS_BY_NAME: dict[ReferenceType, str] = {
    "area": "areas_by_name",
    "floor": "floors_by_name",
    "label": "labels_by_name",
}
_CORE_KINDS: dict[ReferenceType, CoreReferenceKind] = {
    "area": "areas",
    "floor": "floors",
    "label": "labels",
}
_TARGETS: dict[ReferenceType, str] = {
    "area": "area_ids",
    "floor": "floor_ids",
    "label": "label_ids",
}

# What nothing of a configuration is read as. The areas, floors and labels
# never are actions, whatever a template does with a name.
_NO_SERVICES: Final[set[str]] = set()


@dataclass(frozen=True, slots=True)
class Usage:
    """One place something is used in."""

    kind: str
    id: str
    name: str
    matched_as: ReferenceType | Literal["device"]
    edit_url: str | None = None
    #: The config entry of a helper, for who wants to read it again. Not
    #: handed over: the ID of the helper says which one it is.
    config_entry_id: str | None = None
    #: What it was found by, as written: the reference itself, or a name or
    #: an alias of an area, floor or label. Not handed over either: it is
    #: for telling a lookup by ID from one by name, like a rename has to.
    matched_values: frozenset[str] = frozenset()

    def as_dict(self) -> dict[str, str]:
        """Return the usage the way a tool hands it over."""
        usage = {
            "kind": self.kind,
            "id": self.id,
            "name": self.name,
            "matched_as": self.matched_as,
        }
        if self.edit_url is not None:
            usage["edit_url"] = self.edit_url
        return usage


def reference_types_for(reference: str) -> tuple[ReferenceType, ...]:
    """Return what a reference could be, judged by its shape alone.

    Something with a dot in it is an entity or an action, and `script.wake_up`
    is honestly both. Without one it is the ID of an area, a floor or a label,
    and those share a namespace of slugs, so all three are worth a look.
    """
    if "." in reference:
        return ("entity", "action")
    return ("area", "floor", "label")


def _edit_url(domain: str, entity: Any) -> str:
    """Return where to edit an automation, script or scene.

    Without a unique ID it was written in YAML and has no editor of its own,
    the same fallback the repairs use.
    """
    if entity.unique_id is None:
        return f"/config/{domain}/dashboard"
    return f"/config/{domain}/edit/{entity.unique_id}"


# What an automation or script without a configuration is read as. The one
# object for all of them, never changed: what is read is remembered per
# configuration, and a new empty one on every find would be one more to
# remember every time.
_NO_CONFIG: Final[dict[str, Any]] = {}


async def _async_named_by_automation(
    hass: HomeAssistant,
    entity: Any,
    wanted: tuple[ReferenceType, ...],
    known_services: set[str],
) -> dict[ReferenceType, set[str]]:
    """Return what one automation names, read the way its repairs read it."""
    raw_config = getattr(entity, "raw_config", None) or _NO_CONFIG
    named: dict[ReferenceType, set[str]] = {}

    if "entity" in wanted:
        named["entity"] = (
            core_references(entity, "entities")
            | await extract_entities_from_automation_config(
                hass, raw_config, known_services
            )
            | await async_entity_ids_in_configuration(
                without_never_rendered(raw_config),
                names_given_to_templates(raw_config),
                known_services=known_services,
            )
        )

    # One that failed to load has no script to read the actions off.
    if "action" in wanted and (action_script := getattr(entity, "action_script", None)):
        named["action"] = async_find_services_in_sequence(
            action_script.sequence, include_disabled=True
        )

    _add_targets(named, entity, raw_config, wanted)
    return named


async def _async_named_by_script(
    hass: HomeAssistant,
    entity: Any,
    wanted: tuple[ReferenceType, ...],
    known_services: set[str],
) -> dict[ReferenceType, set[str]]:
    """Return what one script names, read the way its repairs read it."""
    raw_config = getattr(entity, "raw_config", None) or _NO_CONFIG
    named: dict[ReferenceType, set[str]] = {}
    # Same as above: a script that failed to load has nothing to run.
    loaded = getattr(entity, "script", None)

    if "entity" in wanted:
        steps = raw_config.get("sequence") or []
        shadowed = names_given_to_templates(raw_config)
        named["entity"] = (
            core_references(entity, "entities")
            | await async_extract_entities_from_action_config(
                hass,
                [steps] if isinstance(steps, dict) else steps,
                known_services=known_services,
                shadowed=shadowed,
            )
            | await async_entity_ids_in_configuration(
                without_never_rendered(raw_config),
                shadowed,
                known_services=known_services,
            )
        )

    if "action" in wanted and loaded:
        named["action"] = async_find_services_in_sequence(
            loaded.sequence, include_disabled=True
        )

    _add_targets(named, entity, raw_config, wanted)
    return named


def _add_targets(
    named: dict[ReferenceType, set[str]],
    entity: Any,
    raw_config: Any,
    wanted: tuple[ReferenceType, ...],
) -> None:
    """Add the areas, floors and labels, from Home Assistant and the raw config.

    Home Assistant's own lists miss what sits in a `repeat`, Spook's walker
    picks that up, and the repairs take both. So does this. Home Assistant's
    lists also miss what a template looks up, by ID, name or alias, which
    the walker reads as well.
    """
    for kind, found in registry_names_in_configuration(raw_config, wanted).items():
        named[kind] = core_references(entity, _CORE_KINDS[kind]) | found


def registry_names_in_configuration(
    config: Any,
    wanted: Iterable[ReferenceType],
    shadowed: frozenset[str] | None = None,
) -> dict[ReferenceType, set[str]]:
    """Return the areas, floors and labels a configuration names, as written.

    Every target, wherever it nests, like `extract_targets_from_config`. And
    what its templates hand `area_entities`, `floor_areas`, `label_entities`
    and friends: an ID, a name or an alias, as it was written down. Telling
    which area, floor or label that is, is up to the one asking: see
    `NamedRegistryReferences`.

    The templates are read from the configuration as it is, the parts Home
    Assistant never renders included. That is how the repairs about unknown
    areas, floors and labels read them (`async_raw_config_references`), so
    what they already read is handed back instead of read again. A
    description naming an area keeps it in use: for keeping quiet, that is
    fine.

    `shadowed` are the names the templates are given, read from `config`
    when not given: a part of a configuration hands in those of the whole.
    """
    kinds = [kind for kind in wanted if kind in _TEMPLATE_LOOKUPS]
    if not kinds:
        return {}

    targets = extract_targets_from_config(config)
    if shadowed is None:
        shadowed = names_given_to_templates(config)
    return {
        kind: set(getattr(targets, _TARGETS[kind])).union(
            *(
                registry_lookups_in_configuration(config, lookups, shadowed)
                for lookups in _TEMPLATE_LOOKUPS[kind]
            )
        )
        for kind in kinds
    }


@callback
def async_names_it_goes_by(
    hass: HomeAssistant, kind: ReferenceType, reference: str
) -> frozenset[str]:
    """Return what an area, floor or label is also called, normalized.

    Its name and its aliases, the way Home Assistant finds one by either: in
    any case and spacing. Nothing for anything else, or one that is not there.
    """
    entry: ar.AreaEntry | fr.FloorEntry | lr.LabelEntry | None = None
    if kind == "area":
        entry = ar.async_get(hass).async_get_area(reference)
    elif kind == "floor":
        entry = fr.async_get(hass).async_get_floor(reference)
    elif kind == "label":
        entry = lr.async_get(hass).async_get_label(reference)

    if entry is None:
        return frozenset()
    return normalized_names_of(entry)


def normalized_names_of(
    entry: ar.AreaEntry | fr.FloorEntry | lr.LabelEntry,
) -> frozenset[str]:
    """Return the name and aliases of an area, floor or label, normalized."""
    return frozenset(
        normalize_name(name)
        for name in (entry.name, *getattr(entry, "aliases", ()))
        if name
    )


# Why nothing is said to be unused while a dashboard will not load.
_A_DASHBOARD_UNREAD = "A dashboard could not be read, and may use what looks unused"


@dataclass(frozen=True, slots=True)
class NamedRegistryReferences:
    """The areas, floors or labels named somewhere, as written and by name.

    `mentioned` is every string of the template helpers and the template
    entities from YAML, the way `async_collect_mentioned_strings` reads the
    automations and scripts: a target handed over in a template or through a
    variable is only found that way. An ID only, like those.

    Not `complete` when a dashboard could not be read: what it names is not
    in here, so nothing can be told unused by this. Nor when something it
    was read from changed while it was read, see
    `async_registry_names_everywhere`.
    """

    as_written: frozenset[str]
    normalized: frozenset[str]
    mentioned: frozenset[str] = frozenset()
    complete: bool = True

    @classmethod
    def of(
        cls,
        found: Iterable[str],
        mentioned: frozenset[str] = frozenset(),
        *,
        complete: bool = True,
    ) -> NamedRegistryReferences:
        """Return what was found, ready to be asked about."""
        as_written = frozenset(found)
        return cls(
            as_written,
            frozenset(normalize_name(value) for value in as_written),
            mentioned,
            complete,
        )

    def raise_if_incomplete(self) -> None:
        """Raise `CouldNotLook` when this is not all there is.

        Asked only once something would be said to be unused: what is
        missing may well use it. Only a repair says why, and for a repair it
        is always a dashboard that could not be read: what changed while it
        was read is the fix's worry alone.
        """
        if not self.complete:
            raise CouldNotLook(_A_DASHBOARD_UNREAD)

    def names(self, reference: str, also_called: frozenset[str]) -> bool:
        """Return whether one of these is the ID, a name or an alias.

        Loose on purpose, like Home Assistant is: a name in any case and
        spacing finds the same area. A name that two of them share, or that
        is also another one's ID, keeps both: this only decides whether to
        keep quiet, see `registry_usage`.
        """
        return (
            reference in self.as_written
            or reference in self.mentioned
            or not self.normalized.isdisjoint(also_called)
        )


def _matches(
    named: dict[ReferenceType, set[str]],
    reference: str,
    also_called: dict[ReferenceType, frozenset[str]],
) -> dict[ReferenceType, frozenset[str]]:
    """Return what the reference was found as, with the values that matched.

    In the order it was asked. An area, floor or label is found by its name
    or an alias too, which is how a template can name one.
    """
    matched: dict[ReferenceType, frozenset[str]] = {}
    for kind, found in named.items():
        names = also_called.get(kind, frozenset())
        if values := frozenset(
            value
            for value in found
            if value == reference or (names and normalize_name(value) in names)
        ):
            matched[kind] = values
    return matched


async def _async_read_automations_and_scripts(
    hass: HomeAssistant,
    wanted: tuple[ReferenceType, ...],
    known_services: set[str],
) -> AsyncIterator[tuple[str, Any, dict[ReferenceType, set[str]]]]:
    """Yield every automation and script, with what it names."""
    instances = hass.data.get(DATA_INSTANCES, {})

    for domain, reader in (
        (automation.DOMAIN, _async_named_by_automation),
        (script.DOMAIN, _async_named_by_script),
    ):
        if (component := instances.get(domain)) is None:
            continue

        # A snapshot, like the repairs take: this gives the loop a turn now and
        # then, and an automation added during one changes the collection.
        for index, entity in enumerate(list(component.entities)):
            if index and index % INSPECTION_YIELD_INTERVAL == 0:
                await asyncio.sleep(0)

            # Kept with the automation or script, the way the repairs keep
            # what they read, so a reload that drops one drops this too. It
            # also hands back what the repairs already read from it.
            with reading_for(entity):
                named = await reader(hass, entity, wanted, known_services)

            yield domain, entity, named


async def _async_find_in_automations_and_scripts(
    hass: HomeAssistant,
    reference: str,
    wanted: tuple[ReferenceType, ...],
    known_services: set[str],
    also_called: dict[ReferenceType, frozenset[str]],
) -> list[Usage]:
    """Return the automations and scripts that use the reference."""
    return [
        Usage(
            kind=domain,
            id=entity.entity_id,
            name=entity.name or entity.entity_id,
            matched_as=matched_as,
            edit_url=_edit_url(domain, entity),
            matched_values=matched_values,
        )
        async for domain, entity, named in _async_read_automations_and_scripts(
            hass, wanted, known_services
        )
        for matched_as, matched_values in _matches(
            named, reference, also_called
        ).items()
    ]


@dataclass(slots=True)
class ReadAgain:
    """What the usages of one search are read again from, gathered once.

    Every dashboard is loaded, and every template entity from YAML has its
    configuration put together anew: doing either again for each usage
    that asks would be slow. So the first usage that needs them fills them
    in, and every usage after it looks its own up. Hand the same one to
    every usage of one search.
    """

    dashboards: dict[str, Any] | None = None
    yaml_template_entities: dict[str, Any] | None = None


async def _async_config_of(
    hass: HomeAssistant, usage: Usage, read_again: ReadAgain
) -> Any:
    """Return the configuration a usage was found in, read again, or None."""
    if usage.kind in (automation.DOMAIN, script.DOMAIN):
        component = hass.data.get(DATA_INSTANCES, {}).get(usage.kind)
        entity = None if component is None else component.get_entity(usage.id)
        return getattr(entity, "raw_config", None)

    if usage.config_entry_id is not None:
        entry = hass.config_entries.async_get_entry(usage.config_entry_id)
        return None if entry is None else options_to_read(entry)

    if usage.kind == "template":
        if read_again.yaml_template_entities is None:
            read_again.yaml_template_entities = {
                template_entity.entity_id: template_entity.config
                for template_entity in async_get_yaml_template_entities(hass)
            }
        return read_again.yaml_template_entities.get(usage.id)

    if usage.kind != "dashboard":
        return None

    if read_again.dashboards is None:
        read_again.dashboards = (
            {
                url_path: config
                async for _dashboard, url_path, config in async_dashboard_configs(
                    lovelace_data.dashboards
                )
            }
            if (lovelace_data := hass.data.get(lovelace.DOMAIN))
            else {}
        )

    return read_again.dashboards.get(usage.id)


def _looked_up_on_dashboard(config: Any, lookups: str) -> frozenset[str] | None:
    """Return what the markdown cards of a dashboard hand these lookups.

    Read the way the dashboard was read when the usage was found: as stored,
    and with each decluttering card filled in with its variables. Only drawn
    does `[[room]]` turn into the name of the room. None when a drawn card
    still has a placeholder nothing filled in: that could stand for the ID
    or the name alike.
    """

    def _looked_up(node: Any) -> frozenset[str]:
        return frozenset(
            value
            for reading in read_markdown_templates(node)
            for value in registry_lookups_in_reading(reading, lookups)
        )

    as_stored = _looked_up(config)
    if not isinstance(config, dict):
        return as_stored

    templates = config.get(_DECLUTTERING_TEMPLATES)
    as_drawn = _looked_up(
        [
            card
            for view in config.get("views") or []
            if isinstance(view, dict)
            for card in _decluttering_cards_drawn(view, templates)
        ]
    )
    if any("[[" in value for value in as_drawn):
        return None
    return as_stored | as_drawn


def _looked_up_again(usage: Usage, config: Any, lookups: str) -> frozenset[str] | None:
    """Return what the templates of a usage hand these lookups, read again.

    On a dashboard only a markdown card has a template, see
    `_looked_up_on_dashboard`.
    """
    if usage.kind == "dashboard":
        return _looked_up_on_dashboard(config, lookups)
    return registry_lookups_in_configuration(
        config, lookups, names_given_to_templates(config)
    )


def _areas_as_targets(usage: Usage, config: Any) -> set[str]:
    """Return the areas a usage names outside its templates: by their ID."""
    if usage.kind == "dashboard":
        return extract_areas_from_dashboard_node(config)
    return set(extract_targets_from_config(config).area_ids)


@dataclass(frozen=True, slots=True)
class LookedUpAgain:
    """What a usage hands the template lookups of an area, floor or label.

    `by_name` is what goes to a lookup that only takes a name, like
    `label_id('garden')`: that finds the label named garden, never the one
    with the ID `garden`. So it is a name, however it is spelled. None when
    a placeholder on a dashboard could stand for the ID or the name alike.

    `only_a_floor` is, for an area, what only `floor_name()` and
    `floor_id()` are handed, and a floor has. Those two try the floors
    before any area, so they find that floor and never get to the areas.
    """

    by_name: frozenset[str] | None
    only_a_floor: frozenset[str] = frozenset()


@callback
def _async_found_by_a_floor(
    hass: HomeAssistant,
    floor_ids_first: frozenset[str],
    floor_names_first: frozenset[str],
) -> tuple[frozenset[str], frozenset[str]]:
    """Return what a floor takes first, and what goes on to the areas.

    The way Home Assistant does, with the floors there are now:
    `floor_name()` tries a floor ID first, `floor_id()` the name and the
    aliases of a floor (`extensions/floors.py`, `FloorExtension`). Handed
    to both, a value one of them takes as an area's is an area's.
    """
    floor_registry = fr.async_get(hass)
    floor_ids = {
        value
        for value in floor_ids_first
        if floor_registry.async_get_floor(value) is not None
    }
    floor_names = {
        value
        for value in floor_names_first
        if floor_registry.async_get_floor_by_name(value) is not None
        or floor_registry.async_get_floors_by_alias(value)
    }

    to_the_areas = (floor_ids_first - floor_ids) | (floor_names_first - floor_names)
    return frozenset((floor_ids | floor_names) - to_the_areas), to_the_areas


async def async_looked_up_again(
    hass: HomeAssistant,
    usage: Usage,
    kind: ReferenceType,
    read_again: ReadAgain,
) -> LookedUpAgain | None:
    """Return what a usage hands the lookups of an area, floor or label.

    Read again from the configuration the usage was found in. None when it
    cannot be read again. Nothing for any other kind: only an area, a floor
    or a label is looked up by its name.
    """
    if (lookups := _LOOKUPS_BY_NAME.get(kind)) is None:
        return LookedUpAgain(frozenset())

    if (config := await _async_config_of(hass, usage, read_again)) is None:
        return None

    with read_once():
        by_name = _looked_up_again(usage, config, lookups)
        if kind != "area":
            return LookedUpAgain(by_name)

        floor_ids_first = _looked_up_again(usage, config, "floor_ids_first")
        floor_names_first = _looked_up_again(usage, config, "floor_names_first")
        if by_name is None or floor_ids_first is None or floor_names_first is None:
            return LookedUpAgain(None)

        only_a_floor, to_the_areas = _async_found_by_a_floor(
            hass, floor_ids_first, floor_names_first
        )
        # Named for an area elsewhere in it, it is the area's all the same.
        named_for_an_area = (
            _looked_up_again(usage, config, "areas") or frozenset()
        ) | _areas_as_targets(usage, config)
        return LookedUpAgain(by_name | to_the_areas, only_a_floor - named_for_an_area)


# Where a device can be named, but `async_find_device_usages` does not look:
# the repairs about unknown devices only read automations and scripts.
DEVICE_USAGES_NOT_READ: Final = (
    "Dashboards.",
    "Template helpers, and template entities from YAML.",
    "The settings of other integrations.",
)


async def async_find_device_usages(hass: HomeAssistant, device_id: str) -> list[Usage]:
    """Return the automations and scripts that name a device.

    Only those, see `DEVICE_USAGES_NOT_READ`.

    Read the way the repairs about unknown devices read them: what Home
    Assistant says they reference, the device functions in their templates,
    and not what only a disabled step names. Unlike that repair, an event
    trigger filtering on the `device_id` counts. The repair leaves it out
    because that ID is whatever the integration puts in its events, maybe
    no device at all. For a device that is there, it is a use all the same.
    """
    instances = hass.data.get(DATA_INSTANCES, {})

    usages: list[Usage] = []
    for domain in (automation.DOMAIN, script.DOMAIN):
        if (component := instances.get(domain)) is None:
            continue

        for index, entity in enumerate(list(component.entities)):
            if index and index % INSPECTION_YIELD_INTERVAL == 0:
                await asyncio.sleep(0)

            with reading_for(entity):
                named = device_ids_named_in(entity)

            if device_id in named:
                usages.append(
                    Usage(
                        kind=domain,
                        id=entity.entity_id,
                        name=entity.name or entity.entity_id,
                        matched_as="device",
                        edit_url=_edit_url(domain, entity),
                    )
                )

    return usages


def _find_in_scenes(hass: HomeAssistant, reference: str) -> list[Usage]:
    """Return the scenes that set the entity."""
    if (scenes := hass.data.get(_SCENES)) is None:
        return []

    return [
        Usage(
            kind="scene",
            id=entity.entity_id,
            name=entity.name or entity.entity_id,
            matched_as="entity",
            edit_url=_edit_url("scene", entity),
        )
        for entity in list(scenes.entities.values())
        if reference in entity.scene_config.states
    ]


def _find_in_groups(hass: HomeAssistant, reference: str) -> list[Usage]:
    """Return the groups that have the entity as a member.

    Read off the group entities, the way the group repair reads them, so the
    ones from YAML count as much as the ones made in the UI.
    """
    return [
        Usage(
            kind="group",
            id=entity.entity_id,
            name=entity.name or entity.entity_id,
            matched_as="entity",
        )
        for entity, members in async_group_members(hass)
        if reference in members
    ]


def _named_by_view(
    view: Any, wanted: tuple[ReferenceType, ...]
) -> dict[ReferenceType, set[str]]:
    """Return what one dashboard view names, read the way its repairs read it."""
    named: dict[ReferenceType, set[str]] = {}
    if "entity" in wanted:
        named["entity"] = extract_entities_from_dashboard_node(view)
    if "action" in wanted:
        named["action"] = extract_actions_from_dashboard_node(view)
    # A markdown card's template can name an area, floor or label too, by
    # its ID, its name or an alias, the way any other template does.
    markdown = (
        extract_markdown_registry_lookups_from_dashboard_node(view)
        if any(kind in _TEMPLATE_LOOKUPS for kind in wanted)
        else {}
    )
    if "area" in wanted:
        named["area"] = extract_areas_from_dashboard_node(view).union(
            *(markdown[lookup] for lookup in _TEMPLATE_LOOKUPS["area"])
        )
    if "floor" in wanted:
        named["floor"] = extract_floors_from_dashboard_node(view).union(
            *(markdown[lookup] for lookup in _TEMPLATE_LOOKUPS["floor"])
        )
    if "label" in wanted:
        named["label"] = extract_labels_from_dashboard_node(view).union(
            *(markdown[lookup] for lookup in _TEMPLATE_LOOKUPS["label"])
        )
    return named


# Decluttering-card draws a card kept under this key at the dashboard root,
# with every `[[name]]` in it filled in from the card's variables, or else the
# defaults of the template. A picture elements row keeps an `element` instead.
_DECLUTTERING_CARD = "custom:decluttering-card"
_DECLUTTERING_TEMPLATES = "decluttering_templates"
_DECLUTTERING_DRAWS = ("card", "element")


def _placeholder_values(entries: Any) -> dict[str, Any]:
    """Return the values decluttering-card fills its placeholders with.

    Written as a list of one-key mappings, or now and then as one mapping.
    """
    if isinstance(entries, dict):
        entries = [entries]
    if not isinstance(entries, list):
        return {}

    return {
        str(name): value
        for entry in entries
        if isinstance(entry, dict)
        for name, value in entry.items()
    }


def _filled_in_key(key: Any, values: dict[str, Any]) -> Any:
    """Return a mapping key with its placeholders filled in, if it stays text."""
    if not isinstance(key, str):
        return key

    filled = _filled_in(key, values)
    return filled if isinstance(filled, str) else key


def _filled_in(node: Any, values: dict[str, Any]) -> Any:
    """Return a copy of a node with its `[[name]]` placeholders filled in.

    A string that is nothing but the placeholder takes the value as it is, a
    list of entities for example, the way decluttering-card does it. One that
    stays unfilled keeps its placeholder, and is left alone by the readers.
    """
    if isinstance(node, list):
        return [_filled_in(item, values) for item in node]

    if isinstance(node, dict):
        # Keys are filled in too, only where they stay text: the card is
        # filled in as one JSON text, keys and all.
        return {
            _filled_in_key(key, values): _filled_in(value, values)
            for key, value in node.items()
        }

    if not isinstance(node, str):
        return node

    if node.startswith("[[") and node.endswith("]]") and node[2:-2] in values:
        return values[node[2:-2]]

    # Inside a longer string, decluttering-card fills in what reads as text in
    # JavaScript. A list or mapping goes in only as the whole value, above.
    for name, value in values.items():
        if isinstance(value, bool):
            node = node.replace(f"[[{name}]]", "true" if value else "false")
        elif not isinstance(value, (dict, list)):
            node = node.replace(f"[[{name}]]", str(value))
    return node


def _decluttering_cards_drawn(
    node: Any, templates: Any, filling_in: frozenset[str] = frozenset()
) -> list[Any]:
    """Return the decluttering cards in a node as the frontend draws them.

    The template filled in, and so are the decluttering cards in there. Not
    one that is already being filled in further up: a template that draws
    itself would never end.
    """
    if not isinstance(templates, dict):
        return []

    drawn: list[Any] = []
    for card in cards_of_type(node, _DECLUTTERING_CARD):
        name = card.get("template")
        if not isinstance(name, str) or name in filling_in:
            continue

        template = templates.get(name)
        if not isinstance(template, dict):
            continue

        values = {
            **_placeholder_values(template.get("default")),
            **_placeholder_values(card.get("variables")),
        }
        for key in _DECLUTTERING_DRAWS:
            if key in template:
                filled = _filled_in(template[key], values)
                drawn.append(filled)
                drawn.extend(
                    _decluttering_cards_drawn(filled, templates, filling_in | {name})
                )

    return drawn


def decluttering_cards_drawn_in(node: Any, config: Any) -> list[Any]:
    """Return what the decluttering cards in a node draw, filled in.

    From the templates the dashboard config keeps at its root. A template
    no card uses draws nothing. What comes back is put together for this
    one reading: a reader that remembers reads it inside `read_once`.
    """
    if not isinstance(config, dict):
        return []
    return _decluttering_cards_drawn(node, config.get(_DECLUTTERING_TEMPLATES))


def _named_by_view_with_what_it_draws(
    view: Any, templates: Any, wanted: tuple[ReferenceType, ...]
) -> dict[ReferenceType, set[str]]:
    """Return what one view names, the decluttering cards on it filled in.

    The template on its own holds `[[room]]`, the card on the view holds
    `room: attic`, and neither names the attic. Only drawn together do they.
    """
    named = _named_by_view(view, wanted)
    if not (drawn := _decluttering_cards_drawn(view, templates)):
        return named

    # Put together for this one reading, like the root below.
    with read_once():
        also_named = _named_by_view(drawn, wanted)
    return {kind: found | also_named[kind] for kind, found in named.items()}


def _named_by_dashboard(
    config: dict[str, Any], wanted: tuple[ReferenceType, ...]
) -> list[tuple[int | str, dict[ReferenceType, set[str]]]]:
    """Return what each view of one dashboard names, see `_async_read_dashboards`."""
    views: list[tuple[int | str, dict[ReferenceType, set[str]]]] = []
    templates = config.get(_DECLUTTERING_TEMPLATES)
    for view_index, view in enumerate(config.get("views") or []):
        if isinstance(view, dict):
            views.append(
                (
                    view.get("path") or view_index,
                    _named_by_view_with_what_it_draws(view, templates, wanted),
                )
            )
    if isinstance(strategy := config.get("strategy"), dict):
        views.append((0, _named_by_view(strategy, wanted)))

    # A card template is kept under a name of its own choosing, and a
    # name like `filter` reads as an auto-entities matcher. So each
    # template is read by itself too, without the name above it.
    rest_of_root = [
        value for key, value in config.items() if key not in ("views", "strategy")
    ]
    templates = [
        template
        for value in rest_of_root
        if isinstance(value, dict)
        for template in value.values()
    ]

    # Put together for this one reading, so not remembered: it would
    # only pile up with the dashboard until that changes.
    if rest_of_root:
        with read_once():
            views.append((0, _named_by_view([*rest_of_root, *templates], wanted)))

    return views


async def _async_read_dashboards(
    hass: HomeAssistant,
    wanted: tuple[ReferenceType, ...],
    *,
    unreadable: set[str] | None = None,
) -> AsyncIterator[
    tuple[Dashboard, str, list[tuple[int | str, dict[ReferenceType, set[str]]]]]
]:
    """Yield every dashboard, its URL path, and what each of its views names.

    A dashboard run by a strategy, like the areas dashboard, has no views
    stored at all: only the strategy and its options. The views it makes are
    opened from the first one, so that is where what it names is.

    The rest of the root is read too, which the repairs leave alone. A card
    template kept there, like button-card's `button_card_templates`, is drawn
    wherever a view uses it, maybe by its name only. What it names is in use,
    and a use missed here makes an area, floor or label look like it can go.
    Put on the first view as well, as no one view holds it.

    A decluttering card is read once more on its view, its template filled
    in with its variables, see `_named_by_view_with_what_it_draws`.

    Given `unreadable`, the URL path of one that would not load goes in it,
    see `async_dashboard_configs`.
    """
    if (lovelace_data := hass.data.get(lovelace.DOMAIN)) is None:
        return

    async for dashboard, url_path, config in async_dashboard_configs(
        lovelace_data.dashboards, unreadable=unreadable
    ):
        if not isinstance(config, dict):
            continue

        with reading_dashboard(dashboard):
            views = _named_by_dashboard(config, wanted)

        yield dashboard, url_path, views


def _matched_in_views(
    views: list[tuple[int | str, dict[ReferenceType, set[str]]]],
    reference: str,
    also_called: dict[ReferenceType, frozenset[str]],
) -> dict[ReferenceType, tuple[int | str, frozenset[str]]]:
    """Return what a dashboard uses the reference as: the first view, and by what.

    By what in every view, not only the first: a rename asks about all of it.
    """
    matched: dict[ReferenceType, tuple[int | str, frozenset[str]]] = {}
    for view_path, named in views:
        for matched_as, values in _matches(named, reference, also_called).items():
            first_view, so_far = matched.get(matched_as, (view_path, frozenset()))
            matched[matched_as] = (first_view, so_far | values)
    return matched


async def _async_find_in_dashboards(
    hass: HomeAssistant,
    reference: str,
    wanted: tuple[ReferenceType, ...],
    also_called: dict[ReferenceType, frozenset[str]],
    unreadable: set[str] | None = None,
) -> list[Usage]:
    """Return the dashboards that use the reference, pointing at the first view."""
    usages: list[Usage] = []
    async for dashboard, url_path, views in _async_read_dashboards(
        hass, wanted, unreadable=unreadable
    ):
        title = (dashboard.config or {}).get("title", url_path)
        usages.extend(
            Usage(
                kind="dashboard",
                id=url_path,
                name=title,
                matched_as=matched_as,
                edit_url=f"/{url_path}/{view_path}?edit=1",
                matched_values=values,
            )
            for matched_as, (view_path, values) in _matched_in_views(
                views, reference, also_called
            ).items()
        )

    return usages


async def _async_named_by_helper(
    hass: HomeAssistant,
    entry: ConfigEntry,
    wanted: tuple[ReferenceType, ...],
    known_services: set[str],
    registry_options: dict[str, Any] | None = None,
) -> dict[ReferenceType, set[str]]:
    """Return what one helper names, read the way its repairs read it.

    A helper can store its source as an entity registry ID rather than an
    entity ID, so each one is resolved before it is compared. A template
    helper is read the way its two repairs read it: the templates, and the
    actions some of its types run.
    """
    named: dict[ReferenceType, set[str]] = {}

    if entry.domain == _TEMPLATE_HELPER_DOMAIN:
        if "entity" in wanted:
            # A copy made for this one find, so nothing of it is remembered:
            # no one hands this very copy in again, and every find would
            # keep another set of readings of it.
            options = dict(entry.options)
            with read_once():
                shadowed = names_given_to_templates(options)
                named["entity"] = await async_entity_ids_in_configuration(
                    options, shadowed, known_services=known_services
                ) | await async_extract_entities_from_helper_actions(
                    hass, options, known_services=known_services, shadowed=shadowed
                )
        if "action" in wanted:
            named["action"] = find_services_in_helper_options(
                entry.options, include_disabled=True
            )
        # The copy the template repairs read, and remember what they read of:
        # the areas, floors and labels are asked about after every reload.
        if registry_options is None:
            registry_options = options_to_read(entry)
        named.update(registry_names_in_configuration(registry_options, wanted))
        return named

    # Every other helper only ever holds entities.
    if "entity" not in wanted:
        return named

    if not (sources := _helper_sources(entry)):
        return named

    entity_registry = er.async_get(hass)
    named["entity"] = {
        er.async_resolve_entity_id(entity_registry, source) or source
        for source in sources
    }
    return named


def _helper_sources(entry: ConfigEntry) -> Iterable[str]:
    """Return the entities a helper other than a template helper is made from.

    As it keeps them: by entity ID, or by entity registry ID.
    """
    if entry.domain == _MIN_MAX_HELPER_DOMAIN:
        return min_max_members(entry)
    if entry.domain in SOURCE_OPTION_KEYS or entry.domain == "bayesian":
        return async_helper_sources(entry)
    return ()


async def _async_read_helpers(
    hass: HomeAssistant,
    wanted: tuple[ReferenceType, ...],
    known_services: set[str],
) -> AsyncIterator[tuple[ConfigEntry, dict[ReferenceType, set[str]]]]:
    """Yield every helper, with what it names.

    Only a template helper names an area, floor or label, so asked for those
    alone, only template helpers are read.
    """
    entries = (
        hass.config_entries.async_entries(_TEMPLATE_HELPER_DOMAIN)
        if all(kind in _TEMPLATE_LOOKUPS for kind in wanted)
        else hass.config_entries.async_entries()
    )
    for index, entry in enumerate(entries):
        if index and index % INSPECTION_YIELD_INTERVAL == 0:
            await asyncio.sleep(0)

        yield entry, await _async_named_by_helper(hass, entry, wanted, known_services)


async def _async_find_in_helpers(
    hass: HomeAssistant,
    reference: str,
    wanted: tuple[ReferenceType, ...],
    known_services: set[str],
    also_called: dict[ReferenceType, frozenset[str]],
) -> list[Usage]:
    """Return the helpers that use the reference."""
    return [
        Usage(
            kind="template" if entry.domain == _TEMPLATE_HELPER_DOMAIN else "helper",
            id=async_name_helper_in_the_registry(hass, entry.entry_id),
            name=entry.title,
            matched_as=matched_as,
            config_entry_id=entry.entry_id,
            matched_values=matched_values,
        )
        async for entry, named in _async_read_helpers(hass, wanted, known_services)
        for matched_as, matched_values in _matches(
            named, reference, also_called
        ).items()
    ]


# What every template entity from YAML names of the areas, floors and labels,
# by its entity ID, with what it was read from.
_NAMED_BY_YAML_TEMPLATE_ENTITIES: HassKey[
    dict[str, tuple[YamlTemplateEntity, dict[ReferenceType, set[str]]]]
] = HassKey("spook_named_by_yaml_template_entities")


def _named_by_yaml_template_entity(
    template_entity: YamlTemplateEntity,
    remembered: dict[str, tuple[YamlTemplateEntity, dict[ReferenceType, set[str]]]],
) -> dict[ReferenceType, set[str]]:
    """Return the areas, floors and labels one template entity from YAML names.

    All three at once, and remembered with what it was read from. Its
    configuration is put together anew every round, so the readers cannot
    remember it the way they remember an automation's; what it names is
    small, and still holds for as long as Home Assistant did not set the
    entity up again (`YamlTemplateEntity.is_read_from`). After a reload, only
    what the reload changed is read again.
    """
    known = remembered.get(template_entity.entity_id)
    if known is not None and template_entity.is_read_from(known[0]):
        return known[1]

    # Read without remembering, the way the template repairs read it: no
    # one hands this very configuration in again.
    with read_once():
        named = registry_names_in_configuration(
            template_entity.config, _REGISTRY_REFERENCE_TYPES
        )
    remembered[template_entity.entity_id] = (template_entity, named)
    return named


async def _async_read_yaml_template_entities(
    hass: HomeAssistant, wanted: tuple[ReferenceType, ...]
) -> AsyncIterator[tuple[YamlTemplateEntity, dict[ReferenceType, set[str]]]]:
    """Yield every template entity from YAML, with the areas, floors and labels it names.

    Its templates, its own actions (like a switch's `turn_on`), and for a
    trigger based one the triggers, conditions and actions of its section.
    """
    if not any(kind in _TEMPLATE_LOOKUPS for kind in wanted):
        return

    template_entities = async_get_yaml_template_entities(hass)

    # One that is gone is forgotten, what it was read from with it.
    remembered = hass.data.setdefault(_NAMED_BY_YAML_TEMPLATE_ENTITIES, {})
    there = {template_entity.entity_id for template_entity in template_entities}
    for gone in remembered.keys() - there:
        del remembered[gone]

    for index, template_entity in enumerate(template_entities):
        if index and index % INSPECTION_YIELD_INTERVAL == 0:
            await asyncio.sleep(0)

        named = _named_by_yaml_template_entity(template_entity, remembered)
        yield template_entity, {kind: named[kind] for kind in wanted if kind in named}


async def _async_find_in_yaml_template_entities(
    hass: HomeAssistant,
    reference: str,
    wanted: tuple[ReferenceType, ...],
    also_called: dict[ReferenceType, frozenset[str]],
) -> list[Usage]:
    """Return the template entities from YAML that use the reference."""
    return [
        Usage(
            kind="template",
            id=template_entity.entity_id,
            name=template_entity.name,
            matched_as=matched_as,
            matched_values=matched_values,
        )
        async for template_entity, named in _async_read_yaml_template_entities(
            hass, wanted
        )
        for matched_as, matched_values in _matches(
            named, reference, also_called
        ).items()
    ]


def dashboards_not_read(unreadable: set[str]) -> tuple[str, ...]:
    """Return what to say about the dashboards that would not load, if any."""
    if not unreadable:
        return ()
    return (f"Dashboards that would not load: {', '.join(sorted(unreadable))}.",)


async def async_find_usages(
    hass: HomeAssistant,
    reference: str,
    reference_types: tuple[ReferenceType, ...],
    *,
    unreadable_dashboards: set[str] | None = None,
) -> list[Usage]:
    """Return every place the reference is used, as any of the given types.

    Given `unreadable_dashboards`, the URL path of a dashboard that would not
    load goes in it: what that one uses, nobody knows.
    """
    known_services = async_get_all_services(hass)
    also_called = {
        kind: names
        for kind in reference_types
        if (names := async_names_it_goes_by(hass, kind, reference))
    }

    usages = await _async_find_in_automations_and_scripts(
        hass, reference, reference_types, known_services, also_called
    )
    usages.extend(
        await _async_find_in_dashboards(
            hass, reference, reference_types, also_called, unreadable_dashboards
        )
    )

    # Scenes and groups only ever hold entities.
    if "entity" in reference_types:
        usages.extend(_find_in_scenes(hass, reference))
        usages.extend(_find_in_groups(hass, reference))

    usages.extend(
        await _async_find_in_helpers(
            hass, reference, reference_types, known_services, also_called
        )
    )
    usages.extend(
        await _async_find_in_yaml_template_entities(
            hass, reference, reference_types, also_called
        )
    )

    return usages


@dataclass(frozen=True, slots=True)
class Reread:
    """One place as it would be saved, to read again for a reference.

    What it is read from depends on what it is: a stand-in for an
    automation or script (`draft_checking.async_draft_entity`), the
    configuration of a scene or dashboard, or a stand-in for the config
    entry of a helper or group, holding the options it would get.
    """

    kind: str
    read: Any


async def async_still_names(
    hass: HomeAssistant,
    reread: Reread,
    reference: str,
    reference_types: tuple[ReferenceType, ...] | Literal["device"],
) -> bool:
    """Return whether a place, as it would be saved, still names the reference.

    By every route the search found it by: with the very same readers, an
    area by its name or an alias included. A fix that leaves the reference
    standing somewhere in a place is no fix of that place.
    """
    read = reread.read
    with read_once():
        if reference_types == "device":
            return reference in device_ids_named_in(read)

        also_called = {
            kind: names
            for kind in reference_types
            if (names := async_names_it_goes_by(hass, kind, reference))
        }
        known_services = async_get_all_services(hass)
        named: dict[ReferenceType, set[str]]

        if reread.kind in (automation.DOMAIN, script.DOMAIN):
            reader = (
                _async_named_by_automation
                if reread.kind == automation.DOMAIN
                else _async_named_by_script
            )
            named = await reader(hass, read, reference_types, known_services)
        elif reread.kind == "scene":
            entities = read.get("entities") if isinstance(read, dict) else None
            return isinstance(entities, dict) and reference in entities
        elif reread.kind == "dashboard":
            views = _named_by_dashboard(read, reference_types)
            return bool(_matched_in_views(views, reference, also_called))
        elif reread.kind == "group":
            return reference in (read.options.get("entities") or [])
        else:
            named = await _async_named_by_helper(
                hass,
                read,
                reference_types,
                known_services,
                registry_options=dict(read.options),
            )

    return bool(_matches(named, reference, also_called))


def _add_named(
    found: dict[ReferenceType, set[str]], named: dict[ReferenceType, set[str]]
) -> None:
    """Add what one configuration names to what was found so far."""
    for kind, values in named.items():
        found[kind].update(values)


async def _async_read_registry_names(
    hass: HomeAssistant,
) -> dict[ReferenceType, NamedRegistryReferences]:
    """Return every area, floor and label named anywhere, read now."""
    wanted = _REGISTRY_REFERENCE_TYPES
    found: dict[ReferenceType, set[str]] = {kind: set() for kind in wanted}
    # The automations and scripts have theirs read by the plain questions
    # already, see `registry_usage`.
    mentioned: set[str] = set()
    unreadable: set[str] = set()

    # The event loop gets a turn after every one read. The first read of a
    # configuration reads every template in it, and that runs after every
    # reload, where finding usages is something somebody asked for once.
    async for _domain, _entity, named in _async_read_automations_and_scripts(
        hass, wanted, _NO_SERVICES
    ):
        _add_named(found, named)
        await asyncio.sleep(0)
    async for entry, named in _async_read_helpers(hass, wanted, _NO_SERVICES):
        _add_named(found, named)
        collect_mentioned_strings(entry.options, mentioned)
        await asyncio.sleep(0)
    async for template_entity, named in _async_read_yaml_template_entities(
        hass, wanted
    ):
        _add_named(found, named)
        collect_mentioned_strings(template_entity.config, mentioned)
        await asyncio.sleep(0)
    async for _dashboard, _url_path, views in _async_read_dashboards(
        hass, wanted, unreadable=unreadable
    ):
        for _view_path, named in views:
            _add_named(found, named)

    every_string = frozenset(mentioned)
    return {
        kind: NamedRegistryReferences.of(values, every_string, complete=not unreadable)
        for kind, values in found.items()
    }


async def _async_read_from(hass: HomeAssistant) -> dict[Hashable, object]:
    """Return everything the areas, floors and labels named are read from.

    Each automation and script with its configuration, each template helper
    with its options, each template entity from YAML with what Home
    Assistant set it up from, and each dashboard with its configuration.
    Home Assistant never changes any of those in place: a change is a new
    one. So while every one of them is the very same object, what was read
    from them still holds. Something added or gone changes what is in here.

    A dashboard is the exception: saved, its configuration can be the same
    object, changed. Home Assistant says so, and the last change it said so
    for is in here too. So is whether it could be read: one with nothing
    stored and one that will not load both come back without a
    configuration, and only the second leaves what was read incomplete.

    The dashboards are loaded first, which hands the event loop a turn. All
    the rest is taken after, in one go, so nothing changes between taking
    this and comparing it (see `async_registry_names_everywhere`).
    """
    read_from: dict[Hashable, object] = {}

    if (lovelace_data := hass.data.get(lovelace.DOMAIN)) is not None:
        unreadable: set[str] = set()
        async for dashboard, url_path, config in async_dashboard_configs(
            lovelace_data.dashboards, unreadable=unreadable
        ):
            read_from[("dashboard", url_path)] = dashboard
            read_from[("dashboard configuration", url_path)] = config
            read_from[("dashboard unreadable", url_path)] = url_path in unreadable

    read_from["dashboard change"] = async_last_dashboard_change(hass)

    for domain in (automation.DOMAIN, script.DOMAIN):
        if component := hass.data.get(DATA_INSTANCES, {}).get(domain):
            for entity in list(component.entities):
                read_from[entity] = getattr(entity, "raw_config", None)

    for entry in hass.config_entries.async_entries(_TEMPLATE_HELPER_DOMAIN):
        read_from[("helper", entry.entry_id)] = entry.options

    for entity_id, sources in async_yaml_template_sources(hass).items():
        for index, source in enumerate(sources):
            read_from[("template", entity_id, index)] = source

    return read_from


def _still_holds(then: dict[Hashable, object], now: dict[Hashable, object]) -> bool:
    """Return whether it was all read from the very same things as there are now."""
    return len(then) == len(now) and all(
        then.get(key, _NOT_READ) is value for key, value in now.items()
    )


# Something nothing was read from.
_NOT_READ = object()

# How long what was read is kept after the last ask. The three repairs that
# ask look after the same reload, a few seconds apart, and then nobody asks
# for a long time: kept for that time, it would only hold on to what it was
# read from. The same as the strings of the house in `references/extraction.py`.
_KEPT_AFTER_AN_ASK = timedelta(minutes=1)


@dataclass(slots=True)
class _NamedInTheHouse:
    """Every area, floor and label named anywhere, and what it was read from."""

    named: dict[ReferenceType, NamedRegistryReferences]
    read_from: dict[Hashable, object]
    let_go: Callable[[], None] | None = None


_NAMED_IN_THE_HOUSE: HassKey[_NamedInTheHouse] = HassKey("spook_named_in_the_house")


@callback
def _async_let_go_of_what_is_named(hass: HomeAssistant, *_: Any) -> None:
    """Forget what is named in the house, and the timer that would."""
    if (known := hass.data.pop(_NAMED_IN_THE_HOUSE, None)) and known.let_go:
        known.let_go()


async def async_registry_names_everywhere(
    hass: HomeAssistant, kind: ReferenceType, *, shared: bool = False
) -> NamedRegistryReferences:
    """Return every area, floor or label named anywhere, as written.

    Read the way `async_find_usages` reads them: what the automations and
    scripts target or hand a template lookup, what the template helpers and
    the template entities from YAML do, and what the dashboards show, target
    or list. All three kinds in one go, for every one of them asked about.

    With `shared`, what was read is kept for whoever asks next: the empty
    areas, empty floors and unused labels repairs all ask after the same
    reload. Handed out again only while everything it was read from is still
    the very same, see `_async_read_from`. Without it, it is read anew, for
    the one about to delete something and asking right before.
    """
    if not shared:
        # The event loop moves on while it is read, and something read
        # early may change before the rest is. What it was read from is
        # taken before and after: anything changed in between leaves it
        # incomplete, and nothing is deleted on it. The last look is taken
        # without a turn of the loop, and so is everything up to the delete.
        read_from = await _async_read_from(hass)
        named = (await _async_read_registry_names(hass))[kind]
        if not _still_holds(read_from, await _async_read_from(hass)):
            return replace(named, complete=False)
        return named

    # Taken before reading, so whatever changes while it is read is a change
    # the next one to ask sees.
    read_from = await _async_read_from(hass)

    known = hass.data.get(_NAMED_IN_THE_HOUSE)
    if known is None or not _still_holds(known.read_from, read_from):
        named = await _async_read_registry_names(hass)
        _async_let_go_of_what_is_named(hass)
        known = hass.data[_NAMED_IN_THE_HOUSE] = _NamedInTheHouse(named, read_from)

    # Kept for whoever asks next, and let go once nobody has for a while.
    if known.let_go:
        known.let_go()
    known.let_go = async_call_later(
        hass,
        _KEPT_AFTER_AN_ASK,
        HassJob(
            partial(_async_let_go_of_what_is_named, hass),
            # Nothing to let go of once Home Assistant stops.
            cancel_on_shutdown=True,
        ),
    )
    return known.named[kind]


# Everything the places of the house are read for at once, for X-ray. The
# actions are left out: X-ray asks about things, not about what they do.
EVERYTHING_NAMED: Final[tuple[ReferenceType, ...]] = (
    "entity",
    "area",
    "floor",
    "label",
)

# Why part of a place cannot be told, on top of what its templates hide
# (`template_doubt.unsure_in_configuration`).
#
# An automation or script Home Assistant could not load, and kept nothing of
# to read.
UNSURE_NOT_LOADED: Final = "not_loaded"
# A dashboard run by a strategy, like the areas dashboard: it makes its views
# when it is opened. Only the options of the strategy are read.
UNSURE_DRAWN_WHEN_OPENED: Final = "drawn_when_opened"
# Why the scripts an automation or script calls cannot all be told: a
# template picks an action when it runs. Only said with what it reaches:
# the script it calls uses what it uses itself, as a place of its own.
UNSURE_CALLS_WORKED_OUT: Final = "calls_worked_out"


@dataclass(frozen=True, slots=True)
class Place:  # pylint: disable=too-many-instance-attributes
    """One place that names things, and what it names, as written.

    Read by the very readers `async_find_usages` uses, the way the repairs
    read them, so the two never disagree about what a place names. `named`
    is by kind: `entity`, `device`, `area`, `floor` and `label`, each as
    written. An area, floor or label can be named by its name or an alias
    too; telling which one that is, is for whoever asks (`_matches`).

    `views` is, for a dashboard, what each of its views names, to point at
    the first one that names something. `unsure` says why part of it cannot
    be told from reading it, so nobody takes what is missing for unused.
    """

    kind: str
    id: str
    name: str
    named: dict[str, frozenset[str]]
    edit_url: str | None = None
    views: tuple[tuple[int | str, dict[ReferenceType, set[str]]], ...] = ()
    unsure: frozenset[str] = frozenset()
    #: An automation or script Home Assistant could not load.
    failed: bool = False
    #: The blueprint it was made from: what it names, it names with the
    #: inputs filled in.
    blueprint: str | None = None
    config_entry_id: str | None = None
    #: The areas, floors, labels and devices it only names for steps that
    #: touch some entities in there, by kind and value as written, see
    #: `target_touching`. One not in here reaches everything in it.
    touches: Mapping[tuple[str, str], Touches] = field(default_factory=dict)
    #: What each of what it names does there, by kind and value as written,
    #: see `usage/roles.py`. One not in here has no role told.
    roles: Mapping[tuple[str, str], frozenset[Role]] = field(default_factory=dict)
    #: The role of everything it names, for a place that has only one: a
    #: scene does, a dashboard shows.
    role_of_all: Role | None = None
    #: What each role can touch through an area, floor or label it only
    #: names for steps that hold to a filter, see `_touches_by_role`. None
    #: for a role that reaches everything in there.
    role_touches: Mapping[tuple[str, str], Mapping[Role, Touches | None]] = field(
        default_factory=dict
    )
    #: The scripts an automation or script calls by their entity ID, as a
    #: `script.turn_on` or `script.toggle` step targets them: see
    #: `_scripts_called`.
    calls: frozenset[str] = frozenset()
    #: The scripts it calls by their own action, by the key that action is
    #: named after. Which entity has that key is asked when answering: a
    #: rename does not change this configuration, so it is not read again.
    calls_by_key: frozenset[str] = frozenset()
    #: The entity registry IDs a step's `target` names a script it runs
    #: by. Which entity has one is asked when answering, like for a key.
    calls_by_registry_id: frozenset[str] = frozenset()
    #: When a step runs every script, with `entity_id: all`: the scripts
    #: its exclude block takes out. Which the others are is asked when
    #: answering. None when no step runs every script.
    calls_every_script_but: frozenset[str] | None = None
    #: Whether a template picks an action it calls when it runs.
    calls_worked_out: bool = False

    def names(
        self, kind: str, reference: str, also_called: frozenset[str] = frozenset()
    ) -> bool:
        """Return whether this place names a reference, the way `_matches` says."""
        found = self.named.get(kind, frozenset())
        if reference in found:
            return True
        return bool(also_called) and any(
            normalize_name(value) in also_called for value in found
        )

    def roles_of(
        self, kind: str, reference: str, also_called: frozenset[str] = frozenset()
    ) -> frozenset[Role]:
        """Return the roles of a reference here, found the way `names` finds it."""
        if self.role_of_all is not None:
            return frozenset({self.role_of_all})
        if not self.roles:
            return frozenset()
        return frozenset().union(
            *(
                self.roles.get((kind, value), ())
                for value in self.named.get(kind, ())
                if value == reference
                or (also_called and normalize_name(value) in also_called)
            )
        )


def _frozen(named: dict[ReferenceType, set[str]]) -> dict[str, frozenset[str]]:
    """Return what a place names, the way a `Place` keeps it."""
    return {kind: frozenset(values) for kind, values in named.items() if values}


async def async_read_automation_or_script(
    hass: HomeAssistant,
    domain: str,
    entity: Any,
    known_services: set[str],
    step_touches: StepTouches = NOTHING_KNOWN,
) -> Place:
    """Return what one automation or script names, the way `async_find_usages` reads it.

    The devices too, the way `async_find_device_usages` reads them. One made
    from a blueprint is read with its inputs filled in: Home Assistant fills
    them in before it hands over its configuration, so an input that is an
    entity or a target is named like any other.
    """
    reader = (
        _async_named_by_automation
        if domain == automation.DOMAIN
        else _async_named_by_script
    )
    raw_config = getattr(entity, "raw_config", None)
    with reading_for(entity):
        named = _frozen(await reader(hass, entity, EVERYTHING_NAMED, known_services))
        if devices := device_ids_named_in(entity):
            named["device"] = frozenset(devices)
        unsure = (
            unsure_in_configuration(
                without_never_rendered(raw_config), names_given_to_templates(raw_config)
            )
            if raw_config
            else frozenset({UNSURE_NOT_LOADED})
        )
        touches = _touched_by_steps(raw_config, step_touches) if raw_config else {}
        roles = (
            await _async_roles(hass, domain, raw_config, named, known_services)
            if raw_config
            else {}
        )
        role_touches = (
            _touches_by_role(raw_config, domain, step_touches, roles, touches)
            if raw_config
            else {}
        )
        called = _scripts_called(entity)

    return Place(
        kind=domain,
        id=entity.entity_id,
        name=entity.name or entity.entity_id,
        named=named,
        edit_url=_edit_url(domain, entity),
        unsure=unsure,
        failed=isinstance(
            entity,
            (automation.UnavailableAutomationEntity, script.UnavailableScriptEntity),
        ),
        blueprint=getattr(entity, "referenced_blueprint", None),
        touches=touches,
        roles=roles,
        role_touches=role_touches,
        calls=called.by_entity_id,
        calls_by_key=called.by_key,
        calls_by_registry_id=called.by_registry_id,
        calls_every_script_but=called.every_script_but,
        calls_worked_out=called.worked_out,
    )


# What the script integration and Spook call their own actions in the
# script domain, next to one per script.
_SCRIPT_ACTIONS: Final = frozenset(
    {
        "turn_on",
        "turn_off",
        "toggle",
        "reload",
        "run_at",
        "run_in",
        "cancel_scheduled_run",
        "list_scheduled_runs",
        "get_traces",
    }
)
# The actions that run the scripts they target, now or later.
_RUNS_A_SCRIPT: Final = frozenset(
    {"script.turn_on", "script.toggle", "script.run_at", "script.run_in"}
)
# Where a step writes the action it calls, `action` before the older two.
_ACTION_KEYS: Final = ("action", "service", "service_template")


class _ScriptsCalled(NamedTuple):
    """The scripts an automation, script or one step calls, see `_scripts_called`."""

    by_entity_id: frozenset[str]
    by_key: frozenset[str]
    by_registry_id: frozenset[str]
    worked_out: bool
    every_script_but: frozenset[str] | None = None


def _scripts_called(entity: Any) -> _ScriptsCalled:
    """Return the scripts an automation or script calls, by entity ID, key or registry ID.

    By key, a script's own action, like `script.wake_up`: Home Assistant
    names it after the key, which stays when its entity is renamed. By
    entity ID, the scripts a `script.turn_on` or `script.toggle` step
    targets: not the one `script.turn_off` stops. Its `target` may name
    one by entity registry ID too, which Home Assistant resolves when it
    runs. And whether a template may pick a script when it runs: one in the action that may be a script's, or in
    the target of a step that runs one. `light.turn_{{ x }}` never is.

    Off the loaded steps, also those switched off: what the configuration
    names. One that failed to load has no steps to read.
    """
    loaded = getattr(entity, "action_script", None) or getattr(entity, "script", None)
    if loaded is None:
        return _ScriptsCalled(frozenset(), frozenset(), frozenset(), worked_out=False)

    called: set[str] = set()
    by_key: set[str] = set()
    by_registry_id: set[str] = set()
    worked_out = False
    every_script_but: frozenset[str] | None = None
    for step in _steps_in(loaded.sequence):
        action = _text_of(
            next((step[key] for key in _ACTION_KEYS if key in step), None)
        )
        if action is None:
            continue

        if is_template_string(action):
            worked_out |= _may_pick_a_script(action)
            continue

        domain, _, name = action.partition(".")
        if domain != script.DOMAIN:
            continue

        if name not in _SCRIPT_ACTIONS:
            by_key.add(name)
        elif action in _RUNS_A_SCRIPT:
            targeted = _scripts_targeted(step)
            called |= targeted.by_entity_id
            by_registry_id |= targeted.by_registry_id
            if targeted.every_script_but is not None:
                # Each step runs all but its own: together, all but those
                # every one of them takes out.
                every_script_but = (
                    targeted.every_script_but
                    if every_script_but is None
                    else every_script_but & targeted.every_script_but
                )
            worked_out |= targeted.worked_out

    return _ScriptsCalled(
        frozenset(called),
        frozenset(by_key),
        frozenset(by_registry_id),
        worked_out=worked_out,
        every_script_but=every_script_but,
    )


def _steps_in(sequence: Any) -> Iterator[dict[str, Any]]:
    """Return every step of a loaded sequence, also those held by another step."""
    for step in sequence if isinstance(sequence, list) else []:
        if not isinstance(step, dict):
            continue

        yield step
        for held in _sequences_held(step):
            yield from _steps_in(held)


def _sequences_held(step: dict[str, Any]) -> Iterator[Any]:
    """Return the sequences a step holds: those of a choose, if, parallel or repeat."""
    options = step.get("choose")
    for option in options if isinstance(options, list) else []:
        if isinstance(option, dict):
            yield option.get("sequence")
    branches = step.get("parallel")
    for branch in branches if isinstance(branches, list) else []:
        if isinstance(branch, dict):
            yield branch.get("sequence")
    if isinstance(repeat := step.get("repeat"), dict):
        yield repeat.get("sequence")
    for key in ("default", "then", "else", "sequence"):
        yield step.get(key)


# Where a step names the entities it acts on, the one Home Assistant
# takes first, first: on the step, its target, `data_template`, `data`.
_ENTITY_ID_PLACES: Final = ("target", "data_template", "data")
# What Home Assistant takes as an entity registry ID: `cv.fake_uuid4_hex`.
_REGISTRY_ID: Final = re.compile(r"[0-9a-f]{32}")


def _scripts_targeted(step: dict[str, Any]) -> _ScriptsCalled:
    """Return the scripts a step runs, without those its exclude block takes out."""
    named = _scripts_named(step)
    if not (excluded := _scripts_excluded(step)):
        return named

    return named._replace(
        by_entity_id=named.by_entity_id - excluded,
        every_script_but=(
            None
            if named.every_script_but is None
            else named.every_script_but | excluded
        ),
    )


def _scripts_excluded(step: dict[str, Any]) -> frozenset[str]:
    """Return the scripts a step's exclude block takes out by entity ID.

    Home Assistant merges the target over the data, so the exclude block
    that counts is the first in the target, `data_template` or `data`.
    Only what it writes out by entity ID is taken out: what it takes out by
    area, device, floor, label, registry ID or template still reads as
    called, which says too much rather than too little. So does all of it
    when a template may put another exclude block or entity ID in its
    place: one earlier in that order, or a templated key.
    """
    for key in _ENTITY_ID_PLACES:
        held = step.get(key)
        if held is None:
            continue
        if not isinstance(held, dict) or _has_templated_key(held):
            return frozenset()
        if "exclude" not in held:
            continue

        exclude = held["exclude"]
        if not isinstance(exclude, dict) or _has_templated_key(exclude):
            return frozenset()
        return _scripts_in(
            exclude.get("entity_id"), registry_ids_count=False
        ).by_entity_id
    return frozenset()


def _has_templated_key(mapping: dict[Any, Any]) -> bool:
    """Return whether a key of a mapping is a template: Home Assistant renders keys too."""
    return any(
        (text := _text_of(key)) is not None and is_template_string(text)
        for key in mapping
    )


def _scripts_named(step: dict[str, Any]) -> _ScriptsCalled:
    """Return the scripts a step names to run, and whether a template picks some.

    The entity ID that counts is the one Home Assistant takes: on the step
    over the target, the target over the data, and `data_template` over
    `data`. A mapping that is a template as a whole, or has a templated
    key, may set one, so it casts doubt, and the next one is read too.
    Only in the target an entity registry ID counts: Home Assistant
    resolves it there, and refuses one anywhere else.
    """
    if "entity_id" in step:
        return _scripts_in(step["entity_id"], registry_ids_count=False)

    templated = False
    for key in _ENTITY_ID_PLACES:
        held = step.get(key)
        if held is None:
            continue
        if not isinstance(held, dict):
            templated = True
            continue
        # One of the keys may become `entity_id`.
        templated |= _has_templated_key(held)
        if "entity_id" in held:
            found = _scripts_in(held["entity_id"], registry_ids_count=key == "target")
            return found._replace(worked_out=templated or found.worked_out)
    return _ScriptsCalled(frozenset(), frozenset(), frozenset(), worked_out=templated)


def _scripts_in(value: Any, *, registry_ids_count: bool) -> _ScriptsCalled:
    """Return the scripts an entity ID value names, and whether a template is in it.

    By entity ID, or by entity registry ID where `registry_ids_count`:
    which entity that is, and whether it is a script, is asked when
    answering. `all`, in any case and as the whole value, is every script.
    """
    if isinstance(value, str) and value.lower() == ENTITY_MATCH_ALL:
        return _ScriptsCalled(
            frozenset(),
            frozenset(),
            frozenset(),
            worked_out=False,
            every_script_but=frozenset(),
        )

    found: set[str] = set()
    registry_ids: set[str] = set()
    templated = False
    for item in value if isinstance(value, list) else [value]:
        if (text := _text_of(item)) is None:
            continue
        if is_template_string(text):
            templated = True
            continue

        for part in text.split(","):
            written = part.strip()
            # Home Assistant takes an entity ID in any case, as lowercase,
            # and a registry ID only as written.
            if (entity_id := written.lower()).startswith(f"{script.DOMAIN}."):
                found.add(entity_id)
            elif registry_ids_count and _REGISTRY_ID.fullmatch(written):
                registry_ids.add(written)

    return _ScriptsCalled(
        frozenset(found),
        frozenset(),
        frozenset(registry_ids),
        worked_out=templated,
    )


def _text_of(value: Any) -> str | None:
    """Return the text of a value as written, also of a template; None for anything else."""
    if isinstance(value, Template):
        return value.template
    return value if isinstance(value, str) else None


def _may_pick_a_script(action: str) -> bool:
    """Return whether a templated action may be a script's.

    Only when the part before the first dot is not written out as another
    domain: `light.turn_{{ x }}` never is, `script.{{ x }}` and `{{ x }}`
    may be. In any case: Home Assistant lowercases what it renders.
    """
    domain = action.partition(".")[0].lower()
    return not domain.isidentifier() or domain == script.DOMAIN


async def _async_roles(
    hass: HomeAssistant,
    domain: str,
    raw_config: dict[str, Any],
    named: Mapping[str, frozenset[str]],
    known_services: set[str],
) -> dict[tuple[str, str], frozenset[Role]]:
    """Return what each of what an automation or script names does there.

    Each part of it read by the same readers as the whole, the names the
    whole gives its templates handed in. Only what the whole names counts:
    a part read on its own never adds to that.
    """
    shadowed = names_given_to_templates(raw_config)
    parts = (
        automation_parts(raw_config)
        if domain == automation.DOMAIN
        else script_parts(raw_config)
    )

    async def read(part: dict[str, Any]) -> dict[str, set[str]]:
        return await _async_named_in_part(hass, domain, part, shadowed, known_services)

    bound = await read(parts.bindings) if parts.bindings is not None else {}
    found = {role: await read(part) for role, part in parts.parts.items()}
    bare = (
        {role: await read(part) for role, part in parts.bare.items()}
        if any(bound.values())
        else {}
    )
    return _roles_of_parts(found, bare, bound, named)


def _roles_of_parts(
    found: Mapping[Role, Mapping[str, set[str]]],
    bare: Mapping[Role, Mapping[str, set[str]]],
    bound: Mapping[str, set[str]],
    named: Mapping[str, frozenset[str]],
) -> dict[tuple[str, str], frozenset[Role]]:
    """Return the roles of what a place names, from what each part of it names.

    A value a template in a binding names, like `{{ states('sensor.mode') }}`
    in its variables, turns up in every part that keeps the binding. It
    only takes the role of a part that names it without: what uses the
    variable cannot be told, so neither can its role.
    """
    roles: dict[tuple[str, str], set[Role]] = {}
    for role, by_kind in found.items():
        for kind, values in by_kind.items():
            for value in values & named.get(kind, frozenset()):
                if value in bound.get(kind, ()) and value not in bare.get(role, {}).get(
                    kind, ()
                ):
                    continue
                roles.setdefault((kind, value), set()).add(role)
    return {way: frozenset(found) for way, found in roles.items()}


async def _async_named_in_part(
    hass: HomeAssistant,
    domain: str,
    part: dict[str, Any],
    shadowed: frozenset[str],
    known_services: set[str],
) -> dict[str, set[str]]:
    """Return what one part of an automation or script names, see `_async_roles`.

    The devices an event trigger filters on too, like Home Assistant counts
    them for the whole: those start it, or a wait waits for them.
    """
    if domain == automation.DOMAIN:
        entities = await extract_entities_from_automation_config(
            hass, part, known_services, shadowed
        )
    else:
        entities = await async_extract_entities_from_action_config(
            hass, part["sequence"], known_services=known_services, shadowed=shadowed
        )
    entities |= await async_entity_ids_in_configuration(
        without_never_rendered(part), shadowed, known_services=known_services
    )
    return {
        "entity": entities,
        "device": device_ids_in_raw_config(part, shadowed)
        | event_trigger_device_ids(part),
        **registry_names_in_configuration(part, _REGISTRY_REFERENCE_TYPES, shadowed),
    }


def _touches_by_role(
    raw_config: dict[str, Any],
    domain: str,
    step_touches: StepTouches,
    roles: Mapping[tuple[str, str], frozenset[Role]],
    touches: Mapping[tuple[str, str], Touches],
) -> dict[tuple[str, str], dict[Role, Touches | None]]:
    """Return what each role can touch through the areas, floors and labels it names.

    A moisture trigger on the kitchen starts on its moisture sensors, and an
    action switching off the kitchen does that to its lamps, also when
    another step of it reaches everything in there. None for a role that
    reaches everything in there itself.

    For every one of them, also those with one role: the kitchen by its ID
    in a trigger and by an alias in an action are one room. With one role
    between them, the place's own reach in `touches` already says it, as
    long as that holds to a filter for each of them. A lookup anywhere,
    like in a variable or the description, makes it reach everything.
    """
    ways = [way for way in roles if way[0] in _TEMPLATE_LOOKUPS]
    roles_between_them = {role for way in ways for role in roles[way]}
    if len(roles_between_them) <= 1 and all(way in touches for way in ways):
        return {}

    parts = (
        automation_parts(raw_config)
        if domain == automation.DOMAIN
        else script_parts(raw_config)
    )
    # A lookup only a binding makes takes no role, like a value only a
    # binding names: it does not make a role reach everything in there.
    # A part names what the whole names, also when it does not hold what
    # gives a template a name, like a response variable.
    shadowed = names_given_to_templates(raw_config)
    by_bindings = _looked_up(parts.bindings, shadowed) if parts.bindings else set()
    by_role: dict[tuple[str, str], dict[Role, Touches | None]] = {
        way: {} for way in ways
    }
    # Only the parts of the roles they have: no other one is asked about.
    for role in roles_between_them & parts.parts.keys():
        in_part = _touched_by_steps(
            parts.parts[role],
            step_touches,
            by_bindings - _looked_up(parts.bare.get(role, {}), shadowed),
            shadowed,
        )
        for way, role_touches in by_role.items():
            role_touches[role] = in_part.get(way)
    return by_role


def _touched_by_steps(
    raw_config: Any,
    step_touches: StepTouches,
    not_looked_up: AbstractSet[tuple[str, str]] = frozenset(),
    shadowed: frozenset[str] | None = None,
) -> dict[tuple[str, str], Touches]:
    """Return the areas, floors and labels only named for steps that hold to a filter.

    A template that looks one up takes whatever is in it, so one of those
    is left out: it reaches everything. Except for the lookups in
    `not_looked_up`. `shadowed` are the names the whole gives its
    templates, for a part of it.
    """
    touches = touched_through(raw_config, step_touches)
    if not touches:
        return touches
    looked_up = _looked_up(raw_config, shadowed) - not_looked_up
    return {way: found for way, found in touches.items() if way not in looked_up}


def _looked_up(
    raw_config: Any, shadowed: frozenset[str] | None = None
) -> set[tuple[str, str]]:
    """Return the areas, floors and labels a template in a configuration looks up."""
    if shadowed is None:
        shadowed = names_given_to_templates(raw_config)
    return {
        (kind, value)
        for kind, all_lookups in _TEMPLATE_LOOKUPS.items()
        for lookups in all_lookups
        for value in registry_lookups_in_configuration(raw_config, lookups, shadowed)
    }


def read_scene(entity: Any) -> Place:
    """Return what one scene names: the entities it sets, which is what it does."""
    return Place(
        kind="scene",
        id=entity.entity_id,
        name=entity.name or entity.entity_id,
        named=_frozen({"entity": set(entity.scene_config.states)}),
        edit_url=_edit_url("scene", entity),
        role_of_all="does",
    )


def read_group(entity: Any, members: Iterable[str]) -> Place:
    """Return what one group names: its members."""
    return Place(
        kind="group",
        id=entity.entity_id,
        name=entity.name or entity.entity_id,
        named=_frozen({"entity": set(members)}),
    )


def reads_helper(entry: ConfigEntry) -> bool:
    """Return whether a config entry is a helper that names anything to read.

    The ones `_async_named_by_helper` reads. The rest name nothing it can
    read, so there is no place to keep for them.
    """
    return entry.domain in (
        _TEMPLATE_HELPER_DOMAIN,
        _MIN_MAX_HELPER_DOMAIN,
        "bayesian",
        *SOURCE_OPTION_KEYS,
    )


async def async_read_helper(
    hass: HomeAssistant, entry: ConfigEntry, known_services: set[str]
) -> Place:
    """Return what one helper names, the way `async_find_usages` reads it."""
    named = _frozen(
        await _async_named_by_helper(hass, entry, EVERYTHING_NAMED, known_services)
    )
    is_template = entry.domain == _TEMPLATE_HELPER_DOMAIN
    unsure: frozenset[str] = frozenset()
    if is_template:
        options = options_to_read(entry)
        unsure = unsure_in_configuration(options, names_given_to_templates(options))

    return Place(
        kind="template" if is_template else "helper",
        id=async_name_helper_in_the_registry(hass, entry.entry_id),
        name=entry.title,
        named=named,
        unsure=unsure,
        config_entry_id=entry.entry_id,
    )


def read_yaml_template_entity(
    template_entity: YamlTemplateEntity,
    remembered: dict[str, tuple[YamlTemplateEntity, dict[ReferenceType, set[str]]]],
) -> Place:
    """Return what one template entity from YAML names, the way `async_find_usages` reads it.

    Only the areas, floors and labels: see `YAML_TEMPLATE_ENTITIES_NOT_READ`.
    What its templates leave to running is said all the same, like an area
    a trigger hands on.
    """
    config = template_entity.config
    named = _frozen(_named_by_yaml_template_entity(template_entity, remembered))
    # Read without remembering: no one hands this very configuration in again.
    with read_once():
        unsure = unsure_in_configuration(config, names_given_to_templates(config))
        roles = _yaml_template_entity_roles(config, named)
    return Place(
        kind="template",
        id=template_entity.entity_id,
        name=template_entity.name,
        named=named,
        unsure=unsure,
        roles=roles,
    )


def _yaml_template_entity_roles(
    config: dict[str, Any], named: Mapping[str, frozenset[str]]
) -> dict[tuple[str, str], frozenset[Role]]:
    """Return what each area, floor and label does for a trigger based template entity.

    Its section is read like an automation: the triggers start it, the
    conditions check, the actions do. What its own templates name, like
    its state, has no role told, like a template entity without triggers.
    """
    if "triggers" not in config:
        return {}

    shadowed = names_given_to_templates(config)
    parts = automation_parts(config)

    def read(part: dict[str, Any]) -> dict[str, set[str]]:
        return dict(
            registry_names_in_configuration(part, _REGISTRY_REFERENCE_TYPES, shadowed)
        )

    bound = read(parts.bindings) if parts.bindings is not None else {}
    found = {role: read(part) for role, part in parts.parts.items()}
    bare = (
        {role: read(part) for role, part in parts.bare.items()}
        if any(bound.values())
        else {}
    )
    return _roles_of_parts(found, bare, bound, named)


# What the template entities from YAML are not read for, like
# `async_find_usages` does not either.
YAML_TEMPLATE_ENTITIES_NOT_READ: Final = (
    "The entities and devices template entities from YAML name: only the "
    "areas, floors and labels they name are read."
)


def _unsure_in_dashboard(config: Any) -> frozenset[str]:
    """Return why part of what a dashboard uses is not told, its decluttering cards filled in.

    A markdown card can be a decluttering template, its content a
    placeholder that each card using it fills in. Only the views: a
    template no card uses draws nothing.
    """
    views = config.get("views")
    with read_once():
        drawn = decluttering_cards_drawn_in(views, config)
        return unsure_in_markdown(views) | unsure_in_markdown(drawn)


def read_dashboard(dashboard: Dashboard, url_path: str, config: Any) -> Place:
    """Return what one dashboard names, view by view, the way `async_find_usages` reads it."""
    with reading_dashboard(dashboard):
        views = _named_by_dashboard(config, EVERYTHING_NAMED)

    named: dict[ReferenceType, set[str]] = {kind: set() for kind in EVERYTHING_NAMED}
    for _view_path, view_named in views:
        _add_named(named, view_named)

    return Place(
        kind="dashboard",
        id=url_path,
        name=(dashboard.config or {}).get("title", url_path),
        named=_frozen(named),
        views=tuple(views),
        role_of_all="shows",
        unsure=_unsure_in_dashboard(config)
        | (
            frozenset({UNSURE_DRAWN_WHEN_OPENED})
            if _drawn_when_opened(config)
            else frozenset()
        ),
    )


def _helper_made_of(hass: HomeAssistant, entry: ConfigEntry) -> tuple[object, ...]:
    """Return what a helper is read from.

    A changed helper gets new options, a renamed one a new title. A Bayesian helper keeps its
    observations apart, each with data of its own. And what the registry
    says: the entity ID of the helper, and of each source a helper keeps by
    registry ID, which a rename changes without touching the helper.
    """
    entity_registry = er.async_get(hass)
    return (
        entry,
        entry.title,
        entry.options,
        tuple(subentry.data for subentry in entry.subentries.values()),
        (
            async_name_helper_in_the_registry(hass, entry.entry_id),
            *sorted(
                er.async_resolve_entity_id(entity_registry, source) or source
                for source in _helper_sources(entry)
            ),
        ),
    )


def _drawn_when_opened(config: Any) -> bool:
    """Return whether Home Assistant draws part of a dashboard when it is opened.

    A strategy of the dashboard, of a view or of a section. Never of a
    card: what a custom card does with a key of that name is its own.
    """
    if not isinstance(config, dict):
        return False
    if isinstance(config.get("strategy"), dict):
        return True

    views = config.get("views")
    for view in views if isinstance(views, list) else ():
        if not isinstance(view, dict):
            continue
        if isinstance(view.get("strategy"), dict):
            return True
        sections = view.get("sections")
        if isinstance(sections, list) and any(
            isinstance(section, dict) and isinstance(section.get("strategy"), dict)
            for section in sections
        ):
            return True
    return False


def dashboard_edit_url(
    place: Place,
    kind: ReferenceType,
    values: Iterable[str],
    also_called: frozenset[str] = frozenset(),
) -> str:
    """Return where to edit a dashboard: the first view that names one of the values.

    By the value, or for an area, floor or label by a name or an alias in
    `also_called`, normalized, the way `async_find_usages` finds it.
    """
    wanted = set(values)
    for view_path, named in place.views:
        written = named.get(kind, ())
        if not wanted.isdisjoint(written) or (
            also_called
            and not also_called.isdisjoint(normalize_name(value) for value in written)
        ):
            return f"/{place.id}/{view_path}?edit=1"
    return f"/{place.id}/0?edit=1"


@dataclass(frozen=True, slots=True)
class Source:
    """One place, what it is read from, and how to read it.

    `made_of` are the very objects it is read from. Home Assistant never
    changes those in place: a change is a new one (see `_async_read_from`
    for the one exception, a dashboard, which `made_of` holds the last
    change of). So while every one of them is the same, so is the place,
    and nothing needs reading again. A tuple of text in there, like the
    members of a group, is compared by what it holds.
    """

    key: tuple[str, str]
    made_of: tuple[object, ...]
    read: Callable[[], Awaitable[Place]]

    def is_made_of(self, other: tuple[object, ...]) -> bool:
        """Return whether this place is read from the very same as `other`."""
        return len(self.made_of) == len(other) and all(
            mine is theirs or (isinstance(mine, tuple) and mine == theirs)
            for mine, theirs in zip(self.made_of, other, strict=True)
        )


@dataclass(slots=True)
class _Round:
    """What reading the sources of one round shares, worked out once if asked."""

    hass: HomeAssistant
    known_services: set[str] | None = None
    template_entities: dict[str, YamlTemplateEntity] | None = None
    step_touches: StepTouches | None = None

    def services(self) -> set[str]:
        """Return the actions Home Assistant knows, once per round."""
        if self.known_services is None:
            self.known_services = async_get_all_services(self.hass)
        return self.known_services

    async def async_read_automation_or_script(self, domain: str, entity: Any) -> Place:
        """Read an automation or script, the way a source does."""
        if self.step_touches is None:
            self.step_touches = await async_get_step_touches(self.hass)
        return await async_read_automation_or_script(
            self.hass, domain, entity, self.services(), self.step_touches
        )

    async def async_read_helper(self, entry: ConfigEntry) -> Place:
        """Read a helper, the way a source does."""
        return await async_read_helper(self.hass, entry, self.services())

    async def async_read_yaml_template_entity(self, entity_id: str) -> Place:
        """Read a template entity from YAML, the way a source does."""
        remembered = self.hass.data.setdefault(_NAMED_BY_YAML_TEMPLATE_ENTITIES, {})
        if (template_entity := self.template_entity(entity_id)) is None:
            # Gone between the look and the read: it names nothing any more.
            return Place(kind="template", id=entity_id, name=entity_id, named={})
        return read_yaml_template_entity(template_entity, remembered)

    def template_entity(self, entity_id: str) -> YamlTemplateEntity | None:
        """Return a template entity from YAML, all of them put together once per round."""
        if self.template_entities is None:
            self.template_entities = {
                template_entity.entity_id: template_entity
                for template_entity in async_get_yaml_template_entities(self.hass)
            }
        return self.template_entities.get(entity_id)


async def _async_read_scene(entity: Any) -> Place:
    """Read a scene, the way a source does."""
    return read_scene(entity)


async def _async_read_group(entity: Any, members: Iterable[str]) -> Place:
    """Read a group, the way a source does."""
    return read_group(entity, members)


async def _async_dashboard_sources(
    hass: HomeAssistant, unreadable: set[str], drawn_by_home_assistant: set[str]
) -> list[Source]:
    """Return every dashboard with a configuration as a source, see `async_sources`."""
    if (lovelace_data := hass.data.get(lovelace.DOMAIN)) is None:
        return []

    sources: list[Source] = []
    async for dashboard, url_path, config in async_dashboard_configs(
        lovelace_data.dashboards, unreadable=unreadable
    ):
        if isinstance(config, dict):
            sources.append(
                Source(
                    ("dashboard", url_path),
                    # Saved, a dashboard can keep the very same configuration.
                    # Home Assistant says which by its own URL path: none
                    # for the default one.
                    (
                        dashboard,
                        config,
                        async_last_change_of_dashboard(hass, dashboard.url_path),
                    ),
                    partial(_async_read_dashboard, dashboard, url_path, config),
                )
            )
        elif url_path not in unreadable:
            drawn_by_home_assistant.add(url_path)
    return sources


async def async_sources(
    hass: HomeAssistant,
    *,
    unreadable_dashboards: set[str] | None = None,
    drawn_by_home_assistant: set[str] | None = None,
) -> list[Source]:
    """Return every place of the house, what each is read from, and how to read it.

    The automations and scripts, the scenes, the groups, the helpers, the
    template entities from YAML and the dashboards: what
    `async_find_usages` reads, with the same readers, each place once for
    everything it names. Nothing is read yet: whoever keeps the places
    reads again only those no longer made of the same, see
    `Source.is_made_of`.

    Loading the dashboards hands the event loop a turn. The rest is taken
    after, in one go. Given `unreadable_dashboards`, the URL path of one
    that would not load goes in it, see `async_dashboard_configs`. Given
    `drawn_by_home_assistant`, the URL path of one with nothing stored goes
    in that: Home Assistant makes it up when it is opened, like the
    Overview before anybody took it over.
    """
    sources = await _async_dashboard_sources(
        hass,
        set() if unreadable_dashboards is None else unreadable_dashboards,
        set() if drawn_by_home_assistant is None else drawn_by_home_assistant,
    )

    # Nothing is read here, only taken: what each place is read from, and
    # how to read it. A read is a `partial`, not a function made for each
    # place: this runs at every ask.
    shared = _Round(hass)
    sources.extend(_automation_and_script_sources(hass, shared))

    if (scenes := hass.data.get(_SCENES)) is not None:
        sources.extend(
            Source(
                ("scene", entity.entity_id),
                (entity, entity.scene_config),
                partial(_async_read_scene, entity),
            )
            for entity in list(scenes.entities.values())
        )

    for entity, members in async_group_members(hass):
        held = tuple(members)
        sources.append(
            Source(
                ("group", entity.entity_id),
                (entity, held),
                partial(_async_read_group, entity, held),
            )
        )

    sources.extend(
        Source(
            ("config_entry", entry.entry_id),
            _helper_made_of(hass, entry),
            partial(shared.async_read_helper, entry),
        )
        for entry in hass.config_entries.async_entries()
        if reads_helper(entry)
    )
    yaml_templates = async_yaml_template_sources(hass)
    sources.extend(
        Source(
            ("yaml_template", entity_id),
            made_of,
            partial(shared.async_read_yaml_template_entity, entity_id),
        )
        for entity_id, made_of in yaml_templates.items()
    )
    # One that is gone is forgotten, what it was read from with it.
    remembered = hass.data.get(_NAMED_BY_YAML_TEMPLATE_ENTITIES, {})
    for gone in remembered.keys() - yaml_templates.keys():
        del remembered[gone]
    return sources


def _automation_and_script_sources(hass: HomeAssistant, shared: _Round) -> list[Source]:
    """Return the automations and scripts, see `async_sources`."""
    instances = hass.data.get(DATA_INSTANCES, {})
    # What the generic actions reach grows as integrations set up: an
    # automation is read again once it did, or it keeps passing over the
    # lights of one that came late. In a tuple, so it is compared by value.
    generic = (frozenset(generic_action_domains(hass).items()),)
    return [
        Source(
            (domain, entity.entity_id),
            (entity, getattr(entity, "raw_config", None), generic),
            partial(shared.async_read_automation_or_script, domain, entity),
        )
        for domain in (automation.DOMAIN, script.DOMAIN)
        if (component := instances.get(domain)) is not None
        for entity in list(component.entities)
    ]


async def _async_read_dashboard(
    dashboard: Dashboard, url_path: str, config: Any
) -> Place:
    """Read a dashboard, the way a source does."""
    return read_dashboard(dashboard, url_path, config)


async def async_read_every_place(
    hass: HomeAssistant, *, unreadable_dashboards: set[str] | None = None
) -> list[Place]:
    """Return every place of the house and what it names, read now.

    Each place once, for everything it names, see `async_sources`. The
    event loop gets a turn now and then, like the repairs give it one.
    """
    places: list[Place] = []
    sources = await async_sources(hass, unreadable_dashboards=unreadable_dashboards)
    for index, source in enumerate(sources):
        if index and index % INSPECTION_YIELD_INTERVAL == 0:
            await asyncio.sleep(0)
        places.append(await source.read())
    return places
