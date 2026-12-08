"""Spook - Your homie. Taking an icon from Iconify into your own `my:` icons.

Iconify hands out the icons of some 290 open icon sets, from one API. Spook
asks it, never the browser: the panel gets path data Spook cleaned, the way
an upload is cleaned, and never an SVG somebody else wrote. Saved, an icon
is one of your files, as it was that moment. No link back, no updates.

Nothing goes to Iconify until somebody searches. What they typed does.

The sets left out: colour sets, emoji sets and the ones Iconify hides.
Home Assistant draws an icon in one colour. An AI agent's search leaves the
logo sets out too, unless asked: "fire" should not find Firefox.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import timedelta
import json
import math
from typing import TYPE_CHECKING, Any, Final
from xml.sax.saxutils import quoteattr

import aiohttp

from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from .local_icons import (
    MAX_ORIGIN_LENGTH,
    IconOrigin,
    suggest_icon_name,
    tidy_keywords,
)

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.core import HomeAssistant

ICONIFY_API: Final = "https://api.iconify.design"

# What `source` says in the file of an icon taken from Iconify.
SOURCE_PREFIX: Final = "iconify"

# A page of results. Iconify asks for at least 32 too.
PAGE_SIZE: Final = 32
# Iconify answers 999 at most, and nobody looks past a few pages.
MAX_PAGES: Final = 10

# How long Spook waits for an answer, in seconds.
_TIMEOUT: Final = 10

# The list of sets changes when Iconify adds one: once a day is plenty.
_KEEP_FOR: Final = timedelta(days=1)

# What Spook reads of an answer at most. The biggest it asks for, the
# keywords of Material Design Icons, is about 400 KB.
_MAX_ANSWER: Final = 2 * 1024 * 1024

# Iconify's own category of the emoji sets. Some are not colour sets, but
# an emoji drawn in one colour is no icon either.
_EMOJI: Final = "Emoji"

# Iconify's categories of the sets that draw logos: of brands, social
# networks, programming languages and tools. "Fire" finds Firefox there.
_BRAND_CATEGORIES: Final = frozenset({"Brands / Social", "Logos", "Programming"})
# Logo sets in another category, or in none, by prefix.
_BRAND_SETS: Final = frozenset(
    {"cib", "devicon", "devicon-plain", "logos", "simple-icons", "skill-icons"}
)

# What Iconify takes for an icon without a size of its own.
_DEFAULT_SIZE: Final = 16

# An alias of an alias of an alias: more is a loop.
_MAX_ALIAS_DEPTH: Final = 8

# Why a question to Iconify got no answer, for the panel to say.
UNREACHABLE: Final = "iconify_unreachable"
NOT_FOUND: Final = "iconify_not_found"
BAD_ANSWER: Final = "iconify_bad_answer"


class IconifyError(Exception):
    """Iconify gave no answer Spook can use, with a code and why."""

    def __init__(self, code: str, message: str) -> None:
        """Initialize the error."""
        super().__init__(message)
        self.code = code


# What Iconify says of a set, each part asked for by name.
@dataclass(frozen=True, slots=True)
class IconifySet:  # pylint: disable=too-many-instance-attributes
    """One of Iconify's icon sets: what it is called, its licence, its maker."""

    prefix: str
    name: str
    total: int
    license: str
    license_url: str | None
    author: str
    author_url: str | None
    #: Iconify's category of the set, like "Material" or "Brands / Social".
    category: str | None = None

    @property
    def brands(self) -> bool:
        """Return whether the set draws logos, of brands and the like."""
        return (
            self.category in _BRAND_CATEGORIES
            or self.prefix in _BRAND_SETS
            or self.prefix.endswith("-brands")
        )


@dataclass(frozen=True, slots=True)
class SearchPage:
    """What a search found: the icons on this page, and whether there is more."""

    icons: tuple[str, ...]
    more: bool


@dataclass(slots=True)
class _Kept:
    """What Spook keeps of Iconify's answers, for a day."""

    sets: dict[str, IconifySet] | None = None
    sets_at: datetime | None = None
    sets_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    # The keywords of each set, by icon, for the sets that have any.
    categories: dict[str, tuple[datetime, dict[str, tuple[str, ...]]]] = field(
        default_factory=dict
    )


DATA_ICONIFY: HassKey[_Kept] = HassKey("spook_iconify")


def _kept(hass: HomeAssistant) -> _Kept:
    """Return what Spook keeps of Iconify's answers."""
    if (kept := hass.data.get(DATA_ICONIFY)) is None:
        kept = hass.data[DATA_ICONIFY] = _Kept()
    return kept


def _fresh(at: datetime | None) -> bool:
    """Return whether something kept at that time is still good."""
    return at is not None and dt_util.utcnow() - at < _KEEP_FOR


