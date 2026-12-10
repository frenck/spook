"""Spook - Your homie."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.lovelace import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....dashboards.cards import (
    card_as_seen,
    place_for_card,
    put_in,
    shifted,
    taken_out,
)
from ....dashboards.layout import position_of, replaced
from ....dashboards.tools import (
    CARD_DESCRIPTION,
    DASHBOARD_DESCRIPTION,
    HASH_DESCRIPTION,
    VIEW_DESCRIPTION,
    find_view,
    fingerprint,
    url_path_of,
    view_ref,
)
from ....dashboards.writing import Edit, async_save, async_writable, writing
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


@dataclass(frozen=True, slots=True)
class _Move:
    """A card to move, and where to, as the caller saw both."""

    #: The view the card is in, by position, and the card in it.
    index: int
    view: dict[str, Any]
    taken: list[str | int]
    card: dict[str, Any]
    #: The view the card goes to, by position, and the place in it.
    target_index: int
    target: dict[str, Any]
    place: list[str | int]


def _move_asked_for(
    read: dict[str, Any], url_path: str, args: dict[str, Any]
) -> _Move | ToolResult:
    """Return the card to move and where it goes, once both are what was seen."""
    if isinstance(found := find_view(read, url_path, args["view"]), ToolResult):
        return found
    index, view = found

    if isinstance(
        seen := card_as_seen(view, args["card"], args["expected_hash"]), ToolResult
    ):
        return seen
    taken, card = seen

    # Into the view it is in, unless another one is named.
    wanted_target = args.get("to_view", args["view"])
    if isinstance(target_found := find_view(read, url_path, wanted_target), ToolResult):
        return target_found
    target_index, target = target_found

    if "strategy" in target:
        return error(
            "The view the card would go to is drawn by a strategy, which "
            "makes its cards as it opens. A card moved into it would never "
            "show. Nothing was saved."
        )

    if isinstance(
        place := place_for_card(
            target,
            args.get("into", ""),
            wanted_target,
            args.get("into_hash"),
            "into_hash",
        ),
        ToolResult,
    ):
        return place

    return _Move(index, view, taken, card, target_index, target, place)


def _moved(
    read: dict[str, Any], move: _Move, args: dict[str, Any]
) -> tuple[dict[str, Any], list[str | int]] | ToolResult:
    """Return the dashboard with the card moved, and where the card landed.

    The place was found in the view as the caller saw it. Within the same
    view, once the card is out, the cards after it move up one, and a place
    in one of those moves along with it.
    """
    into: str = args.get("into", "")
    if isinstance(
        without := taken_out(move.view, move.taken, args["card"]), ToolResult
    ):
        return without

    if move.target_index == move.index:
        if (place := shifted(move.place, move.taken)) is None:
            return error(
                f"{into} is in the card that moves. A card cannot go into "
                "itself. Nothing was saved."
            )
        target = without
    else:
        place, target = move.place, move.target

    if isinstance(
        put := put_in(target, place, move.card, args.get("index"), into or "the view"),
        ToolResult,
    ):
        return put
    segments, new_target = put

    config = read
    if move.target_index != move.index:
        config = replaced(config, ["views", move.index], without)
    return replaced(config, ["views", move.target_index], new_target), segments


async def _async_plan(
    hass: HomeAssistant, args: dict[str, Any]
) -> tuple[Edit, dict[str, Any]] | ToolResult:
    """Return the dashboard with the card moved, and how to name it."""
    if isinstance(
        writable := await async_writable(hass, args["dashboard"]), ToolResult
    ):
        return writable
    dashboard, read = writable

    url_path = url_path_of(dashboard)
    if isinstance(move := _move_asked_for(read, url_path, args), ToolResult):
        return move
    if isinstance(moved := _moved(read, move, args), ToolResult):
        return moved
    config, segments = moved

    edit = Edit(
        dashboard=dashboard, read=read, config=config, before=move.card, after=move.card
    )
    answer = {
        "dashboard": url_path,
        "from": {"view": view_ref(move.index, move.view), "position": args["card"]},
        "to": {
            "view": view_ref(move.target_index, move.target),
            "position": position_of(segments),
        },
        "hash": fingerprint(move.card),
    }
    return edit, answer


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Move one card to another place on its dashboard."""

    domain = DOMAIN
    name = "spook__move_card"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:card-outline"
    title = "Move a dashboard card"
    description = (
        "Move one card of a dashboard made in the UI to another place: another "
        "spot among the cards it is with, another section or stack, or another "
        "view of the same dashboard. Use it when someone wants a card moved, "
        "reordered or rearranged on their dashboard, like to the top or to "
        "another tab. Give the card by its position and its hash from "
        "spook__get_dashboard. Where it goes: to_view for another view, into "
        "for a section or stack in there, with into_hash, its hash, and index "
        "for its spot among the cards there once the card left its old place. "
        "A view without a path takes its hash as into_hash too. The card "
        "itself stays exactly as it is, and so does everything else. A YAML "
        "dashboard is refused, with the file it is in."
    )
    # Nothing is lost by a move. Asked twice, the second finds another card
    # at the old position, and is refused for its hash.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required("dashboard", description=DASHBOARD_DESCRIPTION): str,
            probatio.Required(
                "view",
                description=f"The view the card is in now. {VIEW_DESCRIPTION}",
            ): probatio.Any(str, int),
            probatio.Required("card", description=CARD_DESCRIPTION): str,
            probatio.Required("expected_hash", description=HASH_DESCRIPTION): str,
            probatio.Optional(
                "to_view",
                description=(
                    "The view the card goes to. Leave it out for the view it is in."
                ),
            ): probatio.Any(str, int),
            probatio.Optional(
                "into",
                description=(
                    "Where in that view the card goes: a section like "
                    "'sections.0', or a stack card by its position. Leave it "
                    "out for the view itself."
                ),
            ): str,
            probatio.Optional(
                "into_hash",
                description=(
                    "The hash spook__get_dashboard gave the section, stack or "
                    "view the card goes into."
                ),
            ): str,
            probatio.Optional(
                "index",
                description=(
                    "The position among the cards there the card takes, "
                    "counted from 0, once it left its old place. Leave it "
                    "out for the end."
                ),
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=0)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Move the card, if it and where it goes are what the caller saw."""
        async with writing(hass):
            if isinstance(plan := await _async_plan(hass, args), ToolResult):
                return plan
            edit, answer = plan

            if edit.config == edit.read:
                return ToolResult(
                    data={
                        "action": "unchanged",
                        **answer,
                        "note": "The card is there already. Nothing was saved.",
                    }
                )

            if (failed := await async_save(hass, edit)) is not None:
                return failed

        answer["action"] = "moved"
        answer["note"] = (
            f"The card moved to {answer['to']['position']} in dashboard "
            f"{answer['dashboard']}. The cards around both places moved "
            "along, so their positions changed: read the view again before "
            "the next change. The card itself and everything else stayed "
            "as they were."
        )
        return ToolResult(data=answer)
