"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

import voluptuous as vol

from homeassistant.components.binary_sensor import (
    DOMAIN as BINARY_SENSOR_DOMAIN,
    BinarySensorDeviceClass,
)
from homeassistant.components.cover import DOMAIN as COVER_DOMAIN, CoverDeviceClass
from homeassistant.components.homeassistant import DOMAIN
from homeassistant.components.switch import DOMAIN as SWITCH_DOMAIN, SwitchDeviceClass
from homeassistant.const import ATTR_DEVICE_CLASS, ATTR_ENTITY_ID
from homeassistant.core import callback, split_entity_id
from homeassistant.helpers import config_validation as cv

from ....controls.entity_settings import (
    AbstractSpookEntitySettingService,
    Changes,
    device_class_not_for_domain,
    device_class_not_valid,
)

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.exceptions import HomeAssistantError
    from homeassistant.helpers import entity_registry as er

# The domains whose settings dialog has "Show as" with a device class to
# pick: the frontend's OVERRIDE_DEVICE_CLASSES (binary sensors, covers), and
# a switch shown as an outlet. Every device class these domains know is
# offered there.
DEVICE_CLASSES: Final[dict[str, frozenset[str]]] = {
    BINARY_SENSOR_DOMAIN: frozenset(BinarySensorDeviceClass),
    COVER_DOMAIN: frozenset(CoverDeviceClass),
    SWITCH_DOMAIN: frozenset(SwitchDeviceClass),
}


class SpookService(AbstractSpookEntitySettingService):
    """Home Assistant service to set what an entity is shown as.

    The same setting as Show as in the entity settings dialog: the device
    class the user picked, kept apart from the integration's own. `null`
    goes back to that one.
    """

    domain = DOMAIN
    service = "set_entity_device_class"
    schema = {
        vol.Required(ATTR_ENTITY_ID): cv.entity_ids,
        vol.Required(ATTR_DEVICE_CLASS): vol.Any(None, cv.string),
    }
    entity_domains = frozenset(DEVICE_CLASSES)

    def refuse_domain(self, entity_id: str) -> HomeAssistantError:
        """Return the error for an entity without "Show as" in its settings."""
        return device_class_not_for_domain(entity_id=entity_id)

    def changes_for(self, entry: er.RegistryEntry, data: Mapping[str, Any]) -> Changes:
        """Return the device class, after checking the domain knows it."""
        device_class = data[ATTR_DEVICE_CLASS]

        # Picking the integration's own is what the dialog stores as no
        # choice at all, so a later change by the integration comes through.
        if device_class is None or device_class == entry.original_device_class:
            return {ATTR_DEVICE_CLASS: None}

        domain = split_entity_id(entry.entity_id)[0]
        if device_class not in DEVICE_CLASSES[domain]:
            raise device_class_not_valid(
                entity_id=entry.entity_id,
                device_class=device_class,
                device_classes=", ".join(sorted(DEVICE_CLASSES[domain])),
            )

        return {ATTR_DEVICE_CLASS: device_class}

    @callback
    def async_write(
        self, entity_registry: er.EntityRegistry, entity_id: str, changes: Changes
    ) -> None:
        """Write the device class on the entry itself, not in its options."""
        entity_registry.async_update_entity(
            entity_id, device_class=changes[ATTR_DEVICE_CLASS]
        )
