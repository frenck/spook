"""Spook - Your homie. What the tools that save a checked draft share.

A dashboard card, an automation, a script or a scene: each is checked the
way spook__check_draft checks a draft for ghosts before it is saved, and each
save is stopped the same way when the check finds something new.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.helpers.llm import ToolResult

from .draft_checking import async_describe_unknown_entities

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


async def async_only_new(
    hass: HomeAssistant, found: dict[str, list[Any]], had: dict[str, list[Any]]
) -> dict[str, list[Any]]:
    """Return what the check found that was not there before the change.

    A ghost it had already is not the caller's doing, and should not stop a
    change that has nothing to do with it.
    """
    new: dict[str, list[Any]] = {}
    for label, references in found.items():
        if fresh := [ref for ref in references if ref not in had.get(label, [])]:
            new[label] = fresh

    # Like spook__check_draft: a missing entity with what Spook knows
    # of it, like the entity it was most likely renamed to.
    if entities := new.get("entities"):
        new["entities"] = await async_describe_unknown_entities(hass, entities)
    return new


def refuse_findings(found: dict[str, list[Any]]) -> ToolResult:
    """Return the refusal for a draft that names what does not exist."""
    return ToolResult(
        data={
            "error": (
                "Nothing was saved: this names things that do not exist, "
                "and Spook would report it as a repair the moment it is "
                "saved. Fix it, or ask the person whether to save it anyway "
                "with save_anyway."
            ),
            "found": found,
        },
        error=True,
    )
