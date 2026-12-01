"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, cast

import voluptuous as vol

from homeassistant.components.sensor import (
    CONF_STATE_CLASS,
    DEVICE_CLASS_STATE_CLASSES,
    DEVICE_CLASS_UNITS,
    SensorDeviceClass,
)
from homeassistant.const import (
    CONF_ATTRIBUTE,
    CONF_DEVICE_CLASS,
    CONF_ENTITY_ID,
    CONF_NAME,
    CONF_UNIT_OF_MEASUREMENT,
    Platform,
)
from homeassistant.core import callback
from homeassistant.helpers import selector
from homeassistant.helpers.schema_config_entry_flow import (
    SchemaCommonFlowHandler,
    SchemaConfigFlowHandler,
    SchemaFlowError,
    SchemaFlowFormStep,
)

from .const import DOMAIN

if TYPE_CHECKING:
    from collections.abc import Mapping

# A moment, not an amount: no unit to go with it.
_MOMENTS = {SensorDeviceClass.DATE, SensorDeviceClass.TIMESTAMP}


async def attribute_schema(handler: SchemaCommonFlowHandler) -> vol.Schema:
    """Return the attribute and what it is, for the source picked."""
    return vol.Schema(
        {
            vol.Required(CONF_ATTRIBUTE): selector.AttributeSelector(
                selector.AttributeSelectorConfig(
                    entity_id=handler.options[CONF_ENTITY_ID]
                )
            ),
            vol.Optional(CONF_DEVICE_CLASS): selector.DeviceClassSelector(
                selector.DeviceClassSelectorConfig(domain=Platform.SENSOR)
            ),
            vol.Optional(CONF_STATE_CLASS): selector.StateClassSelector(),
            vol.Optional(CONF_UNIT_OF_MEASUREMENT): selector.UnitOfMeasurementSelector(
                selector.UnitOfMeasurementSelectorConfig(
                    context={
                        "filter_device_class": CONF_DEVICE_CLASS,
                        "filter_state_class": CONF_STATE_CLASS,
                    }
                )
            ),
        }
    )


async def options_schema(handler: SchemaCommonFlowHandler) -> vol.Schema:
    """Return the options: the source shown, everything else to change."""
    return (await attribute_schema(handler)).extend(
        {
            vol.Optional(CONF_ENTITY_ID): selector.EntitySelector(
                selector.EntitySelectorConfig(read_only=True)
            ),
        }
    )


async def validate_attribute(
    _handler: SchemaCommonFlowHandler, user_input: dict[str, Any]
) -> dict[str, Any]:
    """Refuse a unit or state class that does not go with the device class.

    The same rules core's template sensor checks, so the sensor never ends up
    with statistics Home Assistant would later complain about.
    """
    device_class = user_input.get(CONF_DEVICE_CLASS)
    unit = user_input.get(CONF_UNIT_OF_MEASUREMENT)
    state_class = user_input.get(CONF_STATE_CLASS)

    # An enum sensor needs its list of options up front, and an attribute
    # does not come with one.
    if device_class == SensorDeviceClass.ENUM:
        error = "enum_not_supported"
        raise SchemaFlowError(error)

    if device_class in _MOMENTS and unit:
        error = "unit_does_not_fit"
        raise SchemaFlowError(error)

    if (
        device_class
        and unit
        and (units := DEVICE_CLASS_UNITS.get(device_class)) is not None
        and unit not in units
    ):
        error = "unit_does_not_fit"
        raise SchemaFlowError(error)

    if (
        device_class
        and state_class
        and (state_classes := DEVICE_CLASS_STATE_CLASSES.get(device_class)) is not None
        and state_class not in state_classes
    ):
        error = "state_class_does_not_fit"
        raise SchemaFlowError(error)

    return user_input


CONFIG_SCHEMA = vol.Schema(
    {
        vol.Required(CONF_NAME): selector.TextSelector(),
        vol.Required(CONF_ENTITY_ID): selector.EntitySelector(),
    },
)

CONFIG_FLOW = {
    "user": SchemaFlowFormStep(CONFIG_SCHEMA, next_step="attribute"),
    "attribute": SchemaFlowFormStep(
        attribute_schema, validate_user_input=validate_attribute
    ),
}
OPTIONS_FLOW = {
    "init": SchemaFlowFormStep(options_schema, validate_user_input=validate_attribute),
}


class SpookAttributeAsSensorConfigFlowHandler(SchemaConfigFlowHandler, domain=DOMAIN):
    """Handle config flow for the Spook attribute as sensor helper."""

    VERSION = 1
    MINOR_VERSION = 1

    config_flow = CONFIG_FLOW
    options_flow = OPTIONS_FLOW

    @callback
    def async_config_entry_title(self, options: Mapping[str, Any]) -> str:
        """Return config entry title."""
        return cast(str, options.get(CONF_NAME, ""))
