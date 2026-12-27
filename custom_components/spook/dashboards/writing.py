"""Spook - Your homie. What the tools that change a dashboard share.

Only a dashboard Home Assistant stores, through `async_save`: the same
method the dashboard editor saves with. A YAML dashboard is read from a
file nobody but its author writes, and is left alone.

A change goes like this, under one lock: load the dashboard, find what is
changed, check that it is still what the caller saw, check the new card or
view the way Spook's repairs would, and load it once more right before the
save. Anything saved meanwhile, in the UI or anywhere else, and nothing is
saved: the caller looks again rather than overwrite what somebody else did.
"""

from __future__ import annotations

import asyncio
from contextlib import suppress
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import EVENT_LOVELACE_UPDATED
from homeassistant.core import Event, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolResult
from homeassistant.util.hass_dict import HassKey

from ..llm_tools.base import error
from ..ui_helpers.managing import async_get_storage_collection
from ..writing.draft_checking import DraftError, async_check_draft
from ..writing.draft_findings import async_only_new, refuse_findings
from ..writing.last_writes import note_write
from ..writing.revisions import InvalidDraftError
from .revisions import dashboard_revision
from .tools import (
    YAML,
    async_load,
    async_load_or_refuse,
    dashboards,
    find_view,
    fingerprint,
    lookup,
    mode_of,
    url_path_of,
    yaml_file_of,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.collection import DictStorageCollection

    from ..ectoplasms.lovelace.dashboards import Dashboard

_WRITING: HassKey[asyncio.Lock] = HassKey("spook_dashboard_writing")

SAVE_ANYWAY_DESCRIPTION: Final = (
    "Save even though the check found something that does not exist. Only "
    "when the person said so."
)

CHANGED_MEANWHILE: Final = (
    "The dashboard changed since it was read, in the UI or by somebody "
    "else. Nothing was saved. Read it again with spook__get_dashboard."
)


def writing(hass: HomeAssistant) -> asyncio.Lock:
    """Return the lock the dashboard tools hold from reading to saving."""
    return hass.data.setdefault(_WRITING, asyncio.Lock())


def dashboards_collection(hass: HomeAssistant) -> DictStorageCollection | ToolResult:
    """Return the collection Home Assistant keeps the dashboards made in the UI in.

    The one the dashboards page creates and deletes them through, so a
    dashboard made or deleted here goes exactly the way it goes there.
    """
    try:
        return async_get_storage_collection(hass, "lovelace/dashboards")
    except HomeAssistantError:
        return error(
            "Spook could not reach the dashboards Home Assistant keeps. "
            "Nothing changed."
        )


async def async_writable(
    hass: HomeAssistant, url_path: str
) -> tuple[Dashboard, dict[str, Any]] | ToolResult:
    """Return a dashboard Spook may save, and what it holds now.

    Or why not: a YAML dashboard only its file changes, and a dashboard run
    by a strategy draws its views itself, so a view stored next to it is
    never shown.
    """
    if isinstance(dashboard := lookup(hass, url_path, exact=True), ToolResult):
        return dashboard

    name = url_path_of(dashboard)
    if mode_of(dashboard) == YAML:
        return error(
            f"The dashboard {name} is a YAML dashboard, read from "
            f"{yaml_file_of(hass, dashboard)}. Only that file changes it, "
            "and Spook leaves hand-written YAML alone. Nothing changed."
        )

    if isinstance(config := await async_load_or_refuse(hass, dashboard), ToolResult):
        return error(f"{config.data['error']} Nothing changed.")  # type: ignore[index]

    if "strategy" in config:
        return error(
            f"The dashboard {name} is drawn by a strategy, which makes its "
            "views as it opens. A card or view saved in it would never show. "
            "It can be changed by hand once somebody takes control of it, in "
            "its edit menu. Nothing changed."
        )

    return dashboard, config


async def async_as_read(
    hass: HomeAssistant, read: dict[str, tuple[Dashboard, str]]
) -> bool:
    """Return whether every dashboard holds what it held when it was read.

    `read` holds each dashboard by its URL path, with a `fingerprint` of
    its config then. Reading them all hands the event loop a turn per
    dashboard, and a change in one already read would not be in what the
    caller found. So each is read again, and then all are compared in one
    go: the same dashboards, each the same object holding the same. A
    YAML dashboard is read from its file, and only changes when somebody
    edits that file by hand: it is not read again.

    Reading one again can take a turn too, like one that would not load
    the first time. A save in that turn, to one read again before it,
    would slip by. Home Assistant tells every save the moment it is made,
    so any save while they are read again makes the answer no.

    Nothing is awaited after the comparison: the caller acts on it before
    anything else runs.
    """
    saved_meanwhile = False

    @callback
    def _saved(_event: Event) -> None:
        nonlocal saved_meanwhile
        saved_meanwhile = True

    held_now: dict[str, str] = {}
    unsubscribe = hass.bus.async_listen(EVENT_LOVELACE_UPDATED, _saved)
    try:
        for url_path, (dashboard, _held) in read.items():
            if mode_of(dashboard) == YAML:
                continue
            # One that will not load is None, like it was when it was read.
            try:
                config = await async_load(dashboard)
            except HomeAssistantError:
                config = None
            held_now[url_path] = fingerprint(config)
    finally:
        unsubscribe()

    if saved_meanwhile:
        return False

    current = {
        url_path_of(dashboard): dashboard
        for dashboard in (dashboards(hass) or {}).values()
    }
    if set(current) != set(read):
        return False

    return all(
        current[url_path] is dashboard and held_now.get(url_path, held) == held
        for url_path, (dashboard, held) in read.items()
    )


@dataclass(frozen=True, slots=True)
class ViewToChange:
    """A view of a dashboard Spook may save, as it was read."""

    dashboard: Dashboard
    #: The whole configuration of the dashboard, as it was read.
    read: dict[str, Any]
    url_path: str
    index: int
    view: dict[str, Any]


async def async_view_to_change(
    hass: HomeAssistant,
    wanted_dashboard: str,
    wanted_view: str | int,
    expected: str | None = None,
) -> ViewToChange | ToolResult:
    """Return a view of a dashboard Spook may save, or why not.

    Given a hash, only the view with that hash. It is of the whole view,
    cards included: a view that changed in any way since it was read is
    not the view the caller decided on.
    """
    if isinstance(writable := await async_writable(hass, wanted_dashboard), ToolResult):
        return writable
    dashboard, read = writable

    url_path = url_path_of(dashboard)
    if isinstance(found := find_view(read, url_path, wanted_view), ToolResult):
        return found
    index, view = found

    if expected is not None and fingerprint(view) != expected:
        return error(
            f"The view {wanted_view} is not the view with hash {expected}. "
            f"{CHANGED_MEANWHILE}"
        )
    return ViewToChange(dashboard, read, url_path, index, view)


async def async_new_findings(
    hass: HomeAssistant, before: Any, after: dict[str, Any] | None
) -> dict[str, list[Any]] | ToolResult:
    """Return what the new card or view names that does not exist.

    With the same reference check spook__check_draft runs, the way the repairs
    look at a saved dashboard. Only what is new: a ghost the card or view
    had already is not the caller's doing, and should not stop a change
    that has nothing to do with it.
    """
    # A card or view taken out names nothing at all.
    if after is None:
        return {}

    try:
        found = await async_check_draft(hass, "dashboard", after)
        had = await async_check_draft(hass, "dashboard", before) if before else {}
    except DraftError as err:
        return error(f"The new configuration could not be checked: {err}")
    # A shape the readers do not expect, like a visibility condition that is
    # a list: the configuration is malformed, which is the caller's to fix.
    except (TypeError, ValueError, AttributeError) as err:
        return error(
            "The new configuration could not be checked, its shape is not "
            f"one a dashboard has ({type(err).__name__}). Nothing was saved."
        )

    return await async_only_new(hass, found, had)


@dataclass(frozen=True, slots=True)
class Edit:
    """One change of a dashboard, worked out and ready to check and save."""

    dashboard: Dashboard
    #: The configuration as it was read, to tell whether it changed since.
    read: dict[str, Any]
    #: The configuration to save: what was read, with the change in it.
    config: dict[str, Any]
    #: The card or view as it was, None for a new one.
    before: dict[str, Any] | None
    #: The card or view as it will be, None for one taken out.
    after: dict[str, Any] | None
    #: What was read, as it was when the change was worked out. A dashboard
    #: can be changed in place, the very same object then holding something
    #: else, so the object alone does not say nothing changed.
    read_as_it_was: str = field(init=False)

    def __post_init__(self) -> None:
        """Take down what was read, before anything can change it."""
        object.__setattr__(self, "read_as_it_was", fingerprint(self.read))


async def async_save(hass: HomeAssistant, edit: Edit) -> ToolResult | None:
    """Save the change, unless the dashboard changed since it was read.

    Home Assistant hands out the configuration it holds, and a save puts a
    new one in its place. So the very same object means nothing was saved
    in between, and anything else means something was. A dashboard removed
    meanwhile, or made again under the same URL path, is not saved to.
    """
    if lookup(hass, url_path_of(edit.dashboard)) is not edit.dashboard:
        return error(CHANGED_MEANWHILE)

    try:
        current = await async_load(edit.dashboard)
    except HomeAssistantError:
        current = None
    if current is not edit.read or fingerprint(current) != edit.read_as_it_was:
        return error(CHANGED_MEANWHILE)

    try:
        await edit.dashboard.async_save(edit.config)
    except HomeAssistantError as err:
        return error(f"Home Assistant did not save the dashboard: {err}")
    note_dashboard_write(hass, edit.dashboard, edit.read, edit.config)
    return None


def note_dashboard_write(
    hass: HomeAssistant,
    dashboard: Dashboard,
    before: dict[str, Any] | None,
    after: dict[str, Any],
) -> None:
    """Remember who saved this dashboard, after it was saved."""
    # What has no revision never opens in an editor that could ask about it.
    with suppress(InvalidDraftError):
        note_write(
            hass,
            dashboard_revision(dashboard, before) if before is not None else None,
            dashboard_revision(dashboard, after),
        )


async def async_check_and_save(
    hass: HomeAssistant, edit: Edit, *, save_anyway: bool
) -> dict[str, list[Any]] | ToolResult:
    """Check the new card or view, then save the dashboard holding it.

    Returns what the check found that does not exist, saved anyway because
    the caller said so. Or why nothing was saved.
    """
    if isinstance(
        findings := await async_new_findings(hass, edit.before, edit.after),
        ToolResult,
    ):
        return findings
    if findings and not save_anyway:
        return refuse_findings(findings)

    if (failed := await async_save(hass, edit)) is not None:
        return failed
    return findings


def unchanged(answer: dict[str, Any], what: str) -> ToolResult:
    """Return the answer for a change that is there already."""
    return ToolResult(
        data={
            "action": "unchanged",
            **answer,
            "note": f"The {what} is like this already. Nothing was saved.",
        }
    )


SAVED_ANYWAY: Final = (
    " Saved anyway, naming what does not exist: Spook reports it as a repair."
)
