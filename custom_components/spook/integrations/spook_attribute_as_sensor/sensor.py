"""Spook - Your homie."""

from __future__ import annotations

from datetime import date, datetime
import math
from typing import TYPE_CHECKING, Any

from homeassistant.components.sensor import (
    CONF_STATE_CLASS,
    SensorDeviceClass,
    SensorEntity,
)
from homeassistant.const import (
    ATTR_ENTITY_ID,
    CONF_ATTRIBUTE,
    CONF_DEVICE_CLASS,
    CONF_ENTITY_ID,
    CONF_UNIT_OF_MEASUREMENT,
    MAX_LENGTH_STATE_STATE,
    STATE_UNAVAILABLE,
)
from homeassistant.core import Event, State, callback
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.event import (
    EventStateChangedData,
    async_track_state_change_event,
)
from homeassistant.util import dt as dt_util

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddEntitiesCallback

ATTR_ATTRIBUTE = "attribute"


async def async_setup_entry(
    hass: HomeAssistant,
    config_entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Initialize attribute as sensor config entry."""
    async_add_entities([AttributeAsSensor(hass, config_entry)])


def _as_number(value: Any) -> float:
    """Return the value as a number, or raise when it is not one.

    Numbers written as text count: plenty of integrations put "21.5" in an
    attribute. True and false do not, even though Python calls them numbers.
    """
    if isinstance(value, bool) or not isinstance(value, int | float | str):
        raise TypeError
    number = float(value) if isinstance(value, str) else value
    if not math.isfinite(number):
        raise ValueError
    return number


def _as_moment(value: Any) -> datetime:
    """Return the value as a moment with a time zone, or raise."""
    if isinstance(value, str):
        value = dt_util.parse_datetime(value)
    if not isinstance(value, datetime) or value.tzinfo is None:
        raise ValueError
    return value


def _as_date(value: Any) -> date:
    """Return the value as a date, or raise."""
    if isinstance(value, str):
        value = dt_util.parse_date(value) or dt_util.parse_datetime(value)
    if isinstance(value, datetime):
        return dt_util.as_local(value).date()
    if not isinstance(value, date):
        raise TypeError
    return value


def _as_text(value: Any) -> str | int | float:
    """Return the value the way a state can hold it, or raise.

    One value, shown as it is: text, a number, true or false, a moment. A list
    or a group of values is not one value, and has no single way to show it.
    """
    if isinstance(value, datetime | date):
        return value.isoformat()
    if isinstance(value, bool):
        return str(value)
    if isinstance(value, int | float):
        return value
    if isinstance(value, str) and len(value) <= MAX_LENGTH_STATE_STATE:
        return value
    raise ValueError


class AttributeAsSensor(SensorEntity):  # pylint: disable=too-many-instance-attributes
    """One attribute of the source, as a sensor of its own.

    With a unit, a device class or a state class, the sensor holds a number,
    and gets long-term statistics with a state class. Without any of those,
    it holds the attribute as it is, text included. Nothing is restored: the
    value is read from the source every time.
    """

    _attr_should_poll = False

    def __init__(self, hass: HomeAssistant, config_entry: ConfigEntry) -> None:
        """Initialize the sensor."""
        options = config_entry.options
        source = options[CONF_ENTITY_ID]
        registry = er.async_get(hass)
        self._source = er.async_resolve_entity_id(registry, source) or source
        self._attribute: str = options[CONF_ATTRIBUTE]

        self._attr_name = config_entry.title
        self._attr_unique_id = config_entry.entry_id
        self._attr_available = False
        self._attr_device_class = options.get(CONF_DEVICE_CLASS)
        self._attr_native_unit_of_measurement = options.get(CONF_UNIT_OF_MEASUREMENT)
        self._attr_state_class = options.get(CONF_STATE_CLASS)

        if (
            (source_entry := registry.async_get(self._source))
            and source_entry.device_id
            and (device := dr.async_get(hass).async_get(source_entry.device_id))
        ):
            self.device_entry = device

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return the source, and which of its attributes this is."""
        return {ATTR_ENTITY_ID: self._source, ATTR_ATTRIBUTE: self._attribute}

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
        """Follow the source into its new value."""
        self.async_set_context(event.context)
        self._async_take(event.data["new_state"])
        self.async_write_ha_state()

    @callback
    def _async_take(self, state: State | None) -> None:
        """Take the attribute's value, or be unavailable without one.

        No source, an unavailable source, or no such attribute: there is
        nothing to read, and making a value up would be worse than saying so.
        An attribute that is there but empty is unknown.
        """
        if (
            state is None
            or state.state == STATE_UNAVAILABLE
            or self._attribute not in state.attributes
        ):
            self._attr_available = False
            return

        value = state.attributes[self._attribute]
        if value is None:
            self._attr_available = True
            self._attr_native_value = None
            return

        try:
            self._attr_native_value = self._read(value)
        except TypeError, ValueError:
            self._attr_available = False
            return

        self._attr_available = True

    def _read(self, value: Any) -> Any:
        """Read the value the way this sensor is set up to hold it."""
        if self._attr_device_class == SensorDeviceClass.TIMESTAMP:
            return _as_moment(value)
        if self._attr_device_class == SensorDeviceClass.DATE:
            return _as_date(value)

        # A unit, a state class or any other device class make it an amount,
        # and a state class on something that is no number would break the
        # statistics.
        if (
            self._attr_device_class
            or self._attr_native_unit_of_measurement
            or self._attr_state_class
        ):
            return _as_number(value)

        return _as_text(value)
