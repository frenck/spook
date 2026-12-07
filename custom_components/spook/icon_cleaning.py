"""Spook - Your homie. An SVG file from anywhere, cleaned into an icon.

What comes out of Figma, Illustrator, Inkscape or an icon set is rarely what
Home Assistant draws: one path, filled, with the nonzero rule, and maybe a
second one at half strength. This turns one into the other. Shapes become
paths, transforms are applied to the points, strokes become outlines,
everything is joined into one, colors go, and it is scaled to the 24 grid.

Lenient on purpose: it takes what a browser would draw, and says what it
guessed or changed. The strict reader of `local_icons.py` stays the gate:
whatever comes out of here, `parse_icon` reads it back before it counts.

The geometry is skia-pathops, the engine `design/icons/icons.py` cuts the
off icons with. Its boolean operations can go wrong on edges two shapes
share, without a word. So the result is checked against the drawing the
way a raster would, with the plain point-in-shape test, which does not use
the boolean operations at all. One that came out wrong is refused.

Nothing of the original file survives as markup: what is written is
Spook's own SVG, with one or two paths.

SVG is hostile input. The file is parsed by Python's own XML parser, which
fetches nothing; a file that defines entities is refused before it is
parsed; and the size, the number of elements, how deep they nest and how
many shapes they make are all capped.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import math
import re
from typing import TYPE_CHECKING, Any, Final
from xml.etree import ElementTree as ET

from .icon_drawing import number as drawn_number, path_data as drawn_path_data
from .local_icons import (
    MAX_FILE_SIZE,
    UnusableIconError,
    _color,
    _local_name,
    _numbers,
    _opacity,
    _refuse_entities,
    parse_icon,
    suggest_icon_name,
)

if TYPE_CHECKING:
    from collections.abc import Iterator

    from .picture_tracing import TraceSettings

# The biggest file taken in. An export of Illustrator with its notes is a
# few tens of kilobytes; a quarter of a megabyte is a drawing.
MAX_UPLOAD_SIZE: Final = 256 * 1024

# How many elements a file can have, and how many shapes they draw. A `<use>`
# can draw a group again and again, so the shapes are counted as drawn.
MAX_ELEMENTS: Final = 5000
MAX_SHAPES: Final = 2000
MAX_DEPTH: Final = 32

# The grid of an icon in Home Assistant, and the live area Material Design
# Icons draws in: a padding of 2 on every side.
GRID: Final = 24.0
LIVE_AREA: Final = (2.0, 22.0)
GRID_VIEW_BOX: Final = "0 0 24 24"

# A part this see-through is a helper nobody sees, like the box some sets
# keep their size with.
_FAINT: Final = 0.05

# How much lighter or darker a shape is than the one under it, to be meant
# as a hole in it. And how far down to look for that one.
_CONTRAST: Final = 0.35
_LOOK_UNDER: Final = 50

# A color this dark in every channel reads as black: the ink of an editor,
# like Figma's `#1E1E1E`. Anything else is a color, and dropping it is said.
_INK: Final = 64

# Bits smaller than this, in square units of the grid, are crumbs.
_CRUMB: Final = 0.02

# A shape this much of the canvas, drawn first, is a background.
_BACKGROUND: Final = 0.9

# How the result is checked: a grid of points over the 24 grid, and how many
# may differ from the drawing, of the points it covers.
_SAMPLES: Final = 64
_MISMATCH_SHARE: Final = 0.01
_MISMATCH_MIN: Final = 4

# How far off the drawing an edge of the result may be, on the 24 grid: arcs
# are drawn as curves within 0.02, read back within 0.01, and every number is
# rounded to 0.01. A point of the check closer to an edge cannot tell.
_EDGE: Final = 0.04

# The parts of a file that draw nothing, so what is in them is passed over.
_DRAWS_NOTHING: Final = frozenset(
    {
        "clipPath",
        "defs",
        "desc",
        "filter",
        "linearGradient",
        "marker",
        "mask",
        "metadata",
        "pattern",
        "radialGradient",
        "style",
        "symbol",
        "title",
    }
)

# Never read, only said so: they draw something an icon cannot be, or run.
_DROPPED: Final = frozenset(
    {
        "animate",
        "animateMotion",
        "animateTransform",
        "audio",
        "canvas",
        "discard",
        "foreignObject",
        "iframe",
        "image",
        "script",
        "set",
        "video",
    }
)

_TEXT: Final = frozenset({"text", "textPath", "tspan"})

# What a file that becomes an icon can be called: an SVG file, or a picture.
_FILE_EXTENSIONS: Final = frozenset({"gif", "jpeg", "jpg", "png", "svg", "webp"})

_SHAPES: Final = frozenset(
    {"circle", "ellipse", "line", "path", "polygon", "polyline", "rect"}
)

# What goes down from a group to what is in it.
_INHERITED: Final = (
    "clip-rule",
    "color",
    "fill",
    "fill-opacity",
    "fill-rule",
    "stroke",
    "stroke-dasharray",
    "stroke-linecap",
    "stroke-linejoin",
    "stroke-miterlimit",
    "stroke-opacity",
    "stroke-width",
    "visibility",
)

# What the cleaner reads of a style, from an attribute, a rule or `style`.
_PROPERTIES: Final = frozenset(
    {
        *_INHERITED,
        "clip-path",
        "display",
        "filter",
        "mask",
        "opacity",
        "transform",
    }
)

_NUMBER: Final = r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?"
_NUMBER_AT: Final = re.compile(rf"[\s,]*({_NUMBER})")
_FLAG_AT: Final = re.compile(r"[\s,]*([01])")
_COMMAND_AT: Final = re.compile(r"[\s,]*([MmZzLlHhVvCcSsQqTtAa])")
_TRANSFORM: Final = re.compile(
    r"(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)", re.IGNORECASE
)
_URL: Final = re.compile(r"^url\(\s*['\"]?#([^'\")]+)['\"]?\s*\)$")
_SELECTOR: Final = re.compile(r"^(?:\*|[A-Za-z][\w-]*|\.[\w-]+|#[\w-]+)$")

# Lengths in other units, in pixels: what a browser takes them as.
_UNITS: Final = {
    "": 1.0,
    "px": 1.0,
    "pt": 4 / 3,
    "pc": 16.0,
    "mm": 96 / 25.4,
    "cm": 96 / 2.54,
    "in": 96.0,
}
_LENGTH: Final = re.compile(rf"^\s*({_NUMBER})\s*([a-z%]*)\s*$", re.IGNORECASE)

# The colors that have a name, as far as icons use them. Any other name is
# a color too, just not a light one.
_NAMED: Final = {
    "black": (0, 0, 0),
    "white": (255, 255, 255),
    "snow": (255, 250, 250),
    "whitesmoke": (245, 245, 245),
    "ghostwhite": (248, 248, 255),
    "ivory": (255, 255, 240),
}

# Every color CSS has a name for. Any other word is no color, and a fill
# or stroke of one is passed over, like a browser does.
_COLOR_NAMES: Final = frozenset(
    """
    aliceblue antiquewhite aqua aquamarine azure beige bisque black
    blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse
    chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan
    darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta
    darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen
    darkslateblue darkslategray darkslategrey darkturquoise darkviolet
    deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite
    forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green
    greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender
    lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan
    lightgoldenrodyellow lightgray lightgreen lightgrey lightpink
    lightsalmon lightseagreen lightskyblue lightslategray lightslategrey
    lightsteelblue lightyellow lime limegreen linen magenta maroon
    mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen
    mediumslateblue mediumspringgreen mediumturquoise mediumvioletred
    midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive
    olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise
    palevioletred papayawhip peachpuff peru pink plum powderblue purple
    rebeccapurple red rosybrown royalblue saddlebrown salmon seagreen
    seashell sienna silver skyblue slateblue slategray slategrey snow
    springgreen steelblue tan teal thistle tomato turquoise violet wheat
    white whitesmoke yellow yellowgreen
    """.split()  # noqa: SIM905
)

# An area this small is no area: what is left of a shape cut away entirely.
_NO_AREA: Final = 1e-9

# The bend of a quarter circle drawn as a cubic curve.
_KAPPA: Final = 0.5522847498

type Matrix = tuple[float, float, float, float, float, float]
_IDENTITY: Final[Matrix] = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)


class IconCleaningError(Exception):
    """A file the cleaner cannot make an icon of, with why.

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
        # Of a picture: how it was traced, for the sliders of the preview.
        self.traced: TraceSettings | None = None


