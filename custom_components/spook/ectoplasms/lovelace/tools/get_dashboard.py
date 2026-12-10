"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.lovelace import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....dashboards.layout import (
    cards_in,
    is_card_position,
    is_hidden,
    node_at,
    parse_position,
    view_type,
)
from ....dashboards.tools import (
    CARD_DESCRIPTION,
    DASHBOARD_DESCRIPTION,
    VIEW_DESCRIPTION,
    YAML,
    async_load_or_refuse,
    card_row,
    file_values_shown,
    find_view,
    fingerprint,
    lookup,
    mode_of,
    url_path_of,
    view_ref,
    yaml_file_of,
)
from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    error,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

    from ..dashboards import Dashboard


def _view_answer(
    url_path: str, index: int, view: dict[str, Any], *, limit: int, shown: bool
) -> ToolResult:
    """Return a view, and its cards in a line each."""
    cards = list(cards_in(view))
    path = view.get("path") if shown else None
    data: dict[str, Any] = {
        "dashboard": url_path,
        "view": view_ref(index, view, shown=shown),
        "type": view_type(view),
        "hash": fingerprint(view),
        "edit_url": f"/{url_path}/{path or index}?edit=1",
    }
    if "strategy" in view:
        data["note"] = (
            "This view is drawn by a strategy, which makes its cards as it "
            "opens. None of what is stored in it shows."
        )
    elif not shown:
        data["note"] = (
            "A YAML dashboard holds its secrets filled in, so its titles, "
            "paths and card names only go to a signed-in administrator."
        )

    # The sections cards can be added into, each with the hash save_card
    # asks for: the main ones, and the ones in the sidebar.
    sidebar = view.get("sidebar")
    places = (
        ("sections", view.get("sections")),
        (
            "sidebar.sections",
            sidebar.get("sections") if isinstance(sidebar, dict) else None,
        ),
    )
    if section_rows := [
        {"position": f"{where}.{number}", "hash": fingerprint(section)}
        for where, sections in places
        if isinstance(sections, list)
        for number, section in enumerate(sections)
        if isinstance(section, dict)
    ]:
        data["sections"] = section_rows

    data["total"] = len(cards)
    data["cards"] = []
    for position, card in cards[:limit]:
        row = card_row(position, card, shown=shown)
        if is_hidden(view, position):
            # A panel view draws its first card only.
            row["hidden"] = True
        data["cards"].append(row)
    if not cards:
        data["hint"] = "This view has no cards. spook__save_card adds one."
    elif len(cards) > limit:
        data["next"] = (
            f"{len(cards) - limit} more. Ask again with a higher limit "
            f"(max {MAX_LIMIT})."
        )
    else:
        data["next"] = "Ask again with a card position for that card as written."
    return ToolResult(data=data)


def _why_not_as_written(
    hass: HomeAssistant, dashboard: Dashboard, llm_context: LLMContext
) -> ToolResult | None:
    """Return why a card cannot be shown as written, None when it can.

    The whole card, templates included: changing it means sending all of
    it back, and that needs all of it. Only for a signed-in administrator,
    who could open the same card in the dashboard editor. And never from
    a YAML dashboard: Home Assistant fills in its secrets as it reads the
    file, so what is handed out would hold them, and nobody can tell
    which part was one.
    """
    if llm_context.context is None or llm_context.context.user_id is None:
        return error(
            "Spook only shows a card as written to a signed-in administrator, "
            "and this request has no user."
        )

    if mode_of(dashboard) == YAML:
        return error(
            f"The dashboard {url_path_of(dashboard)} is read from "
            f"{yaml_file_of(hass, dashboard)}, with its secrets filled in. "
            "Its cards are read in that file."
        )
    return None


def _card_answer(
    url_path: str, index: int, view: dict[str, Any], position: str
) -> ToolResult:
    """Return one card, the whole of it, as it is written."""
    segments = parse_position(position)
    if segments is None or not is_card_position(segments):
        return error(f"{position!r} is not the position of a card. {CARD_DESCRIPTION}")
    if not isinstance(card := node_at(view, segments), dict):
        return error(
            f"There is no card at {position} in this view. Ask without a "
            "card for the cards it has."
        )

    return ToolResult(
        data={
            "dashboard": url_path,
            "view": view_ref(index, view),
            "position": position,
            "hash": fingerprint(card),
            "config": card,
            "next": "spook__save_card with this position and hash changes it.",
        }
    )


async def _async_view(
    hass: HomeAssistant,
    wanted_dashboard: str,
    wanted_view: str | int,
    llm_context: LLMContext,
) -> tuple[Dashboard, int, dict[str, Any]] | ToolResult:
    """Return the dashboard and the view in it, or why there is none to show."""
    if isinstance(dashboard := lookup(hass, wanted_dashboard), ToolResult):
        return dashboard

    if isinstance(config := await async_load_or_refuse(hass, dashboard), ToolResult):
        return config

    url_path = url_path_of(dashboard)
    if "strategy" in config:
        return error(
            f"The dashboard {url_path} is drawn by a strategy, which makes "
            "its views as it opens. It has no views of its own to show."
        )

    if isinstance(
        found := find_view(
            config,
            url_path,
            wanted_view,
            shown=file_values_shown(dashboard, llm_context),
        ),
        ToolResult,
    ):
        return found
    index, view = found
    return dashboard, index, view


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show one view of a dashboard, or one card in it."""

    domain = DOMAIN
    name = "spook__get_dashboard"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:monitor-dashboard"
    title = "Get a dashboard view or card"
    description = (
        "Show one view of a dashboard, or one card in it, never the whole "
        "dashboard. Use it when someone asks what is on a dashboard, view or "
        "tab, what a card shows, or before changing, moving or deleting a "
        "card. A view comes with its cards in a line each: the position path "
        "of the card, its type, what it is about and a hash. Given a card "
        "position, that card comes back as written, to change it with "
        "spook__save_card. The hash is what a change checks the card is still "
        "the same by."
    )
    prompt_hint = (
        "Use spook__get_dashboard to look inside a dashboard view, and at a "
        "card before changing it."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required("dashboard", description=DASHBOARD_DESCRIPTION): str,
            probatio.Required("view", description=VIEW_DESCRIPTION): probatio.Any(
                str, int
            ),
            probatio.Optional(
                "card",
                description=f"{CARD_DESCRIPTION} Leave it out for the whole view.",
            ): str,
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of cards to list "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find the view, and show it or the card asked for."""
        if isinstance(
            found := await _async_view(
                hass, args["dashboard"], args["view"], llm_context
            ),
            ToolResult,
        ):
            return found
        dashboard, index, view = found
        url_path = url_path_of(dashboard)

        if (position := args.get("card")) is not None:
            if refusal := _why_not_as_written(hass, dashboard, llm_context):
                return refusal
            return _card_answer(url_path, index, view, position)

        return _view_answer(
            url_path,
            index,
            view,
            limit=args["limit"],
            shown=file_values_shown(dashboard, llm_context),
        )
