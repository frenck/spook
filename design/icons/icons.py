# /// script
# requires-python = ">=3.13"
# dependencies = ["skia-pathops>=0.9", "fonttools>=4.60"]
# ///
"""Write the `spook:` icons: the ghost, and the icons Material Design Icons misses.

    python3 design/icons/icons.py

One writer for the whole set. The ghost is drawn in code, in
`design/spook/icons.py`. Every other icon is an SVG file in this folder:
one path, filled, on the 24 grid, named after the icon. `README.md` next to
this says how to draw one.

Writes these, all generated, all committed:

    custom_components/spook/icon_sets/spook.json
        The names and their keywords. The dashboard bundle hands it to the
        icon picker, and Spook's repairs know the names from it.
    frontend/dashboard/src/icons/spook/paths.json
        The path of each icon, in a chunk the bundle loads when an icon shows.
    documentation/public/images/icons/spook/<name>.svg
        Each icon on its own, as a picture, for the ghost's table on the
        website, and for whatever else wants one.
    documentation/public/data/icons.json
        The drawings for the icon browser on the website: names, groups,
        keywords and paths, and the paths of the Material Design Icons each
        stands next to. One file, so the browser makes one request.
    design/icons/keywords/en.json
        The keywords of every icon, in English, one line each: the source
        Weblate translates them from, into the other files next to it. The
        bundle and the website add the ones of the reader's language.
    design/icons/contact-sheet.svg
        Every drawing of this folder between the Material Design Icons it
        stands next to, at 24 and 48 pixels, light and dark. What a review
        looks at.

Needs nothing but Python, and refuses to write while a drawing breaks a
rule. A test fails when what is committed is stale, or a drawing breaks one.

Two helpers for whoever draws, which fetch from the npm registry:

    python3 design/icons/icons.py mdi heat-pump air-conditioner
        Copies Material Design Icons into `mdi/`, to stand next to a
        drawing on the contact sheet, or to start one from. Without names,
        it fetches the list of every name and alias again.
    uv run design/icons/icons.py off heat-pump
        Starts `heat-pump-off.svg`: the Material Design Icon with the slash
        and its gap, the way Material Design Icons draws them. A drawing of
        this folder by that name goes first, for a base Material Design
        Icons never drew. A start, not the end: look at it on the contact
        sheet. Needs skia-pathops, which `uv run` brings along.
"""

from __future__ import annotations

from dataclasses import dataclass
import importlib.util
import itertools
import json
import math
from pathlib import Path
import re
import sys
from typing import TYPE_CHECKING, Any
import urllib.request
import xml.etree.ElementTree as ET

if TYPE_CHECKING:
    from collections.abc import Iterator
    from types import ModuleType

HERE = Path(__file__).parent
ROOT = HERE.parents[1]

NAMES = ROOT / "custom_components" / "spook" / "icon_sets" / "spook.json"
PATHS = ROOT / "frontend" / "dashboard" / "src" / "icons" / "spook" / "paths.json"
PICTURES = ROOT / "documentation" / "public" / "images" / "icons" / "spook"
BROWSER = ROOT / "documentation" / "public" / "data" / "icons.json"
SHEET = HERE / "contact-sheet.svg"
KEYWORDS = HERE / "keywords" / "en.json"
GHOST = ROOT / "design" / "spook" / "icons.py"

# The Material Design Icons Home Assistant draws: the version its frontend
# pins, and what of it is kept here. `names.txt` is every name and alias of
# that version, one a line. The SVG files are the icons a drawing stands next
# to, or was started from.
MDI_VERSION = "7.4.47"
MDI = HERE / "mdi"
MDI_NAMES = MDI / "names.txt"
MDI_PACKAGE = f"https://cdn.jsdelivr.net/npm/@mdi/svg@{MDI_VERSION}"

# Logos the frontend draws under `mdi:` from its own code, not from the set.
# The same as `_FRONTEND_OWN_ICONS` in Spook's `icon_checking.py`.
FRONTEND_OWN_ICONS = frozenset(
    {"esphome", "home-assistant", "matter", "mqtt", "music-assistant"}
)

# The website's pictures are images, which take no colour from the page. The
# cyan Spook outlines himself with on light backgrounds holds on dark too.
PICTURE_COLOR = "#0e8393"

# The grid, and the live area in it: 20 by 20, 2 from every side. Material
# Design Icons goes over that edge by up to a unit, the slash of an off icon
# most of all, so a drawing may too. Not more.
BOX = 24
LIVE = (2.0, 22.0)
TOLERANCE = 1.0

