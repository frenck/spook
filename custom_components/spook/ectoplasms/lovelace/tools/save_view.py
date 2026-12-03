"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.lovelace import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....dashboard_tools import (
    DASHBOARD_DESCRIPTION,
    HASH_DESCRIPTION,
    VIEW_DESCRIPTION,
    find_view,
    fingerprint,
    replaced,
    url_path_of,
    view_ref,
    view_type,
    views_of,
)
from ....dashboard_writing import (
    CHANGED_MEANWHILE,
    SAVE_ANYWAY_DESCRIPTION,
    SAVED_ANYWAY,
    Edit,
    async_check_and_save,
    async_writable,
    unchanged,
    writing,
)
from ....draft_checking import DraftError, draft_config
from ....llm_tools import AbstractSpookTool, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# What holds the cards of a view. A change of the settings of a view
# leaves those alone: cards change one at a time, with spook__save_card.
_HOLDS_CARDS: Final = frozenset({"cards", "sections"})

type Saved = tuple[int, dict[str, Any] | None, dict[str, Any], dict[str, Any]]


def _path_taken(
    views: list[Any], path: Any, besides: int | None = None
) -> ToolResult | None:
    """Return why a view path cannot be used, None when it can."""
    if path is None:
        return None
    if not isinstance(path, str) or not path.strip():
        return error("A view path is text, like 'kitchen'. Nothing was saved.")

    for index, view in enumerate(views):
        if index != besides and isinstance(view, dict) and view.get("path") == path:
            return error(
                f"Another view of this dashboard has the path {path!r} "
                f"already, at position {index}. Nothing was saved."
            )
    return None


def _holds_cards(view: dict[str, Any], key: str) -> bool:
    """Return whether a view holds anything under `cards` or `sections`."""
    return bool(view.get(key))


def _why_not(
    before: dict[str, Any],
    after: dict[str, Any],
    wanted: str | int,
    expected: str | None,
) -> ToolResult | None:
    """Return why the settings cannot change like this, None when they can.

    A view draws either its cards or its sections, by its type. Switched
    over while it holds the other kind, every card in it is hidden. The
    dashboard editor turns cards into sections itself when asked, and
    refuses the other way around. That takes the editor, not a setting.
    """
    if after == before:
        return None

    if expected is None:
        return error(
            "Give the hash spook__get_dashboard gave this view, as "
            "expected_hash. Nothing was saved."
        )
    if fingerprint(before) != expected:
        return error(
            f"The view {wanted} is not the view with hash {expected}. "
            f"{CHANGED_MEANWHILE}"
        )

    was_sections = view_type(before) == "sections"
    if was_sections != (view_type(after) == "sections") and _holds_cards(
        before, "sections" if was_sections else "cards"
    ):
        held = "sections" if was_sections else "cards"
        return error(
            f"The view {wanted} holds {held}, which a view of type "
            f"{view_type(after)!r} does not show: every card in it would be "
            "hidden. Changing between a sections view and another type is "
            "done in the dashboard editor, which moves the cards along. "
            "Nothing was saved."
        )
    return None


def _change(
    read: dict[str, Any],
    url_path: str,
    wanted: str | int,
    settings: dict[str, Any],
    expected: str | None,
) -> Saved | ToolResult:
    """Return the view with its settings changed, and the dashboard holding it.

    Only the settings given change, and one given as null goes. The
    hash is of the whole view, cards included: a view that changed in any
    way since it was read is not the view the caller decided on.
    """
    if held := sorted(_HOLDS_CARDS & set(settings)):
        return error(
            f"A change of a view leaves its {' and '.join(held)} alone. "
            "Change cards with spook__save_card. Nothing was saved."
        )

    if isinstance(found := find_view(read, url_path, wanted), ToolResult):
        return found
    index, before = found

    after = dict(before)
    for key, value in settings.items():
        if value is None:
            after.pop(key, None)
        else:
            after[key] = value

    if refusal := _why_not(before, after, wanted, expected):
        return refusal

    if after.get("path") != before.get("path") and (
        taken := _path_taken(views_of(read), after.get("path"), besides=index)
    ):
        return taken

    return index, before, after, replaced(read, ["views", index], after)


