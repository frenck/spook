"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....const import DOMAIN
from ....icons.local_icon_writing import (
    LocalIconChange,
    LocalIconWriteError,
    async_change_local_icon,
)
from ....icons.local_icons import LOCAL_PREFIX, MAX_KEYWORDS
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


def _bare(name: str) -> str:
    """Return a name without the prefix a model may well send along."""
    return name.strip().removeprefix(f"{LOCAL_PREFIX}:")


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Give one of the user's own `my:` icons keywords, or another name.

    Or take away old names nothing uses anymore, checked by Spook itself.
    """

    domain = DOMAIN
    name = "spook__update_my_icon"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:vector-square-edit"
    title = "Update one of my icons"
    description = (
        "Give one of the user's own 'my:' icons, the SVG files in spook/icons/ "
        "of the configuration, other keywords or another name. Use it when "
        "someone wants their own icon found by more words in the icon picker, "
        "or renamed, like my:boat to my:sailboat. Keywords replace the ones it "
        "had. A renamed icon keeps answering to its old name, so dashboards and "
        "entities that use it keep drawing it. Old names nothing uses anymore "
        "can be removed, to clean up after renames: Spook refuses one that is "
        "still used, and says where. Only 'my:' icons: 'mdi:' and "
        "Spook's own 'spook:' icons cannot be changed. Find one with "
        "spook__search_icons."
    )
    # Keywords replace what was there, and the same change twice is the same.
    # A rename keeps the old name working, so nothing is lost. An old name
    # goes only when nothing uses it.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "name", description="The icon, like 'my:boat' or 'boat'."
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "new_name",
                description=(
                    "Its new name: lower case letters, digits, and hyphens "
                    "between words, like 'my:sailboat'."
                ),
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "keywords",
                description=(
                    "Every keyword it should have, in place of what it had, "
                    "like ['sailing', 'harbour']. An empty list takes them all "
                    "away. More words in one keyword are joined with hyphens."
                ),
            ): probatio.All([str], probatio.Length(max=MAX_KEYWORDS)),
            probatio.Optional(
                "remove_aliases",
                description=(
                    "Old names that should stop drawing it, like ['my:boat']. "
                    "Refused for a name still used somewhere, with the places."
                ),
            ): [probatio.All(str, probatio.Length(min=1))],
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Write the change into the icon's file."""
        if not {"new_name", "keywords", "remove_aliases"} & args.keys():
            return error(
                "Nothing to change: give new_name, keywords or remove_aliases."
            )

        name = _bare(args["name"])
        new_name = _bare(args["new_name"]) if "new_name" in args else None
        keywords = args.get("keywords")
        try:
            final, icon = await async_change_local_icon(
                hass,
                name,
                LocalIconChange(
                    new_name=new_name,
                    keywords=tuple(keywords) if keywords is not None else None,
                    remove_aliases=tuple(
                        _bare(alias) for alias in args.get("remove_aliases", ())
                    ),
                ),
            )
        except LocalIconWriteError as err:
            # The places themselves, for the model to name or link.
            if err.usages:
                return ToolResult(
                    data={
                        "error": f"{err} Nothing changed.",
                        "used_in": [usage.as_dict() for usage in err.usages],
                    },
                    error=True,
                )
            return error(f"{err} Nothing changed.")

        return ToolResult(
            data={
                "action": "updated",
                "icon": f"{LOCAL_PREFIX}:{final}",
                "keywords": list(icon.keywords),
                "also_answers_to": [
                    f"{LOCAL_PREFIX}:{alias}" for alias in icon.aliases
                ],
                "hint": (
                    "The icon picker shows the change after the page is "
                    "reloaded. Dashboards draw it straight away."
                ),
            }
        )