# The slash of an off icon, measured from 129 Material Design Icons drawn
# with today's slash, like `bell-off`, `power-plug-off` and `home-off`. A
# band 1.8 wide at 45 degrees, from the top left to the bottom right, with
# square ends. These are its corners, clockwise from the top left end.
SLASH = ((1.11, 3.0), (2.39, 1.73), (22.11, 21.46), (20.84, 22.73))

# Its gap, as a band along the slash: what lies between these two lines,
# x - y = constant, goes. That is the slash itself, 1.27 below its middle
# line and 1.28 above it, and a gap of another 1.8 on the top right side
# only. On the bottom left side the drawing runs into the slash, no gap.
GAP = (-1.89, 3.2)

# The smallest part of a cut worth keeping, in square units of the grid.
CRUMB = 0.25

# The thinnest a cut may leave a shape, in units of the grid: a pixel at 24.
# An edge that meets the gap at a shallow angle is cut into a needle, which
# renders as a smudge. A needle is what an opening this wide wipes, and goes
# when it is bigger than the bit the opening rounds off a corner of 35
# degrees: sharper than that is a needle, blunter is a corner to keep.
NEEDLE = 1.0
NEEDLE_AREA = 0.5

# The groups the icon browser on the website files a drawing under, in the
# order it shows them. Every drawing is in exactly one. The website has a
# name for each in `documentation/locales/en.json`, under `icons.groups`.
GROUPS = (
    "lights",
    "air-and-heat",
    "covers",
    "rooms",
    "water",
    "outdoors",
    "power",
    "appliances",
    "cleaning",
    "sensors",
    "measurements",
)

NAME = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
SVG_NAMESPACE = "http://www.w3.org/2000/svg"

# What a drawing may hold apart from its path: nothing that draws.
WORDS_ONLY = frozenset({"title", "desc", "metadata", "keywords", "next-to", "group"})
# The attributes a drawing may carry. Only the `d` of its path ships, so
# anything else that changes how it looks, like an opacity, a fill or a
# filter, would look one way here and another in Home Assistant.
ATTRIBUTES = {
    "svg": frozenset({"viewBox", "width", "height", "version"}),
    "path": frozenset({"d", "id"}),
}

# The colours of the contact sheet: Home Assistant's text on its background,
# in the light theme and in the dark one.
THEMES = (("#212121", "#fafafa"), ("#e1e1e1", "#111111"))


@dataclass(frozen=True)
class Icon:
    """One icon of the set, as the bundle and the picker get it."""

    name: str
    keywords: tuple[str, ...]
    path: str


@dataclass(frozen=True)
class Drawing:
    """One SVG file of this folder, read."""

    name: str
    group: str
    keywords: tuple[str, ...]
    next_to: tuple[str, ...]
    path: str
    problems: tuple[str, ...]


def _load_ghost() -> ModuleType:
    """Load the drawing of the ghost, which lives next to it, not in a package."""
    spec = importlib.util.spec_from_file_location("spook_ghost", GHOST)
    assert spec is not None  # noqa: S101
    assert spec.loader is not None  # noqa: S101
    module = importlib.util.module_from_spec(spec)
    # Its dataclasses look themselves up there.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def ghost_icons() -> list[Icon]:
    """Return the ghost's icons, in the order they were drawn."""
    return [
        Icon(icon.name, tuple(icon.keywords), icon.path())
        for icon in _load_ghost().ICONS
    ]


def mdi_names() -> frozenset[str]:
    """Return every name and alias of Material Design Icons, and the logos."""
    names = MDI_NAMES.read_text(encoding="utf-8").split()
    return frozenset(names) | FRONTEND_OWN_ICONS


def mdi_path(name: str) -> str | None:
    """Return the path of a Material Design Icon kept in `mdi/`, if it is."""
    file = MDI / f"{name}.svg"
    if not file.is_file():
        return None
    path = ET.parse(file).getroot().find(f"{{{SVG_NAMESPACE}}}path")  # noqa: S314
    return None if path is None else path.get("d")


