"""Spook - Your homie."""

from __future__ import annotations

from pathlib import Path
import re
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....const import DOMAIN
from ....icons.cleaning import MAX_UPLOAD_SIZE, IconCleaningError
from ....icons.iconify import IconifyError, async_icon_file, async_keywords, origin_of
from ....icons.local_icon_writing import LocalIconWriteError
from ....icons.local_icons import IconOrigin, is_icon_name
from ....icons.picture_tracing import MAX_PICTURE_SIZE, TraceSettings
from ....icons.uploads import (
    MAX_PICTURE_TEXT,
    IconSource,
    async_clean,
    async_name_taken,
    async_save_icon,
    describe_trace,
    picture_content,
)
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ...file.allowed_paths import ConfigFolder

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# Where the icon comes from: one of these, never two.
SOURCES = ("svg", "iconify", "picture", "picture_file")

# How a picture is traced. Only for one.
TRACE_FIELDS = ("threshold", "smoothing", "invert")

# What an agent often puts in front of base64: a data URL's header.
_DATA_URL = re.compile(r"^data:[^,]*;base64,")


class PictureError(Exception):
    """A picture that is not read, with why: no base64, or a file not open."""


def _read_picture_file(hass: HomeAssistant, given: str) -> bytes:
    """Read a picture in the configuration folder, never more than one can be.

    The same folders the file actions of Spook read from: Home Assistant's
    own check, its `allowlist_external_dirs`, which has `www` in it from the
    start. Links and `..` are followed to where they lead first, so neither
    climbs out. In the configuration folder, only a folder on that list by
    its own name is open, never `.storage`.

    Runs in the executor: it touches the disk.
    """
    config = Path(hass.config.config_dir).resolve()
    # Joined, an absolute path stays itself: `/config/www/logo.png` works too.
    path = (config / given).resolve()
    if (
        not path.is_relative_to(config)
        or not hass.config.is_allowed_path(str(path))
        or ConfigFolder.of(hass).refuses(path)
    ):
        msg = (
            f"'{given}' is not in a folder of the configuration Spook may read "
            "from. Put the picture in www, like 'www/logo.png', or add its "
            "folder to allowlist_external_dirs."
        )
        raise PictureError(msg)

    if not path.is_file():
        msg = f"There is no file '{given}' in the configuration."
        raise PictureError(msg)

    # One byte over the limit is enough for the tracer to refuse it as too
    # big, without reading a file of gigabytes.
    with path.open("rb") as handle:
        return handle.read(MAX_PICTURE_SIZE + 1)


async def _async_picture(hass: HomeAssistant, args: dict[str, Any]) -> bytes:
    """Return the picture: sent along in base64, or read from the configuration.

    Raises `PictureError` for one that is not base64, or a file that is not
    read.
    """
    if "picture_file" in args:
        return await hass.async_add_executor_job(
            _read_picture_file, hass, args["picture_file"]
        )

    # A data URL, or base64 wrapped over lines, is still the same picture.
    text = re.sub(r"\s", "", _DATA_URL.sub("", args["picture"].strip()))
    try:
        return picture_content(text)
    except ValueError as err:
        msg = f"The picture cannot be read: {err}."
        raise PictureError(msg) from err


async def _async_source(
    hass: HomeAssistant, args: dict[str, Any], name: str
) -> tuple[IconSource, IconOrigin | None, tuple[str, ...]]:
    """Return the drawing to clean, where it came from, and its keywords.

    One of Iconify comes with its origin and the words of its name. Raises
    `IconifyError` for one Iconify does not hand out.
    """
    if "picture" in args or "picture_file" in args:
        picture = await _async_picture(hass, args)
        return IconSource(picture, None, picture=True), None, ()

    if "iconify" not in args:
        return IconSource(args["svg"].encode(), f"{name}.svg"), None, ()

    content, found_set = await async_icon_file(hass, args["iconify"])
    return (
        IconSource(content, f"{name}.svg"),
        origin_of(args["iconify"], found_set),
        await async_keywords(hass, args["iconify"], None),
    )


def _coded_error(
    message: str, code: str, trace: TraceSettings | None = None
) -> ToolResult:
    """Return a refusal with its code, the one the panel says it with."""
    data: dict[str, Any] = {"error": message, "code": code}
    if trace is not None:
        data["trace"] = describe_trace(trace)
    return ToolResult(data=data, error=True)


def _refused(err: IconCleaningError, source: IconSource | None) -> ToolResult:
    """Return why a drawing or picture cannot be an icon, with what to try."""
    if source is None or not source.picture:
        return _coded_error(
            f"The drawing cannot be an icon: {err}. Nothing changed.", err.code
        )

    message = f"The picture cannot be an icon: {err}. Nothing changed."
    if err.traced is not None:
        # Another threshold, or tracing the background, may well do.
        message += (
            f" It was traced at threshold {err.traced.threshold}; another "
            "threshold, or invert, may work. A logo or a silhouette on a "
            "plain background works best."
        )
    return _coded_error(message, err.code, err.traced)


