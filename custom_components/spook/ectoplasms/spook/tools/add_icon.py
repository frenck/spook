"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....const import DOMAIN
from ....icon_cleaning import MAX_UPLOAD_SIZE, IconCleaningError
from ....icon_uploads import (
    IconSource,
    async_clean,
    async_name_taken,
    async_save_icon,
)
from ....iconify import (
    IconifyError,
    async_icon_file,
    async_keywords,
    origin_of,
)
from ....llm_tools import AbstractSpookTool, error
from ....local_icon_writing import LocalIconWriteError
from ....local_icons import IconOrigin, is_icon_name

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


async def _async_source(
    hass: HomeAssistant, args: dict[str, Any], name: str
) -> tuple[IconSource, IconOrigin | None, tuple[str, ...]]:
    """Return the drawing to clean, where it came from, and its keywords.

    One of Iconify comes with its origin and the words of its name. Raises
    `IconifyError` for one Iconify does not hand out.
    """
    if "iconify" not in args:
        return IconSource(args["svg"].encode(), f"{name}.svg"), None, ()

    content, found_set = await async_icon_file(hass, args["iconify"])
    return (
        IconSource(content, f"{name}.svg"),
        origin_of(args["iconify"], found_set),
        await async_keywords(hass, args["iconify"], None),
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Save an SVG drawing, or an icon of Iconify, as one of the user's own."""

    domain = DOMAIN
    name = "spook__add_icon"
    title = "Add an icon"
    description = (
        "Save an SVG drawing, or an icon of Iconify, as one of the user's own "
        "icons, 'my:<name>', in spook/icons/ of the configuration. Use it when "
        "someone wants an icon that no set has, after spook__search_icons "
        "found nothing that fits: take one spook__search_iconify found, by its "
        "name like 'lucide:heater', or draw it as SVG on a 24 by 24 grid, "
        "filled shapes or strokes, one color. One from Iconify keeps where it "
        "came from, its licence and who made it, in the file; tell the user "
        "the licence. Spook cleans either like an upload in its panel: strokes become "
        "outlines, transforms are applied, colors go, it is fitted to the "
        "grid. The answer says what was changed or guessed, so tell the user, "
        "and point them to Tools > Icons in Spook's panel to see it. Never "
        "replaces an icon: a name that is taken is refused. Text, dashed "
        "lines and anything from outside the file are refused too. Drawn "
        "right away; the icon picker lists it after a reload of the page."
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
                    "The whole SVG file, from <svg> to </svg>. Or give iconify."
                ),
            ): str,
            probatio.Optional(
                "iconify",
                description=(
                    "An icon of Iconify, as spook__search_iconify names it, "
                    "like 'lucide:heater'. Or give svg."
                ),
            ): str,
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
    async def _async_run(  # noqa: PLR0911 # pylint: disable=too-many-return-statements
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Clean the drawing, save it, and tell what was changed."""
        if ("svg" in args) == ("iconify" in args):
            return error("Give svg or iconify, one of the two. Nothing changed.")

        name = args["name"].strip().removeprefix("my:")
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
        if await async_name_taken(hass, name):
            return error(
                f"'my:{name}' is taken, by an icon or as the old name of one, "
                "and this tool never replaces one. Pick another name. Nothing "
                "changed."
            )

        try:
            source, origin, keywords = await _async_source(hass, args, name)
            cleaned = await async_clean(hass, source, fit=None)
            icon = await async_save_icon(
                hass,
                source,
                name,
                fit=None,
                replace=False,
                keywords=keywords,
                origin=origin,
            )
        except IconCleaningError as err:
            return error(f"The drawing cannot be an icon: {err}. Nothing changed.")
        except (IconifyError, LocalIconWriteError) as err:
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
        return ToolResult(data=data)