# Reading path data, as far as a check of where it goes needs.
class _PathReader:
    """Walk path data one number or command at a time."""

    def __init__(self, data: str) -> None:
        self.data = data
        self.at = 0

    def _skip(self) -> None:
        while self.at < len(self.data) and self.data[self.at] in " \t\r\n,":
            self.at += 1

    def done(self) -> bool:
        """Return whether nothing but space is left."""
        self._skip()
        return self.at >= len(self.data)

    def command(self) -> str | None:
        """Return the next command letter, or None when a number comes next."""
        self._skip()
        if self.at < len(self.data) and self.data[self.at].isalpha():
            self.at += 1
            return self.data[self.at - 1]
        return None

    def number(self) -> float:
        """Return the next number."""
        self._skip()
        match = re.compile(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?").match(
            self.data, self.at
        )
        if not match:
            msg = f"a number expected at {self.at}"
            raise ValueError(msg)
        self.at = match.end()
        return float(match.group())

    def flag(self) -> bool:
        """Return the next flag of an arc: one digit, written without a space."""
        self._skip()
        if self.at >= len(self.data) or self.data[self.at] not in "01":
            msg = f"an arc flag expected at {self.at}"
            raise ValueError(msg)
        self.at += 1
        return self.data[self.at - 1] == "1"


def _arc_points(  # noqa: PLR0913  # pylint: disable=too-many-arguments,too-many-locals
    start: tuple[float, float],
    end: tuple[float, float],
    radius_x: float,
    radius_y: float,
    rotation: float,
    *,
    large: bool,
    clockwise: bool,
) -> Iterator[tuple[float, float]]:
    """Return points along an arc of path data, as SVG works out its middle."""
    if start == end:
        return
    if radius_x == 0 or radius_y == 0:
        yield end
        return

    angle = math.radians(rotation)
    cos, sin = math.cos(angle), math.sin(angle)
    half_x, half_y = (start[0] - end[0]) / 2, (start[1] - end[1]) / 2
    x1 = cos * half_x + sin * half_y
    y1 = -sin * half_x + cos * half_y

    # A radius too small to reach is made just big enough, like SVG does.
    radius_x, radius_y = abs(radius_x), abs(radius_y)
    grow = x1**2 / radius_x**2 + y1**2 / radius_y**2
    if grow > 1:
        radius_x *= math.sqrt(grow)
        radius_y *= math.sqrt(grow)

    top = radius_x**2 * radius_y**2 - radius_x**2 * y1**2 - radius_y**2 * x1**2
    bottom = radius_x**2 * y1**2 + radius_y**2 * x1**2
    factor = math.sqrt(max(0.0, top / bottom))
    if large == clockwise:
        factor = -factor
    center_x1 = factor * radius_x * y1 / radius_y
    center_y1 = -factor * radius_y * x1 / radius_x
    center = (
        cos * center_x1 - sin * center_y1 + (start[0] + end[0]) / 2,
        sin * center_x1 + cos * center_y1 + (start[1] + end[1]) / 2,
    )

    first = math.atan2((y1 - center_y1) / radius_y, (x1 - center_x1) / radius_x)
    last = math.atan2((-y1 - center_y1) / radius_y, (-x1 - center_x1) / radius_x)
    sweep = last - first
    if clockwise and sweep < 0:
        sweep += math.tau
    elif not clockwise and sweep > 0:
        sweep -= math.tau

    steps = 32
    for step in range(1, steps + 1):
        theta = first + sweep * step / steps
        x = radius_x * math.cos(theta)
        y = radius_y * math.sin(theta)
        yield (cos * x - sin * y + center[0], sin * x + cos * y + center[1])


