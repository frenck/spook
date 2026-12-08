"""Spook - Your homie."""

from __future__ import annotations

from typing import Any, override

from homeassistant.const import EVENT_COMPONENT_LOADED, EVENT_LOVELACE_UPDATED
from homeassistant.helpers import area_registry as ar

from ....dashboards.extraction import (
    extract_areas_from_dashboard_node,
    extract_markdown_areas_from_dashboard_node,
    views_and_strategy,
)
from ....references.entity_filtering import (
    async_filter_known_area_ids,
    async_get_all_area_ids,
    async_template_areas_not_found,
)
from ..references import AbstractSpookLovelaceReferencesRepair


class SpookRepair(AbstractSpookLovelaceReferencesRepair):
    """Spook repair tries to find unknown referenced areas in dashboards."""

    repair = "lovelace_unknown_area_references"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_LOVELACE_UPDATED,
        ar.EVENT_AREA_REGISTRY_UPDATED,
    }
    reference_label = "areas"

    @override
    def _extract_references(self, node: Any) -> set[str]:
        """Return the areas in a view, or in the options of a strategy."""
        return extract_areas_from_dashboard_node(node)

    @override
    def _known_references(self) -> set[str]:
        """Return the areas Home Assistant knows."""
        return async_get_all_area_ids(self.hass)

    @override
    def _unknown_references(
        self, references: set[str], known_references: set[str], config: Any
    ) -> set[str]:
        """Return the areas Home Assistant does not know.

        The markdown card's templates find an area by its ID, name or alias,
        in any case, the way a template in an automation does. So what they
        name is judged that way, and reported as written.
        """
        return async_filter_known_area_ids(
            self.hass, area_ids=references, known_area_ids=known_references
        ) | self._template_areas_not_found(config)

    def _template_areas_not_found(self, config: Any) -> set[str]:
        """Return the areas the markdown card's templates name that find nothing."""
        template_areas: set[str] = set().union(
            *map(extract_markdown_areas_from_dashboard_node, views_and_strategy(config))
        )
        return async_template_areas_not_found(self.hass, template_areas)

    @override
    def _first_view_path(
        self,
        config: Any,
        references_by_view_path: dict[str, int | str],
        unknown_references: set[str],
    ) -> int | str:
        """Return the path of the first view holding an area reported.

        Each view is asked with the walk that reported it: a card takes an
        area ID only, and a template a name too. So `Living Room` may be fine
        in a template on one view and unknown on an area card on the next.
        """
        unknown_on_cards = unknown_references & set(references_by_view_path)
        unknown_in_templates = self._template_areas_not_found(config)

        views = config.get("views") if isinstance(config, dict) else None
        for view_index, view in enumerate(views if isinstance(views, list) else []):
            if not isinstance(view, dict):
                continue

            if unknown_on_cards & extract_areas_from_dashboard_node(
                view
            ) or unknown_in_templates & extract_markdown_areas_from_dashboard_node(
                view
            ):
                return view.get("path") or view_index

        return super()._first_view_path(
            config, references_by_view_path, unknown_references
        )