# What each note says, in English: for the log, and for an AI agent. The
# panel says it in your language, from the strings of the integration.
NOTE_MESSAGES: Final = {
    "outlined": "lines became outlines, as icons are filled",
    "transformed": "moved, turned or scaled shapes are drawn where they ended up",
    "fitted": "scaled from {view_box} to fill the 24 grid, with an icon's padding",
    "scaled": "scaled from {view_box} to the 24 grid",
    "colors": "the colors are gone, an icon is drawn in one",
    "knocked_out": "shapes that stand out from what is under them are cut out of it, a guess",
    "background": "the shape behind everything is left out as a background, a guess",
    "gradient": "gradients are drawn solid",
    "light_layer": "the see-through parts are the light layer",
    "light_layers_merged": "parts see-through in different ways are one light layer",
    "masked": "a mask cuts like a clip, by its shapes, a guess",
    "filter": "effects like a shadow or a blur are left out",
    "dropped": "left out, never read: {elements}",
    "broken_path": "a path stops where its data breaks off",
    "faint": "parts that can barely be seen are left out",
    # Of a picture, traced in `picture_tracing.py`.
    "traced": "traced from a picture, which works for logos and silhouettes",
    "first_frame": "only the first frame of the animation is traced",
    "small_picture": "a picture under {size} pixels has little to trace",
    "specks": "specks left out: {count}",
    "busy": "it traced into {count} shapes, which looks like a photo, not an icon",
}


@dataclass(frozen=True, slots=True)
class CleaningNote:
    """Something the cleaner changed or guessed, by its code."""

    code: str
    placeholders: dict[str, str] = field(default_factory=dict)

    @property
    def message(self) -> str:
        """Return what it says, in English."""
        return NOTE_MESSAGES[self.code].format(**self.placeholders)


@dataclass(frozen=True, slots=True)
class OriginalPart:
    """One part of the drawing as the file has it: shape, color, how solid.

    In the 24 grid, the file's own padding kept. What the panel shows next
    to the cleaned icon, drawn from path data and a color Spook wrote, never
    from the file.
    """

    path: str
    # `#rrggbb`, or None for the color of the text around it.
    color: str | None
    opacity: float


@dataclass(frozen=True, slots=True)
class CleanedIcon:
    """An icon, cleaned: its paths, what changed, and the file to write."""

    path: str
    secondary_path: str | None
    # Whether the drawing was fitted into the live area, or kept its size.
    fitted: bool
    notes: tuple[CleaningNote, ...]
    original: tuple[OriginalPart, ...]
    # Spook's own SVG, as it goes on disk.
    content: bytes
    # Of a picture: how it was traced, with the threshold Spook picked.
    traced: TraceSettings | None = None


@dataclass(frozen=True, slots=True)
class _Paint:
    """How an element is drawn, with what it got from around it."""

    values: dict[str, str]
    # Every `opacity` around it and its own, multiplied.
    opacity: float = 1.0

    def get(self, key: str, default: str) -> str:
        """Return a value of the paint, or the default of SVG."""
        return self.values.get(key, default)


@dataclass(slots=True)
class _Piece:
    """One thing the file paints: a fill or a stroke of one shape.

    `shape` is in the file's own coordinates, transforms applied, as the
    point test reads it. `clips` cut it: inside every one of them, inside
    any shape of each.
    """

    shape: Any
    color: tuple[int, int, int] | None
    opacity: float
    clips: tuple[tuple[Any, ...], ...]
    # The color as written, for the preview of the original.
    hex_color: str | None


@dataclass(slots=True)
class _Reading:  # pylint: disable=too-many-instance-attributes
    """What reading a file gathers on the way."""

    pathops: Any
    root: ET.Element
    tolerance: float
    ids: dict[str, ET.Element] = field(default_factory=dict)
    rules: list[tuple[tuple[int, int], str, dict[str, str]]] = field(
        default_factory=list
    )
    pieces: list[_Piece] = field(default_factory=list)
    notes: dict[str, CleaningNote] = field(default_factory=dict)
    dropped: set[str] = field(default_factory=set)
    shapes: int = 0

    def note(self, code: str, **placeholders: str) -> None:
        """Say once that something was changed or guessed."""
        self.notes.setdefault(code, CleaningNote(code, placeholders))


def _refuse(message: str, code: str, **placeholders: str) -> IconCleaningError:
    """Return the error for a file the cleaner cannot make an icon of."""
    return IconCleaningError(message, code, placeholders)


def _import_pathops() -> Any:
    """Return skia-pathops, imported only when somebody cleans a file.

    A requirement that does not import costs this and nothing else of Spook.
    """
    try:
        # pylint: disable-next=import-outside-toplevel
        import pathops  # noqa: PLC0415
    except ImportError as err:
        msg = "skia-pathops, which cleans icons, could not be loaded"
        raise _refuse(msg, "unavailable") from err
    return pathops


# Reading values


def _multiply(first: Matrix, second: Matrix) -> Matrix:
    """Return the transform that does `second` first, then `first`."""
    a1, b1, c1, d1, e1, f1 = first
    a2, b2, c2, d2, e2, f2 = second
    return (
        a1 * a2 + c1 * b2,
        b1 * a2 + d1 * b2,
        a1 * c2 + c1 * d2,
        b1 * c2 + d1 * d2,
        a1 * e2 + c1 * f2 + e1,
        b1 * e2 + d1 * f2 + f1,
    )


def _transform(value: str | None) -> Matrix:  # noqa: C901
    """Return the matrix of a `transform`, the steps applied in their order."""
    matrix = _IDENTITY
    if not value:
        return matrix

    for name, arguments in _TRANSFORM.findall(value):
        numbers = [float(number) for number in re.findall(_NUMBER, arguments)]
        step: Matrix | None = None
        match (name.lower(), len(numbers)):
            case ("matrix", 6):
                step = (
                    numbers[0],
                    numbers[1],
                    numbers[2],
                    numbers[3],
                    numbers[4],
                    numbers[5],
                )
            case ("translate", 1 | 2):
                step = (1, 0, 0, 1, numbers[0], numbers[1] if len(numbers) > 1 else 0)
            case ("scale", 1 | 2):
                step = (numbers[0], 0, 0, numbers[-1], 0, 0)
            case ("rotate", 1 | 3):
                angle = math.radians(numbers[0])
                cos, sin = math.cos(angle), math.sin(angle)
                step = (cos, sin, -sin, cos, 0, 0)
                if len(numbers) == 3:  # noqa: PLR2004
                    x, y = numbers[1], numbers[2]
                    step = _multiply(
                        _multiply((1, 0, 0, 1, x, y), step), (1, 0, 0, 1, -x, -y)
                    )
            case ("skewx", 1):
                step = (1, 0, math.tan(math.radians(numbers[0])), 1, 0, 0)
            case ("skewy", 1):
                step = (1, math.tan(math.radians(numbers[0])), 0, 1, 0, 0)
        if step is not None:
            matrix = _multiply(matrix, step)

    if not all(math.isfinite(number) for number in matrix):
        return _IDENTITY
    return matrix