def _curve_points(
    points: list[tuple[float, float]],
) -> Iterator[tuple[float, float]]:
    """Return points along a Bézier curve of any degree, after its start."""
    steps = 16
    for step in range(1, steps + 1):
        t = step / steps
        level = points
        while len(level) > 1:
            level = [
                (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
                for a, b in itertools.pairwise(level)
            ]
        yield level[0]


def path_points(  # noqa: C901, PLR0912, PLR0915  # pylint: disable=too-many-branches,too-many-locals,too-many-statements
    data: str,
) -> list[tuple[float, float]]:
    """Return points along every part of path data, curves and arcs too.

    Close enough to say where a drawing goes: each curve and arc is walked
    in small steps, so its bulge is in there, not only where it ends.
    """
    # Without a move first, a browser draws none of it.
    if data.strip() and not data.lstrip().startswith(("M", "m")):
        msg = "path data starts with a draw, not a move"
        raise ValueError(msg)

    reader = _PathReader(data)
    points: list[tuple[float, float]] = []
    current = start = (0.0, 0.0)
    # The last control point, for the smooth curves that mirror it. Only
    # read right after a curve of the same kind, which sets it.
    control = (0.0, 0.0)
    command: str | None = None
    previous = ""

    while not reader.done():
        command = reader.command() or command
        if command is None:
            msg = "path data starts without a command"
            raise ValueError(msg)
        relative = command.islower()
        letter = command.upper()
        base = current if relative else (0.0, 0.0)

        def point(base: tuple[float, float] = base) -> tuple[float, float]:
            return (base[0] + reader.number(), base[1] + reader.number())

        if letter == "Z":
            current = start
            points.append(current)
            previous = letter
            # A Z takes no numbers, so a number after it needs a new command.
            command = None
            continue
        if letter == "M":
            current = start = point()
            points.append(current)
            # Numbers after the first pair of a move are lines.
            command = "l" if relative else "L"
        elif letter == "L":
            current = point()
            points.append(current)
        elif letter == "H":
            current = (base[0] + reader.number(), current[1])
            points.append(current)
        elif letter == "V":
            current = (current[0], base[1] + reader.number())
            points.append(current)
        elif letter in "CSQT":
            if letter in "ST":
                follows = previous in ("CS" if letter == "S" else "QT")
                mirror = control if follows else current
                mirrored = (2 * current[0] - mirror[0], 2 * current[1] - mirror[1])
                given = [point()] if letter == "S" else []
                controls = [mirrored, *given]
            else:
                controls = [point() for _ in range(2 if letter == "C" else 1)]
            end = point()
            points.extend(_curve_points([current, *controls, end]))
            control = controls[-1]
            current = end
        elif letter == "A":
            radius_x, radius_y, rotation = (reader.number() for _ in range(3))
            large, clockwise = reader.flag(), reader.flag()
            end = point()
            points.extend(
                _arc_points(
                    current,
                    end,
                    radius_x,
                    radius_y,
                    rotation,
                    large=large,
                    clockwise=clockwise,
                )
            )
            current = end
        else:
            msg = f"unknown command {command}"
            raise ValueError(msg)
        previous = letter

    return points


def _local(tag: str) -> str:
    """Return the name of an element without its namespace."""
    return tag.rsplit("}", 1)[-1]


def _words(element: ET.Element | None) -> tuple[str, ...]:
    """Return the words of a list in the file, split on commas."""
    if element is None or not element.text:
        return ()
    return tuple(word.strip() for word in element.text.split(",") if word.strip())


def _check_name(name: str, ghost: frozenset[str], mdi: frozenset[str]) -> list[str]:
    """Return what is wrong with the name of a drawing."""
    if not NAME.match(name):
        return ["the name is not lower case words with hyphens"]
    if name in ghost:
        return ["the ghost has an icon by that name"]
    if name in mdi:
        return [f"Material Design Icons {MDI_VERSION} has an icon by that name"]
    return []


def _check_path(data: str) -> list[str]:
    """Return what is wrong with where a path goes."""
    try:
        points = path_points(data)
    except ValueError as error:
        return [f"the path cannot be read: {error}"]
    if not points:
        return ["the path draws nothing"]

    low, high = LIVE[0] - TOLERANCE, LIVE[1] + TOLERANCE
    left = min(x for x, _ in points)
    top = min(y for _, y in points)
    right = max(x for x, _ in points)
    bottom = max(y for _, y in points)
    if left < low or top < low or right > high or bottom > high:
        return [
            (
                f"the path reaches from {left:.2f},{top:.2f} "
                f"to {right:.2f},{bottom:.2f}, outside {low:g} to {high:g}"
            )
        ]
    return []


def _read_words(
    svg: ET.Element,
) -> tuple[str, tuple[str, ...], tuple[str, ...], list[str]]:
    """Return the group, keywords and neighbours of a drawing, and what is off."""
    keywords = _words(svg.find(f".//{{{SVG_NAMESPACE}}}keywords"))
    next_to = _words(svg.find(f".//{{{SVG_NAMESPACE}}}next-to"))
    found = svg.find(f".//{{{SVG_NAMESPACE}}}group")
    group = (found.text or "").strip() if found is not None else ""

    problems = []
    if group not in GROUPS:
        problems.append(
            f"the group is {group or 'missing'}: the website files an icon "
            f"under one of {', '.join(GROUPS)}"
        )
    if not keywords:
        problems.append("no keywords: the picker finds an icon by them")
    if not next_to:
        problems.append("nothing to stand next to on the contact sheet")
    problems += [
        f"next to {neighbour}, which is not in mdi/"
        for neighbour in next_to
        if mdi_path(neighbour) is None
    ]
    return group, keywords, next_to, problems


def _read_elements(svg: ET.Element) -> tuple[list[ET.Element], list[str]]:
    """Return the paths of a drawing, and what else is in it that may not be."""
    paths = []
    problems = []
    for element in svg.iter():
        tag = _local(element.tag)
        if element is not svg and tag not in WORDS_ONLY and tag != "path":
            problems.append(f"a <{tag}>: only one <path> draws")
        if tag == "path":
            paths.append(element)
        allowed = ATTRIBUTES.get(tag, frozenset())
        problems += [
            f"{_local(attribute)} is set: only the shape of the path ships"
            for attribute in element.attrib
            if attribute not in allowed
        ]
    return paths, problems


def read_drawing(file: Path, ghost: frozenset[str], mdi: frozenset[str]) -> Drawing:
    """Read one SVG file of this folder, and what is wrong with it."""
    name = file.stem
    problems = _check_name(name, ghost, mdi)

    try:
        svg = ET.parse(file).getroot()  # noqa: S314
    except ET.ParseError as error:
        return Drawing(name, "", (), (), "", (*problems, f"not an SVG file: {error}"))

    if svg.get("viewBox") != f"0 0 {BOX} {BOX}":
        problems.append(f'the viewBox is not "0 0 {BOX} {BOX}"')

    paths, wrong = _read_elements(svg)
    problems += wrong
    if len(paths) != 1:
        problems.append(f"{len(paths)} paths: a drawing is exactly one")

    path = paths[0].get("d", "") if paths else ""
    if paths:
        problems += _check_path(path)

    group, keywords, next_to, missing = _read_words(svg)
    problems += missing

    return Drawing(
        name, group, keywords, next_to, " ".join(path.split()), tuple(problems)
    )


def drawings() -> list[Drawing]:
    """Return every drawing of this folder, by name."""
    ghost = frozenset(icon.name for icon in ghost_icons())
    mdi = mdi_names()
    return [
        read_drawing(file, ghost, mdi)
        for file in sorted(HERE.glob("*.svg"))
        if file != SHEET
    ]


GENERATED = (
    "Generated by design/icons/icons.py from the ghost and the drawings in "
    "design/icons. Do not edit by hand: change those and run it."
)


def _keywords_json(keywords: tuple[str, ...]) -> str:
    """Return the keywords of an icon the way Prettier lays them out."""
    line = f'      "keywords": {json.dumps(list(keywords))}'
    # Prettier keeps a list on one line while it fits in 80 characters.
    if len(line) <= 80:  # noqa: PLR2004
        return line
    words = ",\n".join(f"        {json.dumps(word)}" for word in keywords)
    return f'      "keywords": [\n{words}\n      ]'


def _sheet(drawn: list[Drawing]) -> str:  # pylint: disable=too-many-locals
    """Return the contact sheet: every drawing in a row with its neighbours.

    The drawing sits in the middle of its row, unmarked: the test is
    whether it can be picked out. The line above the row names them in
    order, the drawing in bold, for after.
    """
    sizes = (24, 48)
    gap = 16
    margin = 24
    label = 20
    # Wide enough for the row at 48 pixels, and for the names above it, at
    # about 6 pixels a letter.
    panel_width = 2 * margin + max(
        max(
            (len(drawing.next_to) + 1) * (sizes[-1] + gap),
            6 * (len(drawing.name) + sum(len(name) + 1 for name in drawing.next_to)),
        )
        for drawing in drawn
    )
    row_height = label + sizes[0] + gap + sizes[1] + 2 * gap

    # Each path once, used wherever it shows.
    used: dict[str, str] = {}
    rows = []
    for drawing in drawn:
        neighbours = list(drawing.next_to)
        middle = len(neighbours) // 2
        row = [*neighbours[:middle], drawing.name, *neighbours[middle:]]
        for name in row:
            used.setdefault(
                name,
                drawing.path if name == drawing.name else (mdi_path(name) or ""),
            )
        rows.append(row)

    defs = "\n".join(
        f'    <path id="{name}" d="{path}"/>' for name, path in sorted(used.items())
    )
    parts = []
    for column, (ink, paper) in enumerate(THEMES):
        left = column * panel_width
        parts.append(
            f'  <rect x="{left}" y="0" width="{panel_width}" '
            f'height="{margin + len(rows) * row_height}" fill="{paper}"/>'
        )
        for index, (drawing, row) in enumerate(zip(drawn, rows, strict=True)):
            top = margin + index * row_height
            names = " ".join(
                f'<tspan font-weight="bold">{name}</tspan>'
                if name == drawing.name
                else name
                for name in row
            )
            parts.append(
                f'  <text x="{left + margin}" y="{top + 12}" fill="{ink}" '
                f'font-family="sans-serif" font-size="11">{names}</text>'
            )
            y = top + label
            for size in sizes:
                for position, name in enumerate(row):
                    x = left + margin + position * (size + gap)
                    parts.append(
                        f'  <svg x="{x}" y="{y}" width="{size}" height="{size}" '
                        f'viewBox="0 0 24 24"><use href="#{name}" fill="{ink}"/></svg>'
                    )
                y += size + gap

    width = 2 * panel_width
    height = margin + len(rows) * row_height
    body = "\n".join(parts)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" '
        f'viewBox="0 0 {width} {height}">\n'
        f"  <!-- {GENERATED} -->\n"
        f"  <defs>\n{defs}\n  </defs>\n{body}\n</svg>\n"
    )


