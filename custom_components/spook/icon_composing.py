"""Spook - Your homie. An icon composed from others: off, a badge, turned, two in one.

What the panel's Compose and the tool for AI agents share. An icon starts
from another, like `mdi:bell`, and steps change it, one after the other:

    off       the slash with its gap, the way Material Design Icons cuts it
    badge     alert, plus, check, clock, cog, sync or an arrow in a corner
    rotate    by 90, 180 or 270 degrees
    mirror    left to right
    flip      top to bottom
    combine   with another icon: side by side, one over the other, or one
              cut out of the other with a gap
    light     everything so far becomes the light layer

Fixed positions only, the way Material Design Icons places things. A badge
sits in a corner, never "a bit to the left". Anything finer is an upload.

The geometry is skia-pathops, through `icon_drawing.py`: the same slash
`design/icons/icons.py` cuts Spook's own off icons with. What comes out is
read back by the strict reader of `local_icons.py` before it counts.

How an icon was made, its recipe, goes in its file, so it opens again in
the panel and can be changed:

    {"base": "mdi:bell", "steps": [{"type": "off"}]}
"""

from __future__ import annotations

from dataclasses import dataclass, field
import json
import re
from typing import TYPE_CHECKING, Any, Final

import voluptuous as vol

from .icon_checking import frontend_static_folder
from .icon_cleaning import (
    IconCleaningError,
    _import_pathops,
    _PathBuilder,
    _read_path_data,
    icon_file_content,
)
from .icon_drawing import (
    GRID,
    LIVE,
    TOLERANCE,
    cut_gap,
    cut_off,
    fit_to_grid,
    path_data,
)
from .local_icon_writing import async_create_local_icon, with_words
from .local_icons import (
    LOCAL_ICONS_FOLDER,
    LOCAL_PREFIX,
    MAX_FILE_SIZE,
    MAX_RECIPE_LENGTH,
    UnusableIconError,
    _is_path_data,
    _numbers,
    async_get_local_icons,
    parse_icon,
    recipe_text,
)

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from homeassistant.core import HomeAssistant

MDI_PREFIX: Final = "mdi"

# The badges, drawn for the bottom right corner around its middle, at the
# size Material Design Icons draws them, like `cloud-plus`, `car-cog` or
# `database-sync`. Each as path data, and how far it moves to sit there.
BADGES: Final[dict[str, tuple[str, float, float]]] = {
    "plus": ("M19 14H17V17H14V19H17V22H19V19H22V17H19Z", 0, 0),
    "check": (
        "M17 21.08L14.25 18.08L15.41 16.92L17 18.5L20.59 14.92L21.75 16.33Z",
        0,
        0,
    ),
    "clock": (
        (
            "M18 13A5 5 0 1 1 18 23A5 5 0 1 1 18 13Z"
            "M18 14.43A3.57 3.57 0 1 0 18 21.57A3.57 3.57 0 1 0 18 14.43Z"
            "M18.36 18.18L20.4 19.39L19.86 20.26L17.29 18.71V15.14H18.36Z"
        ),
        0,
        0,
    ),
    # The cog of `car-cog`, which sits a unit higher than the others.
    "cog": (
        (
            "M17 12C16.87 12 16.76 12.09 16.74 12.21L16.55 13.53C16.25 13.66 15.96 "
            "13.82 15.7 14L14.46 13.5C14.35 13.5 14.22 13.5 14.15 13.63L13.15 15.36C"
            "13.09 15.47 13.11 15.6 13.21 15.68L14.27 16.5C14.25 16.67 14.24 16.83 "
            "14.24 17C14.24 17.17 14.25 17.33 14.27 17.5L13.21 18.32C13.12 18.4 13.09"
            " 18.53 13.15 18.64L14.15 20.37C14.21 20.5 14.34 20.5 14.46 20.5L15.7 20C"
            "15.96 20.18 16.24 20.35 16.55 20.47L16.74 21.79C16.76 21.91 16.86 22 17 "
            "22H19C19.11 22 19.22 21.91 19.24 21.79L19.43 20.47C19.73 20.34 20 20.18 "
            "20.27 20L21.5 20.5C21.63 20.5 21.76 20.5 21.83 20.37L22.83 18.64C22.89 "
            "18.53 22.86 18.4 22.77 18.32L21.7 17.5C21.72 17.33 21.74 17.17 21.74 17C"
            "21.74 16.83 21.73 16.67 21.7 16.5L22.76 15.68C22.85 15.6 22.88 15.47 "
            "22.82 15.36L21.82 13.63C21.76 13.5 21.63 13.5 21.5 13.5L20.27 14C20 13.82"
            " 19.73 13.65 19.42 13.53L19.23 12.21C19.22 12.09 19.11 12 19 12H17Z"
            "M18 15.5C17.17 15.5 16.5 16.17 16.5 17C16.5 17.83 17.16 18.5 18 18.5C"
            "18.83 18.5 19.5 17.83 19.5 17C19.5 16.17 18.83 15.5 18 15.5Z"
        ),
        0,
        1,
    ),
    # The two arrows of `database-sync`.
    "sync": (
        (
            "M19 12V13.5A4 4 0 0 1 23 17.5C23 18.32 22.75 19.08 22.33 19.71L21.24 "
            "18.62C21.41 18.28 21.5 17.9 21.5 17.5A2.5 2.5 0 0 0 19 15V16.5L16.75 "
            "14.25L19 12ZM19 23V21.5A4 4 0 0 1 15 17.5C15 16.68 15.25 15.92 15.67 "
            "15.29L16.76 16.38C16.59 16.72 16.5 17.1 16.5 17.5A2.5 2.5 0 0 0 19 20V"
            "18.5L21.25 20.75L19 23Z"
        ),
        -1,
        0.5,
    ),
    # The arrow of `car-arrow-right`, and the same one turned.
    "arrow-right": ("M18.5 21V19H14.5V17H18.5V15L21.5 18Z", 0, 0),
    "arrow-left": ("M17.5 21V19H21.5V17H17.5V15L14.5 18Z", 0, 0),
    "arrow-up": ("M21 17.5H19V21.5H17V17.5H15L18 14.5Z", 0, 0),
    "arrow-down": ("M21 18.5H19V14.5H17V18.5H15L18 21.5Z", 0, 0),
}

