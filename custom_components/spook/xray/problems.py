"""Spook - Your homie. X-ray: what wants a look in the home, and where.

Three kinds of problem, each read from what already says it:

- A device that is not reachable: none of its enabled entities says
  otherwise (`xray.async_device_state`), with since when that is
  (`xray/unreachable.py`). Not one that Spook's list or label keeps out.
- A battery that runs low, at Spook's level (`xray.async_device_battery_low`,
  the same reading as Spook's happiness).
- An open repair, Spook's or one of Home Assistant's own. Ignored ones are
  skipped, and so are the ones Home Assistant hides itself, the same as
  its repairs dashboard.

A device is a problem exactly when Rooms marks it: the marks are read from
the overview's own rows, the way the panel reads them (`readHome` and
`withTwins` in `frontend/panel/src/xray.ts`). A thing seen by several
integrations is one thing, where its leader is. So a count here is a count
there. `tests/xray/xray_problems_cases.json` holds both to that.

A device with only some of its entities down is no problem here: Rooms does
not mark it either. And nobody can tell a battery device that sleeps from
one that is gone. Both stop answering. The answer says which devices run on a
battery, never which of the two it is.

Where a repair sits, it says in `placed_by`:

- `owner`: Spook's own repairs note what they are about. An automation with
  a room of its own sits there, and so does a repair about an area or a
  floor.
- `named`: else where what it names is. For an automation without a room,
  the rooms of what it names. For a repair that notes nothing, like one of
  Home Assistant's own, an exact entity or device ID in its data or its
  placeholders. Never a word that only looks like a name.
- None: it sits nowhere in the house, like a repair about a dashboard or an
  integration. The whole home keeps those apart, by integration, and never
  drops them. A floor or a room leaves them out: they sit in neither.

What a repair names that is gone places nothing: there is nothing left to
put it next to. What it was, an entity, device, area, floor or label, is
what the repair that found it says its findings are (`references_kind`).
None when it says none, like for actions: never a guess from what the ID
looks like.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping
from dataclasses import dataclass, field
import math
from operator import itemgetter
import re
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import STATE_ON
from homeassistant.helpers import issue_registry as ir

from ..base.core_compat import async_is_issue_hidden
from ..base.settings import async_get_settings
from ..const import DOMAIN
from ..happiness.sources.batteries import async_devices_on_battery
from ..issues.exclusions import async_get_issue_owners
from .model import (
    KIND_SERVICE,
    STATE_DEVICE_UNAVAILABLE,
    STATE_DISABLED,
    STATE_OK,
    async_overview,
)
from .unreachable import UNKNOWN, Unreachable, async_unreachable_since
from .usage import async_get_xray_usage, leader_of

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator

    from homeassistant.core import HomeAssistant

    from ..happiness.sources.batteries import BatteryDevice
    from ..issues.exclusions import IssueOwner
    from ..usage.finding import Place
    from .model import Model
    from .usage import Usages

#: What a device is a problem for, the marks of Rooms that are one.
MARK_UNREACHABLE: Final = "unreachable"
MARK_LOW: Final = "low"

#: Why a repair sits where it sits.
PLACED_BY_OWNER: Final = "owner"
PLACED_BY_NAMED: Final = "named"

#: Where a repair opens. Home Assistant opens no single repair by address:
#: its repairs dashboard reads only `?dialog=system-health`
#: (`src/panels/config/repairs/ha-config-repairs-dashboard.ts`), so the
#: list it is in.
REPAIRS_PAGE: Final = "/config/repairs"

#: Where the level a battery is low at comes from: Spook's setting.
LOW_AT_FROM: Final = "spook_settings"

#: Spook speaking about Spook, never about the home: its welcome, and the
#: restart it asks for to finish setting up. By translation key, Spook's own
#: only. Not in here: a person's own repair from `repairs.create`, which can
#: be about anything in the home, and every finding.
NOTES_ABOUT_SPOOK: Final = frozenset({"welcome", "restart_required"})

# An entity ID or a device ID, as a whole word. Only one the registries
# know places anything: `_found_ids` checks every one. A full stop after it
# ends a sentence; one with more after it makes a longer ID.
_ID = re.compile(r"(?<![\w.])(?:[a-z0-9_]+\.[a-z0-9_]+|[0-9a-f]{32})(?!\w|\.\w)")

# A finding that is an ID on its own: an entity, a device, or the slug of an
# area, floor or label.
_WHOLE_ID = re.compile(r"[a-z0-9_]+(?:\.[a-z0-9_]+)?|[0-9a-f]{32}")

# The kinds of thing Spook notes a repair to be about that are in the house.
_IN_THE_HOUSE: Final = frozenset({"entity", "area", "floor"})


class NotFoundError(Exception):
    """Raised for a floor or area the home does not have."""

    def __init__(self, kind: str, wanted: str) -> None:
        """Say which floor or area is not there."""
        super().__init__(f"There is no {kind} {wanted!r}.")


@dataclass(frozen=True, slots=True)
class Thing:
    """A physical thing the way Rooms draws it: its leader, and its twins."""

    id: str
    #: The ID of its every device: the leader first.
    devices: tuple[str, ...]
    state: str
    battery_low: bool

    @property
    def mark(self) -> str | None:
        """Return its mark when it is a problem, the way Rooms marks it."""
        if self.state == STATE_DISABLED:
            return None
        if self.state == STATE_DEVICE_UNAVAILABLE:
            return MARK_UNREACHABLE
        if self.battery_low:
            return MARK_LOW
        return None


def read_things(overview: Mapping[str, Any]) -> dict[str, Thing]:
    """Return every drawn thing of an overview, by the ID of its leader.

    Read the way `withTwins` and `markOf` in the panel read it. A service
    is drawn nowhere, and a twin is drawn as its leader. Switched off only
    when every twin is: a disabled leader takes what its working twins do.
    Low when any twin is.
    """
    twins: dict[str, list[Mapping[str, Any]]] = defaultdict(list)
    for row in overview["devices"]:
        if row["twin_of"] is not None:
            twins[row["twin_of"]].append(row)

    things: dict[str, Thing] = {}
    for row in overview["devices"]:
        if row["kind"] == KIND_SERVICE or row["twin_of"] is not None:
            continue

        group = [row, *twins.get(row["id"], ())]
        state = row["state"]
        working = [each for each in group if each["state"] != STATE_DISABLED]
        if state == STATE_DISABLED and working:
            state = (
                STATE_OK
                if any(each["state"] == STATE_OK for each in working)
                else STATE_DEVICE_UNAVAILABLE
            )

        things[row["id"]] = Thing(
            id=row["id"],
            devices=tuple(each["id"] for each in group),
            state=state,
            battery_low=any(each["battery_low"] for each in group),
        )
    return things


def thing_places(overview: Mapping[str, Any]) -> dict[str | None, list[str]]:
    """Return the drawn things of each area, None for no room yet.

    The areas' own lists, the way the page draws them: a twin sits where
    its leader is, a service nowhere.
    """
    things = read_things(overview)
    places: dict[str | None, list[str]] = {
        area["id"]: [device for device in area["devices"] if device in things]
        for area in overview["areas"]
    }
    places[None] = [device for device in overview["no_room"] if device in things]
    return places


def _low_reading(
    hass: HomeAssistant, battery: BatteryDevice, low_at: int
) -> dict[str, Any] | None:
    """Return which entity says a battery is low, and how low, if one does.

    The same reading as `async_battery_is_low`: the device's own low sensor
    decides when it has one, else a level at or below `low_at`. The
    emptiest level, when several are low.
    """
    if battery.low_sensors:
        for entity_id in battery.low_sensors:
            state = hass.states.get(entity_id)
            if state is not None and state.state == STATE_ON:
                return {"entity_id": entity_id, "level": None, "said_by": "low_sensor"}
        return None

    low: list[tuple[float, str]] = []
    for entity_id in battery.level_sensors:
        if (state := hass.states.get(entity_id)) is None:
            continue
        try:
            level = float(state.state)
        except ValueError:
            continue
        if math.isfinite(level) and level <= low_at:
            low.append((level, entity_id))

    if not low:
        return None
    level, entity_id = min(low)
    return {"entity_id": entity_id, "level": round(level), "said_by": "level"}


def _async_unreachable(hass: HomeAssistant, model: Model, thing: Thing) -> Unreachable:
    """Return since when a thing is not reachable.

    The thing's state is its leader's, unless the leader is switched off:
    then it is not reachable once the last of its working twins went. So
    since the latest moment of those, and unknown when one of them has none.
    """
    counted = (
        [thing.id]
        if not model.devices[thing.id].disabled
        else [
            device_id
            for device_id in thing.devices
            if not model.devices[device_id].disabled
        ]
    )
    moments = [async_unreachable_since(hass, device_id) for device_id in counted]
    known = [
        (moment.at, moment)
        for moment in moments
        if moment is not None and moment.at is not None
    ]
    if not known or len(known) != len(moments):
        return UNKNOWN
    return max(known, key=itemgetter(0))[1]


def _async_device_problem(
    hass: HomeAssistant,
    model: Model,
    thing: Thing,
    low_at: int,
    on_battery: set[str],
) -> dict[str, Any]:
    """Return a thing that is a problem, with every reason it is one.

    Not reachable since when: see `_async_unreachable`. Low: of the first
    twin that says so. Both can be true at once, when one twin is not
    reachable and another says its battery is low.
    """
    unreachable = None
    if thing.state == STATE_DEVICE_UNAVAILABLE:
        unreachable = _async_unreachable(hass, model, thing).as_dict()

    low = None
    for device_id in thing.devices:
        if (battery := model.batteries.get(device_id)) is None:
            continue
        if (low := _low_reading(hass, battery, low_at)) is not None:
            break

    leader = model.devices[thing.id]
    return {
        "name": leader.name,
        "area": leader.area_id,
        "mark": thing.mark,
        "unreachable": unreachable,
        "low": low,
        # Asleep or gone, nobody can tell: it says it runs on a battery.
        # One that charges itself too, though it is never low.
        "on_battery": any(device_id in on_battery for device_id in thing.devices),
    }


@dataclass(slots=True)
class _Placed:
    """Where one repair sits, and why."""

    placed_by: str | None = None
    names: set[str] = field(default_factory=set)
    gone: set[str] = field(default_factory=set)
    devices: set[str] = field(default_factory=set)
    areas: set[str | None] = field(default_factory=set)
    floors: set[str] = field(default_factory=set)


def _device_room(model: Model, device_id: str) -> tuple[str, str | None] | None:
    """Return the thing a device is and the room it is drawn in, if it is drawn."""
    leader = leader_of(model, device_id)
    if model.devices[leader].service:
        return None
    return leader, model.devices[leader].area_id


def _ids_in(findings: Iterable[str]) -> list[str]:
    """Return the IDs in what a repair found.

    Most findings are an ID. Some say more around one, like
    `temperature_entity_id:sensor.living_room`: the entity or device IDs in
    it. Words around an ID are no name, and never gone.
    """
    ids: list[str] = []
    for finding in findings:
        if _WHOLE_ID.fullmatch(finding):
            ids.append(finding)
        else:
            ids.extend(_ID.findall(finding))
    return ids


def _place_named(model: Model, placed: _Placed, ids: Iterable[str]) -> None:
    """Note what of `ids` the house has, and where. The rest is gone."""
    for named in _ids_in(ids):
        if (entity := model.entities.get(named)) is not None:
            placed.names.add(named)
            device = entity.device_id
            if device is None or device not in model.devices:
                if entity.area_id is not None:
                    placed.areas.add(entity.area_id)
                continue

            if (drawn := _device_room(model, device)) is None:
                continue
            leader, room = drawn
            placed.devices.add(leader)
            # An entity in a room of its own sits there, not with its device.
            own = entity.area_id != model.devices[device].area_id
            placed.areas.add(entity.area_id if own else room)
        elif named in model.devices:
            placed.names.add(named)
            if (drawn := _device_room(model, named)) is not None:
                placed.devices.add(drawn[0])
                placed.areas.add(drawn[1])
        else:
            placed.gone.add(named)


def _found_ids(model: Model, issue: ir.IssueEntry) -> list[str]:
    """Return the entity and device IDs the registries know in an issue's words.

    Its data and its placeholders, the values only: a key is no name.
    """
    found: list[str] = []
    for value in _texts(
        [
            *(issue.data or {}).values(),
            *(issue.translation_placeholders or {}).values(),
        ]
    ):
        found.extend(
            match
            for match in _ID.findall(value)
            if match in model.entities or match in model.devices
        )
    return found


def _texts(value: Any) -> Iterator[str]:
    """Yield every text in a value, in its lists and mappings too.

    Of a mapping its values only: a key is no name.
    """
    if isinstance(value, str):
        yield value
    elif isinstance(value, Mapping):
        for item in value.values():
            yield from _texts(item)
    elif isinstance(value, list | tuple | set | frozenset):
        for item in value:
            yield from _texts(item)


# One thing to ask, kept for the whole ask: one method is the point.
# pylint: disable-next=too-few-public-methods
class _Places:
    """What uses what, read at most once for one ask, and only when needed."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Read nothing yet."""
        self._hass = hass
        self._usages: Usages | None = None

    async def async_get(self, entity_id: str) -> Place | None:
        """Return the place an automation, script or other entity is, if any.

        Most are read under their domain. A template entity from YAML and a
        group of a domain, like a light group, under what made them.
        """
        if self._usages is None:
            self._usages = await async_get_xray_usage(self._hass).async_usages()
        for kind in (entity_id.split(".", 1)[0], "yaml_template", "group"):
            if (place := self._usages.places.get((kind, entity_id))) is not None:
                return place
        return None