def _group_order(group: str) -> int:
    """Return where a group goes, and a group the lint turns down last."""
    return GROUPS.index(group) if group in GROUPS else len(GROUPS)


def _browser(drawn: list[Drawing]) -> str:
    """Return what the icon browser on the website shows: the drawings.

    By group, in the order of `GROUPS`, and by name in a group. One icon a
    line, so a diff shows which one changed, and no spaces a browser would
    download for nothing.
    """
    ordered = sorted(
        drawn, key=lambda drawing: (_group_order(drawing.group), drawing.name)
    )
    compact = {"separators": (",", ":"), "ensure_ascii": False}
    icons = ",\n".join(
        "    "
        + json.dumps(
            {
                "name": drawing.name,
                "group": drawing.group,
                "keywords": list(drawing.keywords),
                "next_to": list(drawing.next_to),
                "path": drawing.path,
            },
            **compact,
        )
        for drawing in ordered
    )
    neighbours = sorted({name for drawing in drawn for name in drawing.next_to})
    paths = ",\n".join(
        f"    {json.dumps(name)}:{json.dumps(mdi_path(name))}" for name in neighbours
    )
    return (
        f'{{\n  "_generated":{json.dumps(GENERATED)},\n'
        f'  "groups":{json.dumps(list(GROUPS), **compact)},\n'
        f'  "icons":[\n{icons}\n  ],\n'
        f'  "neighbours":{{\n{paths}\n  }}\n}}\n'
    )