# The alert is no corner badge. Material Design Icons moves the icon two to
# the left and stands the mark on the right, like `database-alert` and
# `file-alert`. What still reaches past 18 is shrunk to make room.
ALERT: Final = "alert"
ALERT_MARK: Final = "M20 7H22V13H20ZM20 15H22V17H20Z"
ALERT_SHIFT: Final = 2.0
ALERT_ROOM: Final = 18.0

BADGE_NAMES: Final = (ALERT, *BADGES)

# Where a badge sits: the middle of the badge in each corner.
CORNERS: Final = {
    "bottom-right": (18.0, 18.0),
    "bottom-left": (6.0, 18.0),
    "top-right": (18.0, 6.0),
    "top-left": (6.0, 6.0),
}
DEFAULT_CORNER: Final = "bottom-right"

# Where the badges are drawn, and the room they get: a circle around it,
# cut out of what is under it. The biggest badge reaches 5.5 from its
# middle, so the smallest gap is a unit.
_BADGE_MIDDLE: Final = (18.0, 18.0)
_BADGE_ROOM: Final = 6.5

# The gap around an icon cut out of another, as wide as the gap of a badge.
_CUT_GAP: Final = 1.5

# Turning around the middle of the grid, clockwise, as a matrix of six:
# x' = a x + c y + e, y' = b x + d y + f.
_TURNS: Final = {
    90: (0, 1, -1, 0, GRID, 0),
    180: (-1, 0, 0, -1, GRID, GRID),
    270: (0, -1, 1, 0, 0, GRID),
}
_MIRROR: Final = (-1, 0, 0, 1, GRID, 0)
_FLIP: Final = (1, 0, 0, -1, 0, GRID)

# Two side by side: each at half size, in its half of the grid.
_LEFT_HALF: Final = (0.5, 0, 0, 0.5, 0, GRID / 4)
_RIGHT_HALF: Final = (0.5, 0, 0, 0.5, GRID / 2, GRID / 4)

COMBINE_HOW: Final = ("beside", "over", "cut")
ANGLES: Final = tuple(_TURNS)
STEP_TYPES: Final = ("off", "badge", "rotate", "mirror", "flip", "combine", "light")

# How many steps one icon takes. Enough for anything Material Design Icons
# does to one of its icons, and then some.
MAX_STEPS: Final = 12

