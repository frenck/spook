"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.lovelace import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....dashboards.cards import place_for_card, put_in
from ....dashboards.layout import (
    drawn,
    is_card_position,
    node_at,
    parse_position,
    position_of,
    replaced,
)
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
from ....dashboards.writing import (
    CHANGED_MEANWHILE,
    SAVE_ANYWAY_DESCRIPTION,
    SAVED_ANYWAY,
    Edit,
    async_check_and_save,
    async_writable,
    unchanged,
    writing,
)
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....writing.draft_checking import DraftError, draft_config

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

type Change = tuple[list[str | int], dict[str, Any] | None, dict[str, Any]]


def _change(
    view: dict[str, Any], position: str, card: dict[str, Any], expected: str | None
) -> Change | ToolResult:
    """Return where the changed card goes, what was there, and the new view.

    Refused when the card at that position is not the one the caller read:
    a card added or moved meanwhile shifts the others, and the change would
    land on a card nobody meant.
    """
    segments = parse_position(position)
    if segments is None or not is_card_position(segments):
        return error(
            f"{position!r} is not the position of a card. {CARD_DESCRIPTION} "
            "A section is changed card by card. Nothing was saved."
        )
    if not isinstance(before := node_at(view, segments), dict):
        return error(
            f"There is no card at {position} in this view. Nothing was saved. "
            "spook__get_dashboard lists the cards it has."
        )
    # A card the layout does not draw, like the second card of a panel view,
    # would change without anyone seeing it.
    if position_of(segments) not in drawn(view):
        return error(
            f"The card at {position} is stored, but the layout of this view "
            "does not draw it, so a change would not show. Nothing was saved."
        )

    if before != card:
        if expected is None:
            return error(
                "Give the hash spook__get_dashboard gave this card, as "
                "expected_hash, so the change cannot land on another card. "
                "Nothing was saved."
            )
        if fingerprint(before) != expected:
            return error(
                f"The card at {position} is not the card with hash "
                f"{expected}. {CHANGED_MEANWHILE}"
            )

    return segments, before, replaced(view, segments, card)


def _addition(
    view: dict[str, Any], card: dict[str, Any], args: dict[str, Any]
) -> Change | ToolResult:
    """Return where the new card goes, and the new view."""
    into: str = args.get("into", "")
    if isinstance(
        place := place_for_card(
            view, into, args["view"], args.get("expected_hash"), "expected_hash"
        ),
        ToolResult,
    ):
        return place

    if isinstance(
        put := put_in(view, place, card, args.get("index"), into or "the view"),
        ToolResult,
    ):
        return put
    segments, new_view = put
    return segments, None, new_view


def _card(args: dict[str, Any]) -> dict[str, Any] | ToolResult:
    """Return the card the caller sent, or why it cannot be saved."""
    try:
        card = draft_config(args["config"])
    except DraftError as err:
        return error(f"{err} Nothing was saved.")

    if not isinstance(card.get("type"), str) or not card["type"]:
        return error("A card needs a type, like 'tile'. Nothing was saved.")
    if "card" in args and "into" in args:
        return error(
            "Give card to change one, or into to add one, not both. Nothing was saved."
        )
    return card


def _change_asked_for(
    view: dict[str, Any], card: dict[str, Any], args: dict[str, Any]
) -> Change | ToolResult:
    """Return the change of the card given, or the card added.

    Not in a view drawn by a strategy: it makes its cards as it opens, and
    a card saved in it would never show.
    """
    if "strategy" in view:
        return error(
            "This view is drawn by a strategy, which makes its cards as it "
            "opens. A card saved in it would never show. It can be changed "
            "by hand once somebody takes control of it, in the dashboard "
            "editor. Nothing was saved."
        )
    if "card" in args:
        return _change(view, args["card"], card, args.get("expected_hash"))

    return _addition(view, card, args)


