"""Spook - Your homie. Reading, replacing, making and deleting whole dashboards.

What the dashboards page does by hand, and the raw configuration editor of
a dashboard: through the same parts of Home Assistant, so a dashboard made,
saved or deleted here goes exactly the way it goes there. The lovelace
actions go through here, and so do the assistant tools that make or delete
a dashboard.

Everything is checked before anything changes. A refusal is translated, so
people read it in their own language.
"""

from __future__ import annotations

from copy import deepcopy
import re
from typing import TYPE_CHECKING, Any, Final, NoReturn

import probatio
import voluptuous as vol

from homeassistant.components.frontend import async_panel_exists
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.llm import ToolResult
from homeassistant.util import slugify

from ..const import DOMAIN
from ..ui_helpers.managing import async_get_storage_collection
from .tools import (
    DEFAULT_URL_PATH,
    YAML,
    async_load,
    dashboards,
    lookup,
    mode_of,
    near_matches,
    url_path_of,
    yaml_file_of,
)
from .writing import note_dashboard_write, writing

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.collection import DictStorageCollection

    from ..ectoplasms.lovelace.dashboards import Dashboard

#: What the dashboards page keeps of a dashboard, besides its URL path.
SETTINGS: Final = ("title", "icon", "show_in_sidebar", "require_admin")

# What the dashboards page takes for a URL path: letters, digits,
# underscores and hyphens, with a hyphen that has something on both sides.
# See `dialog-lovelace-dashboard-detail.ts` in the frontend.
_URL_PATH: Final = re.compile(r"^[a-zA-Z0-9_-]+-[a-zA-Z0-9_-]+$")
_URL_PATH_CHARACTERS: Final = re.compile(r"^[a-zA-Z0-9_-]+$")

# The Map Home Assistant makes during onboarding has no hyphen, and is the
# one dashboard it makes that way. The dashboards page has a delete for it,
# so it can be made again the way Home Assistant made it.
THE_MAP: Final = "map"


def _found(
    hass: HomeAssistant, url_path: str | None, *, exact: bool = False
) -> Dashboard | None:
    """Return the dashboard by its URL path, None when there is none.

    The default without a URL path is the one Home Assistant's own
    `lovelace/config` hands out then: the Overview. `exact` for a change:
    see `lookup`.
    """
    if isinstance(
        dashboard := lookup(hass, url_path or DEFAULT_URL_PATH, exact=exact),
        ToolResult,
    ):
        return None
    return dashboard


def find_dashboard(
    hass: HomeAssistant, url_path: str | None, *, exact: bool = False
) -> Dashboard:
    """Return the dashboard by its URL path, the Overview when none is given.

    One that differs only in capitals is refused by name when it is not
    clear which is meant, or always for a change: see `lookup`.
    """
    if (dashboard := _found(hass, url_path, exact=exact)) is not None:
        return dashboard

    given = (url_path or "").strip().strip("/")
    if near := near_matches(hass, given):
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key=(
                "lovelace_dashboard_not_exact"
                if exact
                else "lovelace_dashboard_ambiguous"
            ),
            translation_placeholders={"url_path": given, "near": ", ".join(near)},
        )
    raise ServiceValidationError(
        translation_domain=DOMAIN,
        translation_key="lovelace_dashboard_not_found",
        translation_placeholders={
            "url_path": (url_path or "").strip().strip("/") or DEFAULT_URL_PATH
        },
    )


def check_config(config: Any) -> None:
    """Refuse what no dashboard can open with.

    Home Assistant saves whatever object it is handed, and the dashboard
    then fails in the browser of whoever opens it. A dashboard has its
    views in a list, or a strategy that makes them as it opens: an object
    with the type of the strategy.

    The frontend draws the strategy when there is one, and leaves the
    views be. Views next to a strategy would never show, which is not what
    anybody saving them meant, so that is refused too.
    """
    if not isinstance(config, dict):
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="lovelace_config_not_a_dashboard",
        )

    if "views" in config:
        views = config["views"]
        if not isinstance(views, list) or not all(
            isinstance(view, dict) for view in views
        ):
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="lovelace_config_views_not_a_list",
            )

    if "strategy" in config:
        strategy = config["strategy"]
        if not (
            isinstance(strategy, dict)
            and isinstance(strategy.get("type"), str)
            and strategy["type"].strip()
        ):
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="lovelace_config_strategy_without_type",
            )
        if config.get("views"):
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="lovelace_config_views_beside_strategy",
            )
        return

    if "views" not in config:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="lovelace_config_not_a_dashboard",
        )