def outputs() -> dict[Path, str]:
    """Return every file the icons are written to, with what goes in it."""
    drawn = drawings()
    icons = ghost_icons() + [
        Icon(drawing.name, drawing.keywords, drawing.path) for drawing in drawn
    ]

    # Laid out the way Prettier lays out JSON, which checks it.
    entries = ",\n".join(
        "    {\n"
        f'      "name": {json.dumps(icon.name)},\n'
        f"{_keywords_json(icon.keywords)}\n"
        "    }"
        for icon in icons
    )
    names = (
        f'{{\n  "_generated": {json.dumps(GENERATED)},\n'
        f'  "icons": [\n{entries}\n  ]\n}}\n'
    )

    # Nothing but names and paths: the bundle looks a name up in there as is.
    paths = {icon.name: icon.path for icon in icons}
    pictures = {
        PICTURES / f"{name}.svg": (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" '
            f'width="48" height="48" fill="{PICTURE_COLOR}"><path d="{path}"/></svg>\n'
        )
        for name, path in paths.items()
    }
    return {
        NAMES: names,
        PATHS: json.dumps(paths, indent=2) + "\n",
        # One string an icon, not a list: a translator gives a language the
        # words it searches with, as many as it needs, not one for each
        # English one.
        KEYWORDS: json.dumps(
            {icon.name: ", ".join(icon.keywords) for icon in icons},
            indent=2,
            ensure_ascii=False,
        )
        + "\n",
        BROWSER: _browser(drawn),
        SHEET: _sheet(drawn),
    } | pictures


def write() -> None:
    """Write the icons where the bundle, the repairs and the website read them."""
    broken = [drawing for drawing in drawings() if drawing.problems]
    if broken:
        for drawing in broken:
            for problem in drawing.problems:
                print(f"{drawing.name}.svg: {problem}")  # noqa: T201
        sys.exit(1)

    outputs_by_path = outputs()

    # A picture of an icon no longer made goes, or the website keeps it.
    if PICTURES.is_dir():
        for picture in PICTURES.iterdir():
            if picture not in outputs_by_path:
                picture.unlink()

    for path, content in outputs_by_path.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
        print(f"Wrote {path.relative_to(ROOT)}")  # noqa: T201


def _fetch(url: str) -> bytes:
    """Return a file of the Material Design Icons package."""
    with urllib.request.urlopen(url, timeout=30) as response:  # noqa: S310
        return response.read()