async def _async_plan(
    hass: HomeAssistant, card: dict[str, Any], args: dict[str, Any]
) -> tuple[Edit, dict[str, Any]] | ToolResult:
    """Return the change asked for, and how to name it in the answer.

    Of the card given, or a card added.
    """
    if isinstance(
        writable := await async_writable(hass, args["dashboard"]), ToolResult
    ):
        return writable
    dashboard, read = writable

    url_path = url_path_of(dashboard)
    if isinstance(found := find_view(read, url_path, args["view"]), ToolResult):
        return found
    index, view = found

    if isinstance(change := _change_asked_for(view, card, args), ToolResult):
        return change
    segments, before, new_view = change

    return (
        Edit(
            dashboard=dashboard,
            read=read,
            config=replaced(read, ["views", index], new_view),
            before=before,
            after=card,
        ),
        {
            "dashboard": url_path,
            "view": view_ref(index, view),
            "position": position_of(segments),
            "hash": fingerprint(card),
        },
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Add one card to a dashboard, or change one."""

    domain = DOMAIN
    name = "spook__save_card"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:card-outline"
    title = "Save a dashboard card"
    description = (
        "Add one card to a view of a dashboard made in the UI, or change one. "
        "Use it when someone wants a card, tile, button, graph or gauge added "
        "to a dashboard, or one changed, like another entity, name or icon on "
        "it. Everything else on the dashboard stays exactly as it is. To "
        "change a card, give its position and its hash from "
        "spook__get_dashboard, and the whole new card: it replaces the old "
        "one. To add a card, leave card out; it goes at the end of the view, "
        "or into a section or stack with into and the hash of that section or "
        "stack. A view without a path takes its hash too. Only a card is "
        "changed this way, never a section. The card is checked the way "
        "Spook's repairs check a dashboard first: a card naming something that "
        "does not exist is not saved, and what was found comes back. A YAML "
        "dashboard is refused, with the file it is in."
    )
    prompt_hint = "Use spook__save_card to add or change a card on a dashboard."
    # A change replaces the whole card: what the caller left out of it is
    # gone. Saving the same card twice leaves one card, but adding it twice
    # adds two.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required("dashboard", description=DASHBOARD_DESCRIPTION): str,
            probatio.Required("view", description=VIEW_DESCRIPTION): probatio.Any(
                str, int
            ),
            probatio.Required(
                "config",
                description=(
                    "The whole card, as the JSON object it is saved as, like "
                    "{'type': 'tile', 'entity': 'light.kitchen'}."
                ),
            ): dict,
            probatio.Optional(
                "card",
                description=f"The card to change. {CARD_DESCRIPTION} Leave it "
                "out to add a card.",
            ): str,
            probatio.Optional("expected_hash", description=HASH_DESCRIPTION): str,
            probatio.Optional(
                "into",
                description=(
                    "Where a new card goes: a section like 'sections.0', or "
                    "a stack card by its position. Leave it out for the "
                    "view itself."
                ),
            ): str,
            probatio.Optional(
                "index",
                description=(
                    "The position among the cards there a new card takes, "
                    "counted from 0. Leave it out for the end."
                ),
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=0)),
            probatio.Optional(
                "save_anyway", description=SAVE_ANYWAY_DESCRIPTION, default=False
            ): bool,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Check the card, then save it in its place, if nothing moved."""
        if isinstance(card := _card(args), ToolResult):
            return card

        async with writing(hass):
            if isinstance(plan := await _async_plan(hass, card, args), ToolResult):
                return plan
            edit, answer = plan

            if edit.before == card:
                return unchanged(answer, "card")

            findings = await async_check_and_save(
                hass, edit, save_anyway=args["save_anyway"]
            )
            if isinstance(findings, ToolResult):
                return findings

        action = "added" if edit.before is None else "changed"
        answer["action"] = action
        answer["note"] = (
            f"The card at {answer['position']} was {action}"
            + (", and replaces the card that was there" if edit.before else "")
            + f" in dashboard {answer['dashboard']}. Nothing else changed."
        )
        if findings:
            answer["found"] = findings
            answer["note"] += SAVED_ANYWAY
        return ToolResult(data=answer)
