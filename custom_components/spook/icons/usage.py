"""Spook - Your homie. Where an icon is used.

The other side of the unknown icon repairs. They read every place an icon
can be set and ask which ones the frontend does not draw; this reads the
same places, with the same walks, and asks where each icon turns up. Same
walks on purpose: a page that disagreed with a repair about where an icon
is would be worse than no page.

The places: the settings of entities, helpers, zones, areas, floors, labels
and categories, `customize:`, the views of every dashboard, the actions of
automations and scripts, a script's own icon, and the items of the sidebar.

Read when first asked, and kept until something that can change the answer
happens: a registry, a dashboard, the sidebar, an automation or script
that is reloaded. A page asks once per visit, not per keystroke. An old name
of a `my:` icon draws that icon, so it is counted as a use of it. That is
worked out at every ask, from the folder as it is then: a rename is seen
right away.
"""

from __future__ import annotations

import asyncio
from collections import defaultdict
from dataclasses import dataclass
from datetime import timedelta
import re
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components import automation, script
from homeassistant.components.frontend import EVENT_PANELS_UPDATED
from homeassistant.const import (
    EVENT_COMPONENT_LOADED,
    EVENT_LOVELACE_UPDATED,
    EVENT_SERVICE_REGISTERED,
    EVENT_SERVICE_REMOVED,
    EVENT_STATE_CHANGED,
)
from homeassistant.core import CoreState, callback
from homeassistant.core_config import DATA_CUSTOMIZE
from homeassistant.helpers import (
    area_registry as ar,
    category_registry as cr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ..base.configuration_cache import reading_dashboard
from ..base.customize_reloads import async_follow_customize_reloads
from ..dashboards.extraction import TEMPLATE_MARKERS, extract_icons_from_dashboard_node
from ..ectoplasms.lovelace.dashboards import async_dashboard_configs
from ..frontend.panel import PANEL_URL_PATH
from ..frontend.sidebar_items import async_describe_sidebar_items
from ..frontend.sidebar_shortcuts import async_get_sidebar_shortcuts
from ..llm_tools.base import async_on_put_away
from ..repairs import INSPECTION_YIELD_INTERVAL
from ..xray.model import entity_page
from .checking import async_icon_fields, icons_of_automation, icons_of_script
from .local_icons import LOCAL_PREFIX, async_get_local_icons

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Iterator, Mapping

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

DATA_ICON_USAGE: HassKey[IconUsageReader] = HassKey("spook_icon_usage")

# Helpers that keep an icon in their own settings, whether made in the UI or
# in YAML. Each hands it out as its entity's own icon.
HELPER_DOMAINS: Final = frozenset(
    {
        "counter",
        "input_boolean",
        "input_button",
        "input_datetime",
        "input_number",
        "input_select",
        "input_text",
        "schedule",
        "timer",
    }
)

# Zones keep one the same way, but are made under areas, not helpers.
ZONE_DOMAIN: Final = "zone"

# The entities whose own icon, coming or going counts: helpers and zones
# for their icon, automations and scripts because a reload makes them anew.
_FOLLOWED_DOMAINS: Final = HELPER_DOMAINS | {
    ZONE_DOMAIN,
    automation.DOMAIN,
    script.DOMAIN,
}

# What of an entity registry entry an answer shows: its icon, and its name.
_ENTRY_FIELDS: Final = frozenset({"icon", "name"})

# A missed event can not keep a wrong answer for longer than this.
_KEPT_FOR: Final = timedelta(minutes=5)

# Where categories are made, by their scope. Others have no page to open.
_CATEGORY_PAGES: Final = {
    "automation": "/config/automation/dashboard",
    "script": "/config/script/dashboard",
    "scene": "/config/scene/dashboard",
    "helpers": "/config/helpers",
}

# Where the items of the sidebar are changed: the Sidebar section in Settings.
_SIDEBAR_PAGE: Final = f"/{PANEL_URL_PATH}/settings?section=sidebar"


@dataclass(frozen=True, slots=True)
class IconSetting:
    """One setting that can hold an icon, and the icon it holds.

    `kind` is one of `entity`, `helper`, `zone`, `area`, `floor`,
    `label`, `category`, `customize` or `customize_domain`. `scope` is
    that of a category. `icon` is whatever it holds, `None` too.
    """

    kind: str
    id: str
    name: str
    icon: Any
    scope: str | None = None


@dataclass(frozen=True, slots=True)
class IconUsage:
    """One place an icon is used in.

    `where` is the part of it, when it has parts: the view of a dashboard.
    """

    kind: str
    id: str
    name: str
    edit_url: str | None = None
    where: str | None = None

    def as_dict(self) -> dict[str, str]:
        """Return the usage the way a command and a tool hand it over."""
        usage = {"kind": self.kind, "id": self.id, "name": self.name}
        if self.edit_url is not None:
            usage["edit_url"] = self.edit_url
        if self.where is not None:
            usage["where"] = self.where
        return usage


@dataclass(frozen=True, slots=True)
class IconUsages:
    """Every icon of the home as written, with where it is used."""

    icons: dict[str, list[IconUsage]]
    #: The dashboards that could not be read, by their title.
    not_read: tuple[str, ...] = ()


def helpers_and_zones(hass: HomeAssistant) -> Iterator[tuple[str, Any]]:
    """Yield every helper and zone entity, with whether it is a helper or a zone."""
    instances = hass.data.get(DATA_INSTANCES, {})
    for domain in sorted(HELPER_DOMAINS | {ZONE_DOMAIN}):
        if (component := instances.get(domain)) is None:
            continue

        kind = "zone" if domain == ZONE_DOMAIN else "helper"
        for entity in list(component.entities):
            yield kind, entity


def icons_in_settings(hass: HomeAssistant) -> Iterator[IconSetting]:
    """Yield every setting that can hold an icon, with what it holds.

    In the order the unknown icon repair reports them, so each kind of
    setting stays together. Settings without an icon come along too, as
    `None`.
    """
    for entry in er.async_get(hass).entities.values():
        yield IconSetting("entity", entry.entity_id, entry.entity_id, entry.icon)

    for kind, entity in helpers_and_zones(hass):
        yield IconSetting(kind, entity.entity_id, entity.entity_id, entity.icon)

    for area in ar.async_get(hass).areas.values():
        yield IconSetting("area", area.id, area.name, area.icon)

    for floor in fr.async_get(hass).floors.values():
        yield IconSetting("floor", floor.floor_id, floor.name, floor.icon)

    for label in lr.async_get(hass).labels.values():
        yield IconSetting("label", label.label_id, label.name, label.icon)

    # A name can be taken once per scope, so the scope says which one.
    for scope, categories in cr.async_get(hass).categories.items():
        for category in categories.values():
            yield IconSetting(
                "category",
                category.category_id,
                category.name,
                category.icon,
                scope=scope,
            )

    yield from _icons_in_customize(hass)


def _icons_in_customize(hass: HomeAssistant) -> Iterator[IconSetting]:
    """Yield the icons `customize:` and `customize_domain:` give out.

    Not `customize_glob:`. Home Assistant keeps only the patterns compiled
    from it, which name nothing a person would recognize as theirs.
    """
    if (customize := hass.data.get(DATA_CUSTOMIZE)) is None:
        return

    # pylint: disable-next=protected-access
    for entity_id, attributes in (customize._exact or {}).items():  # noqa: SLF001
        yield IconSetting("customize", entity_id, entity_id, attributes.get("icon"))

    # pylint: disable-next=protected-access
    for domain, attributes in (customize._domain or {}).items():  # noqa: SLF001
        yield IconSetting("customize_domain", domain, domain, attributes.get("icon"))


def icons_in_views(config: Any) -> dict[str, list[int]]:
    """Return the icons of a dashboard, with the index of each view showing one.

    Ordered by the first view an icon is in, and by name within a view.
    """
    icons: dict[str, list[int]] = {}
    if not isinstance(config, dict) or not isinstance(
        views := config.get("views"), list
    ):
        return icons

    for view_index, view in enumerate(views):
        if not isinstance(view, dict):
            continue

        # What is read is shared, so a copy gets the view's own icon.
        found = set(extract_icons_from_dashboard_node(view))

        # The frontend draws the tab of a view, whatever lays it out. A
        # custom layout only owns what is inside it.
        if isinstance(view_icon := view.get("icon"), str):
            found.add(view_icon)

        for icon in sorted(found):
            icons.setdefault(icon, []).append(view_index)
    return icons


def view_path(view: Any, index: int) -> int | str:
    """Return how the address of a dashboard names a view: its path, or its place."""
    if isinstance(view, dict) and (path := view.get("path")):
        return path
    return index


def drawn_as(icon: Any) -> str | None:
    """Return the icon the frontend draws for what is written, or None.

    Read the way the frontend reads it: the prefix and the name, anything
    after a second colon dropped. A template is not known until it runs.
    """
    if not isinstance(icon, str) or any(marker in icon for marker in TEMPLATE_MARKERS):
        return None

    prefix, _, rest = icon.strip().partition(":")
    name = rest.split(":", 1)[0]
    if not prefix or not name:
        return None
    return f"{prefix}:{name}"


def _setting_usage(hass: HomeAssistant, setting: IconSetting) -> IconUsage:
    """Return where to find a setting, and its name the way a person knows it."""
    kind = setting.kind
    name = setting.name

    # Something of an entity goes by the name the entity shows.
    if kind in ("entity", "helper", "zone", "customize") and (
        state := hass.states.get(setting.id)
    ):
        name = state.name

    if kind in ("entity", "helper"):
        entry = er.async_get(hass).async_get(setting.id)
        page = entity_page(setting.id, entry.device_id if entry else None)
        return IconUsage(kind, setting.id, name, page)

    pages = {
        "zone": "/config/zone",
        "area": f"/config/areas/area/{setting.id}",
        "floor": "/config/areas/dashboard",
        "label": "/config/labels",
        "category": _CATEGORY_PAGES.get(setting.scope or ""),
    }
    return IconUsage(kind, setting.id, name, pages.get(kind), setting.scope)


class IconUsageReader:
    """Where every icon is used, read when first asked, kept until it changes."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Get ready, without reading anything yet."""
        self.hass = hass
        self._reading: asyncio.Task[IconUsages] | None = None
        self._read_at = dt_util.utcnow()
        self._unsubscribe: list[CALLBACK_TYPE] = []

    async def async_usages(self) -> IconUsages:
        """Return where each icon is used, as written, read again when stale."""
        if (
            self._reading is None
            or dt_util.utcnow() - self._read_at > _KEPT_FOR
            or _went_wrong(self._reading)
        ):
            self._read_at = dt_util.utcnow()
            self._reading = self.hass.async_create_background_task(
                self._async_read(), "Spook reads where icons are used"
            )

        # Shared by everyone who asks meanwhile: one asker going away does
        # not cancel the read under the others.
        return await asyncio.shield(self._reading)

    @callback
    def async_forget(self, *_: Any) -> None:
        """Read again at the next ask: something an answer shows changed."""
        self._reading = None

    @callback
    def async_start(self) -> None:
        """Follow what changes where an icon is used."""
        bus = self.hass.bus
        forget = self.async_forget
        self._unsubscribe = [
            *(
                bus.async_listen(event, forget)
                for event in (
                    ar.EVENT_AREA_REGISTRY_UPDATED,
                    fr.EVENT_FLOOR_REGISTRY_UPDATED,
                    lr.EVENT_LABEL_REGISTRY_UPDATED,
                    cr.EVENT_CATEGORY_REGISTRY_UPDATED,
                    EVENT_LOVELACE_UPDATED,
                    EVENT_PANELS_UPDATED,
                    automation.EVENT_AUTOMATION_RELOADED,
                    EVENT_COMPONENT_LOADED,
                    EVENT_SERVICE_REGISTERED,
                    EVENT_SERVICE_REMOVED,
                )
            ),
            bus.async_listen(
                er.EVENT_ENTITY_REGISTRY_UPDATED,
                forget,
                event_filter=_entry_changed,
            ),
            bus.async_listen(EVENT_STATE_CHANGED, forget, event_filter=_icon_changed),
            async_follow_customize_reloads(self.hass, forget),
        ]

    @callback
    def async_stop(self) -> None:
        """Stop following, and forget, for Spook going."""
        for unsubscribe in self._unsubscribe:
            unsubscribe()
        self._unsubscribe = []
        if self._reading is not None and not self._reading.done():
            self._reading.cancel()
        self._reading = None
        if self.hass.data.get(DATA_ICON_USAGE) is self:
            del self.hass.data[DATA_ICON_USAGE]

    async def _async_read(self) -> IconUsages:
        """Read every place an icon can be set, with the repairs' walks."""
        hass = self.hass
        icons: defaultdict[str, list[IconUsage]] = defaultdict(list)

        for setting in icons_in_settings(hass):
            if drawn_as(setting.icon) is not None:
                icons[setting.icon].append(_setting_usage(hass, setting))

        await asyncio.sleep(0)
        await self._async_read_configurations(icons)

        not_read = await self._async_read_dashboards(icons)
        self._read_sidebar(icons)
        return IconUsages(icons=dict(icons), not_read=not_read)

    async def _async_read_configurations(
        self, icons: defaultdict[str, list[IconUsage]]
    ) -> None:
        """Read the automations and scripts, the way their repairs do."""
        instances = self.hass.data.get(DATA_INSTANCES, {})
        icon_fields = await async_icon_fields(self.hass)
        readers = (
            (automation.DOMAIN, icons_of_automation),
            (script.DOMAIN, icons_of_script),
        )
        for domain, read in readers:
            if (component := instances.get(domain)) is None:
                continue

            for index, entity in enumerate(list(component.entities)):
                if index and index % INSPECTION_YIELD_INTERVAL == 0:
                    await asyncio.sleep(0)

                # One that failed to load has no configuration to read.
                config = getattr(entity, "raw_config", None)
                if not isinstance(config, dict):
                    continue

                found = read(config, icon_fields)
                if not found:
                    continue

                usage = IconUsage(
                    domain,
                    entity.entity_id,
                    entity.name or entity.entity_id,
                    _edit_url(domain, entity),
                )
                for icon in sorted(found):
                    if drawn_as(icon) is not None:
                        icons[icon].append(usage)

    async def _async_read_dashboards(
        self, icons: defaultdict[str, list[IconUsage]]
    ) -> tuple[str, ...]:
        """Read the views of every dashboard, and say which could not be read."""
        if (lovelace := self.hass.data.get("lovelace")) is None:
            return ()

        unreadable: set[str] = set()
        async for dashboard, url_path, config in async_dashboard_configs(
            lovelace.dashboards, unreadable=unreadable
        ):
            if config is None:
                continue

            title = (dashboard.config or {}).get("title") or (
                "Overview" if url_path == "lovelace" else url_path
            )
            views = config.get("views") or []
            with reading_dashboard(dashboard):
                found = icons_in_views(config)

            for icon, indexes in found.items():
                if drawn_as(icon) is None:
                    continue

                for index in indexes:
                    view = views[index]
                    path = view_path(view, index)
                    icons[icon].append(
                        IconUsage(
                            "dashboard",
                            url_path,
                            title,
                            f"/{url_path}/{path}?edit=1",
                            where=view.get("title") or str(path),
                        )
                    )
            await asyncio.sleep(0)

        return tuple(sorted(unreadable))

    def _read_sidebar(self, icons: defaultdict[str, list[IconUsage]]) -> None:
        """Read the items of the sidebar: pages, dashboards and shortcuts."""
        for item in async_describe_sidebar_items(self.hass):
            if drawn_as(icon := item["icon"]) is not None:
                url_path = item["url_path"]
                icons[icon].append(
                    IconUsage(
                        "sidebar",
                        url_path,
                        item["title"] or url_path,
                        _SIDEBAR_PAGE,
                    )
                )

        for shortcut in async_get_sidebar_shortcuts(self.hass).shortcuts():
            if drawn_as(shortcut.icon) is not None:
                icons[shortcut.icon].append(
                    IconUsage(
                        "sidebar",
                        shortcut.path,
                        shortcut.title,
                        _SIDEBAR_PAGE,
                    )
                )


def _went_wrong(reading: asyncio.Task[IconUsages]) -> bool:
    """Return whether a read ended without an answer: that one is tried again."""
    if not reading.done():
        return False
    return reading.cancelled() or reading.exception() is not None


def _edit_url(domain: str, entity: Any) -> str:
    """Return where to edit an automation or script.

    Without a unique ID it was written in YAML and has no editor of its own,
    the same fallback the repairs use.
    """
    if entity.unique_id is None:
        return f"/config/{domain}/dashboard"
    return f"/config/{domain}/edit/{entity.unique_id}"


@callback
def _entry_changed(event_data: Mapping[str, Any]) -> bool:
    """Return whether an entity registry change shows in an answer."""
    if event_data["action"] != "update":
        return True
    return not _ENTRY_FIELDS.isdisjoint(event_data.get("changes", {}))


@callback
def _icon_changed(event_data: Mapping[str, Any]) -> bool:
    """Return whether a helper, zone, automation or script came, went or changed.

    Changed: its icon or its name. A script is made anew on a reload, and
    says nothing else.
    """
    if event_data["entity_id"].partition(".")[0] not in _FOLLOWED_DOMAINS:
        return False

    old_state = event_data.get("old_state")
    new_state = event_data.get("new_state")
    if old_state is None or new_state is None:
        return True

    return any(
        old_state.attributes.get(key) != new_state.attributes.get(key)
        for key in ("icon", "friendly_name")
    )


@callback
def async_get_icon_usage(hass: HomeAssistant) -> IconUsageReader:
    """Return where icons are used, following it from the first ask.

    Stopped with Spook's tools, like X-ray's usages.
    """
    if (reader := hass.data.get(DATA_ICON_USAGE)) is None:
        reader = hass.data[DATA_ICON_USAGE] = IconUsageReader(hass)
        reader.async_start()
        async_on_put_away(hass, reader.async_stop)
    return reader


async def async_icons_in_use(hass: HomeAssistant) -> dict[str, Any]:
    """Return where each icon is used, by the icon it draws.

    An old name of a `my:` icon draws it, so it is a use of that icon: such
    a usage says what was written, under `as`. A folder that cannot be read
    leaves every name as written.
    """
    usages = await async_get_icon_usage(hass).async_usages()

    try:
        local = await async_get_local_icons(hass)
    except OSError:
        local = None

    answer: defaultdict[str, list[dict[str, str]]] = defaultdict(list)
    for written, found in usages.icons.items():
        icon = drawn_as(written)
        if icon is None:
            continue

        prefix, _, name = icon.partition(":")
        if (
            prefix == LOCAL_PREFIX
            and local is not None
            and (current := local.resolve(name)) is not None
        ):
            icon = f"{LOCAL_PREFIX}:{current}"

        for usage in found:
            row = usage.as_dict()
            if written != icon:
                row["as"] = written
            answer[icon].append(row)

    return {"icons": dict(answer), "not_read": list(usages.not_read)}


@dataclass(frozen=True, slots=True)
class NameUses:
    """Where a name is still written, for a name about to stop drawing.

    `doubt` says why the places can not be trusted to be all of them. Then
    there is no answer, whatever `places` holds.
    """

    places: tuple[IconUsage, ...] = ()
    doubt: str | None = None


async def async_uses_of_name(hass: HomeAssistant, icon: str) -> NameUses:
    """Return where an icon is written as this exact name, like `my:ship`.

    For taking a name away, which the Icons tab does not do: anything that
    still types it draws nothing after. So the bar is higher than for the
    list on the page. Read fresh, not kept. Doubt while Home Assistant
    starts, or with a dashboard that could not be read. And on top of the
    repairs' walks, any text in a dashboard, automation or script that
    names it counts too: a custom card, or a template, the walks pass over.
    """
    # Not `is_running`: that is true while starting too, with automations
    # and dashboards still on their way.
    if hass.state is not CoreState.running:
        return NameUses(
            doubt="Home Assistant is still starting, so not everything that "
            "can use it is loaded yet."
        )

    reader = async_get_icon_usage(hass)
    reader.async_forget()
    usages = await reader.async_usages()
    if usages.not_read:
        return NameUses(
            doubt="Spook could not read these dashboards, so it may be used "
            f"there: {', '.join(usages.not_read)}."
        )

    places = [
        usage
        for written, found in usages.icons.items()
        if drawn_as(written) == icon
        for usage in found
    ]

    named = re.compile(rf"(?<![\w-]){re.escape(icon)}(?![\w-])")
    seen = {(usage.kind, usage.id) for usage in places}
    async for mention in _async_mentions(hass, named):
        if (mention.kind, mention.id) not in seen:
            seen.add((mention.kind, mention.id))
            places.append(mention)

    return NameUses(places=tuple(places))


async def _async_mentions(
    hass: HomeAssistant, named: re.Pattern[str]
) -> AsyncIterator[IconUsage]:
    """Yield every dashboard, automation and script with text that names it."""
    instances = hass.data.get(DATA_INSTANCES, {})
    for domain in (automation.DOMAIN, script.DOMAIN):
        if (component := instances.get(domain)) is None:
            continue

        for entity in list(component.entities):
            if _names(getattr(entity, "raw_config", None), named):
                yield IconUsage(
                    domain,
                    entity.entity_id,
                    entity.name or entity.entity_id,
                    _edit_url(domain, entity),
                )
        await asyncio.sleep(0)

    if (lovelace := hass.data.get("lovelace")) is None:
        return

    async for dashboard, url_path, config in async_dashboard_configs(
        lovelace.dashboards
    ):
        if _names(config, named):
            title = (dashboard.config or {}).get("title") or (
                "Overview" if url_path == "lovelace" else url_path
            )
            yield IconUsage("dashboard", url_path, title, f"/{url_path}?edit=1")
        await asyncio.sleep(0)


def _names(node: Any, named: re.Pattern[str]) -> bool:
    """Return whether any text in a configuration matches."""
    if isinstance(node, str):
        return named.search(node) is not None
    if isinstance(node, dict):
        return any(_names(value, named) for value in node.values())
    if isinstance(node, list):
        return any(_names(item, named) for item in node)
    return False
