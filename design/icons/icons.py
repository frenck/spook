# /// script
# requires-python = ">=3.13"
# dependencies = ["skia-pathops>=0.9", "fonttools>=4.60"]
# ///
"""Write the `spook:` icons: the ghost, and the icons Material Design Icons misses.

    python3 design/icons/icons.py

One writer for the whole set. The ghost is drawn in code, in
`design/spook/icons.py`. Every other icon is an SVG file in a folder of
its family here, like `lights/pendant-lights.svg`: one path, filled, on the
24 grid, named after the icon. The family is where it is listed, never part
of its name. `README.md` next to this says how to draw one.

Writes these, all generated, all committed. Every file is one family, one
batch or one icon, so two pull requests that draw different things do not
touch the same file:

    custom_components/spook/icon_sets/spook/<family>.json
        The names and their keywords. The dashboard bundle hands them to the
        icon picker, and Spook's repairs know the names from them.
    frontend/dashboard/src/icons/spook/<family>.json
        The path of each icon. The bundle cuts them in chunks when it builds.
    documentation/public/images/icons/spook/<name>.svg
        Each icon on its own, as a picture, for the ghost's table on the
        website, and for whatever else wants one.
    documentation/public/data/icons.json
        The drawings for the icon browser on the website: names, groups,
        keywords and paths, and the paths of the Material Design Icons each
        stands next to. One file, so the browser makes one request. The
        group of a drawing is its family. With each its twins, the name a
        person reads, and the popular icons of `popular.txt` the browser
        opens with.
    design/icons/keywords/en.json
        The keywords of every icon, in English, one line each: the source
        Weblate translates them from, into the other files next to it. The
        bundle and the website add the ones of the reader's language.
    design/icons/sheets/<batch>.svg
        The icons named in `sheets/<batch>.txt`, each between the Material
        Design Icons it stands next to, at 24 and 48 pixels, light and dark.
        What a review looks at.

Needs nothing but Python, and refuses to write while a drawing breaks a
rule. A test fails when what is committed is stale, or a drawing breaks one.

Helpers for whoever draws:

    python3 design/icons/icons.py have heat-pump-off lantern
        Says of each name whether it is taken: drawn here, on a branch of
        another drawing thread, by Material Design Icons, or by the ghost.
        Without names, it reads them from its input, one a line.
    python3 design/icons/icons.py sheet energy-2
        Lists the drawings changed since `origin/main` in
        `sheets/energy-2.txt`, and writes their contact sheet. Or the names
        after it, like `sheet energy-2 heat-pump-off`.
    python3 design/icons/icons.py mdi heat-pump air-conditioner
        Copies Material Design Icons into `mdi/`, to stand next to a
        drawing on the contact sheet, or to start one from. Without names,
        it fetches the list of every name and alias again.
    uv run design/icons/icons.py off air-and-heat/heat-pump
        Starts `air-and-heat/heat-pump-off.svg`: the Material Design Icon
        with the slash and its gap, the way Material Design Icons draws
        them. A drawing by that name goes first, for a base Material Design
        Icons never drew, and the twin goes in its family: `off
        pendant-lights` is enough. A start, not the end: look at it on the
        contact sheet. Needs skia-pathops, which `uv run` brings along.
    uv run design/icons/icons.py positions
        Draws every position of the covers in `COVERS` again, like
        `covers/window-shutter-30`, from their closed icon.

`mdi` and `off` fetch from the npm registry.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, replace
import functools
import importlib.util
import itertools
import json
import math
from pathlib import Path
import re
import subprocess
import sys
from typing import TYPE_CHECKING, Any
import urllib.request
import xml.etree.ElementTree as ET

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator
    from types import ModuleType

HERE = Path(__file__).parent
ROOT = HERE.parents[1]

NAMES = ROOT / "custom_components" / "spook" / "icon_sets" / "spook"
PATHS = ROOT / "frontend" / "dashboard" / "src" / "icons" / "spook"
PICTURES = ROOT / "documentation" / "public" / "images" / "icons" / "spook"
BROWSER = ROOT / "documentation" / "public" / "data" / "icons.json"
KEYWORDS = HERE / "keywords" / "en.json"
SHEETS = HERE / "sheets"
POPULAR = HERE / "popular.txt"
GHOST = ROOT / "design" / "spook" / "icons.py"

# The slash of an off icon, its gap and the fit to the grid: in the
# integration, where the panel's Compose cuts with the same code.
DRAWING = ROOT / "custom_components" / "spook" / "icons" / "drawing.py"

# The family of the ghost's icons, which are drawn in code, not in a folder.
GHOST_FAMILY = "ghost"

# Folders here that are not a family.
NOT_FAMILIES = frozenset({"mdi", "sheets", "__pycache__"})

# What a sheet is compared against, to find what a branch drew.
MAIN = "origin/main"

# Where the other drawing threads push, to tell a name somebody is drawing
# right now from one that is free.
BRANCHES = "refs/remotes/origin/frenck/icons-*"

# The Material Design Icons Home Assistant draws: the version its frontend
# pins, and what of it is kept here. `names.txt` is every name and alias of
# that version, one a line. The SVG files are the icons a drawing stands next
# to, or was started from.
MDI_VERSION = "7.4.47"
MDI = HERE / "mdi"
MDI_NAMES = MDI / "names.txt"
MDI_PACKAGE = f"https://cdn.jsdelivr.net/npm/@mdi/svg@{MDI_VERSION}"

# Logos the frontend draws under `mdi:` from its own code, not from the set.
# The same as `_FRONTEND_OWN_ICONS` in Spook's `icons/checking.py`.
FRONTEND_OWN_ICONS = frozenset(
    {"esphome", "home-assistant", "matter", "mqtt", "music-assistant"}
)

# The website's pictures are images, which take no colour from the page. The
# cyan Spook outlines himself with on light backgrounds holds on dark too.
PICTURE_COLOR = "#0e8393"


def _load_drawing() -> ModuleType:
    """Load the drawing of the integration, by its file: no package, no Home Assistant."""
    spec = importlib.util.spec_from_file_location("spook_icon_drawing", DRAWING)
    assert spec is not None  # noqa: S101
    assert spec.loader is not None  # noqa: S101
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# It imports nothing that does not come with Python, skia-pathops neither:
# whoever cuts hands that in.
drawing_module = _load_drawing()

# The grid, and the live area in it. See `icons/drawing.py`.
BOX = drawing_module.GRID
LIVE = drawing_module.LIVE
TOLERANCE = drawing_module.TOLERANCE

# The families, the folders a drawing goes in, in the order the icon browser
# on the website shows them as its groups. The website has a name for each
# in `documentation/locales/en.json`, under `icons.groups`.
GROUPS = (
    "lights",
    "switches",
    "air-and-heat",
    "covers",
    "security",
    "rooms",
    "furniture",
    "water",
    "outdoors",
    "pets",
    "vehicles",
    "power",
    "appliances",
    "cleaning",
    "media",
    "computing",
    "sensors",
    "measurements",
    "weather",
    "health",
    "workshop",
    "scenes",
    "home-assistant",
    "protocols",
)

# Twins are the drawings of one thing: its states, modes and positions, like
# `heat-pump-off`, `heat-pump-cool` and `heat-pump-alert`. The icon browser
# shows them side by side. A twin is a name with words at the end that say
# what state it is in. These always do.
STATES = frozenset(
    {
        "account",
        "alert",
        "arrow",
        "check",
        "clock",
        "closed",
        "closing",
        "cog",
        "down",
        "edit",
        "lock",
        "minus",
        "motion",
        "off",
        "open",
        "opening",
        "outline",
        "pause",
        "paused",
        "play",
        "plus",
        "question",
        "refresh",
        "remove",
        "stop",
        "sync",
        "up",
    }
)
# These say a mode, unless the drawing is a thing of its own: `heat-pump-fan`
# is a heat pump in its fan mode, `desk-fan` is a fan. A drawing that has its
# whole name as a keyword, like "desk fan", is a thing of its own.
MODES = frozenset(
    {
        "auto",
        "both",
        "boost",
        "charging",
        "cleaning",
        "cool",
        "defrost",
        "docked",
        "dry",
        "eco",
        "empty",
        "fan",
        "full",
        "heat",
        "high",
        "horizontal",
        "idle",
        "left",
        "low",
        "medium",
        "on",
        "percent",
        "quiet",
        "returning",
        "right",
        "sleep",
        "standby",
        "swing",
        "vertical",
    }
)

# How a word of a name is written in the name a person reads, where that is
# not the word with a capital: `ev-wallbox` is "EV wallbox".
SPELLINGS = {
    "1u": "1U",
    "2u": "2U",
    "3d": "3D",
    "ac": "AC",
    "am": "AM",
    "atv": "ATV",
    "au": "AU",
    "b": "B",
    "br": "BR",
    "c": "C",
    "ccs1": "CCS1",
    "ccs2": "CCS2",
    "cctv": "CCTV",
    "ch": "CH",
    "ch4": "CH4",
    "chp": "CHP",
    "cnc": "CNC",
    "co": "CO",
    "co2": "CO2",
    "cpap": "CPAP",
    "dab": "DAB",
    "dac": "DAC",
    "dali": "DALI",
    "dc": "DC",
    "de": "DE",
    "dhcp": "DHCP",
    "din": "DIN",
    "dj": "DJ",
    "dk": "DK",
    "dns": "DNS",
    "dsl": "DSL",
    "ec": "EC",
    "eu": "EU",
    "ev": "EV",
    "fm": "FM",
    "fr": "FR",
    "gpio": "GPIO",
    "h2": "H2",
    "h2s": "H2S",
    "hacs": "HACS",
    "hcho": "HCHO",
    "hdmi": "HDMI",
    "hvac": "HVAC",
    "ibc": "IBC",
    "iec": "IEC",
    "il": "IL",
    "iot": "IoT",
    "ir": "IR",
    "it": "IT",
    "jp": "JP",
    "knx": "KNX",
    "l1": "L1",
    "l2": "L2",
    "l3": "L3",
    "lan": "LAN",
    "led": "LED",
    "lora": "LoRa",
    "midi": "MIDI",
    "mr16": "MR16",
    "n2o": "N2O",
    "nas": "NAS",
    "nh3": "NH3",
    "no2": "NO2",
    "nox": "NOx",
    "nvme": "NVMe",
    "nvr": "NVR",
    "o2": "O2",
    "o3": "O3",
    "oled": "OLED",
    "orp": "ORP",
    "p1": "P1",
    "pc": "PC",
    "ph": "pH",
    "pm1": "PM1",
    "pm10": "PM10",
    "pm2": "PM2",
    "pm4": "PM4",
    "poe": "PoE",
    "ptz": "PTZ",
    "rcd": "RCD",
    "rem": "REM",
    "rf": "RF",
    "rgb": "RGB",
    "rgbw": "RGBW",
    "rgbww": "RGBWW",
    "rv": "RV",
    "sd": "SD",
    "sfp": "SFP",
    "so2": "SO2",
    "ssd": "SSD",
    "tds": "TDS",
    "tv": "TV",
    "uk": "UK",
    "ups": "UPS",
    "us": "US",
    "usb": "USB",
    "uv": "UV",
    "vlan": "VLAN",
    "voc": "VOC",
    "vpn": "VPN",
    "vr": "VR",
    "vu": "VU",
    "wan": "WAN",
    "wifi": "Wi-Fi",
    "wled": "WLED",
    "xray": "X-ray",
    "za": "ZA",
}

# A number in a name from here up is a share, in percent: a position, or how
# full a thing is. Below it, a number counts, like a fan speed or candles.
SHARE_FROM = 10

NAME = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
SVG_NAMESPACE = "http://www.w3.org/2000/svg"

# What a drawing may hold apart from its path: nothing that draws.
# A `<group>` is read only to say it goes: the folder is the group now.
WORDS_ONLY = frozenset(
    {"title", "desc", "metadata", "keywords", "next-to", "same-as", "group"}
)
# The attributes a drawing may carry. Only the `d` of its path ships, so
# anything else that changes how it looks, like an opacity, a fill or a
# filter, would look one way here and another in Home Assistant.
ATTRIBUTES = {
    "svg": frozenset({"viewBox", "width", "height", "version"}),
    "path": frozenset({"d", "id"}),
}

# How a drawing is compared with the others, to catch two threads drawing
# the same thing under two names: what it fills, sampled twice a unit, and
# how many of those samples may differ for two drawings to count as the
# same. A speck: `fan-speed-5` and `fan-speed-6` are 14 apart.
SAMPLES = 2 * BOX
NEAR = 6

# The colours of the contact sheet: Home Assistant's text on its background,
# in the light theme and in the dark one.
THEMES = (("#212121", "#fafafa"), ("#e1e1e1", "#111111"))


@dataclass(frozen=True)
class Icon:
    """One icon of the set, as the bundle and the picker get it."""

    name: str
    family: str
    keywords: tuple[str, ...]
    path: str


@dataclass(frozen=True)
class Drawing:  # pylint: disable=too-many-instance-attributes
    """One SVG file of a family here, read."""

    name: str
    family: str
    keywords: tuple[str, ...]
    next_to: tuple[str, ...]
    # The drawings it is meant to look the same as, like a quarter that
    # looks like the step of ten it is closest to.
    same_as: tuple[str, ...]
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
        Icon(icon.name, GHOST_FAMILY, tuple(icon.keywords), icon.path())
        for icon in _load_ghost().ICONS
    ]


def mdi_names() -> frozenset[str]:
    """Return every name and alias of Material Design Icons, and the logos."""
    names = MDI_NAMES.read_text(encoding="utf-8").split()
    return frozenset(names) | FRONTEND_OWN_ICONS


def mdi_path(name: str) -> str | None:
    """Return the path of a Material Design Icon kept in `mdi/`, if it is."""
    return _svg_path(MDI / f"{name}.svg")


@functools.cache
def _svg_path(file: Path) -> str | None:
    """Return the path of an SVG file of one path, read once a run.

    A neighbour stands next to many drawings, and is read for every one.
    """
    if not file.is_file():
        return None
    path = ET.parse(file).getroot().find(f"{{{SVG_NAMESPACE}}}path")  # noqa: S314
    return None if path is None else path.get("d")


NUMBER = re.compile(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?")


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
        match = NUMBER.match(self.data, self.at)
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


def path_parts(data: str) -> list[list[tuple[float, float]]]:
    """Return points along each part of path data, curves and arcs too."""
    return [list(part) for part in _path_parts(data)]


# Read once a run: the lint and the comparison with the rest both walk it.
@functools.cache
def _path_parts(  # noqa: C901, PLR0912, PLR0915  # pylint: disable=too-many-branches,too-many-locals,too-many-statements
    data: str,
) -> tuple[tuple[tuple[float, float], ...], ...]:
    """Return points along each part of path data, curves and arcs too.

    Close enough to say where a drawing goes, and what it fills: each curve
    and arc is walked in small steps, so its bulge is in there, not only
    where it ends. A part starts at each move.
    """
    # Without a move first, a browser draws none of it.
    if data.strip() and not data.lstrip().startswith(("M", "m")):
        msg = "path data starts with a draw, not a move"
        raise ValueError(msg)

    reader = _PathReader(data)
    parts: list[list[tuple[float, float]]] = []
    drawing: list[tuple[float, float]] | None = None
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
            if drawing is not None:
                drawing.append(current)
            drawing = None
            previous = letter
            # A Z takes no numbers, so a number after it needs a new command.
            command = None
            continue

        # A draw right after a close starts a new part, where the closed
        # one started.
        if letter != "M" and drawing is None:
            drawing = [start]
            parts.append(drawing)

        if letter == "M":
            current = start = point()
            drawing = [current]
            parts.append(drawing)
            # Numbers after the first pair of a move are lines.
            command = "l" if relative else "L"
        elif letter == "L":
            current = point()
            drawing.append(current)
        elif letter == "H":
            current = (base[0] + reader.number(), current[1])
            drawing.append(current)
        elif letter == "V":
            current = (current[0], base[1] + reader.number())
            drawing.append(current)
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
            drawing.extend(_curve_points([current, *controls, end]))
            control = controls[-1]
            current = end
        elif letter == "A":
            radius_x, radius_y, rotation = (reader.number() for _ in range(3))
            large, clockwise = reader.flag(), reader.flag()
            end = point()
            drawing.extend(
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

    return tuple(tuple(part) for part in parts)


def path_points(data: str) -> list[tuple[float, float]]:
    """Return points along every part of path data, as one list."""
    return [point for part in _path_parts(data) for point in part]


def _spans(first: float, last: float) -> range:
    """Return the samples whose middle lies from one coordinate up to another."""
    return range(max(0, math.ceil(first - 0.5)), min(SAMPLES, math.ceil(last - 0.5)))


def _crossings(data: str) -> list[list[tuple[float, int]]]:
    """Return, for each row of samples, where it crosses an edge, and which way.

    Through the middle of the row. Only the rows an edge spans are looked
    at, so a run stays quick at thousands of drawings.
    """
    scale = SAMPLES / BOX
    crossings: list[list[tuple[float, int]]] = [[] for _ in range(SAMPLES)]
    for part in _path_parts(data):
        points = [(x * scale, y * scale) for x, y in part]
        # An open part is closed, the way it fills.
        for (x0, y0), (x1, y1) in zip(points, points[1:] + points[:1], strict=True):
            if y0 == y1:
                continue
            direction = 1 if y1 > y0 else -1
            for row in _spans(min(y0, y1), max(y0, y1)):
                middle = row + 0.5
                crossings[row].append(
                    (x0 + (x1 - x0) * (middle - y0) / (y1 - y0), direction)
                )
    return crossings


def coverage(data: str) -> int:
    """Return what a path fills, one bit per sample, SAMPLES by SAMPLES.

    A sample counts when its middle is inside, by the nonzero rule, the way
    the browser fills it. Coarse on purpose: two drawings a speck apart look
    the same at the size Home Assistant shows them.
    """
    bits = 0
    for row, found in enumerate(_crossings(data)):
        found.sort()
        winding = 0
        for (x, direction), (next_x, _) in itertools.pairwise(found):
            winding += direction
            if winding:
                for column in _spans(x, next_x):
                    bits |= 1 << (row * SAMPLES + column)
    return bits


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
) -> tuple[tuple[str, ...], tuple[str, ...], tuple[str, ...], list[str]]:
    """Return the keywords, neighbours and look-alikes of a drawing, and what is off."""
    keywords = _words(svg.find(f".//{{{SVG_NAMESPACE}}}keywords"))
    next_to = _words(svg.find(f".//{{{SVG_NAMESPACE}}}next-to"))
    same_as = _words(svg.find(f".//{{{SVG_NAMESPACE}}}same-as"))

    problems = []
    if svg.find(f".//{{{SVG_NAMESPACE}}}group") is not None:
        problems.append("a <group>: the family folder is the group now, remove it")
    if not keywords:
        problems.append("no keywords: the picker finds an icon by them")
    if not next_to:
        problems.append("nothing to stand next to on the contact sheet")
    problems += [
        f"next to {neighbour}, which is not in mdi/"
        for neighbour in next_to
        if mdi_path(neighbour) is None
    ]
    return keywords, next_to, same_as, problems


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
    """Read one SVG file, and what is wrong with it on its own."""
    name = file.stem
    family = file.parent.name
    problems = _check_name(name, ghost, mdi)

    try:
        svg = ET.parse(file).getroot()  # noqa: S314
    except ET.ParseError as error:
        return Drawing(
            name, family, (), (), (), "", (*problems, f"not an SVG file: {error}")
        )

    if svg.get("viewBox") != f"0 0 {BOX} {BOX}":
        problems.append(f'the viewBox is not "0 0 {BOX} {BOX}"')

    paths, wrong = _read_elements(svg)
    problems += wrong
    if len(paths) != 1:
        problems.append(f"{len(paths)} paths: a drawing is exactly one")

    path = paths[0].get("d", "") if paths else ""
    if paths:
        problems += _check_path(path)

    keywords, next_to, same_as, missing = _read_words(svg)
    problems += missing

    return Drawing(
        name,
        family,
        keywords,
        next_to,
        same_as,
        " ".join(path.split()),
        tuple(problems),
    )


def _family_problem(file: Path) -> str | None:
    """Return what is wrong with the folder a drawing is in."""
    if file.parent == HERE:
        if file.name == "contact-sheet.svg":
            return (
                "the contact sheet is one per batch now, in sheets/: "
                "git rm design/icons/contact-sheet.svg"
            )
        return (
            "not in a family: git mv "
            f"design/icons/{file.name} design/icons/<family>/{file.name}, "
            "the family its <group> said"
        )
    family = file.parent.name
    if family not in GROUPS:
        return (
            f"in {family}/, which is not a family: one of {', '.join(GROUPS)}. "
            "A new one goes in GROUPS, with a name in documentation/locales/en.json"
        )
    return None


def _drawing_files() -> list[Path]:
    """Return every SVG file that is a drawing, or was meant to be one."""
    files = [
        file for file in HERE.glob("*/*.svg") if file.parent.name not in NOT_FAMILIES
    ]
    # Left in the folder itself, from before there were families.
    files += HERE.glob("*.svg")
    return sorted(files, key=lambda file: (file.stem, file.parent.name))


def drawings() -> list[Drawing]:
    """Return every drawing, by name, with what is wrong with it.

    On its own, and next to the rest of the set: a name drawn twice, two
    drawings that fill the same, or that a search cannot tell apart.
    """
    ghost = frozenset(icon.name for icon in ghost_icons())
    mdi = mdi_names()

    drawn = []
    for file in _drawing_files():
        drawing = read_drawing(file, ghost, mdi)
        if problem := _family_problem(file):
            # Left in the folder itself, it is in no family yet.
            family = "" if file.parent == HERE else drawing.family
            drawing = replace(
                drawing, family=family, problems=(*drawing.problems, problem)
            )
        drawn.append(drawing)

    found = _set_problems(drawn)
    return [
        replace(drawing, problems=(*drawing.problems, *found[drawing.name]))
        if found[drawing.name]
        else drawing
        for drawing in drawn
    ]


def _coverages(drawn: Iterable[Drawing]) -> dict[str, int]:
    """Return what each drawing fills, and each Material Design Icon in `mdi/`.

    Material Design Icons by `mdi:` and their name. A path that cannot be
    read is left out: its own lint says so already.
    """
    paths = {drawing.name: drawing.path for drawing in drawn}
    paths |= {f"mdi:{file.stem}": _svg_path(file) or "" for file in MDI.glob("*.svg")}

    found = {}
    for name, path in paths.items():
        try:
            found[name] = coverage(path)
        except ValueError:
            continue
    return found


def _alike(coverages: dict[str, int]) -> Iterator[tuple[str, str]]:
    """Return each two that fill the same, give or take NEAR samples.

    Two drawings that far apart fill nearly as many samples, so only those
    are compared: sorted by how many they fill, each against the few next
    to it. Not each against each, which at 2,500 drawings is three million.
    """
    filled = sorted(coverages.items(), key=lambda item: item[1].bit_count())
    counts = [bits.bit_count() for _, bits in filled]
    for index, (name, bits) in enumerate(filled):
        for other_index in range(index + 1, len(filled)):
            if counts[other_index] > counts[index] + NEAR:
                break
            other, other_bits = filled[other_index]
            if (bits ^ other_bits).bit_count() <= NEAR:
                yield name, other


def _names_drawn_twice(drawn: list[Drawing], found: dict[str, list[str]]) -> None:
    """Add a problem to each name drawn in more than one family."""
    families = defaultdict(list)
    for drawing in drawn:
        families[drawing.name].append(drawing.family)
    for name, where in families.items():
        if len(where) > 1:
            folders = ", ".join(family or "no family" for family in where)
            found[name].append(f"drawn in {folders}: a name is drawn once")


def _drawn_alike(drawn: list[Drawing], found: dict[str, list[str]]) -> None:
    """Add a problem to each drawing that fills the same as another.

    Unless one says in `<same-as>` that it is meant to. A drawing that fills
    the same as a Material Design Icon is never meant to.
    """
    by_name = {drawing.name: drawing for drawing in drawn}
    coverages = _coverages(drawn)

    meant = set()
    for one, two in _alike(coverages):
        if one.startswith("mdi:") and two.startswith("mdi:"):
            continue
        if one.startswith("mdi:") or two.startswith("mdi:"):
            ours, theirs = (two, one) if one.startswith("mdi:") else (one, two)
            found[ours].append(
                f"draws the same as {theirs}: give that one a keyword instead"
            )
            continue
        if two in by_name[one].same_as or one in by_name[two].same_as:
            meant |= {(one, two), (two, one)}
            continue
        for name, other in ((one, two), (two, one)):
            found[name].append(
                f"draws the same as spook:{other}: one of them goes, or the one "
                "meant to look like the other says so in <same-as>"
            )

    for drawing in drawn:
        for other in drawing.same_as:
            if other not in by_name:
                found[drawing.name].append(f"same as {other}, which is not drawn")
            elif (drawing.name, other) not in meant and drawing.name in coverages:
                found[drawing.name].append(f"same as {other}, but draws differently")


def _searched_alike(drawn: list[Drawing], found: dict[str, list[str]]) -> None:
    """Add a problem to each drawing with the keywords of another, in any order."""
    keywords = defaultdict(list)
    for drawing in drawn:
        if drawing.keywords:
            keywords[frozenset(drawing.keywords)].append(drawing.name)

    for names in keywords.values():
        if len(names) < 2:  # noqa: PLR2004
            continue
        for name in names:
            others = ", ".join(other for other in names if other != name)
            found[name].append(
                f"the same keywords as {others}: a search cannot tell them apart"
            )


def _set_problems(drawn: list[Drawing]) -> dict[str, list[str]]:
    """Return what is wrong with each drawing next to the rest of the set."""
    found: dict[str, list[str]] = defaultdict(list)
    _names_drawn_twice(drawn, found)
    _drawn_alike(drawn, found)
    _searched_alike(drawn, found)
    return found


GENERATED = (
    "Generated by design/icons/icons.py from the ghost and the drawings in "
    "design/icons. Do not edit by hand: change those and run it."
)


def _one_a_line(entries: Iterable[tuple[str, Any]]) -> str:
    """Return a family as JSON, one icon a line, the notice last.

    Sorted, and nothing but the notice on the last line: two pull requests
    that add different icons to a family change different lines, and git
    puts them together by itself.
    """
    lines = [f"  {json.dumps(key)}: {json.dumps(value)}," for key, value in entries]
    lines.append(f'  "_generated": {json.dumps(GENERATED)}')
    return "{\n" + "\n".join(lines) + "\n}\n"


def batches() -> dict[str, list[str]]:
    """Return the names on each contact sheet, by batch."""
    return {
        file.stem: [
            line.strip()
            for line in file.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        for file in sorted(SHEETS.glob("*.txt"))
    }


def batch_problems(drawn: list[Drawing]) -> list[str]:
    """Return what is wrong with the lists of the contact sheets."""
    names = {drawing.name for drawing in drawn}
    problems = []
    for batch, listed in batches().items():
        if not listed:
            problems.append(f"sheets/{batch}.txt: lists nothing")
        problems += [
            f"sheets/{batch}.txt: {name} is not drawn"
            for name in listed
            if name not in names
        ]
    return problems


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


def popular() -> list[str]:
    """Return the icons the browser opens with, in the order it shows them.

    Picked by hand, one a line in `popular.txt`: what the set is for. A line
    that starts with `#` says why, and is skipped.
    """
    return [
        line.strip()
        for line in POPULAR.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    ]


def popular_problems(drawn: list[Drawing]) -> list[str]:
    """Return what is wrong with the list of popular icons."""
    names = {drawing.name for drawing in drawn}
    listed = popular()

    problems = [
        f"popular.txt: {name} is not drawn" for name in listed if name not in names
    ]
    problems += [
        f"popular.txt: {name} is listed twice"
        for name in sorted({name for name in listed if listed.count(name) > 1})
    ]
    return problems


def _phrase(name: str) -> str:
    """Return a name the way a keyword says it: `heat-pump` is "heat pump"."""
    return name.replace("-", " ")


def _without_states(drawing: Drawing, known: frozenset[str]) -> str:
    """Return the name of a drawing without the words that say its state.

    Word by word from the end, and no further than a name that is drawn,
    here or by Material Design Icons: `heat-pump-off-outline` is
    `heat-pump-off`, which is a twin of `heat-pump` in turn.
    """
    own_thing = _phrase(drawing.name) in drawing.keywords
    words = drawing.name.split("-")

    while len(words) > 1:
        last = words[-1]
        is_state = last.isdigit() or last in STATES
        if not is_state and (own_thing or last not in MODES):
            break

        words = words[:-1]
        if "-".join(words) in known:
            break

    return "-".join(words)


def _kind_of(words: str, drawing: Drawing, known: frozenset[str]) -> str | None:
    """Return the longest drawn name a name starts with, if the drawing says so.

    `washing-machine-cotton` is a kind of `washing-machine`: it starts with
    that name, and has "washing machine" as a keyword. `food-dehydrator` is
    no kind of `food`, it lacks the keyword.
    """
    parts = words.split("-")
    for length in range(len(parts) - 1, 0, -1):
        prefix = "-".join(parts[:length])
        if prefix in known and _phrase(prefix) in drawing.keywords:
            return prefix
    return None


def _twin_parents(
    drawn: list[Drawing], known: frozenset[str]
) -> dict[str, tuple[str | None, bool]]:
    """Return what each drawing is a twin of, and whether by a state of it."""
    family_of = {drawing.name: drawing.family for drawing in drawn}

    parents: dict[str, tuple[str | None, bool]] = {}
    # A name without its states that is drawn nowhere, like `fan-speed` of
    # `fan-speed-4`: a thing when more drawings share it.
    undrawn: dict[str, tuple[Drawing, str]] = {}
    for drawing in drawn:
        thing = _without_states(drawing, known)
        if thing == drawing.name:
            parents[drawing.name] = (_kind_of(thing, drawing, known), False)
        elif thing in known:
            parents[drawing.name] = (thing, True)
        else:
            undrawn[drawing.name] = (drawing, thing)

    sharing: dict[tuple[str, str], int] = defaultdict(int)
    for name, (_, thing) in undrawn.items():
        sharing[family_of[name], thing] += 1

    for name, (drawing, thing) in undrawn.items():
        if sharing[family_of[name], thing] > 1:
            parents[name] = (thing, True)
        else:
            parents[name] = (_kind_of(thing, drawing, known), False)
    return parents


def twins(drawn: list[Drawing]) -> dict[str, str]:
    """Return the thing each drawing is a twin of, by name.

    The thing is the name the drawings of one thing share, in a family:
    `heat-pump` for `heat-pump-off` and `heat-pump-cool`, whether `heat-pump`
    itself is drawn here or by Material Design Icons. A drawing that is no
    twin of anything is its own thing.

    Two steps. The words at the end that say a state go first, see
    `STATES` and `MODES`: `window-shutter-40` is a `window-shutter`. Without
    those, a drawing that starts with a drawn name and has it as a keyword is
    a kind of it: `washing-machine-cotton` is a `washing-machine`. A kind that
    has states of its own is a thing of its own: `window-shutter-hinged`, with
    `window-shutter-hinged-open`, is not lumped in with the roller shutter.
    """
    known = mdi_names() | {drawing.name for drawing in drawn}
    family_of = {drawing.name: drawing.family for drawing in drawn}
    parents = _twin_parents(drawn, known)

    heads = {
        (family_of[name], parent)
        for name, (parent, _) in parents.items()
        if parent is not None
    }

    @functools.cache
    def thing_of(name: str) -> str:
        parent, by_state = parents[name]
        if not by_state and (family_of[name], name) in heads:
            return name
        if parent is None:
            return name
        if family_of.get(parent) == family_of[name]:
            return thing_of(parent)
        return parent

    return {drawing.name: thing_of(drawing.name) for drawing in drawn}


def _spelled(word: str) -> str:
    """Return a word of a name the way it is written."""
    return SPELLINGS.get(word, word)


def _spelled_words(part: str) -> list[str]:
    """Return the words of a name, spelled, two numbers in a row as one."""
    spelled: list[str] = []
    for word in part.split("-"):
        if word.isdigit() and spelled and spelled[-1][-1].isdigit():
            spelled[-1] += f".{word}"
        else:
            spelled.append(_spelled(word))
    return spelled


def readable_name(name: str, thing: str) -> str:
    """Return the name a person reads for an icon: "Heat pump, off".

    The thing first, then what state it is in, both from the name: every
    icon has one, and it is the name that gets typed. A number from
    `SHARE_FROM` up is a share, like a position or how full it is: "Window
    shutter, 40%". Two numbers in a row are one, like the 5.1 of a surround
    set. English only: the website shows these on its English pages.
    """
    if thing != name and name.startswith(f"{thing}-"):
        state = name[len(thing) + 1 :]
    else:
        thing, state = name, ""

    thing_words = _spelled_words(thing)
    first = thing_words[0]
    thing_words[0] = first[:1].upper() + first[1:]
    text = " ".join(thing_words)
    if not state:
        return text

    state_words = [
        f"{word}%" if word.isdigit() and int(word) >= SHARE_FROM else word
        for word in _spelled_words(state)
    ]
    return f"{text}, {' '.join(state_words)}"


def _natural(name: str) -> list[tuple[int, int, str]]:
    """Return a name to sort by, its numbers as numbers: 10 after 9."""
    return [
        (0, int(word), "") if word.isdigit() else (1, 0, word)
        for word in name.split("-")
    ]


def _family_order(family: str) -> int:
    """Return where a family goes, and a family the lint turns down last."""
    return GROUPS.index(family) if family in GROUPS else len(GROUPS)


def _browser(drawn: list[Drawing]) -> str:
    """Return what the icon browser on the website shows: the drawings.

    By family, in the order of `GROUPS`, and in a family by the thing it is
    a twin of, so twins sit together: `heat-pump-off` next to
    `heat-pump-cool`, `window-shutter-10` before `window-shutter-20`. Each
    with the name a person reads, and the thing it is a twin of when it has
    twins. One icon a line, so a diff shows which one changed, and no spaces
    a browser would download for nothing.
    """
    thing_of = twins(drawn)
    size = defaultdict(int)
    for drawing in drawn:
        size[drawing.family, thing_of[drawing.name]] += 1

    ordered = sorted(
        drawn,
        key=lambda drawing: (
            _family_order(drawing.family),
            _natural(thing_of[drawing.name]),
            _natural(drawing.name),
        ),
    )
    compact = {"separators": (",", ":"), "ensure_ascii": False}

    def entry(drawing: Drawing) -> str:
        thing = thing_of[drawing.name]
        icon = {
            "name": drawing.name,
            "label": readable_name(drawing.name, thing),
            "group": drawing.family,
        }
        # A thing of one drawing has no twins to show it with.
        if size[drawing.family, thing] > 1:
            icon["twin"] = thing
        icon |= {
            "keywords": list(drawing.keywords),
            "next_to": list(drawing.next_to),
            "path": drawing.path,
        }
        return "    " + json.dumps(icon, **compact)

    icons = ",\n".join(entry(drawing) for drawing in ordered)
    # A family nobody drew in yet gets no button: it would open on nothing.
    families = {drawing.family for drawing in drawn}
    groups = [family for family in GROUPS if family in families]
    neighbours = sorted({name for drawing in drawn for name in drawing.next_to})
    paths = ",\n".join(
        f"    {json.dumps(name)}:{json.dumps(mdi_path(name))}" for name in neighbours
    )
    return (
        f'{{\n  "_generated":{json.dumps(GENERATED)},\n'
        f'  "groups":{json.dumps(groups, **compact)},\n'
        f'  "popular":{json.dumps(popular(), **compact)},\n'
        f'  "icons":[\n{icons}\n  ],\n'
        f'  "neighbours":{{\n{paths}\n  }}\n}}\n'
    )


def outputs(drawn: list[Drawing] | None = None) -> dict[Path, str]:
    """Return every file the icons are written to, with what goes in it."""
    if drawn is None:
        drawn = drawings()
    by_name = {drawing.name: drawing for drawing in drawn}

    # The ghost in the order he was drawn, the rest by name.
    icons = ghost_icons() + [
        Icon(drawing.name, drawing.family, drawing.keywords, drawing.path)
        for drawing in drawn
    ]
    families: dict[str, list[Icon]] = defaultdict(list)
    for icon in icons:
        families[icon.family].append(icon)

    files = {}
    for family, members in families.items():
        files[NAMES / f"{family}.json"] = _one_a_line(
            (icon.name, list(icon.keywords)) for icon in members
        )
        # Nothing but names and paths: the bundle looks a name up as is.
        files[PATHS / f"{family}.json"] = _one_a_line(
            (icon.name, icon.path) for icon in members
        )

    for icon in icons:
        files[PICTURES / f"{icon.name}.svg"] = (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" '
            f'width="48" height="48" fill="{PICTURE_COLOR}"><path d="{icon.path}"/></svg>\n'
        )

    # One string an icon, not a list: a translator gives a language the
    # words it searches with, as many as it needs, not one for each English
    # one. One file, because Weblate translates one: by name, so a drawing
    # added in one place does not move the lines of the rest.
    files[KEYWORDS] = (
        json.dumps(
            {icon.name: ", ".join(icon.keywords) for icon in icons},
            indent=2,
            ensure_ascii=False,
        )
        + "\n"
    )
    files[BROWSER] = _browser(drawn)

    for batch, listed in batches().items():
        sheet = [by_name[name] for name in listed if name in by_name]
        if sheet:
            files[SHEETS / f"{batch}.svg"] = _sheet(sheet)

    return files


def leftovers(written: dict[Path, str]) -> list[Path]:
    """Return generated files that nothing writes any more, like a renamed family."""
    found = [
        *PICTURES.glob("*.svg"),
        *NAMES.glob("*.json"),
        *PATHS.glob("*.json"),
        *SHEETS.glob("*.svg"),
    ]
    return sorted(file for file in found if file not in written)


def write() -> None:
    """Write the icons where the bundle, the repairs and the website read them."""
    drawn = drawings()
    broken = [drawing for drawing in drawn if drawing.problems]
    for drawing in broken:
        for problem in drawing.problems:
            where = Path(drawing.family, f"{drawing.name}.svg")
            print(f"design/icons/{where}: {problem}")  # noqa: T201
    list_problems = batch_problems(drawn) + popular_problems(drawn)
    for problem in list_problems:
        print(problem)  # noqa: T201
    if broken or list_problems:
        sys.exit(1)

    written = outputs(drawn)

    # A picture of an icon no longer made goes, or the website keeps it.
    for file in leftovers(written):
        file.unlink()
        print(f"Removed {file.relative_to(ROOT)}")  # noqa: T201

    changed = 0
    for path, content in written.items():
        if path.is_file() and path.read_text(encoding="utf-8") == content:
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
        print(f"Wrote {path.relative_to(ROOT)}")  # noqa: T201
        changed += 1
    print(f"{len(drawn)} drawings, {changed} files changed")  # noqa: T201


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

    # Read once a run, also when it was not there yet: forget that it was not.
    _svg_path.cache_clear()


def _path_data(path: Any) -> str:
    """Return a skia-pathops path as short path data, every part of it."""
    return drawing_module.path_data(path, crumb=0)


def _polygon(pathops: ModuleType, *points: tuple[float, float]) -> Any:
    """Return a closed polygon as a skia-pathops path."""
    return drawing_module.polygon(pathops, *points)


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
    return drawing_module.path_data(drawing_module.cut_off(pathops, drawing))


def _metadata(keywords: str, next_to: str) -> str:
    """Return the words of a drawing, as they go in its file."""
    return (
        "  <metadata>\n"
        f"    <keywords>{keywords}</keywords>\n"
        f"    <next-to>{next_to}</next-to>\n"
        "  </metadata>"
    )


def find_drawing(name: str) -> Path | None:
    """Return the file of a drawing by its name, in whichever family it is."""
    found = [
        file
        for file in HERE.glob(f"*/{name}.svg")
        if file.parent.name not in NOT_FAMILIES
    ]
    return found[0] if found else None


def off_start(base: str) -> tuple[str, str]:
    """Return the path an off twin starts from, and the words it starts with.

    A drawing here is a base Material Design Icons never drew. Its twin
    starts from that, with its keywords and its neighbours: the base itself
    cannot stand next to it, it is not in `mdi/`.
    """
    if own := find_drawing(base):
        drawing = read_drawing(own, frozenset(), frozenset())
        keywords = ", ".join((*drawing.keywords, "off"))
        return drawing.path, _metadata(keywords, ", ".join(drawing.next_to))

    if mdi_path(base) is None:
        fetch_mdi([base])
    data = mdi_path(base)
    assert data is not None  # noqa: S101
    return data, _metadata(f"{base.replace('-', ' ')}, off", base)


def off_file(wanted: str) -> Path:
    """Return where the off twin of `family/base`, or of `base`, goes.

    Next to its base, or where it was started before. A base of Material
    Design Icons is in no family of ours, so that one is named.
    """
    family, _, base = wanted.rpartition("/")
    if not family:
        known = find_drawing(f"{base}-off") or find_drawing(base)
        if known is None:
            print(  # noqa: T201
                f"Which family does {base}-off go in? Like: off air-and-heat/{base}"
            )
            sys.exit(2)
        family = known.parent.name
    return HERE / family / f"{base}-off.svg"


def derive_off(wanted: str) -> None:  # pylint: disable=too-many-locals
    """Start the off twin of a drawing: the slash, and its gap."""
    # Only here, so writing the set needs nothing but Python.
    # pylint: disable-next=import-error,import-outside-toplevel
    from fontTools.svgLib.path import parse_path  # noqa: PLC0415
    import pathops  # noqa: PLC0415  # pylint: disable=import-error,import-outside-toplevel

    file = off_file(wanted)
    base = wanted.rpartition("/")[2]
    data, metadata = off_start(base)

    # A few Material Design Icons go over the edge of the grid. Shrunk around
    # the middle until it fits, or the lint turns it down.
    drawing = pathops.Path()
    parse_path(data, drawing.getPen())
    drawing, scale = drawing_module.fit_to_grid(drawing)
    if scale is not None:
        data = _path_data(drawing)
        shrunk = f"{base} goes over the edge, shrunk to {scale:.0%}: thinner lines"
        print(shrunk)  # noqa: T201

    path = cut_off(data)

    # Started again, a drawing keeps the words somebody gave it.
    if file.is_file() and (
        found := re.search(
            r"  <metadata>.*</metadata>", file.read_text("utf-8"), re.DOTALL
        )
    ):
        metadata = found.group()
    file.parent.mkdir(exist_ok=True)
    file.write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">\n'
        f"{metadata}\n"
        f'  <path d="{path}"/>\n'
        "</svg>\n",
        encoding="utf-8",
    )
    print(f"Wrote {file.relative_to(ROOT)}: now look at it on a contact sheet")  # noqa: T201


TENS = (10, 20, 30, 40, 50, 60, 70, 80, 90)
QUARTERS = (25, 50, 75)

# The family a position is drawn in, unless its cover says otherwise.
COVERS_FAMILY = "covers"


# Left, top, right, bottom, on the grid.
Box = tuple[float, float, float, float]


@dataclass(frozen=True)
class Cover:  # pylint: disable=too-many-instance-attributes
    """A cover, drawn at the positions in between closed and open.

    Its closed icon is position 0, its open icon 100: those stay what they
    are. In between, the curtain of the closed drawing rises into the top
    of the opening, by whole units, so every edge lands on a pixel at 24.
    """

    # The icons of the cover closed and open: Material Design Icons, or
    # drawings here where Material Design Icons has none. The positions are
    # named after the closed one, like `window-shutter-30`. Without an open
    # one, fully open is the last rise drawn.
    closed: str | None
    open: str | None
    # Where the curtain hangs in the closed drawing: left, top, right,
    # bottom. A double garage has two, one for each door.
    openings: tuple[Box, ...]
    # How far the curtain rises from closed to open, in whole units.
    travel: int
    positions: tuple[int, ...]
    keywords: str
    next_to: str
    # What the drawing gets deeper at the top, to take in what rolled up.
    housing: Box | None = None
    # Left and right of each pole under the curtain, like the one a projector
    # screen stands on, or the sides of the window a pleated blind uncovers.
    # They reach up to the bottom edge, wherever that went.
    stems: tuple[tuple[float, float], ...] = ()
    # The way the curtain goes as it opens, a unit at a time: up, or to the
    # left like a sliding gate. What goes past the edge of the opening on
    # that side is out of sight.
    direction: tuple[int, int] = (0, -1)
    # An awning comes out of its cassette as it opens, where a shutter goes
    # into its box. Its positions are drawn from the open icon, all the way
    # out, which went in by as much as is still to come out.
    extends: bool = False
    # The slats of a pergola turn, where a curtain moves: each corner goes
    # a share of the way to where the open drawing has it. Its travel is 0.
    tilts: bool = False
    # The disc of a valve turns as a whole, where slats tilt: a quarter
    # round the middle of the opening, from closed to open. Its travel is 0.
    turns: bool = False
    # The name of the positions, when there is no closed icon to name them.
    name: str | None = None
    # Where the positions go when they belong with the icons of another
    # family, like a valve with the other valves.
    family: str = COVERS_FAMILY

    @property
    def series(self) -> str:
        """Return the name the positions go by, like `window-shutter`."""
        name = self.name or self.closed
        assert name is not None  # noqa: S101
        return name


# The window shutter of Material Design Icons travels 9 units, too few for
# ten distinct steps. Its box goes two units deeper, like a roll grows, and
# the curtain travels the 10 units left below it: one unit for every ten.
# A garage door travels 6, which is enough for quarters, not for tens.
# A projector screen travels 9 and gets quarters too. Material Design Icons
# has no rolled up screen, so fully open is the bar on its pole.
#
# An awning has no closed icon. It comes out of a cassette above it, a unit
# for every ten, so there is something to see at 10 already. The louvres of
# a pergola turn from flat to open. A double garage door travels 6, like
# the single one, and a sliding gate 7, as far as its open drawing slid.
#
# A zip screen drops its bottom bar 11 units, from under the cassette to the
# sill. A pleated blind travels 6, like a garage door: its pleats fold into
# the head rail, and the sides of the window show under the bottom rail.
#
# A valve is open as far as its disc turned: Material Design Icons draws it
# flat for closed and upright for open, so 50 is turned halfway, at 45
# degrees, like plain `valve`. The cover of a pool rolls onto its reel at
# the left. The pool is 15 units across, and the cover travels 16: at 15,
# a quarter and a half round to 4 and 7 units, too alike at 24 pixels. At
# 16 every quarter rolls up 4.
COVERS = (
    Cover(
        "window-shutter",
        "window-shutter-open",
        openings=((7, 8, 17, 21),),
        housing=(3, 4, 21, 10),
        travel=10,
        positions=(*TENS, *QUARTERS),
        keywords="window shutter, roller shutter, rolladen, cover, position",
        next_to="window-shutter, window-shutter-open, window-shutter-auto",
    ),
    Cover(
        "garage",
        "garage-open",
        openings=((7, 11, 17, 21),),
        travel=6,
        positions=QUARTERS,
        keywords="garage door, cover, position",
        next_to="garage, garage-open, garage-alert",
    ),
    Cover(
        "garage-variant",
        "garage-open-variant",
        openings=((4, 11, 20, 21),),
        travel=6,
        positions=QUARTERS,
        keywords="garage door, double garage, cover, position",
        next_to="garage-variant, garage-open-variant, garage",
    ),
    Cover(
        "projector-screen",
        None,
        openings=((5, 5, 19, 14),),
        stems=((11, 13),),
        travel=9,
        positions=QUARTERS,
        keywords="projector screen, motorized, cover, position",
        next_to="projector-screen, projector-screen-off, projector-screen-outline",
    ),
    Cover(
        None,
        "awning",
        name="awning",
        openings=((1, 7, 23, 18),),
        housing=(2, 5, 22, 7),
        extends=True,
        travel=10,
        positions=TENS,
        keywords="awning, markise, zonnescherm, sun shade, cover, position",
        next_to="awning, awning-outline, window-shutter-open",
    ),
    Cover(
        "pergola",
        "pergola-open",
        openings=((1, 2, 23, 8.5),),
        tilts=True,
        travel=0,
        positions=QUARTERS,
        keywords="pergola, louvred roof, lamellendach, terrasoverkapping, cover, tilt",
        next_to="awning, awning-outline, window-shutter",
    ),
    Cover(
        "garage-double",
        "garage-double-open",
        openings=((4, 11, 11, 20), (13, 11, 20, 20)),
        travel=6,
        positions=(50,),
        keywords="garage door, double garage, two doors, cover, position",
        next_to="garage-variant, garage-open-variant, garage-variant-lock",
    ),
    Cover(
        "gate-sliding",
        "gate-sliding-open",
        openings=((1.5, 4, 21, 20),),
        direction=(-1, 0),
        travel=7,
        positions=(50,),
        keywords="gate, sliding gate, driveway, schuifpoort, cover, position",
        next_to="gate, gate-open, gate-arrow-left",
    ),
    Cover(
        "zip-screen-closed",
        "zip-screen",
        name="zip-screen",
        openings=((4, 6, 20, 20),),
        travel=11,
        positions=(50,),
        keywords="screen, zip screen, exterior blind, screens, cover, position",
        next_to="roller-shade, roller-shade-closed, window-shutter-open",
    ),
    Cover(
        "blinds-pleated-closed",
        "blinds-pleated",
        name="blinds-pleated",
        openings=((4, 5, 20, 19),),
        stems=((4, 6), (18, 20)),
        travel=6,
        positions=QUARTERS,
        keywords="pleated blind, plisse, honeycomb, cellular shade, cover, position",
        next_to="roller-shade, roller-shade-closed, blinds-horizontal",
    ),
    Cover(
        "valve-closed",
        "valve-open",
        name="valve",
        family="water",
        openings=((4, 2, 20, 22),),
        turns=True,
        travel=0,
        positions=QUARTERS,
        keywords=(
            "valve, water valve, gas valve, kraan, afsluiter, ventil, "
            "partly open, position"
        ),
        next_to="valve-closed, valve, valve-open",
    ),
    Cover(
        "pool-cover",
        "pool-cover-open",
        family="outdoors",
        openings=((5, 9, 20, 11.5),),
        direction=(-1, 0),
        travel=16,
        positions=QUARTERS,
        keywords=(
            "pool cover, zwembadafdekking, poolabdeckung, rolling cover, "
            "partly open, position"
        ),
        next_to="pool, window-shutter, garage",
    ),
)


def icon_path(name: str) -> str | None:
    """Return the path of a Material Design Icon in `mdi/`, or of a drawing."""
    if data := mdi_path(name):
        return data
    file = find_drawing(name)
    return _svg_path(file) if file else None


def _poles(cover: Cover, rise: int) -> tuple[Box, ...]:
    """Return the poles under a curtain that rose, as left, top, right, bottom.

    They grow down from the bottom edge as far as the curtain rose, so the
    screen stays on its pole.
    """
    bottom = cover.openings[0][3]
    return tuple((left, bottom - rise, right, bottom) for left, right in cover.stems)


def _moved(cover: Cover, position: int) -> int:
    """Return how many units the curtain moved from where it was drawn."""
    # Half a unit renders as a grey line at 24 pixels, so the rise is rounded
    # to whole units, a half down: a quarter between two tens looks like the
    # one further closed, and 75 keeps a slat hanging.
    opened = math.ceil(cover.travel * position / 100 - 0.5)
    return cover.travel - opened if cover.extends else opened


def _shape(pathops: ModuleType, name: str) -> Any:
    """Return an icon or a drawing as a skia-pathops path, holes wound right."""
    # Only here, so writing the set needs nothing but Python.
    # pylint: disable-next=import-error,import-outside-toplevel
    from fontTools.svgLib.path import parse_path  # noqa: PLC0415

    data = icon_path(name)
    assert data is not None  # noqa: S101
    shape = pathops.Path()
    parse_path(data, shape.getPen())
    return pathops.simplify(shape, fix_winding=True)


def _rectangles(pathops: ModuleType, *boxes: Box) -> Any:
    """Return boxes as one skia-pathops path."""
    first, *others = (
        _polygon(pathops, (left, top), (right, top), (right, bottom), (left, bottom))
        for left, top, right, bottom in boxes
    )
    for other in others:
        first = pathops.op(first, other, pathops.PathOp.UNION)
    return first


def _corners(contour: Any) -> list[tuple[float, float]]:
    """Return the corners of a contour of straight lines, in drawing order."""
    corners = [points[0] for verb, points in contour if verb.name in {"MOVE", "LINE"}]
    return corners[:-1] if corners[0] == corners[-1] else corners


def _same_corners(
    start: list[tuple[float, float]], end: list[tuple[float, float]]
) -> list[tuple[float, float]]:
    """Return the corners of the end shape, lined up with those of the start.

    The same corner in both is the one the shape turns least to reach.
    """
    turns = [end[shift:] + end[:shift] for shift in range(len(end))]
    return min(
        turns, key=lambda turned: sum(map(math.dist, start, turned, strict=True))
    )


def _tilted(pathops: ModuleType, closed: Any, opened: Any, share: float) -> Any:
    """Return slats a share of the way from their closed to their open drawing.

    Slats are matched left to right, and each corner goes in a straight line
    to the same corner of the open slat.
    """

    def left(contour: Any) -> float:
        return min(x for x, _ in _corners(contour))

    tilted = pathops.Path()
    for shut, turned in zip(
        sorted(closed.contours, key=left),
        sorted(opened.contours, key=left),
        strict=True,
    ):
        start = _corners(shut)
        end = _same_corners(start, _corners(turned))
        slat = _polygon(
            pathops,
            *(
                (x + share * (to_x - x), y + share * (to_y - y))
                for (x, y), (to_x, to_y) in zip(start, end, strict=True)
            ),
        )
        tilted = pathops.op(tilted, slat, pathops.PathOp.UNION)
    return tilted


def _turned(cover: Cover, curtain: Any, position: int) -> Any:
    """Return the disc of a valve, turned a share of a quarter round its middle."""
    left, top, right, bottom = cover.openings[0]
    middle_x, middle_y = (left + right) / 2, (top + bottom) / 2

    # Up on the right, the way `valve` leans.
    angle = math.radians(-90 * position / 100)
    cos, sin = math.cos(angle), math.sin(angle)
    return curtain.transform(
        cos,
        sin,
        -sin,
        cos,
        middle_x - cos * middle_x + sin * middle_y,
        middle_y - sin * middle_x - cos * middle_y,
    )


def _curtain_at(pathops: ModuleType, cover: Cover, curtain: Any, position: int) -> Any:
    """Return the curtain of a cover at a position, before it is cut to the opening."""
    if cover.tilts:
        assert cover.open is not None  # noqa: S101
        opened = pathops.op(
            _shape(pathops, cover.open),
            _rectangles(pathops, *cover.openings),
            pathops.PathOp.INTERSECTION,
        )
        return _tilted(pathops, curtain, opened, position / 100)

    if cover.turns:
        return _turned(cover, curtain, position)

    moved = _moved(cover, position)
    across, down = cover.direction
    return curtain.transform(1, 0, 0, 1, across * moved, down * moved)


def draw_position(cover: Cover, position: int) -> str:
    """Return path data of a cover at a position, in percent open."""
    # Only here, so writing the set needs nothing but Python.
    import pathops  # noqa: PLC0415  # pylint: disable=import-error,import-outside-toplevel

    operation = pathops.PathOp
    base = _shape(pathops, (cover.open if cover.extends else cover.closed) or "")
    opening = _rectangles(pathops, *cover.openings)
    frame = pathops.op(base, opening, operation.DIFFERENCE)
    curtain = pathops.op(base, opening, operation.INTERSECTION)
    if cover.housing:
        housing = _rectangles(pathops, cover.housing)
        frame = pathops.op(frame, housing, operation.UNION)
        opening = pathops.op(opening, housing, operation.DIFFERENCE)

    # What rose past the top of the opening is rolled in. A slat halfway
    # there touches the top, and becomes one shape with it.
    shown = pathops.op(
        _curtain_at(pathops, cover, curtain, position), opening, operation.INTERSECTION
    )
    drawing = pathops.op(frame, shown, operation.UNION)

    if cover.stems and (moved := _moved(cover, position)):
        poles = _rectangles(pathops, *_poles(cover, moved))
        drawing = pathops.op(drawing, poles, operation.UNION)
    return "".join(_path_data(part) for part in drawing.contours)


def _position_words(position: int) -> str:
    """Return the words people search a position by."""
    half = 50
    if position < half:
        return f"{position}, mostly closed"
    if position > half:
        return f"{position}, mostly open"
    return f"{position}, half open, half closed"


def derive_positions() -> None:
    """Draw every position of every cover again, keeping the words in the files."""
    for cover in COVERS:
        for position in cover.positions:
            file = HERE / cover.family / f"{cover.series}-{position}.svg"
            metadata = _metadata(
                f"{cover.keywords}, {_position_words(position)}", cover.next_to
            )

            # Drawn again, a position keeps the words somebody gave it.
            if file.is_file() and (
                found := re.search(
                    r"  <metadata>.*</metadata>", file.read_text("utf-8"), re.DOTALL
                )
            ):
                metadata = found.group()
            file.parent.mkdir(exist_ok=True)
            file.write_text(
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">\n'
                f"{metadata}\n"
                f'  <path d="{draw_position(cover, position)}"/>\n'
                "</svg>\n",
                encoding="utf-8",
            )
            print(f"Wrote {file.relative_to(ROOT)}")  # noqa: T201


def _git(*arguments: str) -> list[str]:
    """Return the lines git answers, or none without git or a checkout."""
    try:
        result = subprocess.run(  # noqa: S603
            ["git", *arguments],  # noqa: S607
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=True,
        )
    except OSError, subprocess.CalledProcessError:
        return []
    return result.stdout.splitlines()


def drawing_name(path: str) -> str | None:
    """Return the name of the drawing at a path of the repository, if it is one.

    In a family folder, or in the folder itself, from before families.
    """
    folders, file = Path(path).parent.parts, Path(path)
    if file.suffix != ".svg" or folders[:2] != ("design", "icons"):
        return None
    if folders == ("design", "icons"):
        return None if file.stem == "contact-sheet" else file.stem
    if len(folders) == 3 and folders[2] not in NOT_FAMILIES:  # noqa: PLR2004
        return file.stem
    return None


def drawn_on_branches() -> dict[str, list[str]]:
    """Return the names drawn on the branches of other drawing threads.

    As far as the last `git fetch` knows. The branch checked out is left
    out: what it drew is here.
    """
    current = _git("rev-parse", "--abbrev-ref", "HEAD")
    drawn: dict[str, list[str]] = defaultdict(list)
    for branch in _git("for-each-ref", "--format=%(refname:short)", BRANCHES):
        if current and branch.endswith(f"/{current[0]}"):
            continue
        for path in _git("ls-tree", "-r", "--name-only", branch, "--", "design/icons"):
            if name := drawing_name(path):
                drawn[name].append(branch)
    return drawn


def have(names: list[str]) -> None:
    """Say of each name whether it is taken, and by what."""
    ghost = {icon.name for icon in ghost_icons()}
    mdi = mdi_names()
    files = {file.stem: file for file in _drawing_files()}
    branches = drawn_on_branches()

    # Whose keyword a name is: not taken, but maybe drawn under another name.
    keywords: dict[str, list[str]] = defaultdict(list)
    for name, file in files.items():
        words = _words(ET.parse(file).getroot().find(f".//{{{SVG_NAMESPACE}}}keywords"))  # noqa: S314
        for word in words:
            keywords[word].append(name)

    for name in names:
        if name in files:
            answer = f"drawn, {files[name].relative_to(HERE)}"
        elif name in ghost:
            answer = "the ghost's"
        elif name in mdi:
            answer = f"Material Design Icons {MDI_VERSION} has it"
        elif name in branches:
            answer = f"being drawn on {', '.join(branches[name])}"
        else:
            answer = "free"
            if found := keywords.get(name.replace("-", " ")):
                spook = ", ".join(f"spook:{other}" for other in found)
                answer += f", but a keyword of {spook}: look at that first"
        print(f"{name}: {answer}")  # noqa: T201


def changed_since_main() -> list[str]:
    """Return the drawings added or changed since the branch left `origin/main`.

    Committed or not, and new files git does not know yet.
    """
    base = _git("merge-base", MAIN, "HEAD")
    if not base:
        print(f"Cannot find where this branch left {MAIN}: name the icons")  # noqa: T201
        sys.exit(1)
    paths = _git(
        "diff", "--name-only", "--diff-filter=AMR", base[0], "--", "design/icons"
    )
    paths += _git("ls-files", "--others", "--exclude-standard", "--", "design/icons")
    return sorted({name for path in paths if (name := drawing_name(path))})


def make_sheet(batch: str, names: list[str]) -> None:
    """List a batch for its contact sheet, and write the set with it."""
    if not NAME.match(batch):
        print(f"{batch} cannot be a batch: lower case words, hyphens")  # noqa: T201
        sys.exit(2)
    if not names:
        names = changed_since_main()
    if not names:
        print(f"Nothing drawn since {MAIN}: name the icons")  # noqa: T201
        sys.exit(1)

    SHEETS.mkdir(exist_ok=True)
    (SHEETS / f"{batch}.txt").write_text("\n".join(names) + "\n", encoding="utf-8")
    write()
    print(f"Look at design/icons/sheets/{batch}.svg")  # noqa: T201


def main(arguments: list[str]) -> None:
    """Write the set, or run one of the helpers for whoever draws."""
    match arguments:
        case []:
            write()
        case ["have", *names]:
            have(names or [line.strip() for line in sys.stdin if line.strip()])
        case ["sheet", batch, *names]:
            make_sheet(batch, names)
        case ["mdi", *wanted]:
            fetch_mdi(wanted)
        case ["off", *bases] if bases:
            for base in bases:
                derive_off(base)
        case ["positions"]:
            derive_positions()
        case _:
            print(__doc__)  # noqa: T201
            sys.exit(2)


if __name__ == "__main__":
    main(sys.argv[1:])
