"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.vacuum import (
    DOMAIN,
    StateVacuumEntity,
    VacuumEntityFeature,
)
from homeassistant.core import SupportsResponse

from ....services import AbstractSpookEntityComponentService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


def _area_mapping(entity: StateVacuumEntity) -> dict[str, list[str]] | None:
    """Return which segments each area stands for, None when never set up.

    Kept in the vacuum's entity settings, where Home Assistant's own
    `vacuum.clean_area` reads it.
    """
    if entity.registry_entry is None:
        return None

    options: dict[str, Any] = entity.registry_entry.options.get(DOMAIN, {})
    mapping: dict[str, list[str]] | None = options.get("area_mapping")
    if mapping is None:
        return None
    return {area_id: list(segment_ids) for area_id, segment_ids in mapping.items()}


class SpookService(AbstractSpookEntityComponentService[StateVacuumEntity]):
    """Vacuum service that lists the segments a vacuum can clean.

    The rooms, or zones, of the vacuum's own map, and the areas each one is
    set up to stand for. Home Assistant shows them only in the dialog that
    maps them to areas, through a websocket command an automation cannot
    call.

    For administrators, like that websocket command. Automations still pass.
    """

    domain = DOMAIN
    service = "get_segments"
    required_features = [VacuumEntityFeature.CLEAN_AREA]
    supports_response = SupportsResponse.ONLY
    admin_only = True

    async def async_handle_service(
        self,
        entity: StateVacuumEntity,
        call: ServiceCall,  # noqa: ARG002
    ) -> ServiceResponse:
        """Handle the service call.

        The segments are asked of the vacuum, which may ask its cloud. The
        areas come from what was set up in Home Assistant: each segment gets
        the areas set up for it, and the whole mapping comes along as Home
        Assistant keeps it, also for a segment the vacuum no longer reports.
        """
        segments = await entity.async_get_segments()
        mapping = _area_mapping(entity)

        return {
            "segments": [
                {
                    "id": segment.id,
                    "name": segment.name,
                    "group": segment.group,
                    "area_ids": [
                        area_id
                        for area_id, segment_ids in (mapping or {}).items()
                        if segment.id in segment_ids
                    ],
                }
                for segment in segments
            ],
            "area_mapping": mapping,
        }
