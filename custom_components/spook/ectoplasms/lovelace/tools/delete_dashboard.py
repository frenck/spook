"""Spook - Your homie."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.lovelace import DOMAIN
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....base.configuration_cache import read_once
from ....dashboards.extraction import extract_navigation_paths_from_dashboard_node
from ....dashboards.layout import card_count, cards_in
from ....dashboards.lifecycle import THE_MAP, deletable_dashboard
from ....dashboards.tools import (
    DASHBOARD_DESCRIPTION,
    async_load,
    dashboards,
    fingerprint,
    lookup,
    title_of,
    url_path_of,
    views_of,
)
from ....dashboards.writing import async_as_read, writing
from ....llm_tools.base import MAX_LIMIT, AbstractSpookTool, ToolGroup, error
from ....usage.finding import dashboards_not_read, decluttering_cards_drawn_in
from ..dashboards import async_dashboard_configs

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.collection import DictStorageCollection
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ..dashboards import Dashboard

# The Map Home Assistant makes itself, during onboarding. Deleted like any
# other, the way the dashboards page and the lovelace.delete_dashboard action
# do, but the person hears what it is before they agree.
_THE_MAP_NOTE: Final = (
    "This is the Map, the dashboard Home Assistant made itself during "
    "onboarding. Tell the person: once deleted, it only comes back when "
    "somebody makes it again."
)

_NOT_WHAT_WAS_SHOWN: Final = (
    "The dashboard, or what links to it, is not what the list with this "
    "confirm token showed: something changed since, or the token is of "
    "another list. Nothing was deleted. List again without confirm, show "
    "the person that list, and confirm with its token."
)


def _links_to(path: str, url_path: str) -> bool:
    """Return whether a navigation path opens this dashboard.

    Only a path from the root: a relative one lands wherever the browser
    happens to be. The dashboard is its first segment, before any view,
    query string or hash.
    """
    if not path.startswith("/"):
        return False
    first = path[1:].split("#", 1)[0].split("?", 1)[0].split("/", 1)[0]
    return first == url_path


def _navigation(node: Any) -> set[str]:
    """Return the paths a part of a dashboard navigates to.

    Read once: most of what is read here is a copy made for this one
    preview, and remembering it would only keep it around.
    """
    with read_once():
        return set(extract_navigation_paths_from_dashboard_node(node))


def _blanked(node: Any, positions: Iterable[str]) -> Any:
    """Return a copy of a part of a dashboard, with what is at these positions gone.

    Blanked, not removed: taking one out of a list would move the ones
    after it to another position. A card in a card already blanked went
    with it.
    """
    node = deepcopy(node)
    for position in positions:
        *path, last = (
            int(segment) if segment.isdigit() else segment
            for segment in position.split(".")
        )
        holder = node
        for segment in path:
            if holder is None:
                break
            holder = holder[segment]
        if holder is not None:
            holder[last] = None
    return node


def _links_in(config: Any) -> list[dict[str, Any]]:
    """Return every place in a dashboard that navigates, and to where.

    One per place, by its view and position, so two buttons to the same
    place are two links, and so is a badge next to a card going where it
    goes. A card holds a path when it navigates there itself, not one of
    the cards in it. A decluttering card holds what its template draws,
    filled in with its variables. A badge is named by its view and its number. What
    navigates outside any card or badge, like a strategy, is named by its
    view, or by none.
    """
    links: list[dict[str, Any]] = []
    for index, view in enumerate(views_of(config or {})):
        if not isinstance(view, dict):
            continue

        cards = dict(cards_in(view))
        for position, card in cards.items():
            inside = [
                other[len(position) + 1 :]
                for other in cards
                if other.startswith(f"{position}.")
            ]
            own = _blanked(card, inside)
            paths = _navigation(own) | _navigation(
                decluttering_cards_drawn_in(own, config)
            )
            links.extend(
                {"view": index, "card": position, "path": path}
                for path in sorted(paths)
            )

        badges = view.get("badges")
        badges = badges if isinstance(badges, list) else []
        for number, badge in enumerate(badges):
            links.extend(
                {"view": index, "card": None, "badge": number, "path": path}
                for path in sorted(_navigation(badge))
            )

        rest = _blanked(
            view, [*cards, *(f"badges.{number}" for number in range(len(badges)))]
        )
        links.extend(
            {"view": index, "card": None, "path": path}
            for path in sorted(_navigation(rest))
        )

    if isinstance(config, dict) and isinstance(config.get("strategy"), dict):
        links.extend(
            {"view": None, "card": None, "path": path}
            for path in sorted(_navigation(config["strategy"]))
        )
    return links


@dataclass(slots=True)
class _Deletion:
    """What deleting a dashboard takes along, and what is left pointing at it."""

    url_path: str
    #: What the dashboards page keeps of it: its title, icon, and who sees it.
    item: dict[str, Any]
    #: Its configuration, None when Home Assistant makes it up as it opens.
    config: dict[str, Any] | None
    #: Every place on another dashboard that navigates to this one.
    linked_from: list[JsonObjectType] = field(default_factory=list)
    #: The URL paths of the dashboards that would not load, so were not read.
    unreadable: list[str] = field(default_factory=list)
    #: Every dashboard read for links, and a hash of what it held then.
    scanned: dict[str, tuple[Dashboard, str]] = field(default_factory=dict)

    def token(self) -> str:
        """Return the confirm token: everything the list shows, in short."""
        return fingerprint(
            [
                self.url_path,
                self.item,
                fingerprint(self.config),
                self.linked_from,
                self.unreadable,
            ]
        )

    def as_dict(self, dashboard: Dashboard) -> dict[str, Any]:
        """Return what goes, and what links to it, the way the tool hands it over."""
        views = [view for view in views_of(self.config or {}) if isinstance(view, dict)]
        data: dict[str, Any] = {
            "dashboard": self.url_path,
            "title": title_of(dashboard, self.config),
            "views": len(views),
            "cards": sum(card_count(view) for view in views),
            "linked_from_total": len(self.linked_from),
            "linked_from": self.linked_from,
        }
        if self.config is None:
            data["views"] = None
            data["cards"] = None
            data["made_up"] = True
        elif "strategy" in self.config:
            data["drawn_by_strategy"] = True
        if not_read := dashboards_not_read(set(self.unreadable)):
            data["not_looked_at"] = list(not_read)
        return data


def _deletable(
    hass: HomeAssistant, wanted: str
) -> tuple[Dashboard, DictStorageCollection, str] | ToolResult:
    """Return the dashboard, its collection and its ID there, or why it stays.

    What the lovelace.delete_dashboard action deletes. One that is not
    there is named, with where to find the one meant.
    """
    if isinstance(found := lookup(hass, wanted, exact=True), ToolResult):
        return found
    try:
        dashboard, collection, item_id = deletable_dashboard(hass, wanted)
    except HomeAssistantError as err:
        # Home Assistant leaves the full stop off a translated message.
        return error(f"{str(err).rstrip('.')}. Nothing was deleted.")
    return dashboard, collection, item_id


async def _async_deletion(
    hass: HomeAssistant, dashboard: Dashboard, item: dict[str, Any]
) -> _Deletion | ToolResult:
    """Return what deleting the dashboard takes along, and what links to it."""
    url_path = url_path_of(dashboard)
    try:
        config = await async_load(dashboard)
    except HomeAssistantError as err:
        return error(
            f"The dashboard {url_path} could not be read: {err}. Nothing was "
            "deleted: delete it on the dashboards page under Settings, where "
            "you can see it."
        )

    # The target is held to this one read, the one the token covers: read
    # again in the scan, it could hold a save the list never showed.
    deletion = _Deletion(url_path=url_path, item=dict(item), config=config)
    deletion.scanned[url_path] = (dashboard, fingerprint(config))
    unreadable: set[str] = set()
    async for other, other_url_path, other_config in async_dashboard_configs(
        dashboards(hass) or {}, unreadable=unreadable
    ):
        # Its own links go along with it.
        if other_url_path == url_path:
            continue
        deletion.scanned[other_url_path] = (other, fingerprint(other_config))
        deletion.linked_from.extend(
            {"dashboard": other_url_path, **link}
            for link in _links_in(other_config)
            if _links_to(link["path"], url_path)
        )
    deletion.unreadable = sorted(unreadable - {url_path})
    return deletion


async def _async_look(
    hass: HomeAssistant, args: dict[str, Any]
) -> tuple[Dashboard, DictStorageCollection, str, _Deletion] | ToolResult:
    """Return the dashboard and what deleting it takes along, or why it stays."""
    if isinstance(found := _deletable(hass, args["dashboard"]), ToolResult):
        return found
    dashboard, collection, item_id = found

    if isinstance(
        deletion := await _async_deletion(hass, dashboard, collection.data[item_id]),
        ToolResult,
    ):
        return deletion

    # A confirm only deletes what the person saw, so a list too long to
    # show gets no token.
    if len(deletion.linked_from) > MAX_LIMIT:
        return error(
            f"{len(deletion.linked_from)} links open this dashboard, more "
            f"than the {MAX_LIMIT} one answer can show. A confirm only "
            "deletes what the person saw. Delete it on the dashboards page "
            "under Settings instead."
        )
    return dashboard, collection, item_id, deletion


async def _async_delete(
    hass: HomeAssistant,
    dashboard: Dashboard,
    stored: tuple[DictStorageCollection, str],
    deletion: _Deletion,
) -> ToolResult | None:
    """Delete the dashboard, unless it changed since the list. None once it is gone.

    The last look, with nothing awaited between it and the delete: the
    dashboard can have been changed, deleted, or made again, in the UI
    while Spook read the others. A dashboard Home Assistant read before
    hands back what it holds, without waiting on anything.
    """
    collection, item_id = stored
    if (
        not await async_as_read(hass, deletion.scanned)
        or lookup(hass, deletion.url_path) is not dashboard
        or collection.data.get(item_id) != deletion.item
    ):
        return error(_NOT_WHAT_WAS_SHOWN)

    # Through the collection, the way the dashboards page deletes: Home
    # Assistant takes its panel down and removes what it stored.
    try:
        await collection.async_delete_item(item_id)
    except HomeAssistantError as err:
        return error(
            f"Home Assistant did not delete the dashboard: {err}. Nothing was deleted."
        )
    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Delete a dashboard, after showing what links to it."""

    domain = DOMAIN
    name = "spook__delete_dashboard"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:view-dashboard-outline"
    title = "Delete a dashboard"
    description = (
        "Delete a dashboard made on the dashboards page, with all of its views "
        "and cards, the way its Delete there does. Use it when someone wants a "
        "whole dashboard removed. For one view or card, use spook__delete_view "
        "or spook__delete_card instead. Two steps: without confirm it deletes "
        "nothing, and returns the dashboard, how many views and cards it has, "
        "and every link on another dashboard that opens it, naming any "
        "dashboard it could not read, with a confirm token. Show that to the "
        "person. Only after they agree, call again with confirm set to that "
        "token. It refuses when anything in the list changed since. A YAML "
        "dashboard and the Overview are refused."
    )
    prompt_hint = (
        "Before deleting a dashboard, call spook__delete_dashboard without "
        "confirm and show the person what it lists."
    )
    # A deleted dashboard does not come back.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required("dashboard", description=DASHBOARD_DESCRIPTION): str,
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the list the person saw and agreed "
                    "to, to delete it. Left out, it only lists."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List what goes and what links to it, or delete once confirmed."""
        confirm: str | None = args.get("confirm")

        # Looked up again on the confirming call: what the person agreed to
        # may have changed in between.
        async with writing(hass):
            if isinstance(looked := await _async_look(hass, args), ToolResult):
                return looked
            dashboard, collection, item_id, deletion = looked
            token = deletion.token()
            data = deletion.as_dict(dashboard)

            if confirm is None:
                listed: dict[str, Any] = {
                    "action": "nothing_deleted",
                    **data,
                    "confirm": token,
                    "next": (
                        "Show the person the dashboard and what links to "
                        "it. Only when they agree, call again with "
                        "confirm set to this confirm token."
                    ),
                }
                if deletion.url_path == THE_MAP:
                    listed["note"] = _THE_MAP_NOTE
                return ToolResult(data=listed)
            if confirm != token:
                return error(_NOT_WHAT_WAS_SHOWN)

            if (
                failed := await _async_delete(
                    hass, dashboard, (collection, item_id), deletion
                )
            ) is not None:
                return failed

        links = len(deletion.linked_from)
        data["action"] = "deleted"
        data["note"] = (
            f"The dashboard {deletion.url_path} was deleted, with its views "
            "and cards. "
            + (
                f"{links} links on other dashboards now lead nowhere: "
                "spook__dashboard_problems shows those once Spook looked."
                if links
                else "No other dashboard linked to it."
            )
        )
        return ToolResult(data=data)
