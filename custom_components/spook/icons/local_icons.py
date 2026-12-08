"""Spook - Your homie. A folder of SVG files, as icons for Home Assistant.

Somebody puts `boat.svg` in `spook/icons/` in their configuration, and
`my:boat` is an icon, anywhere Home Assistant takes one. Drawn by
Spook's dashboard bundle, like the `spook:` icons.

The browser never gets the file. An SVG can hold scripts, styles, links and
pictures from elsewhere, and a dashboard is seen by every user. Spook reads
the file here, keeps the path data, and hands out nothing else: letters,
numbers and the handful of commands a path is written in. What cannot be
turned into that is not an icon, and a repair says why.

The folder is read again whenever somebody asks: a browser that loads the
set, a repair that looks. And once a minute, so a file that was added or
fixed is noticed by the repairs without anyone asking. Only files that
changed are read again, so that costs a look at the folder and little else.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import timedelta
import json
import math
from pathlib import Path
import re
import stat
from typing import TYPE_CHECKING, Any, Final
from xml.etree import ElementTree as ET
from xml.parsers import expat

from homeassistant.core import callback
from homeassistant.helpers.dispatcher import (
    async_dispatcher_connect,
    async_dispatcher_send,
)
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.signal_type import SignalType

from ..const import LOGGER

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Iterator
    from datetime import datetime

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

# Forever once shipped: people write it in their configuration. `my:boat`
# says what it is: your own boat. `local:` is taken by a set of icons from
# the Marketplace already.
LOCAL_PREFIX: Final = "my"

# Where the files go, in the configuration folder.
LOCAL_ICONS_FOLDER: Final = "spook/icons"

# An icon of Material Design Icons is a few hundred bytes of path data, and
# the biggest of thousands is under 4 KB. A file over this is a drawing, not
# an icon, and every browser on every dashboard would get all of it.
MAX_FILE_SIZE: Final = 16 * 1024

# What one browser gets in one go, at most: the whole set comes in one
# message. 500 icons of a typical size is a few hundred kilobytes.
MAX_ICONS: Final = 500

# The way Material Design Icons names its icons: lower case, digits, and
# hyphens between words. The name is the file's, without `.svg`.
_NAME: Final = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")

# Everything that can be in path data: commands, numbers and what separates
# them. Nothing else reaches a browser.
_PATH_DATA: Final = re.compile(r"^[MmZzLlHhVvCcSsQqTtAa0-9eE.,+\-\s]+$")

_SVG_NAMESPACE: Final = "http://www.w3.org/2000/svg"

# Parts of an SVG that draw nothing, so whatever they hold is passed over.
# Editors write their notes in `metadata`, and keep clipping and gradients
# they may never use in `defs`. Spook reads its own words from `metadata`,
# apart from the drawing.
_DRAWS_NOTHING: Final = frozenset({"defs", "desc", "metadata", "title"})

# Where an icon keeps its words, in its `<metadata>`: the way the drawings
# of `design/icons/` keep theirs. Each a list, separated by commas.
METADATA: Final = "metadata"
KEYWORDS: Final = "keywords"
ALIASES: Final = "aliases"

# Where an icon came from, for one taken from another set, like one of
# Iconify's: `<source>iconify:lucide:heater</source>`, the licence it came
# under and who made it, each with a link in `href`.
SOURCE: Final = "source"
LICENSE: Final = "license"
AUTHOR: Final = "author"
HREF: Final = "href"

# What one of those can be: a name, not a story.
MAX_ORIGIN_LENGTH: Final = 200

# How an icon composed in the panel was made, so it opens there again: the
# icon it started from and the steps, as JSON, like
# `<recipe>{"base":"mdi:bell","steps":[{"type":"off"}]}</recipe>`. Only
# kept and handed back here. What a step means is `icons/composing.py`'s.
RECIPE: Final = "recipe"
MAX_RECIPE_LENGTH: Final = 4096

# What a keyword can be. Enough for a few words in any language, and the
# picker gets every one of every icon.
MAX_KEYWORD_LENGTH: Final = 64
MAX_KEYWORDS: Final = 50

# The keywords Spook reads in a style, written in any case.
_KEYWORDS: Final = frozenset(
    {"none", "inherit", "hidden", "collapse", "visible", "evenodd", "nonzero"}
)

# What a style can add to a value to win over others.
_IMPORTANT: Final = re.compile(r"\s*!\s*important\s*$", re.IGNORECASE)

# How many numbers each path command takes, at a time. A command can repeat
# its numbers: `L1 1 2 2` is two lines. An arc has flags that may be written
# without a space between them, so its numbers are not counted.
_COMMAND_NUMBERS: Final = {
    "m": 2,
    "l": 2,
    "t": 2,
    "h": 1,
    "v": 1,
    "s": 4,
    "q": 4,
    "c": 6,
    "z": 0,
}
_COMMAND: Final = re.compile(r"[MmZzLlHhVvCcSsQqTtAa]")

# A color function, like `rgba(0, 0, 0, 0.2)` or `rgb(0 0 0 / 20%)`.
_COLOR_FUNCTION: Final = re.compile(r"^(rgb|hsl)a?\((.*)\)$")

# How close two opacities can be and still be one layer. Editors round what
# they write, not always the same way.
_SAME_OPACITY: Final = 0.01

# How deep groups can be nested. Editors nest a few levels at most, and
# reading a file never runs out of stack because of one.
_MAX_DEPTH: Final = 32

# What hides part of an element, or draws it differently than its path:
# none of it survives as path data.
_HIDES: Final = ("clip-path", "mask", "filter")

# A relative move at the start of path data, with its two numbers.
_NUMBER: Final = r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?"
# Between two numbers: white space, one comma, or both. Never two commas.
_SEPARATOR: Final = r"(?:\s*,\s*|\s*)"
_ARC_NUMBER: Final = re.compile(rf"{_SEPARATOR}{_NUMBER}")
_ARC_FLAG: Final = re.compile(rf"{_SEPARATOR}[01]")
_RELATIVE_START: Final = re.compile(rf"^m[\s,]*({_NUMBER})[\s,]*({_NUMBER})[\s,]*")

# How often the folder is looked at for changes, without anyone asking.
_LOOK_EVERY: Final = timedelta(minutes=1)

# Sent with nothing else when the set changed: an icon came, went or broke.
SIGNAL_LOCAL_ICONS_CHANGED: SignalType[()] = SignalType("spook_local_icons_changed")

DATA_LOCAL_ICONS: HassKey[LocalIconReader] = HassKey("spook_local_icons")


@dataclass(frozen=True, slots=True)
class LocalIcon:
    """An icon from the folder, as a browser gets it."""

    path: str
    view_box: str

    # The light layer of a duotone icon, drawn by Home Assistant at half
    # strength, in the same color.
    secondary_path: str | None = None

    # What the picker finds it by, apart from its name.
    keywords: tuple[str, ...] = ()

    # The names it had before a rename. It still answers to them, so a
    # dashboard that has the old name keeps drawing it.
    aliases: tuple[str, ...] = ()

    # Where it came from, for an icon taken from another set.
    origin: IconOrigin | None = None

    # How it was composed in the panel, as JSON, for one that was.
    recipe: str | None = None


@dataclass(frozen=True, slots=True)
class IconOrigin:
    """Where an icon came from, the licence it came under, and who made it.

    Only shown, never followed: the icon is the file's from then on.
    """

    # Like `iconify:lucide:heater`.
    source: str
    # Like `ISC`, with a link to the licence itself.
    license: str | None = None
    license_url: str | None = None
    author: str | None = None
    author_url: str | None = None


@dataclass(frozen=True, slots=True)
class _Paint:
    """How an element is drawn: what it has of its own, and from around it."""

    fill: str = "black"
    fill_opacity: float = 1.0
    # Every `opacity` around it, multiplied: a group fades all it holds.
    opacity: float = 1.0
    # Its own `opacity`, for a child that inherits it on purpose.
    own_opacity: float = 1.0
    # An outline is its paint and its width, each with its own way down:
    # a group can set one, and a path in it the other.
    stroke: str = "none"
    stroke_width: str = "1"

    @property
    def filled(self) -> bool:
        """Return whether it is filled at all."""
        return self.fill != "none"

    @property
    def stroked(self) -> bool:
        """Return whether it has an outline anyone can see."""
        if self.stroke == "none":
            return False
        try:
            return float(self.stroke_width.removesuffix("px")) != 0
        except ValueError:
            return True


@dataclass(frozen=True, slots=True)
class _Layer:
    """The data of one path, the color it is filled with, and how solid."""

    data: str
    color: str
    opacity: float


@dataclass(frozen=True, slots=True)
class LocalIcons:
    """What the folder holds: the icons, and the files that cannot be one."""

    # Whether there is a folder at all. Without one, nobody asked for a set.
    folder_exists: bool = False

    icons: dict[str, LocalIcon] = field(default_factory=dict)

    # Why each file that is not an icon is not, by its file name.
    unusable: dict[str, str] = field(default_factory=dict)

    # The icon each old name answers for. An old name that is an icon of
    # its own now, or that two icons claim, answers for the first only.
    aliases: dict[str, str] = field(default_factory=dict)

    # The file of each icon, by its name: `boat.svg`, or `boat.SVG`.
    files: dict[str, str] = field(default_factory=dict)

    def resolve(self, name: str) -> str | None:
        """Return the icon a name draws, by its own name or an old one."""
        if name in self.icons:
            return name
        return self.aliases.get(name)

    @property
    def unusable_names(self) -> frozenset[str]:
        """Return the names the files that cannot be used would have had."""
        return frozenset(Path(file).stem for file in self.unusable)


class UnusableIconError(Exception):
    """A file that cannot be an icon, with why, in a sentence."""


def is_icon_name(name: str) -> bool:
    """Return whether a name can be an icon's: `heat-pump`, not `Heat Pump`."""
    return _NAME.fullmatch(name) is not None