def fetch_mdi(names: list[str]) -> None:
    """Copy Material Design Icons into `mdi/`, or the list of names without any."""
    MDI.mkdir(exist_ok=True)
    if not names:
        meta = json.loads(_fetch(f"{MDI_PACKAGE}/meta.json"))
        every = {icon["name"] for icon in meta}
        every |= {alias for icon in meta for alias in icon["aliases"]}
        MDI_NAMES.write_text("\n".join(sorted(every)) + "\n", encoding="utf-8")
        print(f"Wrote {MDI_NAMES.relative_to(ROOT)}")  # noqa: T201
        return

    for name in names:
        file = MDI / f"{name}.svg"
        # Ending in a line break, as every file here does.
        file.write_bytes(_fetch(f"{MDI_PACKAGE}/svg/{name}.svg").rstrip() + b"\n")
        print(f"Wrote {file.relative_to(ROOT)}")  # noqa: T201


def _number(value: float) -> str:
    """Return a coordinate, two decimals at most, nothing extra."""
    text = f"{value:.2f}".rstrip("0").rstrip(".")
    return "0" if text == "-0" else text


def _path_data(path: Any) -> str:
    """Return a skia-pathops path as short path data.

    Read verb by verb, not by segment: a run of quadratic curves comes out
    of the segments with the points between them left out, which path data
    has no way to say.
    """
    parts = []
    current = start = ("0", "0")
    for verb, points in path:
        rounded = [(_number(x), _number(y)) for x, y in points]
        if verb.name == "CLOSE":
            parts.append("Z")
            current = start
            continue
        if verb.name == "MOVE":
            start = rounded[0]
            parts.append(f"M{rounded[0][0]} {rounded[0][1]}")
        elif verb.name == "LINE" and rounded[0][1] == current[1]:
            parts.append(f"H{rounded[0][0]}")
        elif verb.name == "LINE" and rounded[0][0] == current[0]:
            parts.append(f"V{rounded[0][1]}")
        else:
            letter = {"LINE": "L", "CUBIC": "C", "QUAD": "Q"}[verb.name]
            parts.append(letter + " ".join(f"{x} {y}" for x, y in rounded))
        current = rounded[-1]
    return "".join(parts)


def _polygon(pathops: ModuleType, *points: tuple[float, float]) -> Any:
    """Return a closed polygon as a skia-pathops path."""
    shape = pathops.Path()
    shape.moveTo(*points[0])
    for point in points[1:]:
        shape.lineTo(*point)
    shape.close()
    return shape


def _side(pathops: ModuleType, low: float, high: float) -> Any:
    """Return where x - y lies between two numbers, far enough out for the grid."""
    return _polygon(
        pathops, (-8, -8 - low), (32, 32 - low), (32, 32 - high), (-8, -8 - high)
    )


def _without_needles(pathops: ModuleType, cut: Any) -> Any:
    """Return a cut drawing without the needles the gap left on its far side."""
    op = pathops.PathOp
    radius = NEEDLE / 2

    def rim(shape: Any) -> Any:
        # A band as wide as a needle along every edge. Stroking works in place.
        band = pathops.Path(shape)
        band.stroke(
            2 * radius, pathops.LineCap.BUTT_CAP, pathops.LineJoin.ROUND_JOIN, 4
        )
        # Round joins come out as conics, which the boolean operations
        # do not take.
        band.convertConicsToQuads()
        return band

    # An opening: shrink by the radius and grow back. What is thinner than
    # NEEDLE does not come back.
    shrunk = pathops.op(cut, rim(cut), op.DIFFERENCE)
    grown = pathops.op(shrunk, rim(shrunk), op.UNION)
    lost = pathops.op(cut, grown, op.DIFFERENCE)

    # Only what the gap made: a needle on the top right side of the gap,
    # touching it. On the other side the drawing runs into the slash, and a
    # point of the drawing away from the gap is drawn that way on purpose.
    edge = _side(pathops, GAP[1] - 0.01, GAP[1] + 0.05)
    for part in lost.contours:
        touches = pathops.op(part, edge, op.INTERSECTION)
        if abs(part.area) >= NEEDLE_AREA and len(touches):
            cut = pathops.op(cut, part, op.DIFFERENCE)
    return cut


