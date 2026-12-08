"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.counter import DOMAIN, STORAGE_FIELDS, Counter

from ....ui_helpers.managing import AbstractSpookUpdateHelperService

if TYPE_CHECKING:
    from homeassistant.helpers.entity import Entity


class SpookService(AbstractSpookUpdateHelperService):
    """Counter service to change a counter made in the UI, and keep the change."""

    domain = DOMAIN
    fields = STORAGE_FIELDS

    def _held(self, entity: Entity) -> int | None:
        """Return the count, which Home Assistant moves inside new limits."""
        return entity.state if isinstance(entity, Counter) else None

    def _hold(self, entity: Entity, held: int) -> None:
        """Give the counter back the count it had."""
        if isinstance(entity, Counter):
            entity._state = held  # noqa: SLF001  # pylint: disable=protected-access