def tidy_keywords(keywords: Iterable[str]) -> tuple[str, ...]:
    """Return keywords the way the picker finds them.

    Lower case, and more words joined with hyphens: the picker turns the
    spaces of what is typed into hyphens, so `heat pump` is found as
    `heat-pump` only. A comma separates keywords in the file, so one typed
    in a keyword makes two. Each once, in the order given.
    """
    tidy: dict[str, None] = {}
    for keyword in keywords:
        for part in keyword.split(","):
            if word := "-".join(part.lower().split()):
                tidy[word[:MAX_KEYWORD_LENGTH]] = None
    return tuple(tidy)[:MAX_KEYWORDS]


def _tidy_names(names: Iterable[str]) -> tuple[str, ...]:
    """Return the old names an icon can answer to, each once."""
    return tuple(dict.fromkeys(name for name in names if is_icon_name(name)))


def _listed(element: ET.Element) -> list[str]:
    """Return the comma separated words of an element."""
    return [word.strip() for word in (element.text or "").split(",")]


def words_element(svg: ET.Element, name: str) -> ET.Element | None:
    """Return the first element of these words in the `<metadata>` of an SVG."""
    for metadata in svg:
        if _local_name(metadata.tag) != METADATA:
            continue
        for element in metadata:
            if _local_name(element.tag) == name:
                return element
    return None