# An icon by its full name, like `mdi:bell` or `hue:bulb-group`.
_ICON_NAME: Final = re.compile(
    r"^[a-z0-9]+(?:[-_][a-z0-9]+)*:[a-z0-9]+(?:[-_.][a-z0-9]+)*$"
)
_MAX_ICON_NAME: Final = 100

# What each note says, in English: for the log, and for an AI agent.
NOTE_MESSAGES: Final = {
    "shrunk": "{icon} goes over the edge of the grid, so it is shrunk to {scale}",
    "alert_shrunk": "shrunk to {scale} to make room for the alert",
}


class IconComposingError(Exception):
    """An icon that cannot be composed, with why.

    The code is what the panel says it with, in your language. The message
    says it in English, for the log and for an AI agent.
    """

    def __init__(
        self, message: str, code: str, placeholders: dict[str, str] | None = None
    ) -> None:
        """Initialize the error."""
        super().__init__(message)
        self.code = code
        self.placeholders = placeholders or {}


@dataclass(frozen=True, slots=True)
class ComposingNote:
    """Something composing changed on its own, by its code."""

    code: str
    placeholders: dict[str, str] = field(default_factory=dict)

    @property
    def message(self) -> str:
        """Return what it says, in English."""
        return NOTE_MESSAGES[self.code].format(**self.placeholders)


@dataclass(frozen=True, slots=True)
class Drawing:
    """An icon to start from, as Home Assistant draws it."""

    path: str
    secondary_path: str | None = None
    view_box: str = "0 0 24 24"


@dataclass(frozen=True, slots=True)
class ComposedIcon:
    """What a recipe makes: one or two paths on the 24 grid."""

    path: str
    secondary_path: str | None
    notes: tuple[ComposingNote, ...]
    # The file it is, without words: how big an icon it makes.
    content: bytes


# Reading a recipe


def icon_name(value: Any) -> str:
    """Return an icon's full name, like `mdi:bell`, or say it is none."""
    if (
        not isinstance(value, str)
        or len(value) > _MAX_ICON_NAME
        or not _ICON_NAME.match(value)
    ):
        msg = "an icon by its full name, like mdi:bell"
        raise vol.Invalid(msg)
    return value


_STEP_SCHEMAS: Final = {
    "off": vol.Schema({vol.Required("type"): "off"}),
    "badge": vol.Schema(
        {
            vol.Required("type"): "badge",
            vol.Required("badge"): vol.In(BADGE_NAMES),
            vol.Optional("corner", default=DEFAULT_CORNER): vol.In(tuple(CORNERS)),
            vol.Optional("light", default=False): bool,
        }
    ),
    "rotate": vol.Schema(
        {vol.Required("type"): "rotate", vol.Required("angle"): vol.In(ANGLES)}
    ),
    "mirror": vol.Schema({vol.Required("type"): "mirror"}),
    "flip": vol.Schema({vol.Required("type"): "flip"}),
    "combine": vol.Schema(
        {
            vol.Required("type"): "combine",
            vol.Required("icon"): icon_name,
            vol.Required("how"): vol.In(COMBINE_HOW),
            vol.Optional("light", default=False): bool,
        }
    ),
    "light": vol.Schema({vol.Required("type"): "light"}),
}


def _step(value: Any) -> dict[str, Any]:
    """Return a step, checked by its type, with what it leaves out filled in."""
    if not isinstance(value, dict) or value.get("type") not in _STEP_SCHEMAS:
        msg = f"a step is one of: {', '.join(STEP_TYPES)}"
        raise vol.Invalid(msg)
    step: dict[str, Any] = _STEP_SCHEMAS[value["type"]](value)
    # The corner of the alert is always the right side: nothing to keep.
    if step["type"] == "badge" and step["badge"] == ALERT:
        step.pop("corner", None)
    return step


RECIPE_SCHEMA: Final = vol.Schema(
    {
        vol.Required("base"): icon_name,
        vol.Optional("steps", default=list): vol.All(
            [_step], vol.Length(max=MAX_STEPS)
        ),
    }
)


def _path_data(value: Any) -> str:
    """Return path data of an icon sent along, or say it is none."""
    if (
        not isinstance(value, str)
        or not value
        or len(value) > MAX_FILE_SIZE
        or not _is_path_data(value)
    ):
        msg = "path data, the way an icon is drawn"
        raise vol.Invalid(msg)
    return value