async def _async_place(
    places: _Places,
    model: Model,
    issue: ir.IssueEntry,
    owner: IssueOwner | None,
) -> _Placed:
    """Return where a repair sits, and why."""
    placed = _Placed()
    if owner is None or owner.kind not in _IN_THE_HOUSE:
        if owner is None:
            _place_named(model, placed, _found_ids(model, issue))
        placed.placed_by = PLACED_BY_NAMED if placed.areas or placed.devices else None
        return placed

    _place_named(model, placed, owner.findings)
    if owner.kind == "area":
        if owner.thing_id in model.areas:
            placed.areas = {owner.thing_id}
            placed.placed_by = PLACED_BY_OWNER
        return placed
    if owner.kind == "floor":
        if owner.thing_id in model.floors:
            placed.floors = {owner.thing_id}
            placed.areas.clear()
            placed.placed_by = PLACED_BY_OWNER
        return placed

    # An entity, like an automation: its own room first.
    entity = model.entities.get(owner.thing_id)
    if entity is not None and entity.area_id is not None:
        placed.areas = {entity.area_id}
        placed.placed_by = PLACED_BY_OWNER
        return placed

    # Else where it plays: the rooms of what it names.
    place = await places.async_get(owner.thing_id)
    if place is not None:
        named = [
            *place.named.get("entity", ()),
            *place.named.get("device", ()),
        ]
        known = _Placed()
        _place_named(model, known, named)
        placed.names |= known.names
        placed.devices |= known.devices
        placed.areas |= known.areas
        # A room or a floor it names by its ID. One named by its name is a
        # word, and a word places nothing. A floor is the floor, the way a
        # repair about a floor sits on it, not in each of its rooms.
        placed.areas |= {
            area for area in place.named.get("area", ()) if area in model.areas
        }
        placed.floors |= {
            floor for floor in place.named.get("floor", ()) if floor in model.floors
        }
    placed.placed_by = PLACED_BY_NAMED if placed.areas or placed.floors else None
    return placed


