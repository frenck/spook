"""Spook - Your homie."""

from __future__ import annotations

from typing import Any

from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.core import CoreState
from homeassistant.helpers import area_registry as ar, device_registry as dr

from ....references.devices import device_ids_in_raw_config
from ....references.entity_filtering import (
    async_filter_known_device_ids,
    async_get_all_area_ids,
    async_get_all_device_ids,
)
from ....repairs import DeviceReferencesRepairMixin
from ..configuration import EVENT_TEMPLATE_RELOADED
from . import AbstractSpookTemplateRegistryReferencesRepair


class SpookRepair(
    DeviceReferencesRepairMixin, AbstractSpookTemplateRegistryReferencesRepair
):
    """Spook repair finds unknown devices in template helpers and template entities.

    A device trigger, condition or action naming a device that is gone keeps
    working until the next reload or restart. Then Home Assistant refuses the
    template entity, or the whole `template:` configuration, and only says so
    in its log. What it already refused is not loaded, so not seen here.

    A template helper linked to a device that is gone keeps working, without
    the link. A device Home Assistant split is known by the ID it had, and
    Home Assistant raises an issue of its own for a helper linked to one.
    """

    repair = "template_unknown_device_references"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_TEMPLATE_RELOADED,
        ar.EVENT_AREA_REGISTRY_UPDATED,
        dr.EVENT_DEVICE_REGISTRY_UPDATED,
    }
    kind = "devices"

    def _round_sees_everything(self) -> bool:
        """Return whether a round now gets to see all that can name a device.

        Template helpers are read from their config entries, loaded or not.
        Template entities from YAML are set up a moment after the template
        integration, with nothing to say they are done, so a round only sees
        them all once Home Assistant has started.
        """
        return self.hass.state is CoreState.running

    def _async_references(self, config: Any) -> set[str]:
        """Return the device IDs a configuration names, known or not.

        An area's ID handed to `area_name` or `labels` is that area.
        """
        return device_ids_in_raw_config(
            config, area_ids=async_get_all_area_ids(self.hass)
        )

    def _async_known_ids(self) -> set[str]:
        """Return the IDs of the devices Home Assistant knows.

        The ID of a device Home Assistant split included: it still works.
        """
        return async_get_all_device_ids(self.hass)

    def _async_unknown_ids(self, ids: set[str], known_ids: set[str]) -> set[str]:
        """Return the device IDs that are not known."""
        # Known or not, a device registry event about one of these is worth
        # another look.
        self._remember_referenced_device_ids(ids)
        return async_filter_known_device_ids(
            self.hass, device_ids=ids, known_device_ids=known_ids
        )