def _length(value: str | None, reference: float, default: float = 0.0) -> float:
    """Return a length in the file's units, a percentage of the reference."""
    if value is None or not (found := _LENGTH.match(value)):
        return default

    number = float(found.group(1))
    unit = found.group(2).lower()
    if unit == "%":
        length = number / 100 * reference
    elif unit in _UNITS:
        length = number * _UNITS[unit]
    elif unit in {"em", "rem"}:
        length = number * 16
    else:
        return default
    return length if math.isfinite(length) else default


def _rgb(value: str) -> tuple[int, int, int] | None:
    """Return the red, green and blue of a color, None when it is not one."""
    color, _alpha = _color(value)
    if color in _NAMED:
        return _NAMED[color]
    if re.fullmatch(r"#[0-9a-f]{6}", color):
        return (int(color[1:3], 16), int(color[3:5], 16), int(color[5:7], 16))
    return None


def _alpha(value: str) -> float:
    """Return how solid a color is in itself, like `#0003`."""
    return _color(value)[1]


def _lightness(color: tuple[int, int, int] | None) -> float:
    """Return how light a color is, from black to white. Unknown is black."""
    if color is None:
        return 0.0
    red, green, blue = color
    return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255


def _is_ink(color: tuple[int, int, int] | None) -> bool:
    """Return whether a color reads as black, or is the text's own."""
    return color is None or max(color) <= _INK


def _reference(element: ET.Element | None) -> str | None:
    """Return the id an `href` points to inside the file, or say it is outside."""
    if element is None:
        return None
    href = element.get("href") or element.get("{http://www.w3.org/1999/xlink}href")
    if href is None:
        return None
    if not href.startswith("#"):
        msg = "it uses something from another file, with a `<use>`"
        raise _refuse(msg, "external")
    return href[1:]


def _url(value: str | None) -> str | None:
    """Return the id in `url(#id)`, None for `none` or nothing."""
    if value is None or value.strip().lower() == "none":
        return None
    if found := _URL.match(value.strip()):
        return found.group(1)
    msg = "it uses something from another file, in a `url(...)`"
    raise _refuse(msg, "external")


# The stylesheet


def _declarations(text: str) -> dict[str, str]:
    """Return the properties of a style, the ones the cleaner reads."""
    declared: dict[str, str] = {}
    for declaration in text.split(";"):
        key, colon, value = declaration.partition(":")
        if not colon:
            continue
        key = key.strip().lower()
        value = re.sub(r"\s*!\s*important\s*$", "", value, flags=re.IGNORECASE)
        if key in _PROPERTIES:
            declared[key] = value.strip()
    return declared


def _stylesheet(
    text: str, order: int
) -> Iterator[tuple[tuple[int, int], str, dict[str, str]]]:
    """Yield the rules of a `<style>`, with how strongly each one applies.

    Rules by class, by element and by id, the way editors write them, like
    Illustrator's `.st0{fill:#FFFFFF;}`. Anything more is refused: what a
    selector of more parts picks is not worth guessing.
    """
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.DOTALL)
    text = text.replace("<![CDATA[", "").replace("]]>", "")
    if "@" in text:
        msg = "its stylesheet has `@` rules, and I read simple ones only"
        raise _refuse(msg, "style")

    for index, found in enumerate(re.finditer(r"([^{}]*)\{([^{}]*)\}", text)):
        declared = _declarations(found.group(2))
        if re.search(r"url\(\s*['\"]?(?!#)", found.group(2)):
            msg = "its stylesheet loads something from elsewhere"
            raise _refuse(msg, "external")
        for selector in found.group(1).split(","):
            selector = selector.strip()  # noqa: PLW2901
            if not _SELECTOR.match(selector):
                msg = f"its stylesheet picks with `{selector}`, and I read simple ones only"
                raise _refuse(msg, "style", selector=selector)
            weight = 3 if selector[0] == "#" else 2 if selector[0] == "." else 1
            yield (weight, order + index), selector, declared

    rest = re.sub(r"([^{}]*)\{([^{}]*)\}", "", text).strip()
    if rest:
        msg = "its stylesheet has more than rules in it"
        raise _refuse(msg, "style")


def _style(reading: _Reading, element: ET.Element, name: str) -> dict[str, str]:
    """Return what an element says of itself: attributes, rules, `style`.

    In the order a browser lets them win: the attribute, then a rule, by
    how strongly it picks, then `style` on the element.
    """
    declared = {
        key: value.strip()
        for key in _PROPERTIES
        if (value := element.get(key)) is not None
    }

    classes = set((element.get("class") or "").split())
    element_id = element.get("id")
    for _weight, selector, rule in sorted(reading.rules, key=lambda rule: rule[0]):
        if (
            selector in {"*", name}
            or (selector[0] == "." and selector[1:] in classes)
            or (selector[0] == "#" and selector[1:] == element_id)
        ):
            declared.update(rule)

    declared.update(_declarations(element.get("style") or ""))
    return {
        key: value
        for key, value in declared.items()
        if value.lower() not in {"inherit", ""}
    }


def _is_paint(value: str) -> bool:
    """Return whether a fill or stroke is one a browser takes.

    One it does not, like the `stroke="null"` some editors write, is passed
    over: the element has what is around it instead.
    """
    value = value.strip().lower()
    return (
        value in {"none", "transparent", "currentcolor"}
        or value in _COLOR_NAMES
        or value.startswith(("#", "url(", "rgb(", "rgba(", "hsl(", "hsla("))
    )


def _paint(style: dict[str, str], around: _Paint) -> _Paint:
    """Return how an element is drawn, with what it got from around it."""
    values = {key: around.values[key] for key in _INHERITED if key in around.values}
    values.update(
        {
            key: style[key]
            for key in _INHERITED
            if key in style and (key not in {"fill", "stroke"} or _is_paint(style[key]))
        }
    )
    return _Paint(values, around.opacity * _opacity(style.get("opacity")))


# Path data


class _PathBuilder:  # pylint: disable=too-few-public-methods
    """Draws path data into a skia-pathops path, every curve SVG knows."""

    def __init__(self, pathops: Any, tolerance: float) -> None:
        """Initialize the builder."""
        self.pathops = pathops
        self.tolerance = tolerance
        # Every step, to draw it twice: as written for a stroke, and with
        # every part closed for a fill.
        self.steps: list[tuple[str, tuple[float, ...]]] = []

    def build(self, *, closed: bool) -> Any:
        """Return the path, every part closed when it is for a fill."""
        path = self.pathops.Path()
        is_open = False
        for verb, numbers in self.steps:
            if verb == "move":
                if closed and is_open:
                    path.close()
                path.moveTo(*numbers)
                is_open = True
            elif verb == "close":
                path.close()
                is_open = False
            elif verb == "line":
                path.lineTo(*numbers)
            elif verb == "quad":
                path.quadTo(*numbers)
            elif verb == "cubic":
                path.cubicTo(*numbers)
            elif verb == "arc":
                rx, ry, rotation, large, sweep, x, y = numbers
                path.arcTo(
                    rx,
                    ry,
                    rotation,
                    self.pathops.ArcSize.LARGE if large else self.pathops.ArcSize.SMALL,
                    self.pathops.Direction.CW if sweep else self.pathops.Direction.CCW,
                    x,
                    y,
                )
        if closed and is_open:
            path.close()
        # Arcs are drawn as conics, which the boolean operations do not take.
        path.convertConicsToQuads(self.tolerance)
        return path


