"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.const import (
    EVENT_COMPONENT_LOADED,
    EVENT_LOVELACE_UPDATED,
    EVENT_SERVICE_REGISTERED,
    EVENT_SERVICE_REMOVED,
)
from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er

from ....dashboard_extraction import (
    extract_entities_from_dashboard_node,
    extract_markdown_entities_from_dashboard_node,
    extract_markdown_not_entity_ids_from_dashboard_node,
    extract_not_entity_ids_from_dashboard_node,
    views_and_strategy,
)
from ....entity_filtering import (
    async_filter_known_entity_ids,
    async_get_all_entity_ids,
    is_not_an_entity_id,
)
from ....entity_suggestions import async_describe_unknown_entities
from ....repairs import LOOK_AT_LEAST_DAILY
from ..references import AbstractSpookLovelaceReferencesRepair

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.core import HomeAssistant


@callback
def _async_miscased_entity_ids(
    hass: HomeAssistant, entity_ids: Iterable[str]
) -> set[str]:
    """Return the entity IDs written with capitals, exactly as written.

    The frontend looks an entity up exactly as the card names it, and every
    entity Home Assistant has is lower case. So `light.Kitchen` is never
    found, not even when `light.kitchen` exists, and the card shows it as
    unavailable. Reported as written, so the repair shows what was typed.

    Only one that is an entity ID once lower cased counts, and it passes the
    same checks as any other; anything else was never meant as one.
    """
    written_as: dict[str, set[str]] = {}
    for entity_id in entity_ids:
        if (lower_cased := entity_id.lower()) != entity_id:
            written_as.setdefault(lower_cased, set()).add(entity_id)

    # Nothing counts as known here: whether the lower case one exists or
    # not, the card names something that does not.
    return {
        entity_id
        for lower_cased in async_filter_known_entity_ids(
            hass, entity_ids=written_as, known_entity_ids=set()
        )
        for entity_id in written_as[lower_cased]
    }


async def _async_describe(
    hass: HomeAssistant, unknown_entities: set[str], not_entity_ids: set[str]
) -> str:
    """Return the issue's list of entities, saying which are no entity ID.

    No guess at what one of those was meant to be. `cover.blind.position` may
    have meant the cover, its position or something else entirely, and a
    wrong suggestion is worse than none.
    """
    lines = [
        await async_describe_unknown_entities(hass, sorted(unknown_entities)),
        *(f"- `{value}` (not an entity ID)" for value in sorted(not_entity_ids)),
    ]
    return "\n".join(line for line in lines if line)


def _split_not_entity_ids(references: set[str]) -> tuple[set[str], set[str]]:
    """Return the unknown entities and what is no entity ID, apart again.

    The two never overlap: what is no entity ID is exactly what is not one
    once lower cased, and an unknown entity always is one.
    """
    not_entity_ids = {
        reference for reference in references if is_not_an_entity_id(reference)
    }
    return references - not_entity_ids, not_entity_ids


def _first_view_with(
    config: Any, unknown_entities: set[str], not_entity_ids: set[str]
) -> int | str:
    """Return the path of the first view holding something reported.

    Each view is asked with the walk that reported it: the same malformed
    value may sit on a custom card on an earlier view, which only the entity
    walk reads, and that view would be the wrong one to open. The markdown
    card's templates are walks of their own.
    """
    views = config.get("views") if isinstance(config, dict) else None
    for view_index, view in enumerate(views if isinstance(views, list) else []):
        if not isinstance(view, dict):
            continue

        named = extract_entities_from_dashboard_node(
            view
        ) | extract_markdown_entities_from_dashboard_node(view)
        not_entities = extract_not_entity_ids_from_dashboard_node(
            view
        ) | extract_markdown_not_entity_ids_from_dashboard_node(view)
        if unknown_entities & named or not_entity_ids & not_entities:
            return view.get("path") or view_index

    # A strategy dashboard has no views stored; its views open from the first.
    return 0


class SpookRepair(AbstractSpookLovelaceReferencesRepair):
    """Spook repair tries to find unknown referenced entity in dashboards."""

    repair = "lovelace_unknown_entity_references"
    # A name that is an action is no unknown entity, so an action coming or
    # going changes the answer.
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_LOVELACE_UPDATED,
        EVENT_SERVICE_REGISTERED,
        EVENT_SERVICE_REMOVED,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
    }
    inspect_interval = LOOK_AT_LEAST_DAILY
    inspect_on_entity_added_or_removed = True
    reference_label = "entities"

    @override
    def _extract_references(self, node: Any) -> set[str]:
        """Return the entities in a view, or in the options of a strategy."""
        return extract_entities_from_dashboard_node(node)

    @override
    def _known_references(self) -> set[str]:
        """Return the entities Home Assistant knows."""
        return async_get_all_entity_ids(self.hass, include_all_none=True)

    @override
    def _unknown_references(
        self, references: set[str], known_references: set[str], config: Any
    ) -> set[str]:
        """Return the unknown entities, and what is no entity ID at all.

        Those the markdown card's templates look up too. A template looks an
        entity up in any case, so what it names is never miscased: only gone
        or there.
        """
        parts = views_and_strategy(config)
        template_entities: set[str] = set().union(
            *map(extract_markdown_entities_from_dashboard_node, parts)
        )
        template_not_entity_ids: set[str] = set().union(
            *map(extract_markdown_not_entity_ids_from_dashboard_node, parts)
        )
        return (
            async_filter_known_entity_ids(
                self.hass,
                entity_ids=references | template_entities,
                known_entity_ids=known_references,
            )
            | _async_miscased_entity_ids(self.hass, references)
            | extract_not_entity_ids_from_dashboard_node(config)
            | template_not_entity_ids
        )

    @override
    async def _async_describe(self, unknown_references: set[str]) -> str:
        """Return the issue's list of entities, saying which are no entity ID."""
        unknown_entities, not_entity_ids = _split_not_entity_ids(unknown_references)
        return await _async_describe(self.hass, unknown_entities, not_entity_ids)

    @override
    def _first_view_path(
        self,
        config: Any,
        references_by_view_path: dict[str, int | str],
        unknown_references: set[str],
    ) -> int | str:
        """Return the path of the first view holding something reported."""
        unknown_entities, not_entity_ids = _split_not_entity_ids(unknown_references)
        return _first_view_with(config, unknown_entities, not_entity_ids)