async def _async_config_of(dashboard: Dashboard) -> dict[str, Any] | None:
    """Return what a dashboard holds, None for one Home Assistant makes up."""
    try:
        return await async_load(dashboard)
    except HomeAssistantError as err:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="lovelace_dashboard_unreadable",
            translation_placeholders={
                "url_path": url_path_of(dashboard),
                "error": str(err),
            },
        ) from err


async def async_get_config(hass: HomeAssistant, url_path: str | None) -> dict[str, Any]:
    """Return the configuration of a dashboard, the way the editor reads it.

    A YAML dashboard comes the way Home Assistant reads its file, with its
    secrets filled in. One that was never saved has none: Home Assistant
    answers the dashboard there is no configuration, and makes one up as it
    opens. That is refused here the same way.
    """
    dashboard = find_dashboard(hass, url_path)
    name = url_path_of(dashboard)

    if (config := await _async_config_of(dashboard)) is None:
        if mode_of(dashboard) == YAML:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="lovelace_yaml_file_not_found",
                translation_placeholders={
                    "url_path": name,
                    "file": yaml_file_of(hass, dashboard),
                },
            )
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="lovelace_dashboard_not_saved",
            translation_placeholders={"url_path": name},
        )

    return {"url_path": name, "mode": mode_of(dashboard), "config": deepcopy(config)}


def _storage_dashboard(hass: HomeAssistant, url_path: str | None) -> Dashboard:
    """Return a dashboard Home Assistant stores, or refuse one read from YAML.

    By its URL path exactly as written: a change never lands on another
    dashboard whose URL path differs only in capitals.
    """
    dashboard = find_dashboard(hass, url_path, exact=True)
    if mode_of(dashboard) == YAML:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="lovelace_dashboard_in_yaml",
            translation_placeholders={
                "url_path": url_path_of(dashboard),
                "file": yaml_file_of(hass, dashboard),
            },
        )
    return dashboard


async def async_save_config(
    hass: HomeAssistant, url_path: str | None, config: Any
) -> dict[str, Any]:
    """Replace the configuration of a dashboard, and return the one it replaced.

    Through the same save the dashboard editor uses, so every open
    dashboard hears of it and loads it. Under the lock the assistant tools
    hold from reading a dashboard to saving it, so one of their changes
    never lands in the middle of this one. The one replaced is None for a
    dashboard Home Assistant made up as it opened.

    None takes the configuration away again, the way Home Assistant's own
    `lovelace/config/delete` does: the dashboard is made up as it opens once
    more. So what came back can always be put back.
    """
    if config is not None:
        check_config(config)

    async with writing(hass):
        dashboard = _storage_dashboard(hass, url_path)
        replaced = await _async_config_of(dashboard)
        if config is None:
            await dashboard.async_delete()
        else:
            await dashboard.async_save(deepcopy(config))
            note_dashboard_write(hass, dashboard, replaced, config)

    return {"url_path": url_path_of(dashboard), "config": replaced}


def check_url_path(hass: HomeAssistant, url_path: str) -> str:
    """Return the URL path for a new dashboard, or refuse it.

    The rules of the dashboards page: letters, digits, underscores and
    hyphens, with a hyphen between two of them, so a dashboard never takes
    the place of a page of Home Assistant itself, like `config` or
    `history`. Only the Map goes without, the way Home Assistant makes it.
    And not one a dashboard or a page has already.
    """
    url_path = url_path.strip().strip("/")
    if not _URL_PATH_CHARACTERS.match(url_path):
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="lovelace_url_path_not_a_slug",
            translation_placeholders={
                "url_path": url_path,
                "suggestion": slugify(url_path, separator="-"),
            },
        )
    if url_path != THE_MAP and not _URL_PATH.match(url_path):
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="lovelace_url_path_without_hyphen",
            translation_placeholders={"url_path": url_path},
        )
    if url_path in (dashboards(hass) or {}) or async_panel_exists(hass, url_path):
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="lovelace_url_path_taken",
            translation_placeholders={"url_path": url_path},
        )
    return url_path


def _collection(hass: HomeAssistant) -> DictStorageCollection:
    """Return the collection the dashboards page keeps its dashboards in."""
    try:
        return async_get_storage_collection(hass, "lovelace/dashboards")
    except HomeAssistantError as err:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="lovelace_dashboards_unreachable",
        ) from err


