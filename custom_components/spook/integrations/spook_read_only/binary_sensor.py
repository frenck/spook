"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.binary_sensor import (
    BinarySensorDeviceClass,
    BinarySensorEntity,
)
from homeassistant.const import (
    ATTR_DEVICE_CLASS,
    ATTR_ENTITY_ID,
    CONF_ENTITY_ID,
    STATE_OFF,
    STATE_ON,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
)
from homeassistant.core import (
    Event,
    State,
    callback,
    split_entity_id,
    valid_entity_id,
)
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.event import (
    EventStateChangedData,
    async_track_state_change_event,
)

from .const import ATTR_SOURCE_STATE, ON_OFF_DOMAINS, SECURED_STATES

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddEntitiesCallback

_ATTR_CURRENT_POSITION = "current_position"

# A cover tells what it is through its device class, and the copy shows it
# as the same thing. Blinds, shades, awnings and the like are an opening.
_COVER_DEVICE_CLASSES = {
    "door": BinarySensorDeviceClass.DOOR,
    "garage": BinarySensorDeviceClass.GARAGE_DOOR,
    "window": BinarySensorDeviceClass.WINDOW,
}


async def async_setup_entry(
    hass: HomeAssistant,
    config_entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Initialize read-only copy config entry."""
    async_add_entities([ReadOnlyCopy(hass, config_entry)])


class ReadOnlyCopy(BinarySensorEntity):  # pylint: disable=too-many-instance-attributes
    """The source's state, shown by something that cannot change it.

    A binary sensor on purpose: it has no actions at all, so nothing can
    switch, open or unlock the source through it. Not the frontend, not a
    voice assistant, not an automation.

    A lock, cover or valve is off only when it is secured: locked, or closed.
    Anything else it can be, jammed, opening or open, is on, and the source's
    own state is kept as an attribute for whoever wants the detail.
    """

    _attr_should_poll = False

    def __init__(self, hass: HomeAssistant, config_entry: ConfigEntry) -> None:
        """Initialize the copy."""
        source = config_entry.options[CONF_ENTITY_ID]
        registry = er.async_get(hass)
        self._source = er.async_resolve_entity_id(registry, source) or source

        # A registry ID that no longer resolves has no domain to split off.
        # The copy still sets up, and stays unavailable without a source.
        self._source_domain = (
            split_entity_id(self._source)[0] if valid_entity_id(self._source) else None
        )

        self._attr_name = config_entry.title
        self._attr_unique_id = config_entry.entry_id
        self._attr_available = False
        self._attr_extra_state_attributes: dict[str, Any] = {}

        # Lights, switches and fans have no device class to borrow an icon
        # from, so they bring their own, one per kind of source.
        if self._source_domain in ON_OFF_DOMAINS:
            self._attr_translation_key = self._source_domain

        if (
            (source_entry := registry.async_get(self._source))
            and source_entry.device_id
            and (device := dr.async_get(hass).async_get(source_entry.device_id))
        ):
            self.device_entry = device

    async def async_added_to_hass(self) -> None:
        """Start following the source."""
        await super().async_added_to_hass()

        self.async_on_remove(
            async_track_state_change_event(
                self.hass, self._source, self._async_source_changed
            )
        )
        self._async_take(self.hass.states.get(self._source))

    @callback
    def async_entity_id_changed(self, old_entity_id: str) -> None:
        """Carry on under the new entity ID, as nothing here depends on it."""

    @callback
    def _async_source_changed(self, event: Event[EventStateChangedData]) -> None:
        """Follow the source into its new state."""
        self.async_set_context(event.context)
        self._async_take(event.data["new_state"])
        self.async_write_ha_state()

    @callback
    def _async_take(self, state: State | None) -> None:
        """Show the source's state, or be unavailable without one."""
        if state is None or state.state == STATE_UNAVAILABLE:
            self._attr_available = False
            return

        self._attr_available = True
        self._attr_is_on = self._is_on(state.state)
        self._attr_device_class = self._device_class(state)

        attributes: dict[str, Any] = {
            ATTR_ENTITY_ID: self._source,
            ATTR_SOURCE_STATE: state.state,
        }
        if (position := state.attributes.get(_ATTR_CURRENT_POSITION)) is not None:
            attributes[_ATTR_CURRENT_POSITION] = position
        self._attr_extra_state_attributes = attributes

    def _is_on(self, source_state: str) -> bool | None:
        """Return whether the copy is on, or None when nobody knows."""
        if source_state == STATE_UNKNOWN:
            return None

        if secured_state := SECURED_STATES.get(self._source_domain):
            return source_state != secured_state

        # On and off are all a light or a switch can be. Whatever else one
        # reports is not a guess the copy makes for it.
        if source_state == STATE_ON:
            return True
        if source_state == STATE_OFF:
            return False
        return None

    def _device_class(self, state: State) -> BinarySensorDeviceClass | None:
        """Return the device class that reads the way the source does."""
        if self._source_domain == "lock":
            return BinarySensorDeviceClass.LOCK
        if self._source_domain == "cover":
            return _COVER_DEVICE_CLASSES.get(
                state.attributes.get(ATTR_DEVICE_CLASS),
                BinarySensorDeviceClass.OPENING,
            )
        if self._source_domain == "valve":
            return BinarySensorDeviceClass.OPENING
        return None
