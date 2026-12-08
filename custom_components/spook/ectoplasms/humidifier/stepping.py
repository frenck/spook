"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.humidifier import DOMAIN, HumidifierEntity

from ...controls.setpoints import CONF_STEP, moved_humidity, whole_percent
from ...services import AbstractSpookEntityComponentService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall


class AbstractStepHumidityService(
    AbstractSpookEntityComponentService[HumidifierEntity]
):
    """Shared half of stepping a humidifier's target humidity up and down.

    The same as for a thermostat, in whole percentages: Home Assistant hands
    a humidifier its target as a whole number.
    """

    domain = DOMAIN
    schema = {
        vol.Optional(CONF_STEP): whole_percent,
    }

    #: Which way this one goes.
    direction: int

    async def async_handle_service(
        self,
        entity: HumidifierEntity,
        call: ServiceCall,
    ) -> None:
        """Handle the service call."""
        moved = moved_humidity(entity, self.direction, call.data.get(CONF_STEP))
        if moved is None:
            return

        # Straight to the humidifier, not through `humidifier.set_humidity`,
        # which would wait on the lock this action already holds on a
        # platform that does one call at a time.
        await entity.async_set_humidity(moved)