def _mirrored(
    control: tuple[float, float] | None, x: float, y: float, *, follows: bool
) -> tuple[float, float]:
    """Return the control point of a smooth curve: the last one, mirrored.

    After anything but a curve of its kind, there is none to mirror, and the
    curve starts from where it is.
    """
    if control is None or not follows:
        return (x, y)
    return (2 * x - control[0], 2 * y - control[1])


def _read_path_data(builder: _PathBuilder, data: str) -> bool:  # noqa: C901, PLR0912, PLR0915 # pylint: disable=too-many-locals,too-many-branches,too-many-statements
    """Draw path data, and return whether all of it could be read.

    Like a browser: what comes before a mistake is drawn, the rest is not.
    """
    steps = builder.steps
    position = 0
    x = y = start_x = start_y = 0.0
    # The last control point, for the smooth curves that mirror it.
    control: tuple[float, float] | None = None
    last = ""

    def number() -> float | None:
        nonlocal position
        found = _NUMBER_AT.match(data, position)
        if not found:
            return None
        position = found.end()
        value = float(found.group(1))
        return value if math.isfinite(value) else None

    def flag() -> float | None:
        nonlocal position
        found = _FLAG_AT.match(data, position)
        if not found:
            return None
        position = found.end()
        return float(found.group(1))

    command = ""
    while True:
        if found := _COMMAND_AT.match(data, position):
            command = found.group(1)
            position = found.end()
        elif not data[position:].strip(" \t\r\n,"):
            return True
        elif not command or command in "Zz":
            return False
        elif command in "Mm":
            # Numbers after a move are lines.
            command = "L" if command == "M" else "l"

        if not steps and command not in "Mm":
            return False

        relative = command.islower()
        kind = command.upper()
        dx, dy = (x, y) if relative else (0.0, 0.0)

        if kind == "Z":
            steps.append(("close", ()))
            x, y = start_x, start_y
            control = None
            last = kind
            continue

        if kind == "A":
            values = [number(), number(), number(), flag(), flag(), number(), number()]
            if any(value is None for value in values):
                return False
            rx, ry, rotation, large, sweep, end_x, end_y = (
                float(v or 0) for v in values
            )
            end_x, end_y = end_x + dx, end_y + dy
            steps.append(
                ("arc", (abs(rx), abs(ry), rotation, large, sweep, end_x, end_y))
            )
            x, y = end_x, end_y
            control = None
            last = kind
            continue

        count = {"M": 2, "L": 2, "T": 2, "H": 1, "V": 1, "S": 4, "Q": 4, "C": 6}[kind]
        values = [number() for _ in range(count)]
        if any(value is None for value in values):
            return False
        numbers = [float(value or 0) for value in values]

        if kind == "M":
            x, y = numbers[0] + dx, numbers[1] + dy
            start_x, start_y = x, y
            steps.append(("move", (x, y)))
            control = None
        elif kind in "LHV":
            if kind == "H":
                x = numbers[0] + dx
            elif kind == "V":
                y = numbers[0] + dy
            else:
                x, y = numbers[0] + dx, numbers[1] + dy
            steps.append(("line", (x, y)))
            control = None
        elif kind == "C":
            x1, y1 = numbers[0] + dx, numbers[1] + dy
            x2, y2 = numbers[2] + dx, numbers[3] + dy
            x, y = numbers[4] + dx, numbers[5] + dy
            steps.append(("cubic", (x1, y1, x2, y2, x, y)))
            control = (x2, y2)
        elif kind == "S":
            x1, y1 = _mirrored(control, x, y, follows=last in "CS")
            x2, y2 = numbers[0] + dx, numbers[1] + dy
            x, y = numbers[2] + dx, numbers[3] + dy
            steps.append(("cubic", (x1, y1, x2, y2, x, y)))
            control = (x2, y2)
        elif kind == "Q":
            x1, y1 = numbers[0] + dx, numbers[1] + dy
            x, y = numbers[2] + dx, numbers[3] + dy
            steps.append(("quad", (x1, y1, x, y)))
            control = (x1, y1)
        elif kind == "T":
            x1, y1 = _mirrored(control, x, y, follows=last in "QT")
            x, y = numbers[0] + dx, numbers[1] + dy
            steps.append(("quad", (x1, y1, x, y)))
            control = (x1, y1)
        last = kind


def _ellipse(builder: _PathBuilder, cx: float, cy: float, rx: float, ry: float) -> None:
    """Draw an ellipse, as four curves, clockwise from the right."""
    kx, ky = rx * _KAPPA, ry * _KAPPA
    builder.steps += [
        ("move", (cx + rx, cy)),
        ("cubic", (cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry)),
        ("cubic", (cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy)),
        ("cubic", (cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry)),
        ("cubic", (cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy)),
        ("close", ()),
    ]


def _rect(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    builder: _PathBuilder,
    x: float,
    y: float,
    width: float,
    height: float,
    *,
    rx: float,
    ry: float,
) -> None:
    """Draw a rectangle, with its corners rounded when it says so."""
    rx, ry = min(rx, width / 2), min(ry, height / 2)
    if rx <= 0 or ry <= 0:
        builder.steps += [
            ("move", (x, y)),
            ("line", (x + width, y)),
            ("line", (x + width, y + height)),
            ("line", (x, y + height)),
            ("close", ()),
        ]
        return

    kx, ky = rx * (1 - _KAPPA), ry * (1 - _KAPPA)
    right, bottom = x + width, y + height
    builder.steps += [
        ("move", (x + rx, y)),
        ("line", (right - rx, y)),
        ("cubic", (right - kx, y, right, y + ky, right, y + ry)),
        ("line", (right, bottom - ry)),
        ("cubic", (right, bottom - ky, right - kx, bottom, right - rx, bottom)),
        ("line", (x + rx, bottom)),
        ("cubic", (x + kx, bottom, x, bottom - ky, x, bottom - ry)),
        ("line", (x, y + ry)),
        ("cubic", (x, y + ky, x + kx, y, x + rx, y)),
        ("close", ()),
    ]


def _points(builder: _PathBuilder, value: str, *, closed: bool) -> None:
    """Draw the points of a `<polyline>` or a `<polygon>`."""
    numbers = [float(number) for number in re.findall(_NUMBER, value or "")]
    pairs = list(zip(numbers[0::2], numbers[1::2], strict=False))
    if not pairs:
        return
    builder.steps.append(("move", pairs[0]))
    builder.steps += [("line", pair) for pair in pairs[1:]]
    if closed:
        builder.steps.append(("close", ()))


def _shape(  # noqa: C901 # pylint: disable=too-many-locals
    reading: _Reading, element: ET.Element, name: str, size: tuple[float, float]
) -> _PathBuilder:
    """Return the outline of a basic shape, in its own coordinates."""
    builder = _PathBuilder(reading.pathops, reading.tolerance)
    width, height = size
    diagonal = math.hypot(width, height) / math.sqrt(2)

    def length(key: str, reference: float) -> float:
        return _length(element.get(key), reference)

    if name == "path":
        if not _read_path_data(builder, element.get("d") or ""):
            reading.note("broken_path")
    elif name == "rect":
        rx_value, ry_value = element.get("rx"), element.get("ry")
        rx = length("rx", width) if rx_value not in {None, "auto"} else None
        ry = length("ry", height) if ry_value not in {None, "auto"} else None
        rect_width, rect_height = length("width", width), length("height", height)
        if rect_width > 0 and rect_height > 0:
            _rect(
                builder,
                length("x", width),
                length("y", height),
                rect_width,
                rect_height,
                rx=rx if rx is not None else ry or 0.0,
                ry=ry if ry is not None else rx or 0.0,
            )
    elif name == "circle":
        if (radius := length("r", diagonal)) > 0:
            _ellipse(builder, length("cx", width), length("cy", height), radius, radius)
    elif name == "ellipse":
        rx, ry = length("rx", width), length("ry", height)
        rx = rx if element.get("rx") not in {None, "auto"} else ry
        ry = ry if element.get("ry") not in {None, "auto"} else rx
        if rx > 0 and ry > 0:
            _ellipse(builder, length("cx", width), length("cy", height), rx, ry)
    elif name == "line":
        builder.steps += [
            ("move", (length("x1", width), length("y1", height))),
            ("line", (length("x2", width), length("y2", height))),
        ]
    elif name in {"polyline", "polygon"}:
        _points(builder, element.get("points") or "", closed=name == "polygon")
    return builder