def _words(svg: ET.Element) -> tuple[tuple[str, ...], tuple[str, ...]]:
    """Return the keywords and old names in the `<metadata>` of an SVG."""
    keywords = words_element(svg, KEYWORDS)
    aliases = words_element(svg, ALIASES)
    return (
        tidy_keywords(_listed(keywords)) if keywords is not None else (),
        _tidy_names(_listed(aliases)) if aliases is not None else (),
    )


def _origin_text(element: ET.Element | None) -> str | None:
    """Return the text of an element of the origin, tidy, or None."""
    if element is None:
        return None
    text = " ".join((element.text or "").split())[:MAX_ORIGIN_LENGTH]
    return text or None


def _origin_link(element: ET.Element | None) -> str | None:
    """Return the link of an element of the origin, only one to a web page.

    It ends up as a link in the panel: never `javascript:` or the like, from
    a file somebody wrote by hand.
    """
    if element is None:
        return None
    link = (element.get(HREF) or "").strip()
    if len(link) > MAX_ORIGIN_LENGTH or not link.startswith("https://"):
        return None
    return link


def _origin(svg: ET.Element) -> IconOrigin | None:
    """Return where an icon came from, from its `<metadata>`, if it says."""
    if (source := _origin_text(words_element(svg, SOURCE))) is None:
        return None
    license_element = words_element(svg, LICENSE)
    author_element = words_element(svg, AUTHOR)
    return IconOrigin(
        source=source,
        license=_origin_text(license_element),
        license_url=_origin_link(license_element),
        author=_origin_text(author_element),
        author_url=_origin_link(author_element),
    )


def recipe_text(recipe: Any) -> str:
    """Return a recipe as the one line of JSON it is kept as."""
    return json.dumps(recipe, ensure_ascii=False, separators=(",", ":"))


def _recipe(svg: ET.Element) -> str | None:
    """Return how an icon was composed, from its `<metadata>`, if it says.

    Kept as it is, tidied to one line. A recipe that is no JSON object, or
    too long to be one, is passed over: the icon is still the icon.
    """
    if (element := words_element(svg, RECIPE)) is None:
        return None
    text = (element.text or "").strip()
    if not text or len(text) > MAX_RECIPE_LENGTH:
        return None
    try:
        recipe = json.loads(text)
    # Nested a thousand deep, it is no recipe, and Python says so this way.
    except ValueError, RecursionError:
        return None
    return recipe_text(recipe) if isinstance(recipe, dict) else None


def suggest_icon_name(stem: str) -> str | None:
    """Return the name a file could have, or None if nothing is left of it."""
    words = re.findall(r"[a-z0-9]+", stem.lower())
    return "-".join(words) or None


def meant_icon(file_name: str) -> str:
    """Return the icon a file in the folder is meant to be, like `my:boat`.

    For a name no icon can have, the one it would be once renamed.
    """
    stem = file_name.rsplit(".", 1)[0]
    return f"{LOCAL_PREFIX}:{suggest_icon_name(stem) or stem}"


def _local_name(tag: str) -> str | None:
    """Return the name of an SVG element, or None for another kind of element.

    Editors add elements of their own, in a namespace of their own: Inkscape
    its `sodipodi:namedview`. Those draw nothing.
    """
    if tag.startswith("{"):
        namespace, _, name = tag[1:].partition("}")
        return name if namespace == _SVG_NAMESPACE else None
    return tag