def _view_box(value: Any) -> str:
    """Return a `viewBox` of an icon sent along, or say it is none."""
    numbers = _numbers(value) if isinstance(value, str) else None
    if numbers is None or len(numbers) != 4 or numbers[2] <= 0 or numbers[3] <= 0:  # noqa: PLR2004
        msg = "four numbers, with a size"
        raise vol.Invalid(msg)
    return value


# The icons of a set Spook cannot read itself, like one only the browser
# has, sent along by the panel: how it draws them.
DRAWINGS_SCHEMA: Final = vol.All(
    {
        icon_name: vol.Schema(
            {
                vol.Required("path"): _path_data,
                vol.Optional("secondaryPath"): _path_data,
                vol.Optional("viewBox"): _view_box,
            }
        )
    },
    vol.Length(max=MAX_STEPS + 1),
)


def recipe_icons(recipe: Mapping[str, Any]) -> list[str]:
    """Return every icon a recipe takes, the base first, each once."""
    icons = [recipe["base"]]
    icons += [step["icon"] for step in recipe["steps"] if step["type"] == "combine"]
    return list(dict.fromkeys(icons))


def read_recipe(text: str | None) -> dict[str, Any] | None:
    """Return the recipe of an icon's file, checked, or None for none.

    One written by hand, or by a later Spook with steps this one does not
    know, is passed over: the icon still draws, it does not open in Compose.
    """
    if text is None:
        return None
    try:
        recipe: dict[str, Any] = RECIPE_SCHEMA(json.loads(text))
    except ValueError, vol.Invalid:
        return None
    return recipe


# Where the icons come from


def _read_mdi_paths(names: Iterable[str]) -> dict[str, str]:
    """Return the paths of Material Design Icons, from the installed frontend.

    From the chunk the frontend looks each up in: the last one that starts
    at or before the name (`findIconChunk`, `src/data/iconsets.ts` in the
    frontend). In the executor. A name it does not have is left out.
    """
    if (static := frontend_static_folder()) is None:
        return {}

    folder = static / "mdi"
    paths: dict[str, str] = {}
    try:
        metadata = json.loads((folder / "iconMetadata.json").read_text("utf-8"))
        parts = [(part.get("start"), part["file"]) for part in metadata["parts"]]
        chunks: dict[str, Any] = {}
        for name in names:
            file = parts[0][1]
            for start, part_file in parts:
                if start is not None and name < start:
                    break
                file = part_file
            if file not in chunks:
                chunks[file] = json.loads((folder / f"{file}.json").read_text("utf-8"))
            path = chunks[file].get(name) if isinstance(chunks[file], dict) else None
            if isinstance(path, str) and path:
                paths[name] = path
    except OSError, ValueError, KeyError, TypeError, IndexError, AttributeError:
        return paths
    return paths


def _unknown(icon: str) -> IconComposingError:
    """Return the error for an icon Spook has no drawing of."""
    msg = f"Spook has no drawing of {icon}"
    if not icon.startswith((f"{MDI_PREFIX}:", f"{LOCAL_PREFIX}:")):
        msg += ": only mdi: and my: icons can be composed without the panel"
    return IconComposingError(msg, "unknown_icon", {"icon": icon})


async def async_drawings(
    hass: HomeAssistant,
    recipe: Mapping[str, Any],
    sent: Mapping[str, Mapping[str, str]] | None = None,
) -> dict[str, Drawing]:
    """Return how to draw every icon a recipe takes.

    Your `my:` icons from their files, always: the folder is the truth.
    Material Design Icons from the frontend Home Assistant has. Any other
    set, like one only the browser has, from what the panel sent along,
    checked like path data of a file. Raises `IconComposingError` for an
    icon there is no drawing of.
    """
    sent = sent or {}
    icons = recipe_icons(recipe)
    drawings: dict[str, Drawing] = {}

    if any(icon.startswith(f"{LOCAL_PREFIX}:") for icon in icons):
        found = await async_get_local_icons(hass)
        for icon in icons:
            prefix, _, name = icon.partition(":")
            if prefix != LOCAL_PREFIX:
                continue
            if (own := found.resolve(name)) is None:
                msg = f"There is no icon {icon} in {LOCAL_ICONS_FOLDER}"
                raise IconComposingError(msg, "unknown_icon", {"icon": icon})
            local = found.icons[own]
            drawings[icon] = Drawing(local.path, local.secondary_path, local.view_box)

    mdi = [
        icon.partition(":")[2] for icon in icons if icon.startswith(f"{MDI_PREFIX}:")
    ]
    if mdi:
        paths = await hass.async_add_executor_job(_read_mdi_paths, mdi)
        drawings |= {
            f"{MDI_PREFIX}:{name}": Drawing(path) for name, path in paths.items()
        }

    for icon in icons:
        if icon in drawings:
            continue
        if (drawn := sent.get(icon)) is None:
            raise _unknown(icon)
        drawings[icon] = Drawing(
            drawn["path"], drawn.get("secondaryPath"), drawn.get("viewBox", "0 0 24 24")
        )
    return drawings


