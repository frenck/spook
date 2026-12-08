"""Spook - Your homie. Every device and entity, one row each.

What people ask for when they want "a list of everything I have": the
name, where it is, what provides it, and whether it is switched off. The
same rows go to the panel, which turns them into a CSV file, and to the
action that hands them to an automation or script.

Read on the event loop, in one pass over each registry: the registries are
not safe to read from another thread. Nothing in here awaits.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.core import callback
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)

from ..base.core_compat import (
    async_get_child_devices,
    async_get_device_entries,
    async_is_child_device,
)

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.core import HomeAssistant


class _Places:
    """The names of areas, floors and labels, looked up by their IDs."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Take the registries as they are now."""
        self._areas = ar.async_get(hass)
        self._floors = fr.async_get(hass)
        self._labels = lr.async_get(hass)

    def where(self, area_id: str | None) -> dict[str, str | None]:
        """Return the area and the floor it is on, by ID and by name."""
        area = self._areas.async_get_area(area_id) if area_id else None
        floor = (
            self._floors.async_get_floor(area.floor_id)
            if area is not None and area.floor_id
            else None
        )
        return {
            # An area that is gone is not anywhere anymore.
            "area_id": area.id if area is not None else None,
            "area": area.name if area is not None else None,
            "floor_id": floor.floor_id if floor is not None else None,
            "floor": floor.name if floor is not None else None,
        }

    def label_names(self, label_ids: Iterable[str]) -> list[str]:
        """Return the names of these labels, sorted. One that is gone is left out."""
        return sorted(
            label.name
            for label_id in label_ids
            if (label := self._labels.async_get_label(label_id)) is not None
        )


def _disabler(value: Any) -> str | None:
    """Return who disabled or hid something, as the plain word Home Assistant stores."""
    return str(value) if value is not None else None


@callback
def async_get_inventory(hass: HomeAssistant) -> dict[str, list[dict[str, Any]]]:
    """Return every device and every entity, one row each.

    An entity without an area of its own is where its device is. A device
    that is part of another, without an area of its own, is where that one
    is: the way Home Assistant places them on a target.

    Entities without a registry entry, like some made in YAML, are in it
    too: they have a state, and nothing more to tell.
    """
    places = _Places(hass)
    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)

    devices = {
        device.id: device
        for device in (
            *async_get_device_entries(device_registry),
            *async_get_child_devices(device_registry),
        )
    }

    entity_rows: list[dict[str, Any]] = []
    entity_counts: dict[str, int] = {}
    for entry in entity_registry.entities.values():
        device = devices.get(entry.device_id) if entry.device_id else None
        if device is not None:
            entity_counts[device.id] = entity_counts.get(device.id, 0) + 1

        # A disabled entity has no state, so its name comes from the registry.
        state = hass.states.get(entry.entity_id)
        if state is not None:
            name: str | None = state.name
        else:
            name = er.async_get_full_entity_name(hass, entry) or None

        area_id = entry.area_id
        if area_id is None and device is not None:
            area_id = dr.async_get_effective_area_id(hass, device)

        entity_rows.append(
            {
                "entity_id": entry.entity_id,
                "name": name,
                "domain": entry.domain,
                "integration": entry.platform,
                "device_id": device.id if device is not None else None,
                "device": _device_name(device),
                **places.where(area_id),
                "labels": places.label_names(entry.labels),
                "disabled_by": _disabler(entry.disabled_by),
                "hidden_by": _disabler(entry.hidden_by),
                "state": state.state if state is not None else None,
            }
        )

    entity_rows.extend(
        {
            "entity_id": state.entity_id,
            "name": state.name,
            "domain": state.domain,
            "integration": None,
            "device_id": None,
            "device": None,
            **places.where(None),
            "labels": [],
            "disabled_by": None,
            "hidden_by": None,
            "state": state.state,
        }
        for state in hass.states.async_all()
        if state.entity_id not in entity_registry.entities
    )

    device_rows = [
        _device_row(hass, places, device, entity_counts.get(device.id, 0))
        for device in devices.values()
    ]

    return {
        "devices": sorted(
            device_rows,
            key=lambda row: ((row["name"] or "").casefold(), row["device_id"]),
        ),
        "entities": sorted(entity_rows, key=lambda row: row["entity_id"]),
    }


def _device_name(device: Any) -> str | None:
    """Return the name of a device the way Home Assistant shows it."""
    if device is None:
        return None
    return device.name_by_user or device.name or None


def _device_row(
    hass: HomeAssistant, places: _Places, device: Any, entity_count: int
) -> dict[str, Any]:
    """Return the row of one device."""
    config_entry = hass.config_entries.async_get_entry(device.config_entry_id)

    # A child device is a part of another, and has no make or model of its
    # own. Asking it for one is deprecated, and logs a warning.
    is_part = async_is_child_device(device)

    return {
        "device_id": device.id,
        "name": _device_name(device),
        "manufacturer": None if is_part else device.manufacturer,
        "model": None if is_part else device.model,
        "sw_version": None if is_part else device.sw_version,
        "integration": config_entry.domain if config_entry is not None else None,
        **places.where(dr.async_get_effective_area_id(hass, device)),
        "labels": places.label_names(device.labels),
        "disabled_by": _disabler(device.disabled_by),
        "entity_count": entity_count,
    }