# Walking the file


@dataclass(frozen=True, slots=True)
class _Place:
    """Where an element is drawn: its transform, and what clips it."""

    matrix: Matrix = _IDENTITY
    clips: tuple[tuple[Any, ...], ...] = ()
    depth: int = 0
    # The ids of what it is inside of, and drawn through, so a `<use>` never
    # draws something it is part of.
    through: frozenset[str] = frozenset()


def _clip_shapes(  # pylint: disable=too-many-locals
    reading: _Reading, clip_id: str | None, place: _Place, size: tuple[float, float]
) -> tuple[Any, ...] | None:
    """Return the shapes of a clip path or a mask, in the file's coordinates."""
    if clip_id is None:
        return None
    element = reading.ids.get(clip_id)
    if element is None:
        # Pointing at nothing clips nothing, in a browser too.
        return None

    kind = _local_name(element.tag)
    if kind == "mask":
        reading.note("masked")
    elif kind != "clipPath":
        return None
    if (
        element.get("clipPathUnits") or element.get("maskContentUnits") or ""
    ).strip() == "objectBoundingBox":
        msg = "it clips with a shape sized to what it clips, and I cannot read that"
        raise _refuse(msg, "clip")

    matrix = _multiply(place.matrix, _transform(element.get("transform")))
    shapes: list[Any] = []
    for child in element.iter():
        name = _local_name(child.tag)
        if child is element or name not in _SHAPES:
            continue
        style = _style(reading, child, name)
        if style.get("display") == "none":
            continue
        builder = _shape(reading, child, name, size)
        shape = builder.build(closed=True)
        rule = style.get("clip-rule", "nonzero").lower()
        if rule == "evenodd":
            shape.fillType = reading.pathops.FillType.EVEN_ODD
        child_matrix = _multiply(matrix, _transform(child.get("transform")))
        shapes.append(shape.transform(*child_matrix))
    return tuple(shapes)


def _stroke(
    reading: _Reading, builder: _PathBuilder, paint: _Paint, size: tuple[float, float]
) -> Any | None:
    """Return the outline of a stroke, as a shape to fill."""
    pathops = reading.pathops
    width = _length(
        paint.get("stroke-width", "1"), math.hypot(*size) / math.sqrt(2), 1.0
    )
    if width <= 0:
        return None

    # Dashes of nothing at all draw a solid line. Dashes of no length, with
    # flat ends, draw nothing. Real dashes cannot be an icon.
    dashes = [
        abs(float(number))
        for number in re.findall(_NUMBER, paint.get("stroke-dasharray", "none"))
    ]
    if any(dashes):
        if len(dashes) % 2:
            dashes *= 2
        cap_name = paint.get("stroke-linecap", "butt").strip().lower()
        if not any(dashes[0::2]) and cap_name == "butt":
            return None
        msg = "it has a dashed line, and an icon cannot be drawn in dashes"
        raise _refuse(msg, "dashes")

    cap = {
        "round": pathops.LineCap.ROUND_CAP,
        "square": pathops.LineCap.SQUARE_CAP,
    }.get(paint.get("stroke-linecap", "butt").strip().lower(), pathops.LineCap.BUTT_CAP)
    join = {
        "round": pathops.LineJoin.ROUND_JOIN,
        "bevel": pathops.LineJoin.BEVEL_JOIN,
    }.get(
        paint.get("stroke-linejoin", "miter").strip().lower(),
        pathops.LineJoin.MITER_JOIN,
    )
    try:
        miter = float(paint.get("stroke-miterlimit", "4"))
    except ValueError:
        miter = 4.0

    outline = builder.build(closed=False)
    outline.stroke(width, cap, join, max(miter, 1.0))
    outline.convertConicsToQuads(reading.tolerance)
    reading.note("outlined")
    return outline


def _add_piece(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    reading: _Reading,
    shape: Any,
    paint_value: str,
    *,
    opacity: float,
    place: _Place,
    paint: _Paint,
) -> None:
    """Add one fill or stroke to what the file paints."""
    if paint_value.strip().lower() in {"none", "transparent"}:
        return

    hex_color: str | None
    if (gradient := _url_or_none(paint_value)) is not None:
        reading.note("gradient")
        referenced = reading.ids.get(gradient)
        if referenced is None:
            # A paint that points at nothing paints nothing, in a browser too.
            return
        color = None
        hex_color = _gradient_color(reading, referenced)
    elif paint_value.strip().lower() == "currentcolor":
        current = paint.get("color", "black")
        color = _rgb(current) if current.lower() != "currentcolor" else None
        hex_color = None
    else:
        color = _rgb(paint_value)
        opacity *= _alpha(paint_value)
        hex_color = _hex(color) if color else None

    if opacity < _FAINT:
        if opacity > 0:
            reading.note("faint")
        return

    reading.pieces.append(
        _Piece(
            shape=shape.transform(*place.matrix),
            color=color,
            opacity=opacity,
            clips=place.clips,
            hex_color=hex_color,
        )
    )


def _hex(color: tuple[int, int, int]) -> str:
    """Return a color the way Spook writes one, like `#ff8800`."""
    red, green, blue = color
    return f"#{red:02x}{green:02x}{blue:02x}"


def _gradient_stops(reading: _Reading, gradient: ET.Element) -> list[ET.Element]:
    """Return the stops of a gradient, or of the one it takes them from.

    A gradient without stops of its own uses those of the gradient its
    `href` points at, and that one can point further. A loop ends it.
    """
    seen: set[int] = set()
    current: ET.Element | None = gradient
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if _local_name(current.tag) not in {"linearGradient", "radialGradient"}:
            return []

        stops = [child for child in current if _local_name(child.tag) == "stop"]
        if stops:
            return stops

        try:
            referenced = _reference(current)
        except IconCleaningError:
            # Stops in another file: the preview goes without, not the upload.
            return []
        current = reading.ids.get(referenced) if referenced else None
    return []


def _stop_value(stop: ET.Element, name: str) -> str | None:
    """Return a property of a gradient stop, its `style` winning."""
    found = stop.get(name)
    for declaration in (stop.get("style") or "").split(";"):
        key, colon, value = declaration.partition(":")
        if colon and key.strip().lower() == name:
            found = value.strip()
    return found


def _gradient_color(reading: _Reading, element: ET.Element) -> str | None:
    """Return one color for a gradient, for the preview of the original.

    The panel draws plain colors, so the stops are averaged, the more solid
    ones counting more. Close enough to tell a blue part from a red one;
    without it, the part shows in the color of the text. Something that is
    not a gradient, like a pattern, gets no color either.
    """
    total = 0.0
    sums = [0.0, 0.0, 0.0]
    for stop in _gradient_stops(reading, element):
        value = _stop_value(stop, "stop-color") or "black"
        if (color := _rgb(value)) is None:
            continue

        weight = _alpha(value) * _opacity(_stop_value(stop, "stop-opacity"))
        total += weight
        for channel, amount in enumerate(color):
            sums[channel] += amount * weight

    if total <= 0:
        return None
    red, green, blue = (round(amount / total) for amount in sums)
    return _hex((red, green, blue))