# Drawing


@dataclass(slots=True)
class _Layers:
    """The two layers of an icon being composed, as skia-pathops paths."""

    solid: Any
    light: Any


def _empty(path: Any) -> bool:
    """Return whether a path draws nothing at all."""
    return len(path) == 0


def _shape(pathops: Any, data: str, icon: str) -> Any:
    """Return path data as a skia-pathops path, holes wound right."""
    builder = _PathBuilder(pathops, 0.01)
    if not _read_path_data(builder, data):
        msg = f"The path of {icon} cannot be read"
        raise IconComposingError(msg, "unreadable_icon", {"icon": icon})
    return pathops.simplify(builder.build(closed=True), fix_winding=True)


def _transformed(pathops: Any, layers: _Layers, matrix: tuple[float, ...]) -> _Layers:
    """Return both layers moved, turned or scaled, holes wound right again.

    A mirror turns every shape the other way round, which the nonzero rule
    would draw as holes. Simplified, they are wound the way they should be.
    """
    return _Layers(
        pathops.simplify(layers.solid.transform(*matrix), fix_winding=True),
        pathops.simplify(layers.light.transform(*matrix), fix_winding=True),
    )


def _union(pathops: Any, first: Any, second: Any) -> Any:
    """Return two paths as one."""
    return pathops.op(first, second, pathops.PathOp.UNION)


def _without(pathops: Any, layers: _Layers, room: Any) -> _Layers:
    """Return both layers with room cut out of them."""
    difference = pathops.PathOp.DIFFERENCE
    return _Layers(
        pathops.op(layers.solid, room, difference),
        pathops.op(layers.light, room, difference),
    )


def _add(pathops: Any, layers: _Layers, shape: Any, *, light: bool) -> _Layers:
    """Return the layers with a shape drawn on the solid one, or the light one."""
    if light:
        return _Layers(layers.solid, _union(pathops, layers.light, shape))
    return _Layers(_union(pathops, layers.solid, shape), layers.light)


def _scale_note(scale: float) -> str:
    """Return a scale the way a note says it, like 92%."""
    return f"{scale:.0%}"


def _read(
    pathops: Any, icon: str, drawing: Drawing, notes: list[ComposingNote]
) -> _Layers:
    """Return an icon on the 24 grid, as its two layers, shrunk if it goes over."""
    layers = _Layers(
        _shape(pathops, drawing.path, icon),
        _shape(pathops, drawing.secondary_path, icon)
        if drawing.secondary_path
        else pathops.Path(),
    )

    # Drawn in another box, like `0 0 512 512`: scaled to the grid, in the
    # middle of it, the way Home Assistant draws it.
    x, y, width, height = _numbers(drawing.view_box) or (0, 0, GRID, GRID)
    if (x, y, width, height) != (0, 0, GRID, GRID):
        scale = GRID / max(width, height)
        layers = _transformed(
            pathops,
            layers,
            (
                scale,
                0,
                0,
                scale,
                (GRID - width * scale) / 2 - x * scale,
                (GRID - height * scale) / 2 - y * scale,
            ),
        )

    _, scale = fit_to_grid(_union(pathops, layers.solid, layers.light))
    if scale is not None:
        shift = GRID / 2 * (1 - scale)
        layers = _transformed(pathops, layers, (scale, 0, 0, scale, shift, shift))
        notes.append(
            ComposingNote("shrunk", {"icon": icon, "scale": _scale_note(scale)})
        )
    return layers


def _circle(x: float, y: float, radius: float) -> str:
    """Return path data of a circle."""
    return (
        f"M{x - radius} {y}A{radius} {radius} 0 1 0 {x + radius} {y}"
        f"A{radius} {radius} 0 1 0 {x - radius} {y}Z"
    )