def _new_item(hass: HomeAssistant, settings: dict[str, Any]) -> dict[str, Any]:
    """Return a new dashboard the way the dashboards page sends it, or refuse it."""
    if not (title := str(settings.get("title") or "").strip()):
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="lovelace_dashboard_without_title",
        )

    item: dict[str, Any] = {
        "url_path": check_url_path(hass, settings["url_path"]),
        "title": title,
        "show_in_sidebar": settings.get("show_in_sidebar", True),
        "require_admin": settings.get("require_admin", False),
        "mode": "storage",
    }
    # Asked by Home Assistant for the Map it makes, and only for that one.
    if item["url_path"] == THE_MAP:
        item["allow_single_word"] = True
    # Empty is no icon, like on the dashboards page.
    if icon := str(settings.get("icon") or "").strip():
        try:
            item["icon"] = cv.icon(icon)
        except vol.Invalid as err:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="lovelace_invalid_icon",
                translation_placeholders={"icon": str(icon)},
            ) from err
    return item


def _described(item: dict[str, Any], config: dict[str, Any] | None) -> dict[str, Any]:
    """Return a dashboard the way the actions hand one back.

    The same fields lovelace.create_dashboard takes, so what deleting one
    hands back makes it again.
    """
    described = {"url_path": item["url_path"]}
    described.update({field: item[field] for field in SETTINGS if field in item})
    described["config"] = config
    return described


def _stored_item(
    collection: DictStorageCollection, url_path: str
) -> dict[str, Any] | None:
    """Return the dashboard the dashboards page keeps under a URL path, if any."""
    return next(
        (item for item in collection.async_items() if item["url_path"] == url_path),
        None,
    )


async def async_create_dashboard(
    hass: HomeAssistant,
    settings: dict[str, Any],
    config: dict[str, Any] | None,
    *,
    check_access: Callable[[], None] | None = None,
) -> dict[str, Any]:
    """Make a dashboard, like the dashboards page does, with what it holds.

    Everything is checked first: the URL path, the title, the icon and the
    configuration. Without a configuration Home Assistant makes one up as
    it opens, the same as for one made on the dashboards page.

    One the dashboards page has under that URL path already is no change:
    it comes back as it is, with `created` false. So asked again, nothing
    changes.
    """
    if config is not None:
        check_config(config)
    collection = _collection(hass)

    async with writing(hass):
        if check_access is not None:
            check_access()
        url_path = str(settings["url_path"]).strip().strip("/")
        if (stored := _stored_item(collection, url_path)) is not None:
            return {
                **_described(
                    stored,
                    # A copy: Home Assistant keeps handing out this one.
                    deepcopy(
                        await _async_config_of(
                            find_dashboard(hass, url_path, exact=True)
                        )
                    ),
                ),
                "created": False,
            }

        item = _new_item(hass, settings)
        # The collection checks it all once more, and tells Lovelace to set
        # the dashboard up, the way the dashboards page creates one.
        try:
            made = await collection.async_create_item(item)
        except (HomeAssistantError, probatio.Invalid) as err:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="lovelace_dashboard_not_created",
                translation_placeholders={"error": str(err)},
            ) from err

        if config is not None:
            try:
                await find_dashboard(hass, item["url_path"], exact=True).async_save(
                    deepcopy(config)
                )
            except (HomeAssistantError, OSError) as err:
                # Half made is worse than not made: a retry would find it
                # there, and leave it without its configuration.
                await collection.async_delete_item(made["id"])
                raise HomeAssistantError(
                    translation_domain=DOMAIN,
                    translation_key="lovelace_dashboard_config_not_saved",
                    translation_placeholders={"error": str(err)},
                ) from err

    return {**_described(item, config), "created": True}


def deletable_dashboard(
    hass: HomeAssistant, url_path: str
) -> tuple[Dashboard, DictStorageCollection, str]:
    """Return a dashboard, its collection and its ID there, or why it stays.

    Only a dashboard made on the dashboards page has a delete: one read
    from YAML only its file removes, and the Overview is the one Home
    Assistant opens by default.
    """
    dashboard = _storage_dashboard(hass, url_path)
    name = url_path_of(dashboard)
    if name == DEFAULT_URL_PATH:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="lovelace_default_dashboard_kept",
        )

    collection = _collection(hass)
    item_id = (dashboard.config or {}).get("id")
    if item_id is None or item_id not in collection.data:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="lovelace_dashboard_not_deletable",
            translation_placeholders={"url_path": name},
        )
    return dashboard, collection, item_id


