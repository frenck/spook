"""Spook - Your homie."""

from __future__ import annotations

import voluptuous as vol

from homeassistant.components.sensor import (
    AMBIGUOUS_UNITS,
    DEVICE_CLASS_UNITS,
    DOMAIN,
    UNIT_CONVERTERS,
)
from homeassistant.const import ATTR_ENTITY_ID, CONF_UNIT_OF_MEASUREMENT
from homeassistant.helpers import config_validation as cv

from ....controls.entity_settings import AbstractSpookUnitService


class SpookService(AbstractSpookUnitService):
    """Sensor service to set the unit a sensor is shown in.

    The same setting as Unit of measurement in the entity settings dialog,
    for many sensors at once. Null takes it away again.
    """

    domain = DOMAIN
    service = "set_unit_of_measurement"
    schema = {
        vol.Required(ATTR_ENTITY_ID): cv.entity_ids,
        vol.Required(CONF_UNIT_OF_MEASUREMENT): vol.Any(None, cv.string),
    }
    unit_converters = UNIT_CONVERTERS
    device_class_units = DEVICE_CLASS_UNITS
    ambiguous_units = AMBIGUOUS_UNITS
