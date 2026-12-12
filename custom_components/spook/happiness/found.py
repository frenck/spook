"""Spook - Your homie. The things behind a check of Spook's happiness, by name."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.core import callback
from homeassistant.helpers import area_registry as ar, device_registry as dr

from .gathering import async_get_happiness
from .readings import FoundKind

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from .readings import Found


def entry_reason(entry: ConfigEntry) -> dict[str, Any]:
    """Return why a config entry is in trouble, the way a frontend reads it.

    As Home Assistant hands it to its own integrations page, for a frontend
    to put in words the same way.
    """
    return {
        "reason": entry.reason,
        "error_reason_translation_domain": entry.error_reason_translation_domain,
        "error_reason_translation_key": entry.error_reason_translation_key,
        "error_reason_translation_placeholders": (
            entry.error_reason_translation_placeholders
        ),
    }


@callback
def _async_device(hass: HomeAssistant, device_id: str) -> dict[str, Any] | None:
    """Return what to call a device, and where it is, or None once it is gone."""
    if (device := dr.async_get(hass).async_get(device_id)) is None:
        return None

    area_id = dr.async_get_effective_area_id(hass, device)
    area = ar.async_get(hass).async_get_area(area_id) if area_id else None
    return {
        "name": device.name_by_user or device.name or device.id,
        "area": None if area is None else area.name,
        "integration": None,
    }


@callback
def _async_config_entry(hass: HomeAssistant, entry_id: str) -> dict[str, Any] | None:
    """Return what to call a config entry, and its reason, or None once gone."""
    if (entry := hass.config_entries.async_get_entry(entry_id)) is None:
        return None

    return {
        "name": entry.title,
        "area": None,
        "integration": {"domain": entry.domain, **entry_reason(entry)},
    }


_DESCRIBERS = {
    FoundKind.DEVICE: _async_device,
    FoundKind.CONFIG_ENTRY: _async_config_entry,
}


@callback
def _async_describe(
    hass: HomeAssistant, found: tuple[Found, ...]
) -> list[dict[str, Any]]:
    """Return the things one check found, the one seen first on top."""
    described = [
        {
            "kind": thing.kind.value,
            "thing_id": thing.thing_id,
            "counts": thing.counts,
            "first_seen": (
                None if thing.first_seen is None else thing.first_seen.isoformat()
            ),
            **described,
        }
        for thing in found
        if (described := _DESCRIBERS[thing.kind](hass, thing.thing_id)) is not None
    ]
    return sorted(
        described,
        key=lambda thing: (thing["first_seen"] or "", thing["name"].casefold()),
    )


@callback
def async_describe_found(hass: HomeAssistant) -> dict[str, list[dict[str, Any]]]:
    """Return the things behind the checks that can name them, by check.

    From the happiness as last worked out, so the names agree with the number
    next to them. What they are called, and the reason an integration gives,
    is as of now. One that is gone since is left out.
    """
    if (happiness := async_get_happiness(hass)) is None:
        return {}

    return {
        key: described
        for key, result in happiness.checks.items()
        if (described := _async_describe(hass, result.found))
    }
