"""Spook - Your homie. What a rename takes along, and what it leaves behind.

Before somebody renames an entity ID, a device, an area, a floor or a label:
every place that uses it, sorted into what follows the rename, what breaks,
and what Spook cannot tell.

"Follows" is a promise, and a wrong one does the damage a false repair does:
somebody renames, trusting it, and the house stops working. So a place only
follows where Home Assistant's own code shows it does. Everything here that
says so names where. Without that proof, it is "not sure".

This never renames anything. Entity IDs are the user's to choose.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
import re
from typing import TYPE_CHECKING, Any, Final, Literal

from homeassistant.components import group
from homeassistant.components.script import DOMAIN as SCRIPT_DOMAIN
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import MAJOR_VERSION, MINOR_VERSION
from homeassistant.core import callback
from homeassistant.helpers import (
    area_registry as ar,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)
from homeassistant.helpers.normalized_name_base_registry import normalize_name

from ..references.entity_renames import KEEP_RENAMES_FOR
from ..templates.reading import (
    How,
    Kind,
    entity_ids_in_reading,
    is_template_string,
    read_template,
)
from .finding import (
    DEVICE_USAGES_NOT_READ,
    ReadAgain,
    async_find_device_usages,
    async_find_usages,
    async_looked_up_again,
    dashboards_not_read,
)

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

    from ..house.things import Thing
    from .finding import ReferenceType, Usage

type Verdict = Literal["follows", "breaks", "not_sure"]
# Whether a setting names the reference: Spook may not be able to tell.
type Mention = Literal["yes", "maybe", "no"]

VERDICTS: Final[tuple[Verdict, ...]] = ("follows", "breaks", "not_sure")

# The helpers whose config entry Home Assistant rewrites when the entity ID
# of their source changes: the option keys it follows, and the first version
# of Home Assistant that does. Each hands its key to
# `async_handle_source_entity_changes` in `helpers/helper_integration.py`,
# or listens for the rename itself, in the `__init__.py` of the helper. Only
# while the helper is set up: that is where it starts listening.
_FOLLOWED_SOURCES: Final[dict[str, tuple[tuple[str, ...], tuple[int, int]]]] = {
    "derivative": (("source",), (2026, 11)),
    "filter": (("entity_id",), (2026, 12)),
    "generic_hygrostat": (("humidifier", "target_sensor"), (2026, 11)),
    "generic_thermostat": (("heater", "target_sensor"), (2026, 11)),
    "history_stats": (("entity_id",), (2026, 11)),
    "integration": (("source",), (2026, 11)),
    "mold_indicator": (
        ("indoor_humidity_sensor", "indoor_temp_sensor", "outdoor_temp_sensor"),
        (2026, 11),
    ),
    "statistics": (("entity_id",), (2026, 11)),
    "switch_as_x": (("entity_id",), (2026, 11)),
    "threshold": (("entity_id",), (2026, 11)),
    "trend": (("entity_id",), (2026, 11)),
    "utility_meter": (("source",), (2026, 11)),
}

# Where Home Assistant follows a rename for the areas, with the attribute it
# rewrites. `helpers/area_registry.py`, `_handle_entity_registry_update`.
_AREA_SENSORS: Final = {
    "temperature_entity_id": "temperature sensor",
    "humidity_entity_id": "humidity sensor",
}

_ENTITY_NOT_LOOKED_AT: Final = (
    "Template entities from YAML.",
    "Helpers set up in YAML, like a derivative or a statistics sensor.",
    "Alerts, and other integrations set up in YAML.",
    "The energy dashboard.",
    "The settings of other integrations, like HomeKit or proximity.",
    "Spook's own helpers, like calibration and inverse.",
    "Customizations in YAML.",
    "Anything outside Home Assistant, like Node-RED or AppDaemon.",
)

_NAME_NOT_LOOKED_AT: Final = (
    "What people say to Assist, which goes by names.",
    "Anything outside Home Assistant, like Node-RED or AppDaemon.",
)


@dataclass(slots=True)
class RenameImpact:
    """Every place a rename reaches, sorted by what happens to it."""

    changes: str
    places: dict[Verdict, list[JsonObjectType]] = field(
        default_factory=lambda: {verdict: [] for verdict in VERDICTS}
    )
    spook_after_the_rename: list[str] = field(default_factory=list)
    not_looked_at: tuple[str, ...] = ()
    next: str = ""

    def add(self, verdict: Verdict, row: JsonObjectType) -> None:
        """Put one place where it belongs."""
        self.places[verdict].append(row)


def _usage_row(usage: Usage, why: str) -> JsonObjectType:
    """Return a place something is used, with what happens to it and why."""
    row: JsonObjectType = {"kind": usage.kind, "id": usage.id, "name": usage.name}
    if usage.edit_url is not None:
        row["edit_url"] = usage.edit_url
    row["why"] = why
    return row


@dataclass(frozen=True, slots=True)
class _Mention:
    """How a setting names the reference, made once per rename."""

    reference: str
    # A whole name only: `light.kitchen` is not named by `light.kitchen_2`.
    as_written: re.Pattern[str]


def _mention_of(reference: str) -> _Mention:
    """Return how a setting names the reference, handed to every setting of every helper."""
    return _Mention(reference, re.compile(rf"(?<![\w.]){re.escape(reference)}(?!\w)"))


def _template_mentions(template: str, mention: _Mention) -> Mention:
    """Return whether a template looks the reference up, read the way the repairs read it.

    `states.light.kitchen`, `states['light.' ~ 'kitchen']` and the like are
    all the same entity. Maybe, when it cannot be read, or looks up an
    entity only rendering tells: `states('light.' ~ room)`.
    """
    reading = read_template(template)
    if mention.reference in entity_ids_in_reading(reading):
        return "yes"
    if (
        reading.unread is not None
        or reading.entities_worked_out
        or any(
            finding.how is How.LOOKED_UP and Kind.ENTITY_ID in finding.kinds
            for finding in reading.names
        )
    ):
        return "maybe"
    return "no"


def _mentions(value: Any, mention: _Mention, *, read_templates: bool) -> Mention:
    """Return whether a setting names the reference anywhere in it.

    With `read_templates`, a template is read for the entities it looks up,
    rather than searched for the text.
    """
    if isinstance(value, str):
        if read_templates and is_template_string(value):
            return _template_mentions(value, mention)
        return "yes" if mention.as_written.search(value) else "no"

    if isinstance(value, Mapping):
        value = list(value.values())
    if not isinstance(value, (list, tuple, set)):
        return "no"

    found = {_mentions(each, mention, read_templates=read_templates) for each in value}
    if "yes" in found:
        return "yes"
    return "maybe" if "maybe" in found else "no"


def _followed_keys(domain: str) -> frozenset[str]:
    """Return the options Home Assistant rewrites on a rename, for this helper."""
    if (followed := _FOLLOWED_SOURCES.get(domain)) is None:
        return frozenset()

    keys, since = followed
    if since > (MAJOR_VERSION, MINOR_VERSION):
        return frozenset()
    return frozenset(keys)


def _settings_naming(
    entry: ConfigEntry, mention: _Mention, *, read_templates: bool = False
) -> dict[Mention, set[str]]:
    """Return the settings of a helper that hold the reference, and those that may.

    All but its name. The name is what it is called, like "Rate of
    sensor.temperature", and nothing reads an entity from it. Every other
    setting can: a history stats helper has its source, and templates for
    its start and end that Home Assistant does not rewrite on a rename.
    Those are read as templates with `read_templates`: only an entity ID is
    looked up in one, a registry ID never.
    """
    naming: dict[Mention, set[str]] = {"yes": set(), "maybe": set(), "no": set()}
    for key, value in entry.options.items():
        if key != "name":
            naming[_mentions(value, mention, read_templates=read_templates)].add(key)
    return naming


def _registry_id_verdict(
    entry: ConfigEntry, registry_id_mention: _Mention, followed: frozenset[str]
) -> tuple[Verdict, str]:
    """Return what a rename does to a helper that does not name the entity ID.

    Found all the same, so by its registry ID, or by something Spook cannot
    point at.
    """
    by_registry_id = _settings_naming(entry, registry_id_mention)["yes"]
    if not by_registry_id:
        return (
            "not_sure",
            "Spook found it, but not as the entity ID written in its settings.",
        )

    # Home Assistant reloads these on a rename, so they look the entity up
    # again. Others look it up once, when they set up.
    if by_registry_id <= followed and entry.state is ConfigEntryState.LOADED:
        return (
            "follows",
            (
                "It keeps the entity by its registry ID, and Home Assistant "
                "reloads it on a rename, while it is set up, as it is now."
            ),
        )
    return (
        "not_sure",
        (
            "It keeps the entity by its registry ID, but looks it up when "
            "it sets up: it may read the old entity ID until the helper "
            "is reloaded."
        ),
    )


@callback
def _async_helper_verdict(
    hass: HomeAssistant,
    usage: Usage,
    entity_id_mention: _Mention,
    registry_id_mention: _Mention,
) -> tuple[Verdict, str]:
    """Return what a rename does to a helper using the entity, and why."""
    entry = (
        None
        if usage.config_entry_id is None
        else hass.config_entries.async_get_entry(usage.config_entry_id)
    )
    if entry is None:
        return "not_sure", "Spook could not read the settings of this helper again."

    followed = _followed_keys(entry.domain)
    settings = _settings_naming(entry, entity_id_mention, read_templates=True)
    naming = settings["yes"]
    if not naming <= followed:
        keys = ", ".join(sorted(naming - followed))
        return (
            "breaks",
            (
                f"Its settings ({keys}) hold the entity ID as written, and Home "
                "Assistant does not rewrite them."
            ),
        )

    # Home Assistant does not rewrite a template either, and which entity
    # this one looks up is only told when it renders.
    if maybe := settings["maybe"] - followed:
        keys = ", ".join(sorted(maybe))
        return (
            "not_sure",
            (
                f"Its settings ({keys}) hold a template that looks up an "
                "entity Spook cannot tell before it renders, and Home "
                "Assistant does not rewrite it."
            ),
        )

    if not naming:
        return _registry_id_verdict(entry, registry_id_mention, followed)

    if entry.state is not ConfigEntryState.LOADED:
        return (
            "breaks",
            (
                "Home Assistant rewrites the source of this helper on a rename, "
                "but only while the helper is set up, and it is not."
            ),
        )

    return (
        "follows",
        (
            "Home Assistant rewrites the source of this helper on a rename, "
            "while the helper is set up, as it is now."
        ),
    )


@callback
def _async_is_group_helper(hass: HomeAssistant, group_entity_id: str) -> bool:
    """Return whether a group was made in the UI, so Spook can swap a member."""
    entry = er.async_get(hass).async_get(group_entity_id)
    if entry is None or entry.config_entry_id is None:
        return False

    config_entry = hass.config_entries.async_get_entry(entry.config_entry_id)
    return config_entry is not None and config_entry.domain == group.DOMAIN


async def _async_add_script_actions(
    hass: HomeAssistant, impact: RenameImpact, unique_id: str
) -> None:
    """Add where the script is run as an action of its own.

    That action is named after the ID the script is kept under, not after
    its entity ID: `script/entity.py` registers it by its unique ID. So
    `action: script.wake_up` keeps running the script after a rename.
    """
    for usage in await async_find_usages(
        hass, f"{SCRIPT_DOMAIN}.{unique_id}", ("action",)
    ):
        impact.add(
            "follows",
            _usage_row(
                usage,
                f"It runs the script as the action {SCRIPT_DOMAIN}.{unique_id}, "
                "which is named after the script's own ID, not its entity ID.",
            ),
        )


async def async_entity_rename_impact(
    hass: HomeAssistant, entity_id: str
) -> RenameImpact | None:
    """Return what renaming an entity ID takes along and leaves behind.

    None when it cannot be renamed at all: Home Assistant only renames what
    is in its entity registry.
    """
    if (entry := er.async_get(hass).async_get(entity_id)) is None:
        return None

    impact = RenameImpact(
        changes=(
            "Only the entity ID. The entity is the same one: its registry "
            "entry, with its registry ID, stays."
        ),
        not_looked_at=_ENTITY_NOT_LOOKED_AT,
    )

    # What Home Assistant keeps on the entity itself, or follows it in.
    impact.add(
        "follows",
        {
            "kind": "entity_registry",
            "id": entity_id,
            "why": (
                "Its name, icon, area, labels, aliases and what assistants "
                "can reach are kept on its registry entry, which stays."
            ),
        },
    )
    if "recorder" in hass.config.components:
        impact.add(
            "follows",
            {
                "kind": "recorder",
                "id": entity_id,
                "why": (
                    "Home Assistant moves its history and long-term "
                    "statistics to the new entity ID, unless the new entity "
                    "ID already has history of its own."
                ),
            },
        )
    for area in ar.async_get(hass).async_list_areas():
        for attribute, sensor in _AREA_SENSORS.items():
            if getattr(area, attribute, None) == entity_id:
                impact.add(
                    "follows",
                    {
                        "kind": "area",
                        "id": area.id,
                        "name": area.name,
                        "why": (
                            f"Home Assistant rewrites the {sensor} of the "
                            "area on a rename."
                        ),
                    },
                )

    unreadable: set[str] = set()
    entity_id_mention = _mention_of(entity_id)
    registry_id_mention = _mention_of(entry.id)
    for usage in await async_find_usages(
        hass, entity_id, ("entity",), unreadable_dashboards=unreadable
    ):
        if usage.kind == "helper":
            verdict, why = _async_helper_verdict(
                hass, usage, entity_id_mention, registry_id_mention
            )
            impact.add(verdict, _usage_row(usage, why))
            continue

        row = _usage_row(
            usage,
            "It names the entity ID as written, and Home Assistant does not "
            "rewrite it.",
        )
        if usage.kind == "group" and _async_is_group_helper(hass, usage.id):
            row["spook_helps"] = (
                "Spook's repair about unknown group members then offers to "
                "swap in the new entity ID."
            )
        impact.add("breaks", row)

    if entry.platform == SCRIPT_DOMAIN and entry.unique_id:
        await _async_add_script_actions(hass, impact, entry.unique_id)

    impact.not_looked_at += dashboards_not_read(unreadable)
    impact.spook_after_the_rename = [
        (
            "Spook writes the rename down and keeps it for "
            f"{KEEP_RENAMES_FOR.days} days. Its repairs about unknown "
            "entities then name the new entity ID as the likely rename."
        ),
        "Spook's own list of what it leaves out follows the rename.",
    ]
    impact.next = (
        "Rename in Home Assistant's entity settings, then use "
        "spook__list_ghosts for what still names the old entity ID."
    )
    return impact


async def async_device_rename_impact(
    hass: HomeAssistant, device_id: str
) -> RenameImpact:
    """Return what renaming a device takes along and leaves behind.

    A device is named by its ID everywhere Home Assistant keeps one, and
    the device registry has no way to change that ID.
    """
    impact = RenameImpact(
        changes=(
            "Only its name. The device ID stays, and so do the entity IDs of "
            "its entities. Home Assistant offers to rename those along: each "
            "of those is a rename of its own."
        ),
        not_looked_at=(
            "Templates that look the device up by its name.",
            *DEVICE_USAGES_NOT_READ,
            *_NAME_NOT_LOOKED_AT,
        ),
        next="spook__rename_impact for each entity ID renamed along with the device.",
    )

    for usage in await async_find_device_usages(hass, device_id):
        impact.add(
            "follows",
            _usage_row(
                usage, "It names the device by its ID, which a rename does not change."
            ),
        )

    # Their friendly name is the name of the device, and theirs after it.
    for entry in er.async_entries_for_device(
        er.async_get(hass), device_id, include_disabled_entities=True
    ):
        if entry.has_entity_name and entry.name is None:
            impact.add(
                "follows",
                {
                    "kind": "entity_name",
                    "id": entry.entity_id,
                    "why": (
                        "Its name starts with the name of the device, so it "
                        "changes along. Its entity ID does not."
                    ),
                },
            )

    return impact


_HOLDERS: Final[dict[ReferenceType, str]] = {
    "area": "Devices and entities in it hold its ID, and stay in it.",
    "floor": "Areas on it hold its ID, and stay on it.",
    "label": "What carries it holds its ID, and keeps it.",
}


@callback
def _async_names_of(
    hass: HomeAssistant, kind: ReferenceType, item_id: str
) -> tuple[str, frozenset[str]]:
    """Return the name and the aliases of an area, floor or label, normalized."""
    entry: ar.AreaEntry | fr.FloorEntry | lr.LabelEntry | None
    if kind == "area":
        entry = ar.async_get(hass).async_get_area(item_id)
    elif kind == "floor":
        entry = fr.async_get(hass).async_get_floor(item_id)
    else:
        entry = lr.async_get(hass).async_get_label(item_id)

    if entry is None:
        return "", frozenset()

    # A label has no aliases.
    aliases = getattr(entry, "aliases", ())
    return normalize_name(entry.name), frozenset(
        normalize_name(alias) for alias in aliases if alias
    )


def _found_by(
    value: str,
    item_id: str,
    name: str,
    aliases: frozenset[str],
    looked_up_by_name: frozenset[str] | None,
) -> str:
    """Return whether a value found is the ID, the name, or an alias.

    The ID first: a value that is the ID, and also the name in another case,
    is looked up by its ID. Unless it is handed to a lookup that only takes
    a name, like `label_id()`: then it is the name, spelled like the ID.
    """
    normalized = normalize_name(value)
    if value == item_id and normalized != name and normalized not in aliases:
        return "id"

    if value == item_id:
        if looked_up_by_name is None:
            return "unknown"
        if value not in looked_up_by_name:
            return "id"

    if normalized == name:
        return "name"
    if normalized in aliases:
        return "alias"
    return "unknown"


async def async_registry_rename_impact(
    hass: HomeAssistant, kind: ReferenceType, item_id: str
) -> RenameImpact:
    """Return what renaming an area, floor or label takes along.

    Its ID stays: the registries have no way to change it. So what names it
    by its ID follows. What looks it up by its name anywhere, in a template,
    breaks, even when it names the ID somewhere else too. An alias is left
    alone by a rename, but not every template function reads aliases, so
    that is not sure.
    """
    impact = RenameImpact(
        changes=f"Only its name. The {kind} ID stays.",
        not_looked_at=_NAME_NOT_LOOKED_AT,
        next="Rename it, then use spook__list_ghosts for what lost track of it.",
    )
    impact.add(
        "follows", {"kind": f"{kind}_registry", "id": item_id, "why": _HOLDERS[kind]}
    )

    name, aliases = _async_names_of(hass, kind, item_id)
    unreadable: set[str] = set()
    read_again = ReadAgain()
    for usage in await async_find_usages(
        hass, item_id, (kind,), unreadable_dashboards=unreadable
    ):
        # An area can be what `floor_name()` and `floor_id()` are handed,
        # which look for a floor first: so read again for every one.
        looked_up = (
            await async_looked_up_again(hass, usage, kind, read_again)
            if kind == "area" or item_id in usage.matched_values
            else None
        )
        values = usage.matched_values
        if looked_up is not None and looked_up.only_a_floor:
            values -= looked_up.only_a_floor
            if not values:
                impact.add(
                    "follows",
                    _usage_row(
                        usage,
                        "Its templates only hand it to floor_name() or "
                        "floor_id(), which find the floor that has it before "
                        "they look at any area.",
                    ),
                )
                continue

        looked_up_by_name = None if looked_up is None else looked_up.by_name
        found_by = {
            _found_by(value, item_id, name, aliases, looked_up_by_name)
            for value in values
        }
        if "name" in found_by:
            impact.add(
                "breaks",
                _usage_row(
                    usage,
                    f"A template in it looks the {kind} up by its name, "
                    "which is what changes.",
                ),
            )
        elif found_by == {"id"}:
            impact.add(
                "follows",
                _usage_row(
                    usage, f"It names the {kind} by its ID, which a rename keeps."
                ),
            )
        elif "alias" in found_by:
            impact.add(
                "not_sure",
                _usage_row(
                    usage,
                    f"A template in it looks the {kind} up by an alias. A "
                    "rename leaves aliases alone, but not every template "
                    "function reads them.",
                ),
            )
        else:
            impact.add(
                "not_sure",
                _usage_row(
                    usage,
                    f"Spook found the {kind} in it, but cannot tell whether by "
                    "its ID or by its name.",
                ),
            )

    impact.not_looked_at += dashboards_not_read(unreadable)
    return impact


async def async_rename_impact(hass: HomeAssistant, thing: Thing) -> RenameImpact | None:
    """Return what renaming the thing does, or None if it cannot be renamed."""
    if thing.kind == "entity":
        return await async_entity_rename_impact(hass, thing.id)
    if thing.kind == "device":
        return await async_device_rename_impact(hass, thing.id)
    return await async_registry_rename_impact(hass, thing.kind, thing.id)


def impact_data(impact: RenameImpact, limit: int) -> JsonObjectType:
    """Return the impact the way the tool hands it over, cut at the limit."""
    data: JsonObjectType = {"changes": impact.changes}
    data["totals"] = {verdict: len(impact.places[verdict]) for verdict in VERDICTS}
    for verdict in VERDICTS:
        data[verdict] = impact.places[verdict][:limit]
    if impact.spook_after_the_rename:
        data["spook_after_the_rename"] = impact.spook_after_the_rename
    data["not_looked_at"] = list(impact.not_looked_at)
    data["next"] = impact.next
    return data