def _addition(
    read: dict[str, Any], view: dict[str, Any], index: int | None
) -> Saved | ToolResult:
    """Return the new view, where it goes, and the dashboard holding it."""
    views = views_of(read)
    if taken := _path_taken(views, view.get("path")):
        return taken

    at = len(views) if index is None else min(index, len(views))
    return at, None, view, replaced(read, ["views"], [*views[:at], view, *views[at:]])


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Add one view to a dashboard, or change the settings of one."""

    domain = DOMAIN
    name = "spook__save_view"
    title = "Save a dashboard view"
    description = (
        "Add one view to a dashboard made in the UI, or change the settings "
        "of one, like its title, path, icon or type. Everything else on the "
        "dashboard stays exactly as it is. To change a view, give it and "
        "its hash from spook__get_dashboard, and only the settings to "
        "change; a setting given as null is removed. Its cards and sections "
        "stay as they are: those change with spook__save_card. To add a "
        "view, leave view out and give the whole new view, cards and all. "
        "The view is checked the way Spook's repairs check a dashboard "
        "first: one naming something that does not exist is not saved, and "
        "what was found comes back. A YAML dashboard is refused, with the "
        "file it is in."
    )
    prompt_hint = (
        "Use spook__save_view to add a view to a dashboard, or to rename, "
        "move or restyle one."
    )
    # A change only sets what it is given, and leaves the cards alone, so
    # nothing on the dashboard is lost by it. Adding the same view twice
    # adds two, or is refused for its path.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required("dashboard", description=DASHBOARD_DESCRIPTION): str,
            probatio.Required(
                "config",
                description=(
                    "To add: the whole view, like {'title': 'Garden', 'path': "
                    "'garden', 'cards': []}. To change: only the settings to "
                    "change, like {'title': 'Garden'}."
                ),
            ): dict,
            probatio.Optional(
                "view",
                description=f"The view to change. {VIEW_DESCRIPTION} Leave it "
                "out to add a view.",
            ): probatio.Any(str, int),
            probatio.Optional("expected_hash", description=HASH_DESCRIPTION): str,
            probatio.Optional(
                "index",
                description=(
                    "The position a new view takes, counted from 0. Leave it "
                    "out for the end."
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
        """Check the view, then save it, if the dashboard did not change."""
        try:
            config = draft_config(args["config"])
        except DraftError as err:
            return error(f"{err} Nothing was saved.")

        async with writing(hass):
            if isinstance(plan := await _async_plan(hass, config, args), ToolResult):
                return plan
            edit, answer = plan

            if edit.before == edit.after:
                return unchanged(answer, "view")

            findings = await async_check_and_save(
                hass, edit, save_anyway=args["save_anyway"]
            )
            if isinstance(findings, ToolResult):
                return findings

        return ToolResult(data=_done(answer, edit, findings))


async def _async_plan(
    hass: HomeAssistant, config: dict[str, Any], args: dict[str, Any]
) -> tuple[Edit, dict[str, Any]] | ToolResult:
    """Return the change asked for, and how to name it in the answer.

    Of the settings of the view given, or a view added.
    """
    if isinstance(
        writable := await async_writable(hass, args["dashboard"]), ToolResult
    ):
        return writable
    dashboard, read = writable
    url_path = url_path_of(dashboard)

    if "view" in args:
        saved = _change(read, url_path, args["view"], config, args.get("expected_hash"))
    else:
        saved = _addition(read, config, args.get("index"))
    if isinstance(saved, ToolResult):
        return saved
    index, before, after, new_config = saved

    edit = Edit(
        dashboard=dashboard, read=read, config=new_config, before=before, after=after
    )
    answer = {
        "dashboard": url_path,
        "view": view_ref(index, after),
        "hash": fingerprint(after),
    }
    return edit, answer


def _done(
    answer: dict[str, Any], edit: Edit, findings: dict[str, list[Any]]
) -> dict[str, Any]:
    """Return what was saved, in words, and what it may mean for the rest."""
    before, after = edit.before, edit.after
    url_path = answer["dashboard"]
    view = answer["view"]
    if before is None:
        answer["action"] = "added"
        answer["note"] = (
            f"The view was added to dashboard {url_path} at position "
            f"{view['index']}. Nothing else changed."
        )
    else:
        answer["action"] = "changed"
        answer["changed"] = sorted(
            key for key in set(before) | set(after) if before.get(key) != after.get(key)
        )
        answer["note"] = (
            f"The settings {', '.join(answer['changed'])} of the view were "
            f"changed in dashboard {url_path}. Its cards and everything else "
            "stayed as they were."
        )
        if before.get("path") != after.get("path"):
            answer["note"] += (
                " Its path changed: a link to the old one now leads nowhere. "
                "spook__dashboard_problems shows those once Spook looked."
            )

    if findings:
        answer["found"] = findings
        answer["note"] += SAVED_ANYWAY
    return answer