def _open_repairs(hass: HomeAssistant) -> list[ir.IssueEntry]:
    """Return the repairs the dashboard shows, ignored ones skipped.

    Spook's notes about itself are skipped too: they want no look in the home.
    """
    issue_registry = ir.async_get(hass)
    return sorted(
        (
            issue
            for issue in issue_registry.issues.values()
            if issue.active
            and issue.dismissed_version is None
            and not async_is_issue_hidden(issue_registry, issue)
            and not (
                issue.domain == DOMAIN and issue.translation_key in NOTES_ABOUT_SPOOK
            )
        ),
        key=lambda issue: (issue.domain, issue.issue_id),
    )


def repair_key(issue: ir.IssueEntry) -> str:
    """Return how an answer names a repair: its integration and its ID."""
    return f"{issue.domain}.{issue.issue_id}"


def _in_scope(
    model: Model, floor_id: str | None, area_id: str | None, *, whole: bool
) -> set[str | None]:
    """Return the areas an ask is about, None for no room yet."""
    if whole:
        return {*model.areas, None}
    if area_id is not None or floor_id is None:
        return {area_id}
    return {area.id for area in model.areas.values() if area.floor_id == floor_id}


def _by_room(areas: Iterable[str | None]) -> list[str | None]:
    """Return areas in one order every time: no room yet first, then by ID."""
    return sorted(areas, key=lambda area: (area is not None, area))


