"""Spook - Your homie. How the websocket commands describe what is excluded.

Shared by the commands that list Spook's exclusions and change its own list
of them, so they all answer the same way.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.core import callback

from ...base.settings import async_get_settings
from ...issues.exclusions import async_carriers, async_label_id

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


@callback
def async_describe_exclusions(hass: HomeAssistant) -> dict[str, Any]:
    """Describe Spook's label and what carries it, and Spook's own list.

    Two ways in, kept apart, so a frontend can tell which one keeps a thing
    out. Each holds what is excluded itself: what is in an excluded area, or
    belongs to an excluded device, is excluded too, and not described.

    The label is `None` while it does not exist, like after somebody removed
    it, and then nothing carries it. The list does not care: it is Spook's
    own, and stays as it is.

    `excluded` is the list, by kind, every ID on it whether or not anything
    has that ID right now. A config entry removed stays on it, harmless: its
    ID is never given out again. Only entities, devices and areas carry the
    label, so only the list has the rest. A floor on it is listed as the
    floor, not as its areas.
    """
    settings = async_get_settings(hass)
    excluded = {
        "entities": sorted(settings.excluded("entity")),
        "devices": sorted(settings.excluded("device")),
        "areas": sorted(settings.excluded("area")),
        "floors": sorted(settings.excluded("floor")),
        "dashboards": sorted(settings.excluded("dashboard")),
        "config_entries": sorted(settings.excluded("config_entry")),
        "blueprints": sorted(settings.excluded("blueprint")),
        "assist_pipelines": sorted(settings.excluded("assist_pipeline")),
        "labels": sorted(settings.excluded("label")),
        "notify_services": sorted(settings.excluded("notify_service")),
        "dashboard_resources": sorted(settings.excluded("dashboard_resource")),
        "www_folders": sorted(settings.excluded("www_folder")),
    }

    if (label_id := async_label_id(hass)) is None:
        return {
            "label_id": None,
            "entities": [],
            "devices": [],
            "areas": [],
            "excluded": excluded,
        }

    carriers = async_carriers(hass, label_id)
    return {
        "label_id": label_id,
        "entities": sorted(carriers.entity_ids),
        "devices": sorted(carriers.device_ids),
        "areas": sorted(carriers.area_ids),
        "excluded": excluded,
    }
