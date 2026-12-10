"""Spook - Your homie."""

from __future__ import annotations

from functools import partial
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import DEFAULT_LIMIT, MAX_LIMIT, READ_ONLY, ToolGroup
from ....search.word_matching import PREFIX_MIN_LENGTH, WordField, forms, words
from ....system.apps import AbstractSpookAppTool, async_store, store_row

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from aiohasupervisor import SupervisorClient
    from aiohasupervisor.models import StoreAddon

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# How well an app matches, best first.
_EXACT = 0
_IN_NAME = 1
_ANYWHERE = 2


def _short_slug(app: StoreAddon) -> str:
    """Return the slug without its repository in front, as people say it.

    An app of a repository other than the official one is stored as
    `<repository>_<name>`, like `a0d7b954_vscode`.
    """
    prefix = f"{app.repository}_"
    return app.slug.removeprefix(prefix)


def _matches(field: WordField, word: str) -> bool:
    """Return whether a field has the word, or starts a word with it.

    A short word only matches a whole word: `ui` is not every `uibase`.
    """
    for form in forms(word):
        if field.whole(form):
            return True
        if len(form) >= PREFIX_MIN_LENGTH and field.matches(form):
            return True
    return False


def _rank(
    app: StoreAddon, repository: str, query: str, asked: Sequence[str]
) -> tuple[int, int, str] | None:
    """Return where an app goes in the results, None if it does not match.

    Its slug or name, as asked, comes first. Then an app with every word
    in its name or slug, then one with every word anywhere: its
    description and its repository too. Among equals, the shorter name,
    which has less in it that was not asked for.
    """
    name_words = words(app.name)
    order = (len(name_words), app.name.casefold())
    exact = (app.slug, _short_slug(app), app.name)
    if query in (text.casefold() for text in exact):
        return (_EXACT, *order)

    named = WordField((app.name, app.slug, _short_slug(app)), join=True)
    if all(_matches(named, word) for word in asked):
        return (_IN_NAME, *order)

    described = WordField((app.description, repository), join=False)
    if all(_matches(named, word) or _matches(described, word) for word in asked):
        return (_ANYWHERE, *order)
    return None


def search(
    apps: Sequence[StoreAddon],
    repositories: Mapping[str, str],
    query: str | None,
    *,
    installed: bool | None = None,
) -> list[StoreAddon]:
    """Return the apps that match, best first. Everything by name without a query.

    Plain data in and out, so it runs off the event loop.
    """
    candidates = [
        app for app in apps if installed is None or app.installed == installed
    ]
    asked = words(query or "")
    if not asked:
        return sorted(candidates, key=lambda app: (app.name.casefold(), app.slug))

    folded = (query or "").strip().casefold()
    ranked = [
        (rank, app)
        for app in candidates
        if (
            rank := _rank(
                app, repositories.get(app.repository, app.repository), folded, asked
            )
        )
        is not None
    ]
    ranked.sort(key=lambda pair: (pair[0], pair[1].slug))
    return [app for _, app in ranked]


def _next(rows: list[JsonObjectType], after: int, total: int) -> str:
    """Return what to call now, for the rest of the results, or one of them."""
    steps = []
    if total > after:
        steps.append(
            f"spook__app_search with the same query and an offset of {after} "
            f"for the rest of the {total} apps"
        )
    if any(row["installed"] for row in rows):
        steps.append(
            "spook__app_info with the slug of an installed app for its "
            "state and settings"
        )
    if any(not row["installed"] and row["available"] for row in rows):
        steps.append(
            "spook__app_install with the slug of an app that is not "
            "installed, once the person asks for it"
        )
    if any(not row["available"] for row in rows):
        steps.append(
            "an app with available false does not run on this machine, or "
            "needs a newer Home Assistant"
        )
    if not steps:
        return "That is all of them."
    return "; ".join(steps) + "."


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookAppTool):
    """Search the app store."""

    name = "spook__app_search"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:shopping-search"
    title = "Search the app store"
    description = (
        "Search the app store of Home Assistant for apps (formerly add-ons): "
        "the official ones and those of every repository added to the store. "
        "Use it when someone asks which apps or add-ons exist, whether there "
        "is one for something, or for the slug of an app. For custom "
        "integrations, cards and themes, use spook__marketplace_search "
        "instead. Looks in the name, slug, description and repository; the "
        "slug or name as asked comes first. Each app says whether it is "
        "installed, its installed and latest version, and whether it runs on "
        "this machine (available). The slug is the app's stable ID for the "
        "other app tools. Leave the query out to list the whole store."
    )
    annotations = READ_ONLY
    doing = "read the app store"
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "query",
                description=(
                    "What to look for, like 'mosquitto', 'code editor' or "
                    "'core_ssh'. Every word has to match."
                ),
            ): str,
            probatio.Optional(
                "installed",
                description=(
                    "True for only what is installed, false for only what is not."
                ),
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of apps to return "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
            probatio.Optional(
                "offset",
                description="How many apps to skip, for the next page (default: 0).",
                default=0,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=0)),
        }
    )

    @override
    async def _async_run_with(
        self,
        hass: HomeAssistant,
        client: SupervisorClient,
        args: dict[str, Any],
        llm_context: LLMContext,
    ) -> ToolResult:
        """Search the store, off the event loop."""
        apps, repositories = await async_store(client)
        query: str | None = args.get("query")
        found = await hass.async_add_executor_job(
            partial(search, apps, repositories, query, installed=args.get("installed"))
        )

        if not found:
            if not apps:
                hint = (
                    "The app store is empty: the Supervisor has no repository "
                    "loaded. Settings > Apps > App store reloads it."
                )
            else:
                hint = (
                    f"None of the {len(apps)} apps in the store matched. Try "
                    "fewer words, other words, or the English term, or leave "
                    "out installed."
                )
            return ToolResult(data={"total": 0, "apps": [], "hint": hint})

        offset: int = args["offset"]
        rows = [
            store_row(app, repositories)
            for app in found[offset : offset + args["limit"]]
        ]
        return ToolResult(
            data={
                "total": len(found),
                "apps": rows,
                "next": _next(rows, offset + len(rows), len(found)),
            }
        )
