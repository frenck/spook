"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.const import EVENT_COMPONENT_LOADED, EVENT_LOVELACE_UPDATED
from homeassistant.helpers import area_registry as ar, floor_registry as fr

from ....dashboards.extraction import (
    extract_markdown_floors_from_dashboard_node,
    extract_markdown_floors_or_areas_from_dashboard_node,
    extract_targeted_floors_from_dashboard_node,
    views_and_strategy,
)
from ....references.entity_filtering import (
    async_filter_known_floor_ids,
    async_get_all_floor_ids,
    async_template_floors_not_found,
    async_template_floors_or_areas_not_found,
)
from ..references import AbstractSpookLovelaceReferencesRepair

if TYPE_CHECKING:
    from collections.abc import Iterable


class SpookRepair(AbstractSpookLovelaceReferencesRepair):
    """Spook repair tries to find unknown referenced floors in dashboards."""

    repair = "lovelace_unknown_floor_references"
    # The markdown card's templates look floors up through areas as well, so
    # a renamed area can change what they find.
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_LOVELACE_UPDATED,
        ar.EVENT_AREA_REGISTRY_UPDATED,
        fr.EVENT_FLOOR_REGISTRY_UPDATED,
    }
    reference_label = "floors"

    @override
    def _extract_references(self, node: Any) -> set[str]:
        """Return the floors in a view, or in the options of a strategy."""
        return extract_targeted_floors_from_dashboard_node(node)

    @override
    def _known_references(self) -> set[str]:
        """Return the floors Home Assistant knows."""
        return async_get_all_floor_ids(self.hass)

    @override
    def _unknown_references(
        self, references: set[str], known_references: set[str], config: Any
    ) -> set[str]:
        """Return the floors Home Assistant does not know.

        The markdown card's templates find a floor by its ID, name or alias,
        in any case, the way a template in an automation does. So what they
        name is judged that way, and reported as written.
        """
        return async_filter_known_floor_ids(
            self.hass, floor_ids=references, known_floor_ids=known_references
        ) | self._template_floors_not_found(views_and_strategy(config))

    def _template_floors_not_found(self, nodes: Iterable[Any]) -> set[str]:
        """Return the floors the markdown card's templates name that find nothing.

        Each lookup judged by what it takes, like in an automation:
        `floor_areas` and `floor_entities` a floor only, `floor_id` and
        `floor_name` an area as well.
        """
        nodes = list(nodes)
        floors: set[str] = set().union(
            *map(extract_markdown_floors_from_dashboard_node, nodes)
        )
        floors_or_areas: set[str] = set().union(
            *map(extract_markdown_floors_or_areas_from_dashboard_node, nodes)
        )
        return async_template_floors_not_found(
            self.hass, floors
        ) | async_template_floors_or_areas_not_found(self.hass, floors_or_areas)

    @override
    def _first_view_path(
        self,
        config: Any,
        references_by_view_path: dict[str, int | str],
        unknown_references: set[str],
    ) -> int | str:
        """Return the path of the first view holding a floor reported.

        Each view is asked with the walk that reported it: a target takes a
        floor ID only, and a template a name too. So `Upstairs` may be fine
        in a template on one view and unknown in a target on the next.
        """
        unknown_in_targets = async_filter_known_floor_ids(
            self.hass, floor_ids=set(references_by_view_path)
        )

        views = config.get("views") if isinstance(config, dict) else None
        for view_index, view in enumerate(views if isinstance(views, list) else []):
            if not isinstance(view, dict):
                continue

            if unknown_in_targets & extract_targeted_floors_from_dashboard_node(
                view
            ) or self._template_floors_not_found((view,)):
                return view.get("path") or view_index

        return super()._first_view_path(
            config, references_by_view_path, unknown_references
        )