async def _async_ask(
    hass: HomeAssistant, path: str, params: dict[str, str] | None = None
) -> Any:
    """Ask Iconify's API, and return its answer as JSON. Or say why not."""
    session = async_get_clientsession(hass)
    try:
        async with (
            asyncio.timeout(_TIMEOUT),
            session.get(f"{ICONIFY_API}{path}", params=params) as response,
        ):
            if response.status == 404:  # noqa: PLR2004
                msg = "Iconify does not know that."
                raise IconifyError(NOT_FOUND, msg)
            if response.status != 200:  # noqa: PLR2004
                msg = f"Iconify answered with {response.status}."
                raise IconifyError(BAD_ANSWER, msg)
            # A read gives what came so far, not all of it: read on, but
            # never more than an answer can be.
            body = bytearray()
            async for chunk in response.content.iter_chunked(64 * 1024):
                body += chunk
                if len(body) > _MAX_ANSWER:
                    break
    except (TimeoutError, aiohttp.ClientError) as err:
        msg = "Iconify cannot be reached."
        raise IconifyError(UNREACHABLE, msg) from err

    if len(body) > _MAX_ANSWER:
        msg = "Iconify answered with more than an icon set can be."
        raise IconifyError(BAD_ANSWER, msg)
    try:
        return json.loads(body)
    except ValueError as err:
        msg = "Iconify answered with something that is not JSON."
        raise IconifyError(BAD_ANSWER, msg) from err


def _text(value: Any) -> str | None:
    """Return a value of an answer as text, only when it is text."""
    return value if isinstance(value, str) and value else None


def _link(value: Any) -> str | None:
    """Return a link of an answer, only one to a web page, and not too long.

    A longer one would be written, but not read back from the file.
    """
    link = _text(value)
    if not link or not link.startswith("https://"):
        return None
    return link if len(link) <= MAX_ORIGIN_LENGTH else None


def _usable_set(prefix: str, info: Any) -> IconifySet | None:
    """Return a set as Spook offers it, or None for one it leaves out."""
    if (
        not isinstance(info, dict)
        or info.get("palette") is not False
        or info.get("hidden")
        or info.get("category") == _EMOJI
        or suggest_icon_name(prefix) != prefix
    ):
        return None

    license_info = info.get("license") or {}
    author_info = info.get("author") or {}
    if not isinstance(license_info, dict) or not isinstance(author_info, dict):
        return None
    total = info.get("total")
    return IconifySet(
        prefix=prefix,
        name=_text(info.get("name")) or prefix,
        total=total if isinstance(total, int) else 0,
        license=_text(license_info.get("title"))
        or _text(license_info.get("spdx"))
        or "",
        license_url=_link(license_info.get("url")),
        author=_text(author_info.get("name")) or "",
        author_url=_link(author_info.get("url")),
        category=_text(info.get("category")),
    )


async def async_get_sets(hass: HomeAssistant) -> dict[str, IconifySet]:
    """Return the sets Spook offers, by prefix. Asked once a day."""
    kept = _kept(hass)
    async with kept.sets_lock:
        if kept.sets is not None and _fresh(kept.sets_at):
            return kept.sets

        answer = await _async_ask(hass, "/collections")
        if not isinstance(answer, dict):
            msg = "Iconify answered with no list of sets."
            raise IconifyError(BAD_ANSWER, msg)

        sets = {
            prefix: found
            for prefix, info in answer.items()
            if (found := _usable_set(prefix, info)) is not None
        }
        kept.sets = sets
        kept.sets_at = dt_util.utcnow()
        return sets


async def async_search(
    hass: HomeAssistant,
    query: str,
    *,
    page: int = 0,
    prefixes: list[str] | None = None,
    include_brands: bool = True,
) -> SearchPage:
    """Search Iconify, in the sets Spook offers, or in these of them.

    Without `include_brands`, the logo sets are left out, unless they are
    asked for by prefix. Iconify's own `start` is refused by its API, so a
    later page asks for all pages up to it, and takes the last.
    """
    sets = await async_get_sets(hass)
    if prefixes is None:
        wanted = [
            prefix
            for prefix, found_set in sets.items()
            if include_brands or not found_set.brands
        ]
    else:
        wanted = [prefix for prefix in prefixes if prefix in sets]
    if not wanted:
        return SearchPage((), more=False)

    page = max(0, min(page, MAX_PAGES - 1))
    limit = PAGE_SIZE * (page + 1)
    answer = await _async_ask(
        hass,
        "/search",
        {"query": query, "limit": str(limit), "prefixes": ",".join(sorted(wanted))},
    )
    found = answer.get("icons") if isinstance(answer, dict) else None
    if not isinstance(found, list):
        msg = "Iconify answered with no icons."
        raise IconifyError(BAD_ANSWER, msg)

    icons = tuple(
        icon
        for icon in found
        if isinstance(icon, str) and icon.partition(":")[0] in sets
    )
    total = answer.get("total")
    return SearchPage(
        icons[PAGE_SIZE * page : limit],
        more=isinstance(total, int) and total >= limit and page + 1 < MAX_PAGES,
    )


