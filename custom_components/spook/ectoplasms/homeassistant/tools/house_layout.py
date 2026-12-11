"""Spook - Your homie."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers import area_registry as ar, floor_registry as fr
from homeassistant.helpers.llm import ToolAnnotations, ToolResult
from homeassistant.helpers.normalized_name_base_registry import normalize_name

from ....dashboards.tools import fingerprint
from ....house.outside import OUTSIDE_FROM_FLOOR, Outside, async_outside
from ....llm_tools.base import MAX_LIMIT, AbstractSpookTool, ToolGroup, error
from ....search.place_names import (
    BY_ALIAS,
    PlaceMatchError,
    match_place,
    nothing_changed,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# More floors than any house has. The areas count across the whole plan.
_MAX_FLOORS: Final = 50
_MAX_AREAS: Final = MAX_LIMIT

_NOT_WHAT_WAS_SHOWN: Final = (
    "The house is not what the preview with this confirm token showed: a "
    "floor or area was added, renamed, moved or marked outside since, or "
    "the token is of another plan. Nothing was changed. Call again without "
    "confirm, show the person that preview, and confirm with its token."
)


class PlanError(PlaceMatchError):
    """A plan that cannot be laid out, with why."""


@dataclass(slots=True)
class _Area:
    """An area of the plan, and the existing area it is, if any."""

    name: str
    floor: _Floor | None
    existing: ar.AreaEntry | None = None
    matched_by: str | None = None


@dataclass(slots=True)
class _Floor:
    """A floor of the plan, and the existing floor it is, if any."""

    name: str
    level: int | None
    areas: list[_Area] = field(default_factory=list)
    existing: fr.FloorEntry | None = None
    matched_by: str | None = None


def _clean(name: str, what: str) -> str:
    """Return a name without the spaces around it, or refuse an empty one."""
    if not (name := name.strip()):
        msg = f"A {what} in the plan has no name. Nothing was changed."
        raise PlanError(msg)
    return name


def _read_plan(args: dict[str, Any]) -> tuple[list[_Floor], list[_Area]]:
    """Return the floors of the plan, and the areas on no floor.

    Raises `PlanError` for a floor or area the plan names twice. Names are
    compared the way Home Assistant compares them: any case, spaces left out.
    """
    floors: list[_Floor] = []
    floor_names: dict[str, str] = {}
    # Where each area was named first: under which floor, or on none.
    area_names: dict[str, tuple[str, _Floor | None]] = {}

    def _add_area(name: str, floor: _Floor | None) -> _Area:
        name = _clean(name, "area")
        if (seen := area_names.get(normalize_name(name))) is not None:
            first_name, first_floor = seen
            if first_floor is not floor:
                places = " and ".join(
                    f"under {place.name}" if place is not None else "on no floor"
                    for place in (first_floor, floor)
                )
                msg = (
                    f"The plan puts the area {first_name} in two places: "
                    f"{places}. An area is on one floor. Nothing was changed."
                )
            else:
                msg = (
                    f"The plan names the area {first_name} twice. Nothing was changed."
                )
            raise PlanError(msg)
        area_names[normalize_name(name)] = (name, floor)
        return _Area(name=name, floor=floor)

    for planned in args["floors"]:
        name = _clean(planned["name"], "floor")
        if (first_name := floor_names.get(normalize_name(name))) is not None:
            msg = f"The plan names the floor {first_name} twice. Nothing was changed."
            raise PlanError(msg)
        floor_names[normalize_name(name)] = name

        floor = _Floor(name=name, level=planned.get("level"))
        floor.areas = [_add_area(area, floor) for area in planned["areas"]]
        floors.append(floor)

    loose = [_add_area(area, None) for area in args["areas"]]

    if (total := len(area_names)) > _MAX_AREAS:
        msg = (
            f"The plan has {total} areas, more than the {_MAX_AREAS} one "
            "call lays out. Split it in parts. Nothing was changed."
        )
        raise PlanError(msg)
    return floors, loose


def _resolve(hass: HomeAssistant, floors: list[_Floor], loose: list[_Area]) -> None:
    """Find the floors and areas of the plan that are in the house already.

    Raises `PlanError` when two names of the plan are the same one in the
    house, like an area and one of its aliases, and `PlaceMatchError` for
    an alias of more than one.
    """
    floor_registry = fr.async_get(hass)
    area_registry = ar.async_get(hass)
    claimed: dict[str, str] = {}

    def _claim(entry_id: str, name: str, what: str) -> None:
        if (other := claimed.get(entry_id)) is not None:
            msg = (
                f"{other} and {name} in the plan are the same {what} in the "
                f"house. Name it once. Nothing was changed."
            )
            raise PlanError(msg)
        claimed[entry_id] = name

    for floor in floors:
        floor.existing, floor.matched_by = match_place(
            floor_registry.async_get_floor_by_name(floor.name),
            floor_registry.async_get_floors_by_alias(floor.name),
            "floor",
            floor.name,
        )
        if floor.existing is not None:
            _claim(f"floor:{floor.existing.floor_id}", floor.name, "floor")

    for area in _all_areas(floors, loose):
        area.existing, area.matched_by = match_place(
            area_registry.async_get_area_by_name(area.name),
            area_registry.async_get_areas_by_alias(area.name),
            "area",
            area.name,
        )
        if area.existing is not None:
            _claim(f"area:{area.existing.id}", area.name, "area")


def _floor_name(hass: HomeAssistant, floor_id: str | None) -> str | None:
    """Return the name of a floor in the house, None for no floor."""
    if floor_id is None:
        return None
    floor = fr.async_get(hass).async_get_floor(floor_id)
    return floor.name if floor is not None else floor_id


def _all_areas(floors: list[_Floor], loose: list[_Area]) -> list[_Area]:
    """Return every area of the plan: those on its floors, then the others."""
    return [area for floor in floors for area in floor.areas] + loose


def _planned_floor(area: _Area) -> str | None:
    """Return the name of the floor the plan puts an area on, None for none.

    The name the house has for it, when the floor is there already.
    """
    if area.floor is None:
        return None
    if area.floor.existing is not None:
        return area.floor.existing.name
    return area.floor.name


def _moves(area: _Area) -> bool:
    """Return whether an existing area goes to another floor.

    On no floor in the plan, it stays where it is. Under a floor, it goes
    there, also when that floor is still to be made.
    """
    if area.existing is None or area.floor is None:
        return False
    if area.floor.existing is None:
        return True
    return area.existing.floor_id != area.floor.existing.floor_id


def _planned_floor_id(area: _Area) -> str | None:
    """Return the ID of the floor the plan puts an area on, when it is there.

    None for no floor, and for a floor still to be made: nobody marked that
    one outside yet.
    """
    if area.floor is None or area.floor.existing is None:
        return None
    return area.floor.existing.floor_id


def _new_area_outside(outside: Outside, floor_id: str | None) -> JsonObjectType:
    """Return `outside` and `outside_from` of an area still to be made.

    Nobody marked it itself yet: only its floor can make it outside.
    """
    by_floor = outside.floor_is_outside(floor_id)
    return {
        "outside": by_floor,
        "outside_from": OUTSIDE_FROM_FLOOR if by_floor else None,
    }


def _kept_floor(
    floor: _Floor, existing: fr.FloorEntry, outside: Outside
) -> JsonObjectType:
    """Return a floor of the plan that is in the house already."""
    row: JsonObjectType = {
        "floor_id": existing.floor_id,
        "name": existing.name,
        "level": existing.level,
        "matched_by": floor.matched_by,
        "outside": outside.floor_is_outside(existing.floor_id),
    }
    if floor.matched_by == BY_ALIAS:
        row["plan_name"] = floor.name
    # It keeps its own level. Said, so the person can change it themselves.
    if floor.level is not None and floor.level != existing.level:
        row["level_in_plan"] = floor.level
    return row


def _changes(
    hass: HomeAssistant, floors: list[_Floor], loose: list[_Area]
) -> JsonObjectType:
    """Return what the plan creates, moves and keeps, and what it leaves out.

    Each area says if it is outside as it will be: one that moves, after
    the move. A floor still to be made is not outside.
    """
    outside = async_outside(hass)
    create_floors: list[JsonObjectType] = []
    create_areas: list[JsonObjectType] = []
    move: list[JsonObjectType] = []
    keep_floors: list[JsonObjectType] = []
    keep_areas: list[JsonObjectType] = []

    for floor in floors:
        if floor.existing is None:
            create_floors.append(
                {"name": floor.name, "level": floor.level, "outside": False}
            )
        else:
            keep_floors.append(_kept_floor(floor, floor.existing, outside))

    for area in _all_areas(floors, loose):
        if area.existing is None:
            create_areas.append(
                {
                    "name": area.name,
                    "floor": _planned_floor(area),
                    **_new_area_outside(outside, _planned_floor_id(area)),
                }
            )
            continue

        row: JsonObjectType = {
            "area_id": area.existing.id,
            "name": area.existing.name,
            "floor": _floor_name(hass, area.existing.floor_id),
            "matched_by": area.matched_by,
        }
        if area.matched_by == BY_ALIAS:
            row["plan_name"] = area.name
        row.update(outside.area_fields(area.existing.id, area.existing.floor_id))

        if _moves(area):
            move.append(
                {
                    "area_id": area.existing.id,
                    "area": area.existing.name,
                    "from_floor": row["floor"],
                    "to_floor": _planned_floor(area),
                    **outside.area_fields(area.existing.id, _planned_floor_id(area)),
                }
            )
        else:
            keep_areas.append(row)

    return {
        "create": {"floors": create_floors, "areas": create_areas},
        "move": move,
        "already_there": {"floors": keep_floors, "areas": keep_areas},
        "not_in_plan": _not_in_plan(hass, floors, loose),
    }


def _not_in_plan(
    hass: HomeAssistant, floors: list[_Floor], loose: list[_Area]
) -> JsonObjectType:
    """Return the floors and areas of the house the plan does not name."""
    outside = async_outside(hass)
    in_plan_floors = {
        floor.existing.floor_id for floor in floors if floor.existing is not None
    }
    in_plan_areas = {
        area.existing.id
        for area in _all_areas(floors, loose)
        if area.existing is not None
    }
    return {
        "floors": [
            {
                "floor_id": floor.floor_id,
                "name": floor.name,
                "level": floor.level,
                "outside": outside.floor_is_outside(floor.floor_id),
            }
            for floor in fr.async_get(hass).async_list_floors()
            if floor.floor_id not in in_plan_floors
        ],
        "areas": [
            {
                "area_id": area.id,
                "name": area.name,
                "floor": _floor_name(hass, area.floor_id),
                **outside.area_fields(area.id, area.floor_id),
            }
            for area in ar.async_get(hass).async_list_areas()
            if area.id not in in_plan_areas
        ],
    }


def _apply(
    hass: HomeAssistant, floors: list[_Floor], loose: list[_Area]
) -> JsonObjectType:
    """Make the floors and areas that are missing, and move areas to their floor.

    Returns what was made and moved, with the IDs Home Assistant gave them,
    and if each is outside now.
    """
    outside = async_outside(hass)
    floor_registry = fr.async_get(hass)
    area_registry = ar.async_get(hass)
    created_floors: list[JsonObjectType] = []
    created_areas: list[JsonObjectType] = []
    moved: list[JsonObjectType] = []

    # A floor made here is in the house from now on: its areas go on it.
    for floor in floors:
        if floor.existing is None:
            floor.existing = floor_registry.async_create(floor.name, level=floor.level)
            created_floors.append(
                {
                    "floor_id": floor.existing.floor_id,
                    "name": floor.existing.name,
                    "level": floor.existing.level,
                    "outside": outside.floor_is_outside(floor.existing.floor_id),
                }
            )

    for area in _all_areas(floors, loose):
        floor_id = (
            area.floor.existing.floor_id
            if area.floor is not None and area.floor.existing is not None
            else None
        )

        if area.existing is None:
            made_area = area_registry.async_create(area.name, floor_id=floor_id)
            created_areas.append(
                {
                    "area_id": made_area.id,
                    "name": made_area.name,
                    "floor": _floor_name(hass, floor_id),
                    **outside.area_fields(made_area.id, floor_id),
                }
            )
            continue

        if _moves(area):
            moved.append(
                {
                    "area_id": area.existing.id,
                    "area": area.existing.name,
                    "from_floor": _floor_name(hass, area.existing.floor_id),
                    "to_floor": _floor_name(hass, floor_id),
                    **outside.area_fields(area.existing.id, floor_id),
                }
            )
            area_registry.async_update(area.existing.id, floor_id=floor_id)

    return {
        "created": {"floors": created_floors, "areas": created_areas},
        "moved": moved,
    }


def _nothing_to_do(changes: JsonObjectType) -> bool:
    """Return whether the house is laid out like the plan already."""
    create = changes["create"]
    return not create["floors"] and not create["areas"] and not changes["move"]


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Lay out the floors and areas of a house from a plan, in one go."""

    domain = DOMAIN
    name = "spook__house_layout"
    group = ToolGroup.ORGANIZING
    icon = "mdi:floor-plan"
    title = "Lay out the house"
    description = (
        "Set up the floors and areas of the house from one plan, in one go: "
        "the floors with their level, and the areas on each floor. Use it "
        "when someone wants to set up the rooms, floors or areas, lay out "
        "or organize their house, start on a new installation, or says "
        'something like "we have two floors, a kitchen, a utility room and '
        'three bedrooms". Make the plan with the person first, in their '
        "words; spook__best_practices with topic organizing says how. To "
        "read the layout there is, use spook__manifest or "
        "spook__xray_overview. "
        "Floors and areas already in the house are found by name or alias, "
        "in any case, and kept: never renamed, never deleted, and a floor "
        "keeps its own level. Only what is missing is made. An area of the "
        "house listed under another floor in the plan moves to that floor; "
        "one listed in areas, on no floor, stays where it is. Two steps: "
        "without confirm it changes nothing, and returns what it would "
        "create, what it would move from which floor to which, what is "
        "there already, and the floors and areas of the house the plan does "
        "not name, which it leaves alone, with a confirm token. Show that to "
        "the person. Only after they agree, call again with the same plan "
        "and confirm set to that token. It refuses when the house changed "
        "since, and a plan that names a floor or area twice, or an area "
        "under two floors. A plan the house already matches changes nothing, "
        "and says so. "
        "Floors and areas that are there say if they are outside: a floor "
        "has outside, an area has outside and outside_from, floor when it is "
        "outside because its floor is, area when it was marked itself. A "
        "moved area says them as they will be after the move: one outside "
        "only by its floor is no longer outside once it leaves that floor, "
        "and one moved onto an outside floor is outside. Tell the person "
        "when the plan changes that. This tool never marks or unmarks "
        "outside: that is spook__set_outside."
    )
    prompt_hint = (
        "To set up the floors and areas of a house, make the plan with the "
        "person, then lay it out with spook__house_layout in one go."
    )
    # It only makes and moves, and the same plan again changes nothing.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "floors",
                description=(
                    f"The floors of the house, each with its areas (at most "
                    f"{_MAX_FLOORS} floors)."
                ),
                default=list,
            ): probatio.All(
                [
                    probatio.Schema(
                        {
                            probatio.Required(
                                "name",
                                description="The floor, as the person calls it.",
                            ): str,
                            probatio.Optional(
                                "level",
                                description=(
                                    "Its level: 0 for the ground floor, 1 "
                                    "for the one above, -1 for a basement."
                                ),
                            ): int,
                            probatio.Optional(
                                "areas",
                                description=(
                                    "The areas on this floor, by name, like 'Kitchen'."
                                ),
                                default=list,
                            ): [str],
                        }
                    )
                ],
                probatio.Length(max=_MAX_FLOORS),
            ),
            probatio.Optional(
                "areas",
                description=(
                    "Areas on no floor, like the garden or the driveway. One "
                    "that exists stays on the floor it is on."
                ),
                default=list,
            ): [str],
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the preview the person saw and "
                    "agreed to, to lay it out. Left out, it only previews."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Preview the plan, or lay it out once that is confirmed.

        Nothing is awaited from the look at the house to the last change:
        what is laid out is what the preview showed, and nothing else.
        """
        if not args["floors"] and not args["areas"]:
            return error(
                "The plan is empty. Give the floors with their areas, or "
                "areas on no floor. Nothing was changed."
            )

        try:
            floors, loose = _read_plan(args)
            _resolve(hass, floors, loose)
        except PlaceMatchError as err:
            return error(nothing_changed(str(err)))

        changes = _changes(hass, floors, loose)
        if _nothing_to_do(changes):
            return ToolResult(
                data={
                    "action": "nothing_to_change",
                    **changes,
                    "note": (
                        "The house already has every floor and area of the "
                        "plan, on the floors the plan puts them. Nothing "
                        "was changed."
                    ),
                }
            )

        token = fingerprint(changes)
        if (confirm := args.get("confirm")) is None:
            return ToolResult(
                data={
                    "action": "nothing_changed",
                    **changes,
                    "confirm": token,
                    "next": (
                        "Show the person what would be created and moved, "
                        "and what is not in the plan. Only when they agree, "
                        "call again with the same plan and confirm set to "
                        "this confirm token."
                    ),
                }
            )
        if confirm != token:
            return error(_NOT_WHAT_WAS_SHOWN)

        return ToolResult(
            data={
                "action": "laid_out",
                **_apply(hass, floors, loose),
                "not_in_plan": changes["not_in_plan"],
                "note": (
                    "Floors and areas not in the plan were left alone. Put "
                    "the devices in their areas next: "
                    "spook__organizing_audit finds the ones without one."
                ),
            }
        )