def _alert(
    pathops: Any, layers: _Layers, *, light: bool, notes: list[ComposingNote]
) -> _Layers:
    """Return the icon moved left, with the mark of an alert on its right."""
    left, _, right, _ = _union(pathops, layers.solid, layers.light).bounds
    move = min(ALERT_SHIFT, max(0.0, left - (LIVE[0] - TOLERANCE)))
    layers = _transformed(pathops, layers, (1, 0, 0, 1, -move, 0))
    left, right = left - move, right - move

    # Still too wide: shrunk from its left edge, around the middle line.
    if right > ALERT_ROOM:
        scale = (ALERT_ROOM - left) / (right - left)
        middle = GRID / 2
        layers = _transformed(
            pathops,
            layers,
            (scale, 0, 0, scale, left * (1 - scale), middle * (1 - scale)),
        )
        notes.append(ComposingNote("alert_shrunk", {"scale": _scale_note(scale)}))

    return _add(pathops, layers, _shape(pathops, ALERT_MARK, ALERT), light=light)


def _badge(
    pathops: Any, layers: _Layers, step: Mapping[str, Any], notes: list[ComposingNote]
) -> _Layers:
    """Return the icon with a badge in a corner, cut out with room around it."""
    if step["badge"] == ALERT:
        return _alert(pathops, layers, light=step["light"], notes=notes)

    x, y = CORNERS[step["corner"]]
    layers = _without(
        pathops, layers, _shape(pathops, _circle(x, y, _BADGE_ROOM), "badge")
    )

    data, move_x, move_y = BADGES[step["badge"]]
    badge = _shape(pathops, data, step["badge"]).transform(
        1, 0, 0, 1, move_x + x - _BADGE_MIDDLE[0], move_y + y - _BADGE_MIDDLE[1]
    )
    return _add(pathops, layers, badge, light=step["light"])


def _grown(pathops: Any, shape: Any, by: float) -> Any:
    """Return a shape grown on every side, with round corners."""
    rim = pathops.Path(shape)
    rim.stroke(2 * by, pathops.LineCap.ROUND_CAP, pathops.LineJoin.ROUND_JOIN, 4)
    # Round joins come out as conics, which the boolean operations do not
    # take, and a stroke overlaps itself at every join.
    rim.convertConicsToQuads()
    return _union(pathops, pathops.simplify(rim, fix_winding=True), shape)


def _combine(
    pathops: Any,
    layers: _Layers,
    other: _Layers,
    step: Mapping[str, Any],
) -> _Layers:
    """Return the icon combined with another, the way the step says."""
    if step["light"]:
        other = _Layers(pathops.Path(), _union(pathops, other.solid, other.light))

    how = step["how"]
    if how == "beside":
        layers = _transformed(pathops, layers, _LEFT_HALF)
        other = _transformed(pathops, other, _RIGHT_HALF)
    elif how == "cut":
        room = _grown(pathops, _union(pathops, other.solid, other.light), _CUT_GAP)
        layers = _without(pathops, layers, room)

    return _Layers(
        _union(pathops, layers.solid, other.solid),
        _union(pathops, layers.light, other.light),
    )


def _apply(
    pathops: Any,
    layers: _Layers,
    step: Mapping[str, Any],
    drawings: Mapping[str, Drawing],
    notes: list[ComposingNote],
) -> _Layers:
    """Return the icon after one step."""
    kind = step["type"]
    if kind in {"rotate", "mirror", "flip"}:
        matrix = {"mirror": _MIRROR, "flip": _FLIP}.get(kind) or _TURNS[step["angle"]]
        return _transformed(pathops, layers, matrix)
    if kind == "off":
        light = layers.light if _empty(layers.light) else cut_gap(pathops, layers.light)
        return _Layers(cut_off(pathops, layers.solid), light)
    if kind == "badge":
        return _badge(pathops, layers, step, notes)
    if kind == "combine":
        other = _read(pathops, step["icon"], drawings[step["icon"]], notes)
        return _combine(pathops, layers, other, step)
    # The light step: everything so far is the light layer.
    return _Layers(pathops.Path(), _union(pathops, layers.solid, layers.light))


