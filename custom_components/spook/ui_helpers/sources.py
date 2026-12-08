"""Spook - Your homie. Finding the sources a helper has lost."""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

from homeassistant.components import group
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_platform import DATA_ENTITY_PLATFORM

from ..references.entity_filtering import (
    async_filter_known_entity_ids,
    async_get_all_entity_ids,
)

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity import Entity
    from homeassistant.helpers.entity_platform import EntityPlatform

# In one place because two things ask it and they must not drift: the repair
# that reports a helper's missing sources, and the fix that acts on them. A
# fix working from a different answer than the report would remove something
# nobody was shown.

# Helper integrations that store one or more source entity references in
# their config entry options, mapped to the option keys holding them. A
# value is either an entity ID or an entity registry ID (both resolved via
# ``er.async_resolve_entity_id``); a key may hold a single value or a list.
#
# Deliberately excluded: ``group`` (covered by the group unknown members
# repair) and ``min_max`` (covered by the min_max unknown sources repair,
# which can prune the missing members).
SOURCE_OPTION_KEYS: dict[str, tuple[str, ...]] = {
    "derivative": ("source",),
    "filter": ("entity_id",),
    "generic_hygrostat": ("target_sensor", "humidifier"),
    "generic_thermostat": ("target_sensor", "heater"),
    "history_stats": ("entity_id",),
    "integration": ("source",),
    "mold_indicator": (
        "indoor_temp_sensor",
        "indoor_humidity_sensor",
        "outdoor_temp_sensor",
    ),
    "statistics": ("entity_id",),
    "switch_as_x": ("entity_id",),
    "threshold": ("entity_id",),
    "trend": ("entity_id",),
    "utility_meter": ("source",),
}


# Helpers set up in YAML have no config entry to read, so the running entity
# is all there is to ask. By integration and the entity domain it sets up,
# the attributes holding the source entity IDs, a dot going one level down.
# Mostly private: Home Assistant has no public way to ask a helper what it
# runs on. Read quietly, so an attribute Home Assistant renamed reads as no
# sources rather than an error or a false report; the tests set every one of
# these up for real, so that rename fails a test here first.
#
# Deliberately excluded: ``group`` (covered by the group unknown members
# repair, YAML included) and ``switch_as_x`` (no YAML).
YAML_SOURCE_ATTRIBUTES: dict[tuple[str, str], tuple[str, ...]] = {
    # Each observation, minus the template ones, which have no entity.
    ("bayesian", "binary_sensor"): ("_observations.entity_id",),
    ("compensation", "sensor"): ("_source_entity_id",),
    ("derivative", "sensor"): ("_sensor_source_id",),
    ("filter", "sensor"): ("_entity",),
    ("generic_hygrostat", "humidifier"): ("_sensor_entity_id", "_switch_entity_id"),
    ("generic_thermostat", "climate"): ("heater_entity_id", "sensor_entity_id"),
    ("history_stats", "sensor"): ("coordinator._history_stats.entity_id",),
    ("integration", "sensor"): ("_sensor_source_id",),
    ("min_max", "sensor"): ("_entity_ids",),
    # Indoor temperature, outdoor temperature and indoor humidity, by role.
    ("mold_indicator", "sensor"): ("_entities",),
    ("statistics", "sensor"): ("_source_entity_id",),
    ("threshold", "binary_sensor"): ("_entity_id",),
    ("trend", "binary_sensor"): ("_entity_id",),
    # Not its tariff select, which is a helper of its own making.
    ("utility_meter", "sensor"): ("_sensor_source_id",),
}


def _entity_ids_at(value: Any, path: list[str]) -> Iterator[str]:
    """Yield the entity IDs found down this attribute path.

    A list on the way is followed item by item. At the end, a string is an
    entity ID, and so is every string in a list or a mapping. Anything else
    is nothing.
    """
    if isinstance(value, (list, tuple)) and path:
        for item in value:
            yield from _entity_ids_at(item, path)
        return

    if path:
        yield from _entity_ids_at(getattr(value, path[0], None), path[1:])
        return

    if isinstance(value, str):
        yield value
    elif isinstance(value, Mapping):
        yield from (item for item in value.values() if isinstance(item, str))
    elif isinstance(value, (list, tuple, set, frozenset)):
        yield from (item for item in value if isinstance(item, str))


def yaml_helper_sources(platform: EntityPlatform, entity: Entity) -> set[str]:
    """Return the source entity IDs a helper set up in YAML runs on."""
    paths = YAML_SOURCE_ATTRIBUTES.get((platform.platform_name, platform.domain), ())
    return {
        entity_id
        for path in paths
        for entity_id in _entity_ids_at(entity, path.split("."))
    }


def async_yaml_helpers(
    hass: HomeAssistant,
) -> Iterator[tuple[EntityPlatform, Entity]]:
    """Yield every helper entity set up in YAML, with its platform.

    One made in the UI has a config entry, and is the business of the
    repair that reads those. Taken as a snapshot, like the groups.
    """
    platforms = hass.data.get(DATA_ENTITY_PLATFORM, {})
    for integration, domain in YAML_SOURCE_ATTRIBUTES:
        for platform in list(platforms.get(integration) or []):
            if platform.domain != domain or platform.config_entry is not None:
                continue

            yield from (
                (platform, entity) for entity in list(platform.entities.values())
            )