def _url_or_none(value: str) -> str | None:
    """Return the id of a paint server, like a gradient, or None for a color."""
    if not value.strip().lower().startswith("url("):
        return None
    return _url(value)


def _draw_shape(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    reading: _Reading,
    element: ET.Element,
    name: str,
    paint: _Paint,
    *,
    place: _Place,
    size: tuple[float, float],
) -> None:
    """Add what one shape paints: its fill, then its stroke over it."""
    reading.shapes += 1
    if reading.shapes > MAX_SHAPES:
        msg = f"it draws more than {MAX_SHAPES} shapes, which is a drawing, not an icon"
        raise _refuse(msg, "too_detailed", limit=str(MAX_SHAPES))

    if paint.get("visibility", "visible").lower() in {"hidden", "collapse"}:
        return

    builder = _shape(reading, element, name, size)
    if not builder.steps:
        return

    fill = paint.get("fill", "black")
    if name != "line" and fill.strip().lower() != "none":
        shape = builder.build(closed=True)
        if paint.get("fill-rule", "nonzero").strip().lower() == "evenodd":
            shape.fillType = reading.pathops.FillType.EVEN_ODD
        _add_piece(
            reading,
            shape,
            fill,
            opacity=paint.opacity * _opacity(paint.values.get("fill-opacity")),
            place=place,
            paint=paint,
        )

    stroke = paint.get("stroke", "none")
    if stroke.strip().lower() not in {"none", "transparent"}:
        outline = _stroke(reading, builder, paint, size)
        if outline is not None:
            _add_piece(
                reading,
                outline,
                stroke,
                opacity=paint.opacity * _opacity(paint.values.get("stroke-opacity")),
                place=place,
                paint=paint,
            )


def _walk(  # noqa: C901, PLR0912 # pylint: disable=too-many-locals,too-many-branches
    reading: _Reading,
    element: ET.Element,
    paint: _Paint,
    place: _Place,
    size: tuple[float, float],
) -> None:
    """Add what everything inside an element paints, in the order it does."""
    if place.depth > MAX_DEPTH:
        msg = f"its groups are nested more than {MAX_DEPTH} deep"
        raise _refuse(msg, "too_deep", limit=str(MAX_DEPTH))

    children = list(element)
    if _local_name(element.tag) == "switch":
        # A switch draws the first of its children it can. Illustrator puts
        # its own notes first, which no browser draws, and then the drawing.
        children = [
            child
            for child in children
            if _local_name(child.tag) not in {None, "foreignObject"}
            and child.get("requiredExtensions") is None
            and child.get("systemLanguage") is None
        ][:1]

    for child in children:
        name = _local_name(child.tag)
        if name is None or name in _DRAWS_NOTHING:
            continue
        if name in _DROPPED:
            reading.dropped.add(name)
            continue

        style = _style(reading, child, name)
        if style.get("display", "").lower() == "none":
            continue
        if name in _TEXT:
            msg = "it has text in it. Turn the text into outlines in your editor first"
            raise _refuse(msg, "text")

        if style.get("filter", "none").lower() != "none":
            reading.note("filter")

        matrix = _transform(style.get("transform"))
        if matrix != _IDENTITY:
            reading.note("transformed")
        if name in {"use", "svg"}:
            x = _length(child.get("x"), size[0])
            y = _length(child.get("y"), size[1])
            matrix = _multiply(matrix, (1, 0, 0, 1, x, y))

        # A `<use>` of something it is inside of would draw itself forever.
        # A browser draws it not at all.
        through = place.through
        if (element_id := child.get("id")) is not None:
            through = through | {element_id}
        child_place = _Place(
            _multiply(place.matrix, matrix), place.clips, place.depth + 1, through
        )
        for key in ("clip-path", "mask"):
            shapes = _clip_shapes(reading, _url(style.get(key)), child_place, size)
            if shapes is not None:
                child_place = _Place(
                    child_place.matrix,
                    (*child_place.clips, shapes),
                    child_place.depth,
                    child_place.through,
                )

        child_paint = _paint(style, paint)

        if name in {"g", "a", "switch", "svg"}:
            _walk(reading, child, child_paint, child_place, size)
        elif name == "use":
            _draw_use(reading, child, child_paint, child_place, size)
        elif name in _SHAPES:
            _draw_shape(reading, child, name, child_paint, place=child_place, size=size)
        else:
            reading.dropped.add(name)


def _draw_use(
    reading: _Reading,
    element: ET.Element,
    paint: _Paint,
    place: _Place,
    size: tuple[float, float],
) -> None:
    """Draw what a `<use>` points at, as if it were inside it."""
    target_id = _reference(element)
    if target_id is None or target_id in place.through:
        return
    target = reading.ids.get(target_id)
    if target is None:
        return

    through = _Place(
        place.matrix, place.clips, place.depth, place.through | {target_id}
    )
    holder = ET.Element("g")
    if _local_name(target.tag) == "symbol":
        holder.extend(list(target))
    else:
        holder.append(target)
    _walk(reading, holder, paint, through, size)


# Putting it together


def _view_box(svg: ET.Element) -> tuple[float, float, float, float] | None:
    """Return the `viewBox` of the file, or its size, or None for neither."""
    if (value := svg.get("viewBox")) is not None:
        numbers = _numbers(value)
        if numbers and len(numbers) == 4 and numbers[2] > 0 and numbers[3] > 0:  # noqa: PLR2004
            return (numbers[0], numbers[1], numbers[2], numbers[3])

    width = _length(svg.get("width"), 0)
    height = _length(svg.get("height"), 0)
    if width > 0 and height > 0:
        return (0.0, 0.0, width, height)
    return None


def _empty(path: Any) -> bool:
    """Return whether a path draws nothing at all."""
    return len(path) == 0 or abs(path.area) < _NO_AREA


def _union(pathops: Any, shapes: list[Any]) -> Any:
    """Return the union of shapes, one boolean operation for all of them."""
    joined = pathops.Path()
    for shape in shapes:
        joined.addPath(shape)
    return pathops.simplify(joined, fix_winding=True)


def _union_one_by_one(pathops: Any, shapes: list[Any]) -> Any:
    """Return the union of shapes, added one at a time.

    Slower, and the way out when all at once came out wrong: the boolean
    operations fail on some edges two shapes share, and taken in pairs they
    meet fewer of those at a time.
    """
    result = pathops.Path()
    for shape in shapes:
        result = pathops.op(result, shape, pathops.PathOp.UNION)
    return result


def _clipped(pathops: Any, piece: _Piece) -> Any:
    """Return the shape of a piece, simplified and cut by its clips."""
    shape = pathops.simplify(piece.shape, fix_winding=True)
    for clip in piece.clips:
        shape = pathops.op(
            shape, _union(pathops, list(clip)), pathops.PathOp.INTERSECTION
        )
    return shape


def _overlaps(pathops: Any, first: _Piece, second: _Piece) -> bool:
    """Return whether two pieces paint some of the same place."""
    left, top, right, bottom = first.shape.bounds
    other_left, other_top, other_right, other_bottom = second.shape.bounds
    if (
        right <= other_left
        or other_right <= left
        or bottom <= other_top
        or other_bottom <= top
    ):
        return False
    try:
        common = pathops.op(
            _clipped(pathops, first),
            _clipped(pathops, second),
            pathops.PathOp.INTERSECTION,
        )
    except pathops.PathOpsError:
        return True
    return not _empty(common)


def _under(
    pathops: Any, piece: _Piece, steps: list[tuple[str, _Piece]]
) -> _Piece | None:
    """Return the drawn piece right under one, the last one it overlaps."""
    for kind, below in reversed(steps[-_LOOK_UNDER:]):
        if kind != "hole" and _overlaps(pathops, piece, below):
            return below
    return None