def _style(element: ET.Element) -> dict[str, str]:
    """Return the presentation of an element: attributes, and its `style`.

    Inkscape writes `fill:none` in a style, other editors as an attribute.
    The style wins, like it does in a browser.
    """
    style = {
        key: value.strip()
        for key in (
            "clip-path",
            "display",
            "fill",
            "fill-opacity",
            "fill-rule",
            "filter",
            "mask",
            "opacity",
            "stroke",
            "stroke-width",
            "transform",
            "visibility",
        )
        if (value := element.get(key)) is not None
    }
    important: set[str] = set()
    for declaration in (element.get("style") or "").split(";"):
        key, colon, value = declaration.partition(":")
        if not colon:
            continue

        # A later declaration wins, unless an earlier one is `!important`
        # and it is not. The marker says what wins, not what the value is.
        # Property names in CSS are case-insensitive, `FILL` is `fill`.
        key = key.strip().lower()
        is_important = _IMPORTANT.search(value) is not None
        if key in important and not is_important:
            continue
        if is_important:
            important.add(key)
        style[key] = _IMPORTANT.sub("", value).strip()

    # Keywords are case-insensitive too, `NONE` is `none`. Not a whole value
    # in lower case: what `url(#Fade)` points at has to match its case.
    style = {
        key: value.lower() if value.lower() in _KEYWORDS else value
        for key, value in style.items()
    }

    # `inherit` says to take what is around it, which is what leaving it out
    # does too. Read as a value, it would be a color or a width nobody wrote.
    # Not for `opacity`: left out, that is solid. `_paint` handles that one.
    return {
        key: value
        for key, value in style.items()
        if key == "opacity" or value.lower() != "inherit"
    }


def _numbers(value: str) -> list[float] | None:
    """Return the numbers in a `viewBox`, or None if it is not only numbers."""
    try:
        numbers = [float(number) for number in re.split(r"[\s,]+", value.strip())]
    except ValueError:
        return None

    # Python reads `inf` and `nan` as numbers, a browser does not.
    if not all(math.isfinite(number) for number in numbers):
        return None
    return numbers


def _length(value: str | None) -> float | None:
    """Return a width or height in plain pixels, or None for anything else."""
    if value is None:
        return None
    try:
        length = float(value.strip().removesuffix("px"))
    except ValueError:
        return None

    return length if math.isfinite(length) else None


def _coordinate(number: float) -> str:
    """Return a number the way it was written, without a needless `.0`.

    Not in exponent form: `1234567` as `1.23457e+06` would move the drawing.
    """
    return f"{number:.15g}"


def _view_box(svg: ET.Element) -> str:
    """Return what to draw the paths in: the `viewBox`, or the size."""
    if (view_box := svg.get("viewBox")) is not None:
        numbers = _numbers(view_box)
        if numbers is None or len(numbers) != 4 or numbers[2] <= 0 or numbers[3] <= 0:  # noqa: PLR2004
            msg = f"its `viewBox` is not four numbers with a size: `{view_box}`"
            raise UnusableIconError(msg)
        return " ".join(_coordinate(number) for number in numbers)

    width = _length(svg.get("width"))
    height = _length(svg.get("height"))
    if width and height and width > 0 and height > 0:
        return f"0 0 {_coordinate(width)} {_coordinate(height)}"

    msg = "it has no `viewBox`, nor a `width` and `height` in pixels"
    raise UnusableIconError(msg)


def _opacity(value: str | None) -> float:
    """Return an opacity, a fraction or a percentage, from nothing to solid.

    Anything that is not a number is solid, like it is in a browser.
    """
    if value is None:
        return 1.0

    value = value.strip()
    scale = 1.0
    if value.endswith("%"):
        value = value.removesuffix("%")
        scale = 100.0

    try:
        opacity = float(value) / scale
    except ValueError:
        return 1.0
    if not math.isfinite(opacity):
        return 1.0
    return min(max(opacity, 0.0), 1.0)


def _color(fill: str) -> tuple[str, float]:
    """Return a fill color without its transparency, and that transparency.

    Like `#0003`, `#00000033`, `rgba(0, 0, 0, 0.2)` or `rgb(0 0 0 / 20%)`.
    Written the same way for the same color, as far as editors differ: the
    default, `black`, is `#000000` too.
    """
    color = fill.strip().lower()
    alpha = 1.0
    if color == "transparent":
        alpha = 0.0
    elif color == "black":
        color = "#000000"
    elif color.startswith("#"):
        if len(color) in {4, 5}:
            color = "#" + "".join(digit * 2 for digit in color[1:])
        if len(color) == 9 and re.fullmatch(r"[0-9a-f]{2}", color[7:]):  # noqa: PLR2004
            color, alpha = color[:7], int(color[7:], 16) / 255
    elif found := _COLOR_FUNCTION.match(color):
        values = [value for value in re.split(r"[\s,/]+", found.group(2)) if value]
        if len(values) > 3:  # noqa: PLR2004
            alpha = _opacity(values[3])
        channels = _channels(values[:3]) if found.group(1) == "rgb" else None
        color = (
            "#" + "".join(f"{channel:02x}" for channel in channels)
            if channels is not None
            else f"{found.group(1)}({' '.join(values[:3])})"
        )
    return color, alpha


def _channels(values: list[str]) -> list[int] | None:
    """Return the red, green and blue of `rgb(...)`, or None if they are not.

    Numbers up to 255, or percentages, like a browser reads them. Written
    as hex, `rgba(0, 0, 0, 0.2)` is the same black as `#00000033`.
    """
    channels: list[int] = []
    for value in values:
        try:
            number = (
                float(value.removesuffix("%")) * 2.55
                if value.endswith("%")
                else float(value)
            )
        except ValueError:
            return None
        if not math.isfinite(number):
            return None
        channels.append(round(min(max(number, 0.0), 255.0)))
    return channels if len(channels) == 3 else None  # noqa: PLR2004


