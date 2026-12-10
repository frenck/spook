"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio
import voluptuous as vol

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....const import DOMAIN
from ....icons.composing import (
    ANGLES,
    BADGE_NAMES,
    COMBINE_HOW,
    CORNERS,
    MAX_STEPS,
    RECIPE_SCHEMA,
    STEP_TYPES,
    IconComposingError,
    async_save_composed,
)
from ....icons.local_icon_writing import LocalIconWriteError
from ....icons.local_icons import is_icon_name, tidy_keywords
from ....icons.uploads import async_name_taken
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


def _listed(values: tuple[Any, ...]) -> str:
    """Return values the way a description lists them."""
    return ", ".join(f"'{value}'" for value in values)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Compose an icon from others, and save it as one of the user's own."""

    domain = DOMAIN
    name = "spook__compose_icon"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:vector-combine"
    title = "Compose an icon"
    description = (
        "Make a new icon from an existing one, and save it as one of the "
        "user's own icons, 'my:<name>', in spook/icons/ of the configuration. "
        "Use it when someone wants an icon that is almost there: 'this one, "
        "but off', 'with a clock', 'with a plus', 'turned', 'mirrored', or two "
        "icons in one, like a lamp next to a sofa. Start from an mdi: or my: "
        "icon, found with spook__search_icons, and give the steps in order: "
        "off (the slash with its gap), badge (alert, plus, check, clock, cog, "
        "sync or an arrow, in a corner), rotate, mirror, flip, combine (with "
        "a second icon: beside, over, or cut out of it with a gap), light "
        "(everything so far becomes the light layer, drawn at half strength). "
        "Positions are fixed, the way Material Design Icons places them: no "
        "sizes or offsets. The file keeps how it was made, so the user can "
        "change it in Tools > Icons in Spook's panel, and see it there. "
        "Never replaces an icon: a name that is taken is refused. Drawn right "
        "away; the icon picker lists it after a reload of the page."
    )
    # Every call adds another file, if the name is still free.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "base",
                description=(
                    "The icon to start from, by its full name, like 'mdi:bell' "
                    "or 'my:garden-shed'."
                ),
            ): str,
            probatio.Optional(
                "steps",
                description=(
                    f"What to do to it, in order, {MAX_STEPS} at most. Without "
                    "steps, the icon is copied as it is."
                ),
                default=list,
            ): [
                probatio.Schema(
                    {
                        probatio.Required(
                            "type", description=f"One of {_listed(STEP_TYPES)}."
                        ): str,
                        probatio.Optional(
                            "badge",
                            description=(
                                f"For a badge: one of {_listed(BADGE_NAMES)}. "
                                "An alert stands on the right, the icon "
                                "moved left."
                            ),
                        ): str,
                        probatio.Optional(
                            "corner",
                            description=(
                                f"For a badge: one of {_listed(tuple(CORNERS))}. "
                                "Bottom right when left out."
                            ),
                        ): str,
                        probatio.Optional(
                            "angle",
                            description=(
                                f"For rotate: {_listed(ANGLES)} degrees, clockwise."
                            ),
                        ): int,
                        probatio.Optional(
                            "icon",
                            description=(
                                "For combine: the second icon, by its full "
                                "name, an mdi: or my: icon."
                            ),
                        ): str,
                        probatio.Optional(
                            "how",
                            description=(
                                f"For combine: one of {_listed(COMBINE_HOW)}. "
                                "'beside' puts the two side by side at half "
                                "size, 'over' draws the second over the "
                                "first, 'cut' cuts the second out of the "
                                "first with a gap, and draws it in the hole."
                            ),
                        ): str,
                        probatio.Optional(
                            "light",
                            description=(
                                "For a badge or combine: draw what it adds on "
                                "the light layer."
                            ),
                        ): bool,
                    }
                )
            ],
            probatio.Required(
                "name",
                description=(
                    "The new icon's name: lower case letters, digits, and "
                    "hyphens between words, like 'bell-timer'. Without 'my:'."
                ),
            ): str,
            probatio.Optional(
                "keywords",
                description=("Words the icon picker finds it by, apart from its name."),
                default=list,
            ): [str],
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Compose the icon, save it, and tell what was changed on its own."""
        name = args["name"].strip().removeprefix("my:")
        if not is_icon_name(name):
            return error(
                f"'{name}' is no name an icon can have: lower case letters, "
                "digits, and hyphens between words. Nothing changed."
            )

        try:
            recipe = RECIPE_SCHEMA(
                {"base": args["base"].strip(), "steps": args.get("steps", [])}
            )
        except vol.Invalid as err:
            return error(f"These steps cannot be composed: {err}. Nothing changed.")

        if await async_name_taken(hass, name):
            return error(
                f"'my:{name}' is taken, by an icon or as the old name of one, "
                "and this tool never replaces one. Pick another name. Nothing "
                "changed."
            )

        try:
            icon, composed = await async_save_composed(
                hass,
                recipe,
                name,
                keywords=tidy_keywords(args.get("keywords", [])),
            )
        except IconComposingError as err:
            return error(f"{err}. Nothing changed.")
        except LocalIconWriteError as err:
            return error(f"{err} Nothing changed.")

        return ToolResult(
            data={
                "action": "created",
                "icon": icon,
                "recipe": recipe,
                "changed": [note.message for note in composed.notes],
            }
        )