@dataclass(slots=True)
class _Layers:
    """The pieces, sorted into what is solid, light, and cut out."""

    # In the order they are painted: a solid or a light piece, or a hole.
    steps: list[tuple[str, _Piece]]


def _sort_pieces(  # noqa: C901
    reading: _Reading, canvas: tuple[float, float, float, float]
) -> _Layers:
    """Sort the pieces into solid, light and holes, and say what was guessed."""
    pieces = list(reading.pieces)
    if not pieces:
        msg = "it draws nothing I can see"
        raise _refuse(msg, "nothing")

    # A shape over (nearly) the whole canvas, drawn first under the rest,
    # is a background: the frame Figma exports with, a colored tile.
    first = pieces[0]
    _x, _y, width, height = canvas
    if (
        len(pieces) > 1
        and first.opacity >= 1
        and abs(_clipped(reading.pathops, first).area) >= _BACKGROUND * width * height
    ):
        pieces = pieces[1:]
        reading.note("background")

    if any(not _is_ink(piece.color) for piece in pieces):
        reading.note("colors")

    # One color cannot show a shape in another color on top of it, so a
    # shape that stands out from what is under it is cut out of it: white
    # eyes on a black ghost, black eyes on a white one. Over nothing, or
    # over something of about its own color, it is part of the drawing.
    pathops = reading.pathops
    steps: list[tuple[str, _Piece]] = []
    opacities: set[float] = set()
    for piece in pieces:
        if (under := _under(pathops, piece, steps)) is not None and (
            abs(_lightness(piece.color) - _lightness(under.color)) >= _CONTRAST
        ):
            steps.append(("hole", piece))
            reading.note("knocked_out")
        elif piece.opacity >= 1 - 1e-6:
            steps.append(("solid", piece))
        else:
            steps.append(("light", piece))
            opacities.add(round(piece.opacity, 2))

    if opacities:
        reading.note("light_layer")
        if len(opacities) > 1:
            reading.note("light_layers_merged")
    if not any(kind == "solid" for kind, _piece in steps):
        if not any(kind == "light" for kind, _piece in steps):
            msg = "it draws nothing I can see"
            raise _refuse(msg, "nothing")
        # See-through only: drawn solid, Home Assistant has nothing to draw
        # a light layer over.
        steps = [("solid" if kind == "light" else kind, piece) for kind, piece in steps]
        reading.notes.pop("light_layer", None)
        reading.notes.pop("light_layers_merged", None)
    return _Layers(steps)


def _combine(pathops: Any, layers: _Layers, *, one_by_one: bool) -> tuple[Any, Any]:
    """Return the solid layer and the light one, painted in the file's order."""
    union = _union_one_by_one if one_by_one else _union
    solid = pathops.Path()
    light = pathops.Path()
    waiting: dict[str, list[Any]] = {"solid": [], "light": []}

    def flush() -> None:
        nonlocal solid, light
        if waiting["solid"]:
            solid = union(pathops, [solid, *waiting["solid"]])
        if waiting["light"]:
            light = union(pathops, [light, *waiting["light"]])
        waiting["solid"], waiting["light"] = [], []

    for kind, piece in layers.steps:
        shape = _clipped(pathops, piece)
        if kind == "hole":
            flush()
            solid = pathops.op(solid, shape, pathops.PathOp.DIFFERENCE)
            light = pathops.op(light, shape, pathops.PathOp.DIFFERENCE)
        else:
            waiting[kind].append(shape)
    flush()

    # What is under the solid layer shows solid anyway.
    if not _empty(light) and not _empty(solid):
        light = pathops.op(light, solid, pathops.PathOp.DIFFERENCE)
    return solid, light


def _placement(
    layers: tuple[Any, Any],
    canvas: tuple[float, float, float, float],
    *,
    fit: bool,
) -> Matrix:
    """Return how the drawing goes on the 24 grid: fitted, or as the file has it."""
    if fit:
        bounds = [layer.bounds for layer in layers if not _empty(layer)]
        left = min(bound[0] for bound in bounds)
        top = min(bound[1] for bound in bounds)
        right = max(bound[2] for bound in bounds)
        bottom = max(bound[3] for bound in bounds)
        width, height = right - left, bottom - top
        low, high = LIVE_AREA
        scale = (high - low) / max(width, height, 1e-9)
        return (
            scale,
            0.0,
            0.0,
            scale,
            GRID / 2 - (left + width / 2) * scale,
            GRID / 2 - (top + height / 2) * scale,
        )
    return _keep(canvas)


def _keep(canvas: tuple[float, float, float, float]) -> Matrix:
    """Return how the file's own canvas goes on the 24 grid, all of it seen."""
    x, y, width, height = canvas
    scale = GRID / max(width, height)
    return (
        scale,
        0.0,
        0.0,
        scale,
        (GRID - width * scale) / 2 - x * scale,
        (GRID - height * scale) / 2 - y * scale,
    )


def path_data(path: Any) -> str:
    """Return a skia-pathops path as short path data, crumbs left out."""
    return drawn_path_data(path, crumb=_CRUMB)


def icon_file_content(path: str, secondary_path: str | None = None) -> bytes:
    """Return Spook's own SVG for an icon: the 24 grid, one or two paths.

    The light layer is see-through, the way `parse_icon` tells it apart.
    """
    paths = f'<path d="{path}"/>'
    if secondary_path:
        paths += f'<path d="{secondary_path}" opacity="0.5"/>'
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{GRID_VIEW_BOX}">'
        f"{paths}</svg>\n"
    ).encode()


def _inside(piece: _Piece, point: tuple[float, float]) -> bool:
    """Return whether a piece paints a point, by the plain point test."""
    left, top, right, bottom = piece.shape.bounds
    x, y = point
    if not (left <= x <= right and top <= y <= bottom):
        return False
    if not piece.shape.contains(point):
        return False
    return all(any(shape.contains(point) for shape in clip) for clip in piece.clips)


def _mismatches(  # pylint: disable=too-many-locals
    pathops: Any, layers: _Layers, written: tuple[str, str | None], placement: Matrix
) -> tuple[int, int]:
    """Return at how many points the result differs from the drawing, of how many.

    The drawing is painted point by point, in the file's order, with the
    point test of skia, which is not what the boolean operations use. The
    result is read back from the path data that is written, so a rounding
    that went wrong is caught too.
    """
    builder = _PathBuilder(pathops, 0.01)
    _read_path_data(builder, written[0])
    solid = builder.build(closed=True)
    light_builder = _PathBuilder(pathops, 0.01)
    if written[1]:
        _read_path_data(light_builder, written[1])
    light = light_builder.build(closed=True)

    scale, _b, _c, _d, offset_x, offset_y = placement
    step = GRID / _SAMPLES
    differ = covered = 0
    for row in range(_SAMPLES):
        for column in range(_SAMPLES):
            x, y = (column + 0.5) * step, (row + 0.5) * step
            source = ((x - offset_x) / scale, (y - offset_y) / scale)

            expected = _painted(layers, source)
            actual = (
                "solid"
                if solid.contains((x, y))
                else "light"
                if light.contains((x, y))
                else ""
            )
            if expected or actual:
                covered += 1
            if expected != actual and not _on_edge(
                layers, source, expected, _EDGE / scale
            ):
                differ += 1
    return differ, covered


def _painted(layers: _Layers, point: tuple[float, float]) -> str:
    """Return what the drawing paints at a point: solid, light, or nothing."""
    painted = ""
    for kind, piece in layers.steps:
        if _inside(piece, point):
            if kind == "hole":
                painted = ""
            elif kind == "solid" or painted != "solid":
                painted = kind
    return painted