def _check_presentation(name: str, style: dict[str, str]) -> None:
    """Say why an element cannot be drawn as it is in the file, if it cannot.

    Moving it with a transform would need its path data to be rewritten, and
    the even-odd rule fills holes the nonzero rule leaves solid. How solid
    it is, is for `_icon` to judge, with the rest of the file.
    """
    if "transform" in style:
        msg = f"a `<{name}>` in it is moved or scaled with a `transform`"
        raise UnusableIconError(msg)
    if style.get("visibility") in {"hidden", "collapse"}:
        msg = (
            f"a `<{name}>` in it is hidden with `visibility`, and something "
            "inside it may show anyway"
        )
        raise UnusableIconError(msg)
    for key in _HIDES:
        if style.get(key, "none") != "none":
            msg = (
                f"a `<{name}>` in it uses a `{key}`, and an icon is its paths, "
                "nothing hidden or changed"
            )
            raise UnusableIconError(msg)
    if style.get("fill-rule") == "evenodd":
        msg = (
            "it uses the even-odd fill rule, and Home Assistant fills "
            "icons with the nonzero rule"
        )
        raise UnusableIconError(msg)
    # A gradient or a pattern can fade to nothing, and which parts it does
    # is up to the paint, not the path.
    if style.get("fill", "").strip().lower().startswith("url("):
        msg = (
            f"a `<{name}>` in it is filled with a gradient or a pattern, and "
            "Home Assistant draws icons in one solid color"
        )
        raise UnusableIconError(msg)


def _absolute_start(data: str) -> str:
    """Return path data that starts with an absolute move.

    The paths are joined into one, and a relative `m` at the start of a
    later one would then move from where the one before it ended, instead
    of from the corner. Its first point is absolute anyway, so it is written
    as `M`, and the pairs after it stay relative lines, as they were.
    """
    if not (found := _RELATIVE_START.match(data)):
        return data
    rest = data[found.end() :]
    lines = "l" if rest[:1] and rest[:1] in "0123456789.+-" else ""
    return f"M{found.group(1)} {found.group(2)}{lines}{rest}"


def _is_arc_data(numbers: str) -> bool:
    """Return whether the numbers of an arc come in whole arcs.

    An arc takes seven: two radii, a rotation, two flags and where it ends.
    A flag is a single `0` or `1`, and may be written right against what
    follows it, like `a1 1 0 011 1`, so they are read one at a time.
    """
    rest = numbers
    arcs = 0
    while rest.strip():
        for kind in ("number", "number", "number", "flag", "flag", "number", "number"):
            found = (_ARC_FLAG if kind == "flag" else _ARC_NUMBER).match(rest)
            if not found:
                return False
            rest = rest[found.end() :]
        arcs += 1
    return arcs > 0


def _is_path_data(data: str) -> bool:
    """Return whether path data draws what it says, as far as it can be told.

    It starts with a move, and every command has the numbers it needs. A
    browser stops drawing a path at the first thing that is off, and says
    nothing about it.
    """
    if not _PATH_DATA.match(data) or data.lstrip()[:1] not in {"M", "m"}:
        return False

    commands = _COMMAND.findall(data)
    arguments = _COMMAND.split(data)[1:]
    for command, numbers in zip(commands, arguments, strict=True):
        count = len(re.findall(_NUMBER, numbers))
        if command in "Aa":
            if not _is_arc_data(numbers):
                return False
            continue
        # What is not a number is only there to separate them, a comma at
        # most at a time, and only between two. An `e` with nothing after it,
        # left behind by a broken exponent, is no separator either.
        compact = re.sub(r"\s+", "", re.sub(_NUMBER, "N", numbers))
        if not re.fullmatch(r"(?:N(?:,(?=N))?)*", compact):
            return False
        needs = _COMMAND_NUMBERS[command.lower()]
        if needs == 0:
            if count:
                return False
        elif not count or count % needs:
            return False
    return True


def _path_data(path: ET.Element, paint: _Paint) -> str | None:
    """Return the data of one path, None for one that draws nothing, or why not.

    A path with neither a fill nor an outline is an editor's helper, like
    the box Material icons come with to keep their size. Nobody sees it.
    """
    if not paint.filled and not paint.stroked:
        return None
    if not paint.filled:
        msg = (
            "a path in it is not filled, so it is drawn with a stroke, "
            "and Home Assistant fills icons"
        )
        raise UnusableIconError(msg)
    if paint.stroked:
        msg = (
            "a path in it has an outline as well, a `stroke`, and Home "
            "Assistant only fills icons"
        )
        raise UnusableIconError(msg)

    data = (path.get("d") or "").strip()
    if not data:
        return None
    if not _is_path_data(data):
        msg = "a path in it holds something other than path data"
        raise UnusableIconError(msg)
    return _absolute_start(data)


