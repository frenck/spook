"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.cover import (
    DOMAIN,
    CoverEntity,
    CoverEntityFeature,
    CoverServiceArgument,
)

from ...controls.setpoints import CONF_STEP, moved_setpoint, whole_percent
from ...services import AbstractSpookEntityComponentService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall

# A cover does not say how far one step is, the way a thermostat does, so
# this is a guess at what "a bit further" means for a blind.
_DEFAULT_STEP = 10

_LOWEST = 0
_HIGHEST = 100


class _AbstractStepService(AbstractSpookEntityComponentService[CoverEntity]):
    """Shared half of stepping a cover's position or tilt up and down.

    Home Assistant only knows setting one, so "a bit further" has to read it,
    add to it, and send it back. Both are whole percentages, from 0 to 100.
    """

    domain = DOMAIN
    schema = {
        vol.Optional(CONF_STEP, default=_DEFAULT_STEP): whole_percent,
    }

    #: Which way this one goes: up towards 100, or down towards 0.
    direction: int

    async def async_handle_service(
        self,
        entity: CoverEntity,
        call: ServiceCall,
    ) -> None:
        """Handle the service call."""
        if (current := self._current(entity)) is None:
            return

        moved = moved_setpoint(
            current, self.direction * call.data[CONF_STEP], _LOWEST, _HIGHEST
        )
        if moved is None:
            return

        # Straight to the cover, not through Home Assistant's own action,
        # which would wait on the lock this action already holds on a
        # platform that does one call at a time. That action hands the value
        # over as it is, so nothing is lost by skipping it.
        await self._async_set(entity, round(moved))

    def _current(self, entity: CoverEntity) -> int | None:
        """Return where the cover is now, or None when it has not said."""
        raise NotImplementedError

    async def _async_set(self, entity: CoverEntity, value: int) -> None:
        """Send the cover to its new place."""
        raise NotImplementedError


class AbstractStepPositionService(_AbstractStepService):
    """Shared half of stepping a cover's position open or closed.

    Positions go from 0 for closed to 100 for open.
    """

    required_features = [CoverEntityFeature.SET_POSITION]

    def _current(self, entity: CoverEntity) -> int | None:
        """Return the position of the cover."""
        return entity.current_cover_position

    async def _async_set(self, entity: CoverEntity, value: int) -> None:
        """Send the cover to its new position."""
        await entity.async_set_cover_position(**{CoverServiceArgument.POSITION: value})


class AbstractStepTiltPositionService(_AbstractStepService):
    """Shared half of stepping the tilt of a cover's slats up and down.

    Up and down in numbers, not open and closed. Slats that turn all the way
    over are closed at both ends and open in the middle, so past the middle
    a step up closes them again, the way `cover.set_cover_tilt_position`
    with that number would.
    """

    required_features = [CoverEntityFeature.SET_TILT_POSITION]

    def _current(self, entity: CoverEntity) -> int | None:
        """Return the tilt of the slats."""
        return entity.current_cover_tilt_position

    async def _async_set(self, entity: CoverEntity, value: int) -> None:
        """Send the slats to their new tilt."""
        await entity.async_set_cover_tilt_position(
            **{CoverServiceArgument.TILT_POSITION: value}
        )
