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
from ....llm_tools import AbstractSpookTool, error
from ....local_icon_writing import LocalIconWriteError
from ....local_icons import is_icon_name

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Save an SVG drawing as one of the user's own `my:` icons."""

    domain = DOMAIN
    name = "spook__add_icon"
    title = "Add an icon"
    description = (
        "Save an SVG drawing as one of the user's own icons, 'my:<name>', in "
        "spook/icons/ of the configuration. Use it when someone wants an icon "
        "that no set has, after spook__search_icons found nothing that fits: "
        "draw it as SVG on a 24 by 24 grid, filled shapes or strokes, one "
        "color. Spook cleans it like an upload in its panel: strokes become "
        "outlines, transforms are applied, colors go, it is fitted to the "
        "grid. The answer says what was changed or guessed, so tell the user, "
        "and point them to the Icons tab of Spook's panel to see it. Never "
        "replaces an icon: a name that is taken is refused. Text, dashed "
        "lines and anything from outside the file are refused too. Drawn "
        "right away; the icon picker lists it after a reload of the page."
    )
    # Every call adds another file, if the name is still free.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "svg", description="The whole SVG file, from <svg> to </svg>."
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
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Clean the drawing, save it, and tell what was changed."""
        name = args["name"].strip().removeprefix("my:")
        if not is_icon_name(name):
            return error(
                f"'{name}' is no name an icon can have: lower case letters, "
                "digits, and hyphens between words. Nothing changed."
            )
        if len(args["svg"].encode()) > MAX_UPLOAD_SIZE:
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

        source = IconSource(args["svg"].encode(), f"{name}.svg")
        try:
            cleaned = await async_clean(hass, source, fit=None)
            icon = await async_save_icon(hass, source, name, fit=None, replace=False)
        except IconCleaningError as err:
            return error(f"The drawing cannot be an icon: {err}. Nothing changed.")
        except LocalIconWriteError as err:
            return error(f"{err} Nothing changed.")

        return ToolResult(
            data={
                "action": "created",
                "icon": icon,
                "changed": [note.message for note in cleaned.notes],
            }
        )