def _paint(style: dict[str, str], around: _Paint) -> _Paint:
    """Return how an element is drawn, with what it has from around it."""
    own_opacity = (
        around.own_opacity
        if style.get("opacity", "").lower() == "inherit"
        else _opacity(style.get("opacity"))
    )
    return _Paint(
        fill=style.get("fill", around.fill),
        fill_opacity=(
            _opacity(style["fill-opacity"])
            if "fill-opacity" in style
            else around.fill_opacity
        ),
        opacity=around.opacity * own_opacity,
        own_opacity=own_opacity,
        stroke=style.get("stroke", around.stroke),
        stroke_width=style.get("stroke-width", around.stroke_width),
    )


def _paths(element: ET.Element, paint: _Paint, depth: int = 0) -> Iterator[_Layer]:
    """Yield every path below an element, with how it is drawn, or say why not.

    An icon is filled, with the nonzero rule: that is all the frontend
    draws. So everything in it has to be a path drawn that way, as it is in
    the file. Spook does not draw it again for you.
    """
    if depth > _MAX_DEPTH:
        msg = f"its groups are nested more than {_MAX_DEPTH} deep"
        raise UnusableIconError(msg)

    for child in element:
        if (name := _local_name(child.tag)) is None or name in _DRAWS_NOTHING:
            continue

        style = _style(child)

        # A hidden layer, like an editor's sketch, is not drawn at all, and
        # nothing in it can show again.
        if style.get("display") == "none":
            continue

        _check_presentation(name, style)

        # Without a fill of its own, it has the one around it.
        child_paint = _paint(style, paint)

        if name == "g":
            yield from _paths(child, child_paint, depth + 1)
            continue

        if name != "path":
            msg = f"it holds a `<{name}>`, and only `<path>` can be used"
            raise UnusableIconError(msg)

        if data := _path_data(child, child_paint):
            color, alpha = _color(child_paint.fill)
            yield _Layer(
                data,
                color,
                child_paint.opacity * child_paint.fill_opacity * alpha,
            )


def _icon(
    layers: list[_Layer],
    view_box: str,
    words: tuple[tuple[str, ...], tuple[str, ...]] = ((), ()),
    origin: IconOrigin | None = None,
    recipe: str | None = None,
) -> LocalIcon:
    """Return the icon the paths make: one solid layer, and maybe a light one.

    That is what Home Assistant draws: a duotone icon, like the ones of
    Phosphor, has its light layer drawn at half strength, in the same color,
    over the solid one. However see-through the light layer is in the file.
    """
    # A path nobody can see is drawn by nobody, like a hidden one.
    shown = [layer for layer in layers if layer.opacity > 0]
    if not shown:
        msg = "it draws nothing: every path in it is fully see-through"
        raise UnusableIconError(msg)

    solid = [layer for layer in shown if layer.opacity >= 1]
    light = [layer for layer in shown if layer.opacity < 1]
    if not solid:
        msg = (
            "every path in it is see-through, and Home Assistant draws a "
            "see-through layer only on top of a solid one"
        )
        raise UnusableIconError(msg)

    if light:
        opacities = sorted({layer.opacity for layer in light})
        if opacities[-1] - opacities[0] > _SAME_OPACITY:
            msg = (
                "its paths are see-through in more than one way, and Home "
                "Assistant draws icons with one solid layer and one light one"
            )
            raise UnusableIconError(msg)

        # One color, so the light layer only looks lighter. In two, it was
        # drawn to look different, and that does not survive.
        if len({layer.color for layer in shown}) > 1:
            msg = (
                "its solid and see-through paths have different colors, and "
                "Home Assistant draws both layers of an icon in one color"
            )
            raise UnusableIconError(msg)

    return LocalIcon(
        path=" ".join(layer.data for layer in solid),
        view_box=view_box,
        secondary_path=" ".join(layer.data for layer in light) or None,
        keywords=words[0],
        aliases=words[1],
        origin=origin,
        recipe=recipe,
    )


def _refuse_entities(content: bytes) -> None:
    """Say so when a file defines XML entities, in whatever encoding it is.

    Expat reads the encoding the file declares, so a file in UTF-16 cannot
    hide a declaration from a look at its bytes.
    """

    def _refuse(*_args: object) -> None:
        msg = "it defines XML entities, which an icon has no need for"
        raise UnusableIconError(msg)

    parser = expat.ParserCreate()
    parser.EntityDeclHandler = _refuse
    try:
        parser.Parse(content, True)  # noqa: FBT003
    except expat.ExpatError as err:
        msg = f"it cannot be read as SVG: {err}"
        raise UnusableIconError(msg) from err
    except (LookupError, ValueError) as err:
        msg = f"it cannot be read as SVG, its encoding is unknown: {err}"
        raise UnusableIconError(msg) from err