def cut_off(data: str) -> str:
    """Return path data of the off twin of a drawing: the slash, and its gap.

    The drawing must fit the grid already. Crumbs and needles the gap leaves
    are dropped, the rest is the way Material Design Icons cuts it.
    """
    # Only here, so writing the set needs nothing but Python.
    # pylint: disable-next=import-error,import-outside-toplevel
    from fontTools.svgLib.path import parse_path  # noqa: PLC0415
    import pathops  # noqa: PLC0415  # pylint: disable=import-error,import-outside-toplevel

    drawing = pathops.Path()
    parse_path(data, drawing.getPen())
    drawing = pathops.simplify(drawing, fix_winding=True)

    cut = pathops.op(drawing, _side(pathops, *GAP), pathops.PathOp.DIFFERENCE)
    cut = _without_needles(pathops, cut)
    off = pathops.op(cut, _polygon(pathops, *SLASH), pathops.PathOp.UNION)

    # The cut leaves crumbs where an edge of the drawing ran close to the
    # gap: specks too small to see, but not to render as a smudge.
    return "".join(_path_data(part) for part in off.contours if abs(part.area) >= CRUMB)


def _metadata(keywords: str, next_to: str, group: str = "") -> str:
    """Return the words of a drawing, as they go in its file.

    Without a group, there is no line for one: the lint then asks for it.
    """
    group_line = f"    <group>{group}</group>\n" if group else ""
    return (
        "  <metadata>\n"
        f"    <keywords>{keywords}</keywords>\n"
        f"    <next-to>{next_to}</next-to>\n"
        f"{group_line}"
        "  </metadata>"
    )


def off_start(base: str) -> tuple[str, str]:
    """Return the path an off twin starts from, and the words it starts with.

    A drawing of this folder is a base Material Design Icons never drew. Its
    twin starts from that, with its keywords, its group and its neighbours:
    the base itself cannot stand next to it, it is not in `mdi/`.
    """
    own = HERE / f"{base}.svg"
    if own.is_file():
        drawing = read_drawing(own, frozenset(), frozenset())
        keywords = ", ".join((*drawing.keywords, "off"))
        return drawing.path, _metadata(
            keywords, ", ".join(drawing.next_to), drawing.group
        )

    if mdi_path(base) is None:
        fetch_mdi([base])
    data = mdi_path(base)
    assert data is not None  # noqa: S101
    return data, _metadata(f"{base.replace('-', ' ')}, off", base)


def derive_off(base: str) -> None:  # pylint: disable=too-many-locals
    """Start the off twin of a drawing: the slash, and its gap."""
    # Only here, so writing the set needs nothing but Python.
    # pylint: disable-next=import-error,import-outside-toplevel
    from fontTools.svgLib.path import parse_path  # noqa: PLC0415
    import pathops  # noqa: PLC0415  # pylint: disable=import-error,import-outside-toplevel

    data, metadata = off_start(base)

    # A few Material Design Icons go over the edge of the grid. Shrunk around
    # the middle until it fits, or the lint turns it down.
    drawing = pathops.Path()
    parse_path(data, drawing.getPen())
    left, top, right, bottom = drawing.bounds
    high = LIVE[1] + TOLERANCE
    reach = max(BOX / 2 - left, BOX / 2 - top, right - BOX / 2, bottom - BOX / 2)
    if reach > high - BOX / 2:
        scale = (high - BOX / 2) / reach
        shift = BOX / 2 * (1 - scale)
        drawing = drawing.transform(scale, 0, 0, scale, shift, shift)
        data = _path_data(drawing)
        shrunk = f"{base} goes over the edge, shrunk to {scale:.0%}: thinner lines"
        print(shrunk)  # noqa: T201

    path = cut_off(data)

    file = HERE / f"{base}-off.svg"
    # Started again, a drawing keeps the words somebody gave it.
    if file.is_file() and (
        found := re.search(
            r"  <metadata>.*</metadata>", file.read_text("utf-8"), re.DOTALL
        )
    ):
        metadata = found.group()
    file.write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">\n'
        f"{metadata}\n"
        f'  <path d="{path}"/>\n'
        "</svg>\n",
        encoding="utf-8",
    )
    print(f"Wrote {file.relative_to(ROOT)}: now look at it on the contact sheet")  # noqa: T201


def main(arguments: list[str]) -> None:
    """Write the set, or run one of the helpers for whoever draws."""
    match arguments:
        case []:
            write()
        case ["mdi", *wanted]:
            fetch_mdi(wanted)
        case ["off", *bases] if bases:
            for base in bases:
                derive_off(base)
        case _:
            print(__doc__)  # noqa: T201
            sys.exit(2)


if __name__ == "__main__":
    main(sys.argv[1:])