def async_unknown_yaml_helper_sources(
    hass: HomeAssistant,
    sources: Iterable[str],
    *,
    known_entity_ids: set[str] | None = None,
) -> set[str]:
    """Return which sources of a helper set up in YAML are gone.

    YAML only holds entity IDs, so these are named as they are written.
    """
    return _async_unknown(
        hass, sources, as_written=True, known_entity_ids=known_entity_ids
    )


def _source_values(entry: ConfigEntry) -> set[str]:
    """Return the raw source references stored on a helper config entry."""
    values: set[str] = set()
    for key in SOURCE_OPTION_KEYS.get(entry.domain, ()):
        raw = entry.options.get(key)
        if isinstance(raw, str):
            values.add(raw)
        elif isinstance(raw, list):
            values.update(item for item in raw if isinstance(item, str))

    # Bayesian stores each observation as a config subentry.
    if entry.domain == "bayesian":
        for subentry in entry.subentries.values():
            if isinstance(entity_id := subentry.data.get("entity_id"), str):
                values.add(entity_id)

    return values


# The min/max helper stores its members under this option key, as entity
# registry IDs or entity IDs (both resolved via ``er.async_resolve_entity_id``).
MIN_MAX_ENTITY_IDS = "entity_ids"

# A min/max helper works over at least two members: with one, it is that one.
MIN_MAX_MINIMUM_MEMBERS = 2


def async_helper_sources(entry: ConfigEntry) -> set[str]:
    """Return every source reference a helper is configured with."""
    return _source_values(entry)


def async_group_members(hass: HomeAssistant) -> Iterator[tuple[Any, list[str]]]:
    """Yield every group entity with the member entity IDs it tracks.

    The old-style `group.` entities say so in public. The light, switch,
    sensor and other groups only keep theirs in a private attribute, which
    one depends on the platform.

    Taken as a snapshot: a caller that hands the event loop a turn between
    groups would otherwise end in a `RuntimeError` when one is added. #1558.
    Before the first entity platform is set up there is nothing to read.
    """
    platforms = hass.data.get(DATA_ENTITY_PLATFORM, {}).get(group.DOMAIN) or []
    for platform in list(platforms):
        for entity in list(platform.entities.values()):
            members: list[str] = []
            if platform.domain == group.DOMAIN:
                members = entity.tracking
            elif hasattr(entity, "_entity_ids"):
                # pylint: disable-next=protected-access
                members = entity._entity_ids  # noqa: SLF001
            elif hasattr(entity, "_entities"):
                # pylint: disable-next=protected-access
                members = entity._entities  # noqa: SLF001
            yield entity, members


def async_unknown_helper_sources(
    hass: HomeAssistant,
    entry: ConfigEntry,
    *,
    known_entity_ids: set[str] | None = None,
) -> set[str]:
    """Return the raw source references of a helper that are gone.

    Whoever asks about many helpers in a row hands over the entity IDs that
    are known, so they are worked out once and not once per helper.
    """
    return _async_unknown(
        hass,
        _source_values(entry),
        as_written=False,
        known_entity_ids=known_entity_ids,
    )


def min_max_members(entry: ConfigEntry) -> set[str]:
    """Return every member reference a min/max helper is configured with."""
    return {
        value
        for value in entry.options.get(MIN_MAX_ENTITY_IDS) or []
        if isinstance(value, str)
    }


def async_unknown_min_max_members(
    hass: HomeAssistant,
    entry: ConfigEntry,
    *,
    known_entity_ids: set[str] | None = None,
) -> set[str]:
    """Return the raw member references of a min/max helper that are gone.

    Whoever asks about many helpers in a row hands over the entity IDs that
    are known, so they are worked out once and not once per helper.
    """
    return _async_unknown(
        hass,
        min_max_members(entry),
        as_written=True,
        known_entity_ids=known_entity_ids,
    )


def _async_unknown(
    hass: HomeAssistant,
    values: Iterable[str],
    *,
    as_written: bool,
    known_entity_ids: set[str] | None,
) -> set[str]:
    """Return which of these references point at nothing.

    `as_written` is whether a reference that resolves is named the way the
    helper stores it, or by the entity ID it resolves to. The two repairs
    settled on different answers before this was shared, and an issue is
    filed under what it names, so changing either would bring back every
    issue somebody had already dealt with.
    """
    entity_registry = er.async_get(hass)
    if known_entity_ids is None:
        known_entity_ids = async_get_all_entity_ids(hass)

    unknown: set[str] = set()
    for value in values:
        resolved = er.async_resolve_entity_id(entity_registry, value)
        if resolved is None:
            # A registry ID whose entry was deleted.
            unknown.add(value)
        elif async_filter_known_entity_ids(
            hass, [resolved], known_entity_ids=known_entity_ids
        ):
            unknown.add(value if as_written else resolved)

    return unknown