def parse_icon(content: bytes) -> LocalIcon:
    """Return the icon in the content of an SVG file, or say why there is none.

    Read with Python's own XML parser. ElementTree never fetches anything
    from elsewhere, nothing over `MAX_FILE_SIZE` gets this far, and a file
    that defines entities, the stuff an XML bomb is made of, is refused
    before it is parsed. No icon needs one.
    """
    _refuse_entities(content)

    try:
        svg = ET.fromstring(content)  # noqa: S314
    except (LookupError, ValueError) as err:
        msg = f"it cannot be read as SVG, its encoding is unknown: {err}"
        raise UnusableIconError(msg) from err
    except ET.ParseError as err:
        msg = f"it cannot be read as SVG: {err}"
        raise UnusableIconError(msg) from err

    if _local_name(svg.tag) != "svg":
        msg = "it is not an SVG: there is no `<svg>` around it"
        raise UnusableIconError(msg)

    # A stylesheet can change any path in the file, from anywhere in it,
    # even from inside `<defs>`. What it changes is not worth guessing.
    if any(_local_name(element.tag) == "style" for element in svg.iter()):
        msg = (
            "it has a stylesheet, a `<style>`, so Spook cannot tell how its "
            "paths are drawn"
        )
        raise UnusableIconError(msg)

    view_box = _view_box(svg)
    style = _style(svg)
    _check_presentation("svg", style)
    if style.get("display") == "none":
        msg = "it draws nothing: all of it is hidden, with `display` set to none"
        raise UnusableIconError(msg)

    layers = list(_paths(svg, _paint(style, _Paint())))
    if not layers:
        msg = "it draws nothing: there is no `<path>` in it"
        raise UnusableIconError(msg)

    return _icon(layers, view_box, _words(svg), _origin(svg), _recipe(svg))


@dataclass(slots=True)
class _Read:
    """A file as it was read: when it was changed, and what it turned out to be."""

    # Its size, when it changed, and which file it is: a file put in place
    # with an old date and the same size is still read again.
    changed: tuple[int, int, int, int]
    icon: LocalIcon | None
    reason: str | None

    # Could not be read at all, like for a moment it had no permission to.
    # Read again next time, even when it did not change since.
    again: bool = False


class LocalIconReader:
    """Reads the folder, and remembers each file until it changes."""

    def __init__(self, folder: Path) -> None:
        """Initialize the reader."""
        self.folder = folder
        self.current = LocalIcons()
        self._read: dict[str, _Read] = {}
        self._lock = asyncio.Lock()

    def _read_file(self, file: Path, changed: tuple[int, int, int, int]) -> _Read:
        """Read one file, or say why it cannot be an icon."""
        size = changed[0]
        if size > MAX_FILE_SIZE:
            reason = (
                f"it is {size / 1024:.0f} KB, and an icon can be "
                f"{MAX_FILE_SIZE // 1024} KB at most"
            )
            return _Read(changed, None, reason)

        try:
            # It may have grown since it was looked at: never more than this.
            with file.open("rb") as handle:
                content = handle.read(MAX_FILE_SIZE + 1)
            if len(content) > MAX_FILE_SIZE:
                reason = (
                    f"it is over {MAX_FILE_SIZE // 1024} KB, and an icon can "
                    f"be {MAX_FILE_SIZE // 1024} KB at most"
                )
                return _Read(changed, None, reason)
            return _Read(changed, parse_icon(content), None)
        except UnusableIconError as err:
            return _Read(changed, None, str(err))
        except OSError as err:
            return _Read(
                changed, None, f"it cannot be read: {err.strerror}", again=True
            )

    def _svg_files(
        self,
    ) -> Iterator[tuple[Path, tuple[int, int, int, int] | OSError]]:
        """Yield the SVG files in the folder by name, with when they changed.

        Hidden files, other files and folders are passed over: an editor's
        backup or a picture next to the icons is none of Spook's business.
        One that is there but cannot be looked at comes with why: it is not
        gone, and its icon and its issue are not either.
        """
        for file in sorted(self.folder.iterdir()):
            if file.name.startswith(".") or file.suffix.lower() != ".svg":
                continue
            try:
                status = file.stat()
            except FileNotFoundError:
                # Gone since the folder was listed, or a link to nothing.
                continue
            except OSError as err:
                yield file, err
                continue
            if not stat.S_ISREG(status.st_mode):
                continue
            yield (
                file,
                (status.st_size, status.st_mtime_ns, status.st_ctime_ns, status.st_ino),
            )

    def read(self) -> LocalIcons:
        """Read the folder, every file that changed since the last time.

        In the executor: it touches the disk.
        """
        # Only a folder that is not there is no set. One that cannot be
        # looked at, for a moment, is said so: its issues stay as they are.
        try:
            folder = self.folder.stat()
        except FileNotFoundError, NotADirectoryError:
            folder = None
        if folder is None or not stat.S_ISDIR(folder.st_mode):
            self._read.clear()
            return LocalIcons()

        icons: dict[str, LocalIcon] = {}
        unusable: dict[str, str] = {}
        files: dict[str, str] = {}
        seen: dict[str, _Read] = {}

        for file, changed in self._svg_files():
            name = _readable(file.name)
            read = self._read.get(name)
            if isinstance(changed, OSError):
                # As it was the last time, or said so: read again next time.
                read = (
                    _Read(read.changed, read.icon, read.reason, again=True)
                    if read is not None
                    else _Read(
                        (0, 0, 0, 0),
                        None,
                        f"it cannot be read: {changed.strerror}",
                        again=True,
                    )
                )
            elif read is None or read.again or read.changed != changed:
                read = self._read_file(file, changed)
            seen[name] = read

            stem = name.removesuffix(file.suffix)
            if (reason := _why_not(stem, read, icons)) is not None:
                unusable[name] = reason
            elif read.icon is not None:
                icons[stem] = read.icon
                files[stem] = name

        self._read = seen
        return LocalIcons(
            folder_exists=True,
            icons=icons,
            unusable=unusable,
            aliases=_aliases(icons),
            files=files,
        )

    async def async_read(self, hass: HomeAssistant) -> LocalIcons:
        """Read the folder again, and tell the repairs when something changed."""
        async with self._lock:
            found = await hass.async_add_executor_job(self.read)
            if found != self.current:
                self.current = found
                async_dispatcher_send(hass, SIGNAL_LOCAL_ICONS_CHANGED)
            return found