def _on_edge(
    layers: _Layers, point: tuple[float, float], painted: str, reach: float
) -> bool:
    """Return whether a point is so close to an edge that it cannot tell.

    The result is written rounded and with its arcs drawn as curves of
    another kind, so its edges are a few hundredths off the drawing's. A
    point closer to an edge than that is decided by the rounding, not by
    the cleaning: the circle of `mdi:lightbulb-outline` has eight points of
    the grid less than a thousandth outside it.
    """
    x, y = point
    for turn in range(8):
        angle = turn * math.pi / 4
        nearby = (x + reach * math.cos(angle), y + reach * math.sin(angle))
        if _painted(layers, nearby) != painted:
            return True
    return False


def _parse(content: bytes) -> ET.Element:
    """Return the root of an SVG file, read safely, or say why it cannot be."""
    if len(content) > MAX_UPLOAD_SIZE:
        msg = (
            f"it is {len(content) / 1024:.0f} KB, and I take "
            f"{MAX_UPLOAD_SIZE // 1024} KB at most"
        )
        raise _refuse(
            msg,
            "too_big",
            size=f"{len(content) / 1024:.0f}",
            limit=str(MAX_UPLOAD_SIZE // 1024),
        )

    try:
        _refuse_entities(content)
        svg = ET.fromstring(content)  # noqa: S314
    except UnusableIconError as err:
        code = "entities" if "entities" in str(err) else "not_svg"
        raise _refuse(str(err), code) from err
    except (ET.ParseError, LookupError, ValueError) as err:
        msg = f"it cannot be read as SVG: {err}"
        raise _refuse(msg, "not_svg") from err

    if _local_name(svg.tag) != "svg":
        msg = "it is not an SVG: there is no `<svg>` around it"
        raise _refuse(msg, "not_svg")

    if sum(1 for _ in svg.iter()) > MAX_ELEMENTS:
        msg = (
            f"it has more than {MAX_ELEMENTS} elements, which is a drawing, not an icon"
        )
        raise _refuse(msg, "too_detailed", limit=str(MAX_ELEMENTS))
    return svg


def _read(
    pathops: Any, svg: ET.Element
) -> tuple[_Reading, tuple[float, float, float, float] | None]:
    """Read every piece the file paints, in the order it paints them."""
    canvas = _view_box(svg)
    scale = max(canvas[2], canvas[3]) if canvas else GRID
    reading = _Reading(pathops=pathops, root=svg, tolerance=scale / GRID * 0.02)

    for order, element in enumerate(svg.iter()):
        if (element_id := element.get("id")) is not None:
            reading.ids.setdefault(element_id, element)
        if _local_name(element.tag) == "style":
            reading.rules += list(_stylesheet(element.text or "", order * 1000))

    size = (canvas[2], canvas[3]) if canvas else (GRID, GRID)
    style = _style(reading, svg, "svg")
    if style.get("display", "").lower() == "none":
        msg = "it draws nothing: all of it is hidden"
        raise _refuse(msg, "nothing")

    paint = _paint(style, _Paint({}))
    place = _Place(_transform(style.get("transform")))
    if place.matrix != _IDENTITY:
        reading.note("transformed")
    for key in ("clip-path", "mask"):
        shapes = _clip_shapes(reading, _url(style.get(key)), place, size)
        if shapes is not None:
            place = _Place(place.matrix, (*place.clips, shapes))
    _walk(reading, svg, paint, place, size)

    if reading.dropped:
        reading.note("dropped", elements=", ".join(sorted(reading.dropped)))
    return reading, canvas


def _original(
    pathops: Any, reading: _Reading, canvas: tuple[float, float, float, float]
) -> tuple[OriginalPart, ...]:
    """Return the drawing as the file has it, for the preview next to the result."""
    matrix = _keep(canvas)
    parts: list[OriginalPart] = []
    for piece in reading.pieces:
        try:
            shape = _clipped(pathops, piece).transform(*matrix)
        except pathops.PathOpsError:
            continue
        if data := path_data(shape):
            parts.append(OriginalPart(data, piece.hex_color, round(piece.opacity, 2)))
    return tuple(parts)


def clean_icon(content: bytes, *, fit: bool | None = None) -> CleanedIcon:  # noqa: C901 # pylint: disable=too-many-locals
    """Return the icon an SVG file makes, cleaned, or say why it cannot.

    `fit` scales the drawing into the live area of the 24 grid, 2 to 22.
    Off, the file keeps its own canvas and padding. Left out, a file drawn
    on the 24 grid already keeps it, any other is fitted.

    Runs in the executor: it is all arithmetic.
    """
    pathops = _import_pathops()
    svg = _parse(content)
    reading, canvas = _read(pathops, svg)
    layers = _sort_pieces(reading, canvas or (0.0, 0.0, GRID, GRID))

    if fit is None:
        fit = canvas != (0.0, 0.0, GRID, GRID)

    written: tuple[str, str | None] | None = None
    placement = _IDENTITY
    for one_by_one in (False, True):
        try:
            solid, light = _combine(pathops, layers, one_by_one=one_by_one)
        except pathops.PathOpsError:
            continue
        if _empty(solid):
            msg = "it draws nothing I can see, once its holes are cut out"
            raise _refuse(msg, "nothing")

        # Without a canvas of its own, the drawing is its canvas.
        if canvas is None:
            left, top, right, bottom = solid.bounds
            canvas = (left, top, right - left, bottom - top)
            fit = True
        placement = _placement((solid, light), canvas, fit=fit)
        candidate = (
            path_data(solid.transform(*placement)),
            path_data(light.transform(*placement)) or None,
        )
        if not candidate[0]:
            msg = "it draws nothing I can see at the size of an icon"
            raise _refuse(msg, "nothing")

        differ, covered = _mismatches(pathops, layers, candidate, placement)
        if differ <= max(_MISMATCH_MIN, covered * _MISMATCH_SHARE):
            written = candidate
            break

    if written is None:
        msg = (
            "cleaning it came out different from the drawing, and I do not "
            "save what I cannot vouch for"
        )
        raise _refuse(msg, "came_out_wrong")

    if not written[1]:
        reading.notes.pop("light_layer", None)
        reading.notes.pop("light_layers_merged", None)
    if placement != _IDENTITY:
        reading.note(
            "fitted" if fit else "scaled",
            view_box=" ".join(drawn_number(value) for value in canvas or ()),
        )

    file_content = icon_file_content(*written)
    if len(file_content) > MAX_FILE_SIZE:
        msg = (
            f"cleaned, it is {len(file_content) / 1024:.0f} KB, and an icon can "
            f"be {MAX_FILE_SIZE // 1024} KB at most"
        )
        raise _refuse(
            msg,
            "too_detailed",
            limit=str(MAX_FILE_SIZE // 1024),
        )

    # The gate: what Spook writes, Spook's own reader takes.
    try:
        icon = parse_icon(file_content)
    except UnusableIconError as err:
        msg = f"cleaned, it is still no icon: {err}"
        raise _refuse(msg, "unreadable") from err

    return CleanedIcon(
        path=icon.path,
        secondary_path=icon.secondary_path,
        fitted=bool(fit),
        notes=tuple(reading.notes.values()),
        original=_original(pathops, reading, canvas or (0.0, 0.0, GRID, GRID)),
        content=file_content,
    )


def suggested_name(file_name: str | None) -> str:
    """Return the name an icon from a file could have, like `garden-shed`."""
    stem = (file_name or "").rsplit("/", 1)[-1]
    head, dot, extension = stem.rpartition(".")
    if dot and extension.lower() in _FILE_EXTENSIONS:
        stem = head
    return suggest_icon_name(stem) or "icon"