def split_icon(icon: str) -> tuple[str, str] | None:
    """Return the prefix and name of `lucide:heater`, or None for no icon."""
    prefix, _, name = icon.partition(":")
    if not prefix or not name:
        return None
    if suggest_icon_name(prefix) != prefix or suggest_icon_name(name) != name:
        return None
    return prefix, name


def _number(value: Any, default: float) -> float:
    """Return a number of an answer, or the default.

    JSON as Python reads it has infinity and not-a-number too: no size.
    """
    if isinstance(value, bool) or not isinstance(value, int | float):
        return default
    if not math.isfinite(value):
        return default
    return float(value)


def _resolve(answer: dict[str, Any], name: str) -> tuple[str, dict[str, Any]]:
    """Return the body of an icon and how it is drawn, its aliases followed.

    An alias draws another icon, maybe turned or flipped. What it says of
    its own wins over the icon it draws, a turn adds up, a flip undoes one.
    """
    icons = answer.get("icons") or {}
    aliases = answer.get("aliases") or {}
    rotate = 0
    h_flip = False
    v_flip = False
    sizes: dict[str, Any] = {}

    for _ in range(_MAX_ALIAS_DEPTH):
        if name in icons and isinstance(icons[name], dict):
            icon = icons[name]
            body = icon.get("body")
            if not isinstance(body, str):
                break
            rotate += int(_number(icon.get("rotate"), 0))
            h_flip ^= bool(icon.get("hFlip"))
            v_flip ^= bool(icon.get("vFlip"))
            for key in ("left", "top", "width", "height"):
                sizes.setdefault(key, icon.get(key))
            return body, {
                "rotate": rotate,
                "h_flip": h_flip,
                "v_flip": v_flip,
                **sizes,
            }
        alias = aliases.get(name)
        if not isinstance(alias, dict) or not isinstance(alias.get("parent"), str):
            break
        rotate += int(_number(alias.get("rotate"), 0))
        h_flip ^= bool(alias.get("hFlip"))
        v_flip ^= bool(alias.get("vFlip"))
        for key in ("left", "top", "width", "height"):
            if key in alias:
                sizes.setdefault(key, alias[key])
        name = alias["parent"]

    msg = "Iconify does not have that icon."
    raise IconifyError(NOT_FOUND, msg)


def _format(number: float) -> str:
    """Return a number the way SVG writes it, without a needless `.0`."""
    return f"{number:g}"


def icon_svg(answer: Any, name: str) -> bytes:
    """Return an SVG file of an icon, from Iconify's answer for its set.

    The way Iconify draws it itself: the set's size where the icon has none,
    a turn or a flip as a transform around the body. The cleaner makes an
    icon of it like of any upload.
    """
    if not isinstance(answer, dict):
        msg = "Iconify answered with no icons."
        raise IconifyError(BAD_ANSWER, msg)
    body, drawn = _resolve(answer, name)

    left = _number(drawn.get("left"), _number(answer.get("left"), 0))
    top = _number(drawn.get("top"), _number(answer.get("top"), 0))
    width = _number(drawn.get("width"), _number(answer.get("width"), _DEFAULT_SIZE))
    height = _number(drawn.get("height"), _number(answer.get("height"), _DEFAULT_SIZE))

    # Ported from `iconToSVG` of Iconify's own utilities.
    transforms: list[str] = []
    rotate = drawn["rotate"]
    if drawn["h_flip"]:
        if drawn["v_flip"]:
            rotate += 2
        else:
            transforms.append(f"translate({_format(width + left)} {_format(-top)})")
            transforms.append("scale(-1 1)")
            top = left = 0
    elif drawn["v_flip"]:
        transforms.append(f"translate({_format(-left)} {_format(height + top)})")
        transforms.append("scale(1 -1)")
        top = left = 0

    rotate %= 4
    if rotate == 1:
        center = height / 2 + top
        transforms.insert(0, f"rotate(90 {_format(center)} {_format(center)})")
    elif rotate == 2:  # noqa: PLR2004
        transforms.insert(
            0,
            f"rotate(180 {_format(width / 2 + left)} {_format(height / 2 + top)})",
        )
    elif rotate == 3:  # noqa: PLR2004
        center = width / 2 + left
        transforms.insert(0, f"rotate(-90 {_format(center)} {_format(center)})")
    if rotate % 2 == 1:
        left, top = top, left
        width, height = height, width

    if transforms:
        body = f"<g transform={quoteattr(' '.join(transforms))}>{body}</g>"
    view_box = " ".join(_format(number) for number in (left, top, width, height))
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{view_box}">{body}</svg>'
    ).encode()


