"""Spook - Your homie. What the tools about helpers share.

Three questions an assistant asks about helpers: which one fits a need, which
ones the house has and what they read, and where a template does by hand
what a helper does better. The helpers there are, and the needs they answer,
are in `ui_helpers/needs.py`; the shapes of templates a helper replaces in
`helper_candidates`. This puts them to work on a house.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import cache
from typing import TYPE_CHECKING, Any

from homeassistant.const import ATTR_EDITABLE
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.entity_platform import DATA_ENTITY_PLATFORM
from homeassistant.loader import Integration, async_get_integrations

from ..base.configuration_cache import read_once
from ..ectoplasms.template.configuration import (
    async_get_yaml_template_entities,
    options_to_read,
)
from ..references.extraction import (
    names_given_to_templates,
    without_disabled_steps,
    without_never_rendered,
)
from ..search.catalog_search_words import CATALOG_EQUIVALENTS, CATALOG_FILLER
from ..search.word_search import NAMED, NEAR, Entry, Hit, Place, Vocabulary, WordIndex
from ..templates.helper_candidates import (
    Shape,
    calibration_shape,
    min_max_shape,
    time_in_state_shapes,
)
from ..templates.reading import (
    async_entity_ids_in_configuration,
    templates_in_configuration,
)
from .managing import async_get_storage_collection
from .needs import HELPER_EQUIVALENTS, HELPERS, HELPERS_BY_DOMAIN, UI_HELPER, Helper
from .sources import (
    async_group_members,
    async_helper_sources,
    async_yaml_helpers,
    min_max_members,
    yaml_helper_sources,
)

if TYPE_CHECKING:
    from collections.abc import Iterable, Sequence

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

# The UI helpers, which Home Assistant keeps in collections of their own.
UI_HELPER_DOMAINS = tuple(
    helper.domain for helper in HELPERS if helper.setup == UI_HELPER
)

# Where the helpers that `ui_helpers/sources.py` leaves to other repairs keep what
# they read, and Spook's own, which keep it under `entity_id`. All but the
# count helper, which keeps it in a target: see `_COUNT` below.
_MORE_SOURCE_KEYS: dict[str, tuple[str, ...]] = {
    "compensation": ("entity_id",),
    "group": ("entities",),
    **{
        helper.domain: ("entity_id",)
        for helper in HELPERS
        if helper.domain.startswith("spook_")
    },
}

# The count helper keeps what it reads in a target, like an action's: the
# entities picked by hand. Areas, floors and labels are no entities, and
# `all` is the whole home, so those are left to the count itself.
_COUNT = "spook_count"
_TARGET = "target"
_EVERYTHING = "all"

# What a row shows of what a helper reads. A group can hold dozens.
_READS_SHOWN = 10

# How well a word matched, by where: the needs as people say them, the other
# words they use, the name, and why it is the one.
_NEED = 1.0
_WORD = 0.9
_NAME = 0.8
_WHY = 0.5

_HELPER = "helper"

_VOCABULARY = Vocabulary.from_tables(
    synonyms={},
    generic=(_HELPER, "sensor"),
    equivalents=(*CATALOG_EQUIVALENTS, *HELPER_EQUIVALENTS),
    filler=CATALOG_FILLER,
)


def _entry(helper: Helper) -> Entry[Helper]:
    """Return a helper, ready for the places the search looks in."""
    places = [
        *(Place(_NEED, [need], f"need '{need}'", NAMED) for need in helper.needs),
        *(
            Place(_WORD, [word], f"also called '{word}'", NAMED)
            for word in helper.words
        ),
        Place(_NAME, [helper.name, helper.domain], "name", NAMED),
        Place(_WHY, [helper.why], "what it does", NEAR),
    ]
    return Entry(
        helper,
        places,
        {_HELPER: _HELPER},
        exact=(helper.name, helper.domain),
    )


@cache
def _index() -> WordIndex[Helper]:
    """Return the helpers, ready to be searched. Built once, off the event loop."""
    return WordIndex(map(_entry, HELPERS), _VOCABULARY)


def search_helpers(queries: Sequence[str]) -> list[Hit[Helper]]:
    """Return the helpers that fit any of the phrasings, best first.

    Plain work over plain data, for the executor.
    """
    index = _index()
    hits, _ = index.query(queries).hits(index.entries)
    return sorted(hits, key=lambda hit: (-hit.score, hit.thing.name.casefold()))


def helper_row(helper: Helper) -> JsonObjectType:
    """Return what a model gets to see of a helper."""
    return {
        "helper": helper.domain,
        "name": helper.name,
        "by": helper.made_by,
        "setup": helper.setup,
        "makes": list(helper.makes),
        "why": helper.why,
    }


async def async_helper_integrations(
    hass: HomeAssistant, entries: Iterable[ConfigEntry]
) -> set[str]:
    """Return the domains of these entries that are helpers.

    The way Home Assistant's own helper list tells: by what the manifest of
    the integration says it is. Spook's helpers say so too.
    """
    domains = {entry.domain for entry in entries}
    integrations = await async_get_integrations(hass, domains)
    return {
        domain
        for domain, integration in integrations.items()
        if isinstance(integration, Integration)
        and integration.integration_type == _HELPER
    }


@dataclass(frozen=True, slots=True)
class HelperRow:
    """A helper in the house, and what it reads."""

    entity_id: str | None
    name: str
    domain: str
    #: `ui`, `config_entry` or `yaml`.
    kind: str
    reads: tuple[str, ...] = ()
    disabled: bool = False

    def as_dict(self) -> JsonObjectType:
        """Return the row, without what it does not have."""
        row: JsonObjectType = {
            "entity_id": self.entity_id,
            "name": self.name,
            "domain": self.domain,
            "kind": self.kind,
        }
        if self.reads:
            row["reads"] = list(self.reads[:_READS_SHOWN])
            if len(self.reads) > _READS_SHOWN:
                row["reads_more"] = len(self.reads) - _READS_SHOWN
        if self.disabled:
            row["disabled"] = True
        return row


def _ui_helpers(hass: HomeAssistant) -> list[HelperRow]:
    """Return the helpers of the helper dialog, and those from YAML of the same kinds.

    Home Assistant marks the ones it can change, the ones made in the UI, as
    editable. A disabled one has no state, and is only in the registry, YAML
    ones included: that one is made in the UI when the collection the UI
    keeps has it.
    """
    rows = [
        HelperRow(
            entity_id=state.entity_id,
            name=state.name,
            domain=state.domain,
            kind="ui" if state.attributes.get(ATTR_EDITABLE) else "yaml",
        )
        for state in hass.states.async_all(UI_HELPER_DOMAINS)
    ]

    rows.extend(
        HelperRow(
            entity_id=entry.entity_id,
            name=entry.name or entry.original_name or entry.entity_id,
            domain=entry.platform,
            kind=_disabled_kind(hass, entry),
            disabled=True,
        )
        for entry in er.async_get(hass).entities.values()
        if entry.platform in UI_HELPER_DOMAINS
        and entry.config_entry_id is None
        and entry.disabled_by is not None
        # Until it is taken away, one disabled a moment ago is still there.
        and hass.states.get(entry.entity_id) is None
    )
    return rows


def _disabled_kind(hass: HomeAssistant, entry: er.RegistryEntry) -> str:
    """Return whether a disabled helper was made in the UI or in YAML.

    `unknown` when the collection the UI keeps is out of reach.
    """
    try:
        collection = async_get_storage_collection(hass, entry.platform)
    except HomeAssistantError:
        return "unknown"
    return "ui" if entry.unique_id in collection.data else "yaml"


async def _async_entry_reads(hass: HomeAssistant, entry: ConfigEntry) -> set[str]:
    """Return the entities a helper made in the UI reads, as entity IDs.

    From the option keys each one keeps them under, and for a template
    through the same reader as the repairs. A registry ID is turned into the
    entity ID it stands for, when there still is one.
    """
    if entry.domain == "template":
        options = options_to_read(entry)
        return await async_entity_ids_in_configuration(
            options, names_given_to_templates(options)
        )

    values = async_helper_sources(entry) | min_max_members(entry)
    for key in _MORE_SOURCE_KEYS.get(entry.domain, ()):
        raw = entry.options.get(key)
        if isinstance(raw, str):
            values.add(raw)
        elif isinstance(raw, list):
            values.update(item for item in raw if isinstance(item, str))

    if entry.domain == _COUNT:
        picked = (entry.options.get(_TARGET) or {}).get("entity_id") or []
        if isinstance(picked, str):
            picked = [picked]
        values.update(
            item for item in picked if isinstance(item, str) and item != _EVERYTHING
        )

    registry = er.async_get(hass)
    return {er.async_resolve_entity_id(registry, value) or value for value in values}


async def _async_config_entry_helpers(hass: HomeAssistant) -> list[HelperRow]:
    """Return the helpers made with a config flow, one row per entity they make."""
    entries = hass.config_entries.async_entries()
    helper_domains = await async_helper_integrations(hass, entries)
    registry = er.async_get(hass)

    rows: list[HelperRow] = []
    for entry in entries:
        if entry.domain not in helper_domains:
            continue

        reads = tuple(sorted(await _async_entry_reads(hass, entry)))
        entities = er.async_entries_for_config_entry(registry, entry.entry_id)
        if not entities:
            rows.append(
                HelperRow(None, entry.title, entry.domain, "config_entry", reads)
            )
            continue

        for entity in entities:
            state = hass.states.get(entity.entity_id)
            rows.append(
                HelperRow(
                    entity_id=entity.entity_id,
                    name=state.name if state is not None else entry.title,
                    domain=entry.domain,
                    kind="config_entry",
                    reads=reads,
                    disabled=entity.disabled_by is not None,
                )
            )
    return rows


def _name(hass: HomeAssistant, entity_id: str) -> str:
    """Return the name an entity goes by, the way its state has it.

    Not the entity's own name, which can be left for Home Assistant to work
    out, and then is no text at all.
    """
    if (state := hass.states.get(entity_id)) is not None:
        return state.name
    return entity_id


def _yaml_helpers_reading_nothing(
    hass: HomeAssistant, listed: set[str | None]
) -> list[HelperRow]:
    """Return the helpers from YAML of the other kinds, like a times of the day.

    The ones `ui_helpers/sources.py` knows what they read of are listed already,
    and groups and template entities have readers of their own.
    """
    platforms = hass.data.get(DATA_ENTITY_PLATFORM, {})
    return [
        HelperRow(
            entity_id=entity.entity_id,
            name=_name(hass, entity.entity_id),
            domain=helper.domain,
            kind="yaml",
        )
        for helper in HELPERS
        if helper.setup != UI_HELPER and helper.domain not in ("group", "template")
        for platform in list(platforms.get(helper.domain) or [])
        if platform.config_entry is None
        for entity in list(platform.entities.values())
        if entity.entity_id not in listed
    ]


async def _async_yaml_helpers(hass: HomeAssistant) -> list[HelperRow]:
    """Return the helpers set up in YAML, and what each reads.

    Groups and template entities included. A helper in the UI is a config
    entry, and in the rows of those already.
    """
    registry = er.async_get(hass)
    rows = [
        HelperRow(
            entity_id=entity.entity_id,
            name=_name(hass, entity.entity_id),
            domain=platform.platform_name,
            kind="yaml",
            reads=tuple(sorted(yaml_helper_sources(platform, entity))),
        )
        for platform, entity in async_yaml_helpers(hass)
    ]
    rows.extend(_yaml_helpers_reading_nothing(hass, {row.entity_id for row in rows}))

    for group, members in async_group_members(hass):
        entry = registry.async_get(group.entity_id)
        if entry is not None and entry.config_entry_id is not None:
            continue
        rows.append(
            HelperRow(
                entity_id=group.entity_id,
                name=_name(hass, group.entity_id),
                domain="group",
                kind="yaml",
                reads=tuple(sorted(member for member in members if member)),
            )
        )

    for template_entity in async_get_yaml_template_entities(hass):
        config = template_entity.config
        reads = await async_entity_ids_in_configuration(
            config, names_given_to_templates(config)
        )
        rows.append(
            HelperRow(
                entity_id=template_entity.entity_id,
                name=template_entity.name,
                domain="template",
                kind="yaml",
                reads=tuple(sorted(reads)),
            )
        )
    return rows


async def async_list_helpers(hass: HomeAssistant) -> list[HelperRow]:
    """Return every helper in the house, by domain and entity ID.

    Read without remembering: the configurations of template entities and
    helpers are put together anew for every listing, so remembered, each
    listing would push out what the repairs remembered.
    """
    with read_once():
        rows = [
            *_ui_helpers(hass),
            *await _async_config_entry_helpers(hass),
            *await _async_yaml_helpers(hass),
        ]
    return sorted(
        rows, key=lambda row: (row.domain, row.entity_id or "", row.name.casefold())
    )


@dataclass(frozen=True, slots=True)
class _Place:
    """Where a template sits: an automation, a script or a template entity."""

    kind: str
    entity_id: str | None
    name: str


@dataclass(frozen=True, slots=True)
class _Template:
    """A template to look at, and what the configuration around it says."""

    place: _Place
    template: str
    #: Whether it is the state of a sensor that follows every change.
    sensor_state: bool
    #: The names the configuration gives its templates, like its variables.
    names_given: frozenset[str]


def _templates_to_look_at(hass: HomeAssistant) -> list[_Template]:
    """Return every template to look at.

    Not the ones a blueprint made: whoever uses one cannot change what it
    holds, so a suggestion there is one nobody can follow. Nor the ones
    never rendered, like an example in a description, or in a disabled step.
    """
    found: list[_Template] = []
    instances = hass.data.get(DATA_INSTANCES, {})
    for kind in ("automation", "script"):
        if (component := instances.get(kind)) is None:
            continue
        for entity in list(component.entities):
            raw_config = getattr(entity, "raw_config", None)
            if not isinstance(raw_config, dict) or (
                getattr(entity, "referenced_blueprint", None) is not None
            ):
                continue
            place = _Place(kind, entity.entity_id, _name(hass, entity.entity_id))
            names_given = names_given_to_templates(raw_config)
            rendered = without_never_rendered(without_disabled_steps(raw_config))
            found.extend(
                _Template(place, template, sensor_state=False, names_given=names_given)
                for template, _ in templates_in_configuration(rendered)
            )

    for template_entity in async_get_yaml_template_entities(hass):
        if template_entity.made_from_blueprint:
            continue
        place = _Place(
            "template entity", template_entity.entity_id, template_entity.name
        )
        found.extend(
            _template_entity_templates(
                place,
                template_entity.config,
                is_sensor=template_entity.entity_id.startswith("sensor."),
            )
        )

    registry = er.async_get(hass)
    for entry in hass.config_entries.async_entries("template"):
        entity_ids = [
            entity.entity_id
            for entity in er.async_entries_for_config_entry(registry, entry.entry_id)
        ]
        place = _Place(
            "template helper", entity_ids[0] if entity_ids else None, entry.title
        )
        found.extend(
            _template_entity_templates(
                place,
                options_to_read(entry),
                is_sensor=entry.options.get("template_type") == "sensor",
            )
        )
    return found


def _template_entity_templates(
    place: _Place, config: dict[str, Any], *, is_sensor: bool
) -> list[_Template]:
    """Return the templates of a template entity, its state marked when a sensor's.

    Not marked for a sensor that waits for triggers: it takes a sample when
    one fires, where a helper follows every change, so it is not the same.
    """
    state = config.get("state")
    follows_every_change = not (config.get("triggers") or config.get("trigger"))
    names_given = names_given_to_templates(config)
    return [
        _Template(
            place,
            template,
            sensor_state=is_sensor and follows_every_change and template == state,
            names_given=names_given,
        )
        for template, _ in templates_in_configuration(without_never_rendered(config))
    ]


def _shapes(template: _Template) -> list[Shape]:
    """Return what a template works out that a helper does better."""
    text, names_given = template.template, template.names_given
    try:
        shapes = time_in_state_shapes(text, names_given)
        if template.sensor_state:
            shapes.extend(
                shape
                for shape in (
                    calibration_shape(text, names_given),
                    min_max_shape(text, names_given),
                )
                if shape is not None
            )
    except RecursionError:
        # Nested deeper than Python goes, like a sum of a thousand sensors:
        # no shape a helper takes, and no reason to stop reading the rest.
        return []
    return shapes


@dataclass(frozen=True, slots=True)
class Candidate:
    """A helper that would do what a template does by hand, and where."""

    place: _Place
    shape: Shape


def find_candidates(templates: list[_Template]) -> list[Candidate]:
    """Return every candidate in these templates. Plain work, for the executor."""
    found: dict[tuple[_Place, Shape], None] = {}
    for template in templates:
        for shape in _shapes(template):
            found[template.place, shape] = None
    return [Candidate(place, shape) for place, shape in found]


async def async_find_candidates(hass: HomeAssistant) -> list[Candidate]:
    """Return where a helper would replace a template, in the house.

    The templates are gathered on the event loop, and read off it. One that
    reads an entity Home Assistant does not know is a ghost, not a
    candidate, and left out.
    """
    # Read without remembering, like the listing of helpers.
    with read_once():
        templates = _templates_to_look_at(hass)
    candidates = await hass.async_add_executor_job(find_candidates, templates)

    registry = er.async_get(hass)
    return [
        candidate
        for candidate in candidates
        if all(
            hass.states.get(source) is not None or registry.async_get(source)
            for source in candidate.shape.sources
        )
    ]


_CANDIDATE_WHY = {
    "spook_time_in_state": (
        "Works out the time since {sources} last changed from last_changed, "
        "which every restart resets. A time in state helper keeps it."
    ),
    "spook_calibration": (
        "Is {sources} times a factor plus an offset, and nothing else. A "
        "calibration helper does exactly that."
    ),
    "min_max": (
        "Is the {combined} of {sources}, and nothing else. A min/max helper "
        "does that, and leaves out a source that is unavailable."
    ),
    # Core's sum is unknown as soon as one source is, unlike the others.
    "min_max_sum": (
        "Is the sum of {sources}, and nothing else. A min/max helper does "
        "that, and is unknown while any of them is unavailable."
    ),
}


def candidate_row(candidate: Candidate) -> JsonObjectType:
    """Return what a model gets to see of a candidate.

    Never the template itself: it can hold anything, a secret included.
    """
    shape = candidate.shape
    helper = HELPERS_BY_DOMAIN[shape.helper]
    row: JsonObjectType = {
        "helper": helper.domain,
        "name": helper.name,
        "where": {
            "kind": candidate.place.kind,
            "entity_id": candidate.place.entity_id,
            "name": candidate.place.name,
        },
        "sources": list(shape.sources),
        "why": _CANDIDATE_WHY[
            f"{shape.helper}_sum" if shape.combined == "sum" else shape.helper
        ].format(sources=", ".join(shape.sources), combined=shape.combined),
    }
    if shape.factor is not None:
        row["factor"] = shape.factor
    if shape.offset is not None:
        row["offset"] = shape.offset
    if shape.combined is not None:
        row["type"] = shape.combined
    return row