def _repair_row(
    issue: ir.IssueEntry, owner: IssueOwner | None, placed: _Placed
) -> dict[str, Any]:
    """Return a repair the way an answer says it."""
    return {
        "domain": issue.domain,
        "issue_id": issue.issue_id,
        "spook": issue.domain == DOMAIN,
        "issue_domain": issue.issue_domain,
        "severity": str(issue.severity),
        "translation_key": issue.translation_key,
        "placeholders": dict(issue.translation_placeholders or {}),
        "created": issue.created.isoformat(),
        "placed_by": placed.placed_by,
        "owner": (
            {"kind": owner.kind, "id": owner.thing_id} if owner is not None else None
        ),
        "names": sorted(placed.names),
        "gone": sorted(placed.gone),
        # What a gone thing was, as the repair that found it says: never a
        # guess from what the ID looks like. Every one has a key.
        "gone_kinds": dict.fromkeys(
            sorted(placed.gone), owner.findings_kind if owner is not None else None
        ),
        "devices": sorted(placed.devices),
        "areas": _by_room(placed.areas),
        "floors": sorted(placed.floors),
        "link": REPAIRS_PAGE,
    }


@dataclass(slots=True)
class _Repairs:
    """The repairs of an ask, the rooms they sit in, and the rest."""

    rows: dict[str, dict[str, Any]] = field(default_factory=dict)
    in_room: dict[str | None, list[str]] = field(
        default_factory=lambda: defaultdict(list)
    )
    #: The keys of the ones nowhere in the house, by integration.
    not_in_house: dict[str, list[str]] = field(
        default_factory=lambda: defaultdict(list)
    )
    #: The keys of the ones that name each thing.
    of_thing: dict[str, list[str]] = field(default_factory=lambda: defaultdict(list))