def _aliases(icons: dict[str, LocalIcon]) -> dict[str, str]:
    """Return the icon each old name answers for.

    An icon of that name wins: somebody made a new one after the rename.
    Two icons that claim one old name, the first by name gets it.
    """
    aliases: dict[str, str] = {}
    for name, icon in icons.items():
        for alias in icon.aliases:
            if alias not in icons and alias not in aliases:
                aliases[alias] = name
    return aliases


def describe_local_icon(name: str, icon: LocalIcon) -> dict[str, Any]:
    """Return an icon the way the websocket commands hand it out."""
    return {
        "name": name,
        "path": icon.path,
        "viewBox": icon.view_box,
        # Only what an icon has, like the frontend has it.
        **({"secondaryPath": icon.secondary_path} if icon.secondary_path else {}),
        **({"keywords": list(icon.keywords)} if icon.keywords else {}),
        **({"aliases": list(icon.aliases)} if icon.aliases else {}),
        **({"origin": describe_origin(icon.origin)} if icon.origin else {}),
    }


def describe_origin(origin: IconOrigin) -> dict[str, str]:
    """Return where an icon came from, the way the panel shows it."""
    described = {
        "source": origin.source,
        "license": origin.license,
        "license_url": origin.license_url,
        "author": origin.author,
        "author_url": origin.author_url,
    }
    return {key: value for key, value in described.items() if value is not None}


def _readable(file_name: str) -> str:
    r"""Return a file name as text that can be stored and sent anywhere.

    A name that is not UTF-8 on disk comes in with stand-ins for its bytes,
    which no JSON can hold, and it ends up in an issue. Each byte is written
    out as `\xff` instead, and a backslash of its own as two, so a file
    really called `boat\xff.svg` is not taken for it: still one name per
    file, and still no icon name.
    """
    return (
        file_name.replace("\\", "\\\\")
        .encode("utf-8", "surrogateescape")
        .decode("utf-8", "backslashreplace")
    )


def _why_not(name: str, read: _Read, icons: dict[str, LocalIcon]) -> str | None:
    """Say why a file read cannot join the icons found so far, if it cannot."""
    if not _NAME.fullmatch(name):
        return _bad_name(name)
    if read.icon is None:
        return read.reason or "it cannot be read"
    if name in icons:
        return f"another file is called `{name}` as well"
    if len(icons) == MAX_ICONS:
        return (
            f"there are more than {MAX_ICONS} icons in the folder, "
            "and this one comes after those by name"
        )
    return None


def _bad_name(stem: str) -> str:
    """Say why a file name is no icon name, and what would be."""
    reason = (
        f"`{stem}` is not a name an icon can have: lower case letters, "
        "digits, and hyphens between words"
    )
    if (suggestion := suggest_icon_name(stem)) is not None:
        reason += f", like `{suggestion}.svg`"
    return reason


async def async_get_local_icons(hass: HomeAssistant) -> LocalIcons:
    """Return what the folder holds now, read again for the occasion."""
    if (reader := hass.data.get(DATA_LOCAL_ICONS)) is None:
        return LocalIcons()
    return await reader.async_read(hass)


@callback
def async_follow_local_icons(
    hass: HomeAssistant, action: Callable[[], None]
) -> CALLBACK_TYPE:
    """Call the action whenever an icon in the folder came, went or broke."""
    return async_dispatcher_connect(hass, SIGNAL_LOCAL_ICONS_CHANGED, action)


async def async_setup_local_icons(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Read the folder, and keep an eye on it while Spook runs.

    Returns what stops that, for when Spook unloads.
    """
    reader = LocalIconReader(Path(hass.config.path(LOCAL_ICONS_FOLDER)))

    async def _async_look(_: datetime | None = None) -> None:
        """Look at the folder, and shrug when it cannot be read.

        A folder Spook may not list is no reason to stop loading. The
        repair says it could not look, and the next minute tries again.
        """
        try:
            await reader.async_read(hass)
        except OSError:
            LOGGER.debug("Spook could not read %s", reader.folder, exc_info=True)

    await _async_look()

    # Only now: a setup cancelled during the first look leaves nothing behind.
    hass.data[DATA_LOCAL_ICONS] = reader
    stop_looking = async_track_time_interval(
        hass,
        _async_look,
        _LOOK_EVERY,
        name="Spook local icons",
        cancel_on_shutdown=True,
    )

    @callback
    def _async_unload() -> None:
        """Stop looking at the folder."""
        stop_looking()
        hass.data.pop(DATA_LOCAL_ICONS, None)

    return _async_unload