def compose_icon(
    recipe: Mapping[str, Any], drawings: Mapping[str, Drawing]
) -> ComposedIcon:
    """Return the icon a recipe makes, or say why it makes none.

    In the executor: it is geometry. The recipe is checked already, by
    `RECIPE_SCHEMA`, and `drawings` has every icon it takes.
    """
    try:
        pathops = _import_pathops()
    except IconCleaningError as err:
        raise IconComposingError(str(err), err.code) from err

    notes: list[ComposingNote] = []
    try:
        layers = _read(pathops, recipe["base"], drawings[recipe["base"]], notes)
        for step in recipe["steps"]:
            layers = _apply(pathops, layers, step, drawings, notes)

        # Where both draw, the solid one does: the light layer goes on top,
        # at half strength, and would only make it lighter.
        light = pathops.op(layers.light, layers.solid, pathops.PathOp.DIFFERENCE)
        path = path_data(layers.solid)
        secondary_path = path_data(light) or None
    except pathops.PathOpsError as err:
        msg = "The shapes did not come out right. Try the steps another way round"
        raise IconComposingError(msg, "came_out_wrong") from err

    if not path:
        msg = (
            "Nothing is left on the solid layer, and Home Assistant draws a "
            "light layer only on top of a solid one"
        )
        raise IconComposingError(msg, "no_solid" if secondary_path else "empty")

    content = icon_file_content(path, secondary_path)
    if len(content) > MAX_FILE_SIZE:
        msg = f"The icon would be over {MAX_FILE_SIZE // 1024} KB"
        raise IconComposingError(msg, "too_big")
    try:
        parse_icon(content)
    except UnusableIconError as err:
        msg = f"Spook would write a file it cannot read back: {err}"
        raise IconComposingError(msg, "came_out_wrong") from err

    return ComposedIcon(path, secondary_path, tuple(notes), content)


async def async_compose(
    hass: HomeAssistant,
    recipe: Mapping[str, Any],
    sent: Mapping[str, Mapping[str, str]] | None = None,
) -> ComposedIcon:
    """Return the icon a checked recipe makes, its icons found first."""
    drawings = await async_drawings(hass, recipe, sent)
    return await hass.async_add_executor_job(compose_icon, recipe, drawings)


def describe_composed(composed: ComposedIcon) -> dict[str, Any]:
    """Return a composed icon the way the panel shows it."""
    return {
        "path": composed.path,
        **(
            {"secondaryPath": composed.secondary_path}
            if composed.secondary_path
            else {}
        ),
        "viewBox": "0 0 24 24",
        "size": len(composed.content),
        "notes": [
            {"code": note.code, "placeholders": note.placeholders}
            for note in composed.notes
        ],
    }


def describe_refusal(err: IconComposingError) -> dict[str, Any]:
    """Return why a recipe makes no icon, the way the panel shows it."""
    return {"code": err.code, "placeholders": err.placeholders, "message": str(err)}


async def async_save_composed(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    recipe: Mapping[str, Any],
    name: str,
    *,
    sent: Mapping[str, Mapping[str, str]] | None = None,
    keywords: Iterable[str] = (),
    replace: bool = False,
) -> tuple[str, ComposedIcon]:
    """Compose an icon again, write it as one of your icons, and return its name.

    Like `my:bell-timer`, with what was composed. Never from what the browser showed: composed
    again, here. Its recipe goes in the file, so it opens in Compose again.
    One that replaces an icon keeps the old names of that icon, so what
    has them keeps drawing it.

    Raises `IconComposingError` for a recipe that makes no icon, and
    `LocalIconWriteError` for an icon that is not written.
    """
    found = await async_get_local_icons(hass)
    for icon in recipe_icons(recipe):
        prefix, _, taken = icon.partition(":")
        if prefix == LOCAL_PREFIX and found.resolve(taken) == (
            found.resolve(name) or name
        ):
            msg = (
                f"{icon} is what this icon is made from, so it cannot be "
                f"saved over it. Pick another name"
            )
            raise IconComposingError(msg, "own_base", {"icon": icon})

    text = recipe_text(recipe)
    if len(text) > MAX_RECIPE_LENGTH:
        msg = "The recipe is too long to keep in the file"
        raise IconComposingError(msg, "too_big")

    composed = await async_compose(hass, recipe, sent)
    aliases = found.icons[name].aliases if replace and name in found.icons else ()
    content = with_words(
        composed.content, keywords=keywords, aliases=aliases, recipe=text
    )
    await async_create_local_icon(hass, name, content, overwrite=replace)
    return f"{LOCAL_PREFIX}:{name}", composed