def _problem_with(args: dict[str, Any], name: str) -> ToolResult | None:
    """Return what is wrong with the arguments, before anything is read."""
    if sum(key in args for key in SOURCES) != 1:
        return error(
            "Give svg, iconify, picture or picture_file, one of them. Nothing changed."
        )

    is_picture = "picture" in args or "picture_file" in args
    if not is_picture and any(key in args for key in TRACE_FIELDS):
        return error(
            "threshold, smoothing and invert are for a picture only. Nothing changed."
        )

    if not is_icon_name(name):
        return error(
            f"'{name}' is no name an icon can have: lower case letters, "
            "digits, and hyphens between words. Nothing changed."
        )

    if "svg" in args and len(args["svg"].encode()) > MAX_UPLOAD_SIZE:
        return error(
            f"The SVG is over {MAX_UPLOAD_SIZE // 1024} KB, which is a "
            "drawing, not an icon. Nothing changed."
        )

    if "picture" in args and len(args["picture"]) > MAX_PICTURE_TEXT:
        return _coded_error(
            f"The picture is over {MAX_PICTURE_SIZE // 1024} KB, and a "
            "picture can be that at most. Nothing changed.",
            "too_big",
        )

    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Save an SVG drawing, an icon of Iconify, or a picture, as the user's own."""

    domain = DOMAIN
    name = "spook__add_icon"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:vector-square-plus"
    title = "Add an icon"
    description = (
        "Save an SVG drawing, an icon of Iconify, or a picture traced into an "
        "icon, as one of the user's own icons, 'my:<name>', in spook/icons/ "
        "of the configuration. Use it when someone wants an icon that no set "
        "has, after spook__search_icons found nothing that fits, or wants "
        "their logo, a PNG, a photo of a silhouette, or another picture as an "
        "icon: take one spook__search_iconify found, by its name like "
        "'lucide:heater', draw it as SVG on a 24 by 24 grid, filled shapes or "
        "strokes, one color, or give a picture to trace. A picture is a PNG, "
        "JPEG, WebP or GIF, up to 2 MB and 16 megapixels: a file in the "
        "configuration, like 'www/logo.png', or its bytes in base64. Tracing "
        "works for logos and silhouettes on a plain background, not for "
        "photos; when nothing or too much comes out, try another threshold, "
        "or invert. One from Iconify keeps where it came from, its licence "
        "and who made it, in the file; tell the user the licence. Spook "
        "cleans each like an upload in its panel: strokes become outlines, "
        "transforms are applied, colors go, it is fitted to the grid. The "
        "answer says what was changed or guessed, so tell the user, and point "
        "them to Tools > Icons in Spook's panel to see it. Never replaces an "
        "icon: a name that is taken is refused. Text, dashed lines and "
        "anything from outside the file are refused too. Drawn right away; "
        "the icon picker lists it after a reload of the page."
    )
    # Every call adds another file, if the name is still free. One from
    # Iconify is fetched from the internet.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=True
    )
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "svg",
                description=(
                    "The whole SVG file, from <svg> to </svg>. Or give "
                    "iconify, picture or picture_file."
                ),
            ): str,
            probatio.Optional(
                "iconify",
                description=(
                    "An icon of Iconify, as spook__search_iconify names it, "
                    "like 'lucide:heater'. Or give svg, picture or picture_file."
                ),
            ): str,
            probatio.Optional(
                "picture",
                description=(
                    "A PNG, JPEG, WebP or GIF picture to trace, in base64, up "
                    "to 2 MB. Or give svg, iconify or picture_file."
                ),
            ): str,
            probatio.Optional(
                "picture_file",
                description=(
                    "A PNG, JPEG, WebP or GIF picture to trace, a file in the "
                    "configuration folder, like 'www/logo.png'. Only folders "
                    "Home Assistant may read from, which www is. Or give svg, "
                    "iconify or picture."
                ),
            ): str,
            probatio.Optional(
                "threshold",
                description=(
                    "For a picture: how much ink makes a pixel part of the "
                    "icon, 1 to 99. Higher keeps only the darkest and lightest "
                    "parts. Left out, Spook picks it by the picture."
                ),
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=99)),
            probatio.Optional(
                "smoothing",
                description=(
                    "For a picture: how much the outline is straightened and "
                    "rounded, 0 to 100. 50 when left out."
                ),
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=0, max=100)),
            probatio.Optional(
                "invert",
                description=(
                    "For a picture: trace the background instead, for a light "
                    "drawing on a dark one. Off when left out."
                ),
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Required(
                "name",
                description=(
                    "The icon's name: lower case letters, digits, and hyphens "
                    "between words, like 'garden-shed'. Without 'my:'."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Clean the drawing, save it, and tell what was changed."""
        name = args["name"].strip().removeprefix("my:")
        if (problem := _problem_with(args, name)) is not None:
            return problem

        if await async_name_taken(hass, name):
            return error(
                f"'my:{name}' is taken, by an icon or as the old name of one, "
                "and this tool never replaces one. Pick another name. Nothing "
                "changed."
            )

        trace = TraceSettings(
            threshold=args.get("threshold"),
            smoothing=args.get("smoothing", 50),
            invert=args.get("invert", False),
        )
        source: IconSource | None = None
        try:
            source, origin, keywords = await _async_source(hass, args, name)
            cleaned = await async_clean(hass, source, fit=None, trace=trace)
            icon = await async_save_icon(
                hass,
                source,
                name,
                fit=None,
                replace=False,
                keywords=keywords,
                origin=origin,
                trace=trace,
            )
        except IconCleaningError as err:
            return _refused(err, source)
        except (IconifyError, LocalIconWriteError, PictureError) as err:
            return error(f"{err} Nothing changed.")

        data = {
            "action": "created",
            "icon": icon,
            "changed": [note.message for note in cleaned.notes],
        }
        if origin is not None:
            data |= {
                "source": origin.source,
                "license": origin.license,
                "author": origin.author,
            }
        if cleaned.traced is not None:
            data["trace"] = describe_trace(cleaned.traced)
        return ToolResult(data=data)