async def async_icon_files(
    hass: HomeAssistant, icons: list[str]
) -> dict[str, bytes | IconifyError]:
    """Return the SVG file of each icon, or why there is none.

    One question per set, all at once. A set that does not answer fails
    only its own icons.
    """
    by_set: dict[str, list[str]] = {}
    files: dict[str, bytes | IconifyError] = {}
    for icon in icons:
        if (split := split_icon(icon)) is None:
            files[icon] = IconifyError(NOT_FOUND, "That is no icon of Iconify.")
            continue
        by_set.setdefault(split[0], []).append(split[1])

    async def _async_set(prefix: str, names: list[str]) -> None:
        try:
            answer = await _async_ask(
                hass, f"/{prefix}.json", {"icons": ",".join(names)}
            )
        except IconifyError as err:
            for name in names:
                files[f"{prefix}:{name}"] = err
            return
        for name in names:
            try:
                files[f"{prefix}:{name}"] = icon_svg(answer, name)
            except IconifyError as err:
                files[f"{prefix}:{name}"] = err

    await asyncio.gather(
        *(_async_set(prefix, names) for prefix, names in by_set.items())
    )
    return files


async def _async_categories(
    hass: HomeAssistant, prefix: str
) -> dict[str, tuple[str, ...]]:
    """Return the categories each icon of a set is in, by its name.

    Few sets have them, Material Design Icons does: "Home Automation",
    "Weather". A set that has none, or an answer that does not come, is
    no categories: they are only keywords.
    """
    kept = _kept(hass)
    if (found := kept.categories.get(prefix)) is not None and _fresh(found[0]):
        return found[1]

    try:
        answer = await _async_ask(hass, "/collection", {"prefix": prefix})
    except IconifyError:
        return {}

    by_icon: dict[str, list[str]] = {}
    categories = answer.get("categories") if isinstance(answer, dict) else None
    if isinstance(categories, dict):
        for category, names in categories.items():
            if not isinstance(category, str) or not isinstance(names, list):
                continue
            for name in names:
                if isinstance(name, str):
                    by_icon.setdefault(name, []).append(category)

    found_now = {name: tuple(found) for name, found in by_icon.items()}
    kept.categories[prefix] = (dt_util.utcnow(), found_now)
    return found_now


async def async_keywords(
    hass: HomeAssistant, icon: str, query: str | None
) -> tuple[str, ...]:
    """Return the keywords an icon comes with: its words, its set's, the search.

    The words of its name, the categories its set puts it in, where the set
    has any, and what was searched for.
    """
    if (split := split_icon(icon)) is None:
        return ()
    prefix, name = split
    categories = (await _async_categories(hass, prefix)).get(name, ())
    words = [*name.split("-"), *(found.replace("/", ",") for found in categories)]
    if query:
        words.append(query)
    return tidy_keywords(word for word in words if not word.isdigit())


def suggested_name(icon: str, taken: set[str]) -> str:
    """Return the name to suggest for an icon: its own, or with its set's.

    `heater`, and `lucide-heater` when `heater` is taken.
    """
    prefix, _, name = icon.partition(":")
    own = suggest_icon_name(name) or "icon"
    if own not in taken:
        return own
    return suggest_icon_name(f"{prefix}-{name}") or own


def origin_of(icon: str, found_set: IconifySet) -> IconOrigin:
    """Return where an icon from Iconify came from, for its file."""
    return IconOrigin(
        source=f"{SOURCE_PREFIX}:{icon}",
        license=found_set.license or None,
        license_url=found_set.license_url,
        author=found_set.author or None,
        author_url=found_set.author_url,
    )


async def async_icon_file(hass: HomeAssistant, icon: str) -> tuple[bytes, IconifySet]:
    """Return the SVG file of one icon, and its set. Or say why not.

    Only of a set Spook offers: never one of a colour set, asked for by
    name anyway.
    """
    sets = await async_get_sets(hass)
    if (split := split_icon(icon)) is None or split[0] not in sets:
        msg = f"{icon} is no icon of a set Spook takes from Iconify."
        raise IconifyError(NOT_FOUND, msg)

    found = (await async_icon_files(hass, [icon]))[icon]
    if isinstance(found, IconifyError):
        raise found
    return found, sets[split[0]]


def describe_set(found: IconifySet) -> dict[str, Any]:
    """Return a set the way the panel shows it."""
    described: dict[str, Any] = {
        "prefix": found.prefix,
        "name": found.name,
        "total": found.total,
        "license": found.license,
        "license_url": found.license_url,
        "author": found.author,
        "author_url": found.author_url,
    }
    return {key: value for key, value in described.items() if value is not None}