async def async_delete_dashboard_item(
    hass: HomeAssistant,
    collection: DictStorageCollection,
    item_id: str,
    config: dict[str, Any],
) -> None:
    """Remove a checked item under the caller's lock, restoring it on failure."""
    stored = dict(collection.data[item_id])
    try:
        await collection.async_delete_item(item_id)
    except (HomeAssistantError, OSError) as err:
        await _async_put_back_all(hass, [(collection, stored, config)], err)


async def async_delete_dashboards(
    hass: HomeAssistant, url_paths: list[str]
) -> dict[str, list[Any]]:
    """Delete dashboards, and return each the way it can be made again.

    All of them, or none: every one is checked and read before the first
    goes, and when one fails to go, the ones gone already come back. A list
    half done leaves the sidebar in a state nobody asked for. One that is
    not there is no change, and is named as not found. So asked again,
    nothing changes.
    """
    async with writing(hass):
        found: dict[str, tuple[Dashboard, DictStorageCollection, str]] = {}
        not_found: list[str] = []
        for url_path in url_paths:
            # Not there is no change. Written with other capitals than one
            # that is, deletable_dashboard refuses it, by name.
            if _found(hass, url_path, exact=True) is None and not near_matches(
                hass, url_path
            ):
                not_found.append(url_path.strip().strip("/"))
                continue
            dashboard, collection, item_id = deletable_dashboard(hass, url_path)
            found.setdefault(url_path_of(dashboard), (dashboard, collection, item_id))

        # Every one is read before the first goes: one that will not load
        # stops them all.
        for dashboard, _collection, _item_id in found.values():
            await _async_config_of(dashboard)

        deleted: list[tuple[DictStorageCollection, dict[str, Any], Any]] = []
        try:
            for name, (dashboard, collection, item_id) in found.items():
                # Each delete hands the event loop a turn, and the dashboards
                # page can delete a later one meanwhile: gone is not found.
                if item_id not in collection.data:
                    not_found.append(name)
                    continue
                # Read again right before its own delete. Loaded once,
                # reading takes no turn of the event loop, and the collection
                # takes the dashboard out before it waits on anything: a save
                # in the dashboard editor while an earlier one went is in
                # what comes back, and none can slip in between.
                config = await _async_config_of(dashboard)
                # Down for putting back before the delete: Home Assistant
                # takes it out of the collection, the sidebar and its
                # dashboards before removing its file, and that can fail.
                deleted.append((collection, dict(collection.data[item_id]), config))
                # Through the collection, the way the dashboards page
                # deletes: Home Assistant takes the panel down and removes
                # what it stored.
                await collection.async_delete_item(item_id)
        except (HomeAssistantError, OSError) as err:
            await _async_put_back_all(hass, deleted, err)

    return {
        "dashboards": [
            _described(stored, config) for _collection, stored, config in deleted
        ],
        "not_found": sorted(set(not_found)),
    }


async def _async_put_back_all(
    hass: HomeAssistant,
    deleted: list[tuple[DictStorageCollection, dict[str, Any], Any]],
    err: Exception,
) -> NoReturn:
    """Put back what a batch deleted before it failed, then say so.

    All of them, or none. One that is still there, because its delete
    failed before Home Assistant took it out, needs nothing. One that does
    not come back stops none of the others, and is named.
    """
    not_put_back = []
    for collection, stored, config in deleted:
        if any(
            item["url_path"] == stored["url_path"] for item in collection.async_items()
        ):
            continue
        try:
            await _async_put_back(hass, collection, stored, config)
        except HomeAssistantError, OSError, probatio.Invalid:
            not_put_back.append(stored["url_path"])

    if not_put_back:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="lovelace_dashboards_not_put_back",
            translation_placeholders={
                "error": str(err),
                "url_paths": ", ".join(not_put_back),
            },
        ) from err
    raise HomeAssistantError(
        translation_domain=DOMAIN,
        translation_key="lovelace_dashboards_not_deleted",
        translation_placeholders={"error": str(err)},
    ) from err


async def _async_put_back(
    hass: HomeAssistant,
    collection: DictStorageCollection,
    stored: dict[str, Any],
    config: dict[str, Any] | None,
) -> None:
    """Make a dashboard that was just deleted again, the way it was.

    Allowed a URL path without a hyphen, like the Map: it had that one.
    """
    item = {key: value for key, value in stored.items() if key != "id"}
    await collection.async_create_item({**item, "allow_single_word": True})
    if config is not None:
        await find_dashboard(hass, stored["url_path"], exact=True).async_save(config)
