"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import (
    ATTR_AREA_ID,
    ATTR_DEVICE_CLASS,
    ATTR_DEVICE_ID,
    ATTR_FLOOR_ID,
    ATTR_LABEL_ID,
    CONF_DOMAIN,
)
from homeassistant.core import SupportsResponse, callback
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import (
    area_registry as ar,
    config_validation as cv,
    device_registry as dr,
    entity_registry as er,
)

from ....const import DOMAIN as SPOOK_DOMAIN
from ....services import AbstractSpookService

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.core import ServiceCall, ServiceResponse

CONF_INTEGRATION = "integration"

FILTERS = (
    ATTR_AREA_ID,
    ATTR_FLOOR_ID,
    ATTR_LABEL_ID,
    ATTR_DEVICE_ID,
    CONF_DOMAIN,
    ATTR_DEVICE_CLASS,
    CONF_INTEGRATION,
)


def _devices_with_children(
    device_registry: dr.DeviceRegistry, device_ids: Iterable[str]
) -> set[str]:
    """Return the devices, and their child devices, the way a target reaches them.

    The ID of a device Home Assistant split per integration entry stands for
    the devices it was split into. An automation written before the split
    still names that one.
    """
    reached: set[str] = set()

    for device_id in device_ids:
        split_devices = device_registry.async_get_devices_for_composite_device_id(
            device_id
        )
        for actual_id in [device.id for device in split_devices] or [device_id]:
            reached.add(actual_id)
            reached.update(
                child.id
                for child in dr.async_entries_for_parent_device(
                    device_registry, actual_id
                )
            )

    return reached


def _entities_of_devices(
    entities: er.EntityRegistryItems, device_ids: Iterable[str]
) -> set[str]:
    """Return the entities of these devices, wherever the entities themselves are."""
    return {
        entry.entity_id
        for device_id in device_ids
        for entry in entities.get_entries_for_device_id(device_id)
    }


def _entities_in_areas(
    entities: er.EntityRegistryItems,
    device_registry: dr.DeviceRegistry,
    area_ids: Iterable[str],
) -> set[str]:
    """Return the entities in these areas.

    An entity with an area of its own is there. One without is where its
    device is, and a child device without an area is where its parent is.
    An entity moved to another room than its device is not in its device's.
    """
    area_ids = set(area_ids)

    reached = {
        entry.entity_id
        for area_id in area_ids
        for entry in entities.get_entries_for_area_id(area_id)
    }
    reached.update(
        entry.entity_id
        for area_id in area_ids
        for device in dr.async_entries_for_area(device_registry, area_id)
        for entry in entities.get_entries_for_device_id(device.id)
        if entry.area_id is None
    )

    return reached


class SpookService(AbstractSpookService):
    """Home Assistant service to search entities by where they are and what they are.

    Templates have `area_entities`, `label_entities` and friends, but "the
    battery sensors in the attic" means intersecting those by hand, with a
    domain and a device class on top. This does that, and reaches an area,
    floor, label or device the way a target does. Unlike a target, it keeps
    hidden entities and the config and diagnostic ones: most battery sensors
    are diagnostic. Open to every user, as templates show the same to anyone.
    """

    domain = DOMAIN
    service = "search_entities"
    schema = {
        vol.Optional(field): vol.All(cv.ensure_list, [cv.string]) for field in FILTERS
    }
    supports_response = SupportsResponse.ONLY

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""
        # An empty list is a field left out, like it is in a target. A
        # blueprint passes one for an input nobody filled in.
        filters: dict[str, set[str]] = {
            field: set(values) for field in FILTERS if (values := call.data.get(field))
        }
        if not filters:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="search_entities_without_filters",
            )

        domains = filters.get(CONF_DOMAIN)
        device_classes = filters.get(ATTR_DEVICE_CLASS)

        # The registries go straight to what an area, a label or a device
        # holds, so when one of those is asked for, only that is looked at.
        # Without one, it is every state there is.
        if (registry_matches := self._async_registry_matches(filters)) is None:
            states = self.hass.states.async_all(domains)
        else:
            states = [
                state
                for entity_id in registry_matches
                if (state := self.hass.states.get(entity_id)) is not None
            ]

        # The device class of the state already has the one set in the
        # entity's settings over the one of the integration. Every state
        # Home Assistant writes carries it, the unavailable ones too.
        return {
            "entities": sorted(
                state.entity_id
                for state in states
                if (domains is None or state.domain in domains)
                and (
                    device_classes is None
                    or state.attributes.get(ATTR_DEVICE_CLASS) in device_classes
                )
            )
        }

    @callback
    def _async_registry_matches(self, filters: dict[str, set[str]]) -> set[str] | None:
        """Return the entities every asked registry field reaches.

        None when no such field was asked for, which is not the same as none
        found. An entity without a registry entry is never reached: it has
        no area, label, device or integration to be found by.
        """
        entities = er.async_get(self.hass).entities
        device_registry = dr.async_get(self.hass)
        area_registry = ar.async_get(self.hass)
        matches: list[set[str]] = []

        if area_ids := filters.get(ATTR_AREA_ID):
            matches.append(_entities_in_areas(entities, device_registry, area_ids))

        if floor_ids := filters.get(ATTR_FLOOR_ID):
            floor_area_ids = {
                area.id
                for floor_id in floor_ids
                for area in area_registry.areas.get_areas_for_floor(floor_id)
            }
            matches.append(
                _entities_in_areas(entities, device_registry, floor_area_ids)
            )

        # A label reaches what a target with that label reaches: the
        # entities carrying it, everything on a device carrying it, and
        # everything in an area carrying it.
        if label_ids := filters.get(ATTR_LABEL_ID):
            labeled = {
                entry.entity_id
                for label_id in label_ids
                for entry in entities.get_entries_for_label(label_id)
            }
            labeled_devices = {
                device.id
                for label_id in label_ids
                for device in dr.async_entries_for_label(device_registry, label_id)
            }
            labeled |= _entities_of_devices(
                entities, _devices_with_children(device_registry, labeled_devices)
            )
            labeled_areas = {
                area.id
                for label_id in label_ids
                for area in area_registry.areas.get_areas_for_label(label_id)
            }
            labeled |= _entities_in_areas(entities, device_registry, labeled_areas)
            matches.append(labeled)

        if device_ids := filters.get(ATTR_DEVICE_ID):
            matches.append(
                _entities_of_devices(
                    entities, _devices_with_children(device_registry, device_ids)
                )
            )

        if integrations := filters.get(CONF_INTEGRATION):
            matches.append(
                {
                    entry.entity_id
                    for entry in entities.values()
                    if entry.platform in integrations
                }
            )

        if not matches:
            return None

        return set.intersection(*matches)
