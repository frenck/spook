"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.cover import (
    DOMAIN,
    CoverEntity,
    CoverEntityCapabilityAttribute,
    CoverEntityFeature,
    CoverEntityStateAttribute,
    CoverService,
    CoverServiceArgument,
    CoverState,
)
from homeassistant.const import ATTR_ENTITY_ID, ATTR_SUPPORTED_FEATURES
from homeassistant.core import HomeAssistant, State, callback

from .const import CONF_INVERSE_POSITION, CONF_INVERSE_TILT
from .entity import InverseEntity, swapped_features

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.helpers.entity_platform import AddEntitiesCallback

# What this inverse knows how to pass on. Anything else a cover can do, it
# would claim to do and then fail at.
_HANDLED_FEATURES = (
    CoverEntityFeature.OPEN
    | CoverEntityFeature.CLOSE
    | CoverEntityFeature.SET_POSITION
    | CoverEntityFeature.STOP
    | CoverEntityFeature.OPEN_TILT
    | CoverEntityFeature.CLOSE_TILT
    | CoverEntityFeature.STOP_TILT
    | CoverEntityFeature.SET_TILT_POSITION
)


async def async_setup_entry(
    hass: HomeAssistant,
    config_entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Initialize inverse config entry."""
    # The source is resolved by the entity itself, which stays unavailable
    # rather than failing to set up when the source is not there.
    async_add_entities([InverseCover(hass, config_entry)])


class InverseCover(InverseEntity, CoverEntity):  # pylint: disable=too-many-instance-attributes
    """Inverse cover.

    The position decides whether it is closed, not the source's state. Closed
    is a position of exactly 0 and open is anything above it, so the two are
    not each other's mirror image: a source a third open is not, upside down,
    closed. It is two thirds open. Only a source without a position, which can
    only be open or closed, has its state turned around as it is.
    """

    def __init__(self, hass: HomeAssistant, config_entry: ConfigEntry) -> None:
        """Initialize an inverse cover."""
        super().__init__(hass, config_entry)
        self._inverse_position: bool = config_entry.options.get(
            CONF_INVERSE_POSITION, True
        )
        self._inverse_tilt: bool = config_entry.options.get(CONF_INVERSE_TILT, False)

        # Whether tilting open is, for the source, tilting closed.
        self._swap_tilt: bool = self._inverse_tilt

    @callback
    def async_update_state(self, state: State) -> None:
        """Query the source and determine the cover state."""
        features = (
            CoverEntityFeature(state.attributes.get(ATTR_SUPPORTED_FEATURES) or 0)
            & _HANDLED_FEATURES
        )
        position = state.attributes.get(CoverEntityStateAttribute.CURRENT_POSITION)
        tilt = state.attributes.get(CoverEntityStateAttribute.CURRENT_TILT_POSITION)
        opening = state.state == CoverState.OPENING
        closing = state.state == CoverState.CLOSING
        closed: bool | None = None
        if state.state == CoverState.CLOSED:
            closed = True
        elif state.state == CoverState.OPEN:
            closed = False

        if self._inverse_position:
            features = swapped_features(
                features, CoverEntityFeature.OPEN, CoverEntityFeature.CLOSE
            )
            opening, closing = closing, opening
            if position is not None:
                position = 100 - position
                closed = position == 0
            elif closed is not None:
                closed = not closed

        if self._inverse_tilt and tilt is not None:
            tilt = 100 - tilt

        self._async_update_tilt_range(state)
        if self._swap_tilt:
            features = swapped_features(
                features, CoverEntityFeature.OPEN_TILT, CoverEntityFeature.CLOSE_TILT
            )

        self._attr_supported_features = features
        self._attr_current_cover_position = position
        self._attr_current_cover_tilt_position = tilt
        self._attr_is_opening = opening
        self._attr_is_closing = closing
        self._attr_is_closed = closed

    @callback
    def _async_update_tilt_range(self, state: State) -> None:
        """Take over where the slats of the source are open, and where closed.

        Slats that are open at one end are closed at the other. Upside down,
        those trade places, so the numbers stay the same and tilting open
        becomes tilting closed.

        Slats that are open somewhere in between, like at 50, have no end to
        trade with. Upside down, they still open in between. There only the
        numbers turn around.
        """
        open_at = state.attributes.get(
            CoverEntityCapabilityAttribute.OPEN_TILT_POSITION
        )
        closed_at = state.attributes.get(
            CoverEntityCapabilityAttribute.CLOSED_TILT_POSITIONS
        )
        start = state.attributes.get(CoverEntityCapabilityAttribute.TILT_START_ANGLE)
        end = state.attributes.get(CoverEntityCapabilityAttribute.TILT_END_ANGLE)

        self._swap_tilt = self._inverse_tilt and open_at in (None, 0, 100)
        if self._swap_tilt:
            # The angles say which end is open, and that is the other one now.
            start = end = None
        elif self._inverse_tilt:
            open_at = 100 - open_at
            start, end = end, start
            if closed_at is not None:
                closed_at = [100 - position for position in closed_at]

        self._attr_open_tilt_position = open_at
        self._attr_closed_tilt_positions = closed_at
        self._attr_tilt_start_angle = start
        self._attr_tilt_end_angle = end

    async def async_open_cover(self, **_: Any) -> None:
        """Open the cover."""
        await self._async_call(
            CoverService.CLOSE if self._inverse_position else CoverService.OPEN
        )

    async def async_close_cover(self, **_: Any) -> None:
        """Close the cover."""
        await self._async_call(
            CoverService.OPEN if self._inverse_position else CoverService.CLOSE
        )

    async def async_set_cover_position(self, **kwargs: Any) -> None:
        """Move the cover to a specific position."""
        position = kwargs[CoverServiceArgument.POSITION]
        await self._async_call(
            CoverService.SET_POSITION,
            {
                CoverServiceArgument.POSITION: 100 - position
                if self._inverse_position
                else position
            },
        )

    async def async_stop_cover(self, **_: Any) -> None:
        """Stop the cover."""
        await self._async_call(CoverService.STOP)

    async def async_open_cover_tilt(self, **_: Any) -> None:
        """Open the cover tilt."""
        await self._async_call(
            CoverService.CLOSE_TILT if self._swap_tilt else CoverService.OPEN_TILT
        )

    async def async_close_cover_tilt(self, **_: Any) -> None:
        """Close the cover tilt."""
        await self._async_call(
            CoverService.OPEN_TILT if self._swap_tilt else CoverService.CLOSE_TILT
        )

    async def async_set_cover_tilt_position(self, **kwargs: Any) -> None:
        """Move the cover tilt to a specific position."""
        tilt = kwargs[CoverServiceArgument.TILT_POSITION]
        await self._async_call(
            CoverService.SET_TILT_POSITION,
            {
                CoverServiceArgument.TILT_POSITION: 100 - tilt
                if self._inverse_tilt
                else tilt
            },
        )

    async def async_stop_cover_tilt(self, **_: Any) -> None:
        """Stop the cover tilt."""
        await self._async_call(CoverService.STOP_TILT)

    async def _async_call(
        self,
        service: str,
        data: dict[str, Any] | None = None,
    ) -> None:
        """Have the source do it."""
        await self.hass.services.async_call(
            DOMAIN,
            service,
            {ATTR_ENTITY_ID: self._entity_id, **(data or {})},
            blocking=True,
            context=self._context,
        )