async def _async_repairs(  # pylint: disable=too-many-locals
    hass: HomeAssistant,
    model: Model,
    scope: set[str | None],
    floor_id: str | None,
    *,
    whole: bool,
) -> _Repairs:
    """Return the open repairs of an ask, each placed.

    The whole home has every one, the ones nowhere in the house too. A
    floor or a room only those that sit there.
    """
    owners = async_get_issue_owners(hass)
    places = _Places(hass)
    found = _Repairs()
    for issue in _open_repairs(hass):
        owner = owners.get(issue.issue_id) if issue.domain == DOMAIN else None
        placed = await _async_place(places, model, issue, owner)
        areas = placed.areas & scope
        on_floor = floor_id is not None and floor_id in placed.floors
        if not whole and not areas and not on_floor:
            continue

        key = repair_key(issue)
        found.rows[key] = _repair_row(issue, owner, placed)
        if placed.placed_by is None:
            found.not_in_house[issue.domain].append(key)
        for area in _by_room(areas):
            found.in_room[area].append(key)
        for device_id in placed.devices:
            found.of_thing[device_id].append(key)
    return found


async def async_problems(  # pylint: disable=too-many-locals
    hass: HomeAssistant,
    model: Model,
    *,
    floor_id: str | None = None,
    area_id: str | None = None,
    whole: bool = True,
) -> dict[str, Any]:
    """Return what wants a look: in the whole home, on a floor, or in a room.

    `whole` asks for the whole home: every room, no room yet, and what is
    not in the house. Else `floor_id` asks for the rooms of a floor, and
    `area_id` for one room, None for no room yet.
    """
    if floor_id is not None and floor_id not in model.floors:
        raise NotFoundError(kind="floor", wanted=floor_id)
    if area_id is not None and area_id not in model.areas:
        raise NotFoundError(kind="area", wanted=area_id)

    overview = async_overview(hass, model)
    things = read_things(overview)
    in_area = thing_places(overview)
    low_at = async_get_settings(hass).low_battery_level
    scope = _in_scope(model, floor_id, area_id, whole=whole)
    on_battery = async_devices_on_battery(hass)

    # Every reason is read with the marks, before the repairs: reading those
    # can wait on what uses what, and a battery can change meanwhile.
    devices: dict[str, dict[str, Any]] = {}
    for area in _by_room(scope):
        for thing_id in in_area.get(area, ()):
            if things[thing_id].mark is None:
                continue
            devices[thing_id] = _async_device_problem(
                hass, model, things[thing_id], low_at, on_battery
            )

    repairs = await _async_repairs(hass, model, scope, floor_id, whole=whole)
    for thing_id, device in devices.items():
        device["repairs"] = repairs.of_thing.get(thing_id, [])

    places = [
        _place_row(area["id"], area["floor"], in_area, things, repairs.in_room)
        for area in overview["areas"]
        if area["id"] in scope
    ]
    if None in scope:
        places.append(_place_row(None, None, in_area, things, repairs.in_room))

    marks = [device["mark"] for device in devices.values()]
    return {
        "low_at": {"level": low_at, "from": LOW_AT_FROM},
        "counts": {
            "devices": len(devices),
            "unreachable": marks.count(MARK_UNREACHABLE),
            "low": marks.count(MARK_LOW),
            # A repair in three rooms is one repair.
            "repairs": len(repairs.rows),
            "not_in_house": sum(len(keys) for keys in repairs.not_in_house.values()),
        },
        "places": places,
        "devices": devices,
        "repairs": repairs.rows,
        "not_in_house": [
            {"domain": domain, "repairs": keys}
            for domain, keys in sorted(repairs.not_in_house.items())
        ],
    }


def _place_row(
    area_id: str | None,
    floor_id: str | None,
    in_area: Mapping[str | None, list[str]],
    things: Mapping[str, Thing],
    in_room: Mapping[str | None, list[str]],
) -> dict[str, Any]:
    """Return one room: its things that are a problem, how many are fine, its repairs."""
    drawn = in_area.get(area_id, [])
    problems = [thing for thing in drawn if things[thing].mark is not None]
    return {
        "area": area_id,
        "floor": floor_id,
        "devices": problems,
        "fine": len(drawn) - len(problems),
        "total": len(drawn),
        "repairs": list(in_room.get(area_id, ())),
    }
