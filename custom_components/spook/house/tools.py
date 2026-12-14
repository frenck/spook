"""Spook - Your homie. What the tools about the house as a whole share.

Two questions an assistant asks before anything else: what does this house
look like, and what is wrong with it right now. The first is the map:
floors, areas, integrations and how many of everything. The second is what
Home Assistant knows is broken: integrations that did not set up, entities
that have been gone for a while, and batteries that ran low.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field
import math
from typing import TYPE_CHECKING, Final

from homeassistant.components import lovelace
from homeassistant.config_entries import SOURCE_IGNORE
from homeassistant.const import STATE_OFF, STATE_ON, STATE_UNAVAILABLE
from homeassistant.core import callback, split_entity_id
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
)
from homeassistant.util import dt as dt_util

from ..base.core_compat import async_get_device_entries
from ..happiness.lasts import DATA_HAPPINESS_LASTS
from ..happiness.sources.batteries import async_battery_devices
from ..happiness.sources.config_entries import ENTRY_CHECKS, async_trouble_state
from ..ui_helpers.tools import async_list_helpers
from .outside import Outside, async_outside

if TYPE_CHECKING:
    from datetime import datetime, timedelta

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

# The states Spook's happiness judges an entry failing in, with the check
# that does, whose timer says since when.
_CHECK_OF_STATE: Final = {
    state: check for check in ENTRY_CHECKS for state in check.failing
}
FAILED_STATES: Final = frozenset(_CHECK_OF_STATE)


# Manifest.


@callback
def _area_row(
    area: ar.AreaEntry, devices_per_area: Counter[str], outside: Outside
) -> JsonObjectType:
    """Return an area, with how many devices are in it, and if it is outside."""
    return {
        "area_id": area.id,
        "name": area.name,
        "devices": devices_per_area[area.id],
        "outside": outside.area_outside_from(area.id, area.floor_id) is not None,
    }


@dataclass(slots=True)
class FloorsAndAreas:
    """The floors with their areas, as far as the limit goes."""

    floors: list[JsonObjectType] = field(default_factory=list)
    floor_count: int = 0
    area_count: int = 0
    areas_left_out: int = 0


@callback
def _floor_row(
    floor: fr.FloorEntry | None,
    areas: list[ar.AreaEntry],
    left_out: int,
    devices_per_area: Counter[str],
    outside: Outside,
) -> JsonObjectType:
    """Return a floor with the areas shown on it; None for no floor."""
    row: JsonObjectType = {
        "floor_id": None if floor is None else floor.floor_id,
        "name": None if floor is None else floor.name,
        "level": None if floor is None else floor.level,
        "outside": floor is not None and outside.floor_is_outside(floor.floor_id),
        "areas": [_area_row(area, devices_per_area, outside) for area in areas],
    }
    # Only on a floor that was cut: without it, an empty list on a floor
    # cut away entirely reads as a floor with no areas.
    if left_out:
        row["areas_left_out"] = left_out
    return row


@callback
def async_floors_and_areas(hass: HomeAssistant, limit: int) -> FloorsAndAreas:
    """Return the floors with their areas, no more areas than the limit.

    By level, then by name, the way the area dashboard orders them. The
    areas on no floor come last, under a floor of None. Cut at the end, so
    the first floors are shown whole. Every floor is there, also one whose
    areas all fell past the limit: a floor missing from the map reads as a
    floor the house does not have. A floor cut short says how many of its
    areas were left out.
    """
    devices_per_area = Counter(
        device.area_id
        for device in async_get_device_entries(dr.async_get(hass))
        if device.area_id is not None
    )
    areas = sorted(
        ar.async_get(hass).async_list_areas(), key=lambda area: area.name.casefold()
    )
    floors = sorted(
        fr.async_get(hass).async_list_floors(),
        key=lambda floor: (
            floor.level is None,
            floor.level or 0,
            floor.name.casefold(),
        ),
    )

    known_floors = {floor.floor_id for floor in floors}
    grouped: list[tuple[fr.FloorEntry | None, list[ar.AreaEntry]]] = [
        (floor, [area for area in areas if area.floor_id == floor.floor_id])
        for floor in floors
    ]
    if on_no_floor := [area for area in areas if area.floor_id not in known_floors]:
        grouped.append((None, on_no_floor))

    outside = async_outside(hass)
    found = FloorsAndAreas(floor_count=len(floors), area_count=len(areas))
    room_left = limit
    for floor, floor_areas in grouped:
        shown = floor_areas[:room_left]
        left_out = len(floor_areas) - len(shown)
        found.areas_left_out += left_out
        room_left -= len(shown)

        found.floors.append(
            _floor_row(floor, shown, left_out, devices_per_area, outside)
        )

    return found


@callback
def async_integrations(hass: HomeAssistant) -> list[JsonObjectType]:
    """Return the integrations set up in the UI, with their entry counts.

    An ignored entry is a discovery somebody said no to, not an integration.
    """
    entries: Counter[str] = Counter()
    disabled: Counter[str] = Counter()
    failing: Counter[str] = Counter()
    for entry in hass.config_entries.async_entries():
        if entry.source == SOURCE_IGNORE:
            continue

        entries[entry.domain] += 1
        if entry.disabled_by is not None:
            disabled[entry.domain] += 1
        elif async_trouble_state(hass, entry) in FAILED_STATES:
            failing[entry.domain] += 1

    rows: list[JsonObjectType] = []
    for domain in sorted(entries):
        # Only what there is: most integrations have nothing disabled and
        # nothing failing, and a zero on every row is tokens for nothing.
        row: JsonObjectType = {"domain": domain, "entries": entries[domain]}
        if disabled[domain]:
            row["disabled"] = disabled[domain]
        if failing[domain]:
            row["failing"] = failing[domain]
        rows.append(row)

    return rows


async def async_counts(hass: HomeAssistant) -> JsonObjectType:
    """Return how many of each thing the house has."""
    lovelace_data = hass.data.get(lovelace.DOMAIN)
    return {
        "entities": len(er.async_get(hass).entities),
        "entities_with_a_state": len(hass.states.async_entity_ids()),
        "devices": len(async_get_device_entries(dr.async_get(hass))),
        "automations": hass.states.async_entity_ids_count("automation"),
        "scripts": hass.states.async_entity_ids_count("script"),
        "scenes": hass.states.async_entity_ids_count("scene"),
        "helpers": len(await async_list_helpers(hass)),
        "dashboards": None if lovelace_data is None else len(lovelace_data.dashboards),
        "people": hass.states.async_entity_ids_count("person"),
    }


# Health.


@callback
def async_failed_entries(hass: HomeAssistant) -> list[ConfigEntry]:
    """Return the config entries that did not set up, or would not unload.

    A disabled or ignored entry is never set up, so it cannot fail.
    """
    return sorted(
        (
            entry
            for entry in hass.config_entries.async_entries()
            if async_trouble_state(hass, entry) in FAILED_STATES
            and entry.disabled_by is None
            and entry.source != SOURCE_IGNORE
        ),
        key=lambda entry: (entry.domain, entry.title.casefold()),
    )


@callback
def async_failed_entry_row(hass: HomeAssistant, entry: ConfigEntry) -> JsonObjectType:
    """Return a failed entry, with the reason Home Assistant gave for it.

    Since when it has been failing comes from the timers of Spook's
    happiness, which are kept over a restart. Without them, like a failure
    from before Spook was set up, there is no since.
    """
    row: JsonObjectType = {
        "entry_id": entry.entry_id,
        "domain": entry.domain,
        "title": entry.title,
        "state": entry.state.value,
        "reason": entry.reason,
    }

    if (lasts := hass.data.get(DATA_HAPPINESS_LASTS)) is not None and (
        since := lasts.async_first_seen(
            _CHECK_OF_STATE[async_trouble_state(hass, entry)].key, entry.entry_id
        )
    ) is not None:
        row["since"] = since.isoformat()

    return row


@dataclass(slots=True)
class Unavailable:
    """Entities unavailable for longer than asked, oldest first."""

    rows: list[JsonObjectType] = field(default_factory=list)
    per_integration: Counter[str] = field(default_factory=Counter)


@callback
def async_unavailable(
    hass: HomeAssistant, longer_than: timedelta, failed_entry_ids: set[str]
) -> Unavailable:
    """Return the entities that have been unavailable for longer than asked.

    Not the disabled ones, which have no state worth judging. Not those of an
    integration that failed either: that is one finding, said once, at the
    integration. Restored means the entity is registered but nothing set it
    up in this run, so Home Assistant put its last state back as a stand-in.
    """
    registry = er.async_get(hass)
    unavailable_since = dt_util.utcnow() - longer_than

    found = Unavailable()
    for state in sorted(hass.states.async_all(), key=lambda state: state.last_changed):
        if state.state != STATE_UNAVAILABLE or state.last_changed > unavailable_since:
            continue

        integration = split_entity_id(state.entity_id)[0]
        if (entry := registry.async_get(state.entity_id)) is not None:
            if entry.disabled or entry.config_entry_id in failed_entry_ids:
                continue
            integration = entry.platform

        row: JsonObjectType = {
            "entity_id": state.entity_id,
            "integration": integration,
            "since": state.last_changed.isoformat(),
        }
        if state.attributes.get("restored"):
            row["restored"] = True

        found.rows.append(row)
        found.per_integration[integration] += 1

    return found


@callback
def async_oldest_state(hass: HomeAssistant) -> datetime | None:
    """Return the oldest last changed of any state in the house.

    No unavailable state can say it has been so for longer than this. Not the
    start of Home Assistant: a house where everything changed since then
    gives a later moment, and nothing in Home Assistant keeps the start.
    """
    return min((state.last_changed for state in hass.states.async_all()), default=None)


@callback
def async_unavailable_note(hass: HomeAssistant, longer_than: timedelta) -> str | None:
    """Return why a list of unavailable entities can be short, None if it cannot.

    A state that changed within the window says nothing about how long it
    was unavailable before. When every state did, which a restart causes but
    so does a busy house, nothing older can be told. Said as that, not as a
    restart: Home Assistant keeps no start time to check it against.
    """
    oldest = async_oldest_state(hass)
    if oldest is None or dt_util.utcnow() - oldest >= longer_than:
        return None

    return (
        "Every state in this house changed within that window, the oldest at "
        f"{oldest.isoformat()}. A restart does that, as every state starts "
        "over then. How long an entity was unavailable before its last "
        "change cannot be told, so this list can be short or empty for that "
        "reason alone. Ask with fewer hours."
    )


def _level(hass: HomeAssistant, entity_id: str) -> float | None:
    """Return the battery level an entity reports, or None if it says none."""
    if (state := hass.states.get(entity_id)) is None:
        return None

    try:
        level = float(state.state)
    except ValueError:
        return None

    return level if math.isfinite(level) else None


@dataclass(slots=True)
class LowBatteries:
    """The low batteries, lowest first, and how many devices were looked at.

    A device whose battery entities all give no reading counts as unreadable,
    not as fine: nobody knows how its battery is doing.
    """

    rows: list[JsonObjectType]
    devices: int
    unreadable: int


@callback
def async_low_batteries(hass: HomeAssistant, below: int) -> LowBatteries:
    """Return the devices with a battery at or below the level, lowest first.

    Read with the same rules Spook's happiness reads them with: a phone or a
    robot that charges itself is never low, nor is a home battery, and a
    device that says low on its own is low, whatever its level. What Spook's
    skip list or label keeps out is not read.
    """
    device_registry = dr.async_get(hass)

    battery_devices = async_battery_devices(hass)

    rows: list[JsonObjectType] = []
    unreadable = 0
    for device_id, battery in battery_devices.items():
        device = device_registry.async_get(device_id)
        name = None if device is None else device.name_by_user or device.name

        # The device's own word on it decides, when it has one: a level it
        # also reports is not judged against the threshold then. A sensor
        # that says low has no number to go with it.
        low: list[tuple[str, float | str]]
        if battery.low_sensors:
            readable = all(
                (state := hass.states.get(entity_id))
                and state.state in (STATE_ON, STATE_OFF)
                for entity_id in battery.low_sensors
            )
            low = [
                (entity_id, "low")
                for entity_id in battery.low_sensors
                if (state := hass.states.get(entity_id)) and state.state == STATE_ON
            ]
        else:
            readable = all(
                _level(hass, entity_id) is not None
                for entity_id in battery.level_sensors
            )
            low = [
                (entity_id, level)
                for entity_id in battery.level_sensors
                if (level := _level(hass, entity_id)) is not None and level <= below
            ]
        # The rule of happiness: one battery that says low makes the device
        # low, whatever a sibling would have said. Without one, a battery
        # that gives no reading leaves the device unknown, not fine.
        if not low and not readable:
            unreadable += 1
            continue

        rows.extend(
            {
                "device_id": device_id,
                "device": name,
                "entity_id": entity_id,
                "level": level,
            }
            for entity_id, level in low
        )

    # A device that only says low has no number, and goes first: it is
    # low by its own word, and nobody knows how low.
    rows.sort(
        key=lambda row: (
            row["level"] != "low",
            row["level"] if row["level"] != "low" else 0,
            row["entity_id"],
        )
    )
    return LowBatteries(rows, len(battery_devices) - unreadable, unreadable)
