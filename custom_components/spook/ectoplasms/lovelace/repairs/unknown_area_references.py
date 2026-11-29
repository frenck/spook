"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.lovelace import DOMAIN
from homeassistant.const import EVENT_COMPONENT_LOADED, EVENT_LOVELACE_UPDATED
from homeassistant.core import callback
from homeassistant.helpers import area_registry as ar

from ....configuration_cache import reading_dashboard
from ....const import LOGGER
from ....dashboard_extraction import extract_areas_from_dashboard_node
from ....entity_filtering import async_filter_known_area_ids, async_get_all_area_ids
from ....repairs import AbstractSpookRepair
from ..dashboards import (
    async_dashboard_configs,
    has_strategy_options,
    has_views,
)

if TYPE_CHECKING:
    from homeassistant.components.lovelace.dashboard import (
        LovelaceStorage,
        LovelaceYAML,
    )


class SpookRepair(AbstractSpookRepair):
    """Spook repair tries to find unknown referenced areas in dashboards."""

    domain = DOMAIN
    repair = "lovelace_unknown_area_references"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_LOVELACE_UPDATED,
        ar.EVENT_AREA_REGISTRY_UPDATED,
    }
    inspect_config_entry_changed = True
    automatically_clean_up_issues = True
    # By the URL path every issue is filed under. Home Assistant never
    # changes that of a dashboard, so the exclusion stays with it.
    excluded_by_label = "dashboard"

    _dashboards: dict[str | None, LovelaceStorage | LovelaceYAML]

    async def async_activate(self) -> None:
        """Handle the activating a repair."""
        self._dashboards = self.hass.data["lovelace"].dashboards
        await super().async_activate()

    async def async_inspect(self) -> None:
        """Trigger a inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        known_area_ids = async_get_all_area_ids(self.hass)

        # Whether any dashboard had anything of its own to read.
        anything_to_look_at = False
        unreadable: set[str] = set()

        async for dashboard, url_path, config in async_dashboard_configs(
            self._dashboards, unreadable=unreadable
        ):
            if config is None:
                continue

            if has_views(config) or has_strategy_options(config):
                anything_to_look_at = True

            with reading_dashboard(dashboard):
                extracted_areas = self.__async_extract_areas(config)
            if unknown_areas := async_filter_known_area_ids(
                self.hass,
                area_ids=set(extracted_areas),
                known_area_ids=known_area_ids,
            ):
                first_view_path = next(
                    path
                    for area_id, path in extracted_areas.items()
                    if area_id in unknown_areas
                )
                title = "Overview"
                if dashboard.config:
                    title = dashboard.config.get("title", url_path)
                self.async_create_issue(
                    issue_id=url_path,
                    references=unknown_areas,
                    translation_placeholders={
                        "areas": "\n".join(
                            f"- `{area_id}`" for area_id in sorted(unknown_areas)
                        ),
                        "dashboard": title,
                        "edit": f"/{url_path}/{first_view_path}?edit=1",
                    },
                )

        if not anything_to_look_at and not unreadable:
            self.async_found_nothing_to_look_at()

    @callback
    def __async_extract_areas(self, config: dict[str, Any]) -> dict[str, int | str]:
        """Extract areas from a dashboard config, keyed by their view path."""
        areas: dict[str, int | str] = {}
        if isinstance(config, dict) and (views := config.get("views")):
            for view_index, view in enumerate(views):
                if not isinstance(view, dict):
                    continue
                view_path: int | str = view.get("path") or view_index
                for area_id in extract_areas_from_dashboard_node(view):
                    areas.setdefault(area_id, view_path)

        # A dashboard run by a strategy, like the areas dashboard, has no views
        # stored at all: only the strategy and its options. The views it makes
        # are opened from the first one.
        if isinstance(config, dict) and isinstance(
            strategy := config.get("strategy"), dict
        ):
            for area_id in extract_areas_from_dashboard_node(strategy):
                areas.setdefault(area_id, 0)

        return areas
