"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, cast

import voluptuous as vol

from homeassistant.const import CONF_DEVICE_ID, MAX_LENGTH_STATE_STATE
from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr, selector
from homeassistant.helpers.schema_config_entry_flow import (
    SchemaCommonFlowHandler,
    SchemaConfigFlowHandler,
    SchemaFlowError,
    SchemaFlowFormStep,
    SchemaOptionsFlowHandler,
)

from .const import CONF_NOTE, DOMAIN

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.core import HomeAssistant


def _device_has_a_note(
    hass: HomeAssistant, device_id: str, *, except_entry_id: str | None = None
) -> bool:
    """Return whether another note is on this device already.

    Two notes on one device would both be called "Note", side by side.
    """
    return any(
        entry.options.get(CONF_DEVICE_ID) == device_id
        for entry in hass.config_entries.async_entries(DOMAIN)
        if entry.entry_id != except_entry_id
    )


async def validate_new_note(
    handler: SchemaCommonFlowHandler, user_input: dict[str, Any]
) -> dict[str, Any]:
    """Refuse a device that has a note, and a note a state cannot hold."""
    hass = handler.parent_handler.hass
    if _device_has_a_note(hass, user_input[CONF_DEVICE_ID]):
        error = "device_has_a_note"
        raise SchemaFlowError(error)

    # The note is the state of a text entity, and a state holds 255
    # characters at most.
    if len(user_input.get(CONF_NOTE, "")) > MAX_LENGTH_STATE_STATE:
        error = "note_too_long"
        raise SchemaFlowError(error)

    return user_input


async def validate_move(
    handler: SchemaCommonFlowHandler, user_input: dict[str, Any]
) -> dict[str, Any]:
    """Refuse moving the note onto a device that has one."""
    options_handler = cast(SchemaOptionsFlowHandler, handler.parent_handler)
    if _device_has_a_note(
        options_handler.hass,
        user_input[CONF_DEVICE_ID],
        except_entry_id=options_handler.config_entry.entry_id,
    ):
        error = "device_has_a_note"
        raise SchemaFlowError(error)

    return user_input


CONFIG_SCHEMA = vol.Schema(
    {
        vol.Required(CONF_DEVICE_ID): selector.DeviceSelector(),
        vol.Optional(CONF_NOTE): selector.TextSelector(),
    },
)

# The note itself is written on the device page, where it shows. The
# options only move it to another device.
OPTIONS_SCHEMA = vol.Schema(
    {
        vol.Required(CONF_DEVICE_ID): selector.DeviceSelector(),
    },
)

CONFIG_FLOW = {
    "user": SchemaFlowFormStep(CONFIG_SCHEMA, validate_user_input=validate_new_note)
}
OPTIONS_FLOW = {
    "init": SchemaFlowFormStep(OPTIONS_SCHEMA, validate_user_input=validate_move)
}


class SpookDeviceNoteConfigFlowHandler(SchemaConfigFlowHandler, domain=DOMAIN):
    """Handle config flow for the Spook device note helper."""

    VERSION = 1
    MINOR_VERSION = 1

    config_flow = CONFIG_FLOW
    options_flow = OPTIONS_FLOW

    @callback
    def async_config_entry_title(self, options: Mapping[str, Any]) -> str:
        """Return config entry title: the name of the device."""
        device = dr.async_get(self.hass).async_get(options[CONF_DEVICE_ID])
        if device is None:
            return ""
        return device.name_by_user or device.name or ""
