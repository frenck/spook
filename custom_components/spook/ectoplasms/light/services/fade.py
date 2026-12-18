"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.light import (
    DOMAIN,
    LightEntityCapabilityAttribute,
    LightServiceArgument,
    brightness_supported,
    color_temp_supported,
)
from homeassistant.const import STATE_OFF, STATE_ON
from homeassistant.core import callback
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN as SPOOK_DOMAIN
from ....controls.timed_states import a_stretch_of_time
from ....services import AbstractSpookService
from ..fading import Levels, async_get_light_fades, async_lights_aimed_at

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, State

CONF_DURATION = "duration"
CONF_INTERVAL = "interval"

# The longest wait between two steps, as far as the selector goes. Much more
# and the time of a step is past what a date can hold.
MAX_INTERVAL = 3600


class SpookService(AbstractSpookService):
    """Light service that fades lights over minutes or hours, in steps.

    `light.turn_on` takes a transition, and only a light that supports one
    does anything with it, for 6553 seconds at most. A sunrise over half an
    hour is a script with a loop in it, one per light. This sends the steps
    itself, through `light.turn_on`, with the caller's context.

    A plain action that finds its own lights, rather than an entity action:
    each step is a `light.turn_on`, and called from inside a light entity
    action it waits for the platform's parallel updates lock, which that
    entity action is holding, and never gets it.
    """

    domain = DOMAIN
    service = "fade"
    schema = cv.make_entity_service_schema(
        {
            vol.Required(CONF_DURATION): a_stretch_of_time,
            vol.Optional(LightServiceArgument.BRIGHTNESS_PCT): vol.All(
                vol.Coerce(float), vol.Range(min=0, max=100)
            ),
            vol.Optional(LightServiceArgument.COLOR_TEMP_KELVIN): vol.All(
                vol.Coerce(int), vol.Range(min=1)
            ),
            vol.Optional(CONF_INTERVAL, default=5): vol.All(
                vol.Coerce(float), vol.Range(min=1, max=MAX_INTERVAL)
            ),
        }
    )

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Start a fade on every light the call is aimed at, and return."""
        brightness_pct = call.data.get(LightServiceArgument.BRIGHTNESS_PCT)
        kelvin = call.data.get(LightServiceArgument.COLOR_TEMP_KELVIN)

        if brightness_pct is None and kelvin is None:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="fade_nothing_asked",
            )

        named, lights = await async_lights_aimed_at(self.hass, call)

        # Named outright, a light has to be able to fade, or the call says
        # why. Picked up through an area or a group, it is passed over: a room
        # with a relay in it should still fade the rest.
        for entity_id in sorted(named):
            if isinstance(
                refusal := self._async_fadeable(entity_id, brightness_pct, kelvin),
                ServiceValidationError,
            ):
                raise refusal

        # The same way Home Assistant turns a percentage into a brightness,
        # so a fade to 50% ends where `light.turn_on` would have put it.
        brightness = (
            None if brightness_pct is None else round(255 * brightness_pct / 100)
        )

        # Only the lights this fade can take: one it passes over keeps the
        # fade it has. A color temperature for the room is no reason to stop
        # the brightness fade of the lamp in it that has no color temperature.
        fadeable = sorted(
            entity_id
            for entity_id in lights
            if not isinstance(
                self._async_fadeable(entity_id, brightness_pct, kelvin),
                ServiceValidationError,
            )
        )

        @callback
        def _async_ready(entity_id: str) -> tuple[State, Levels] | None:
            """Return the light as it is now, and its target, if it can still fade."""
            state = self._async_fadeable(entity_id, brightness_pct, kelvin)
            if isinstance(state, ServiceValidationError):
                return None

            return state, Levels(
                brightness=brightness,
                color_temp_kelvin=self._async_within_range(state, kelvin),
            )

        await async_get_light_fades(self.hass).async_take_over(
            fadeable,
            _async_ready,
            duration=call.data[CONF_DURATION],
            interval=call.data[CONF_INTERVAL],
            context=call.context,
        )

    @callback
    def _async_fadeable(
        self, entity_id: str, brightness_pct: float | None, kelvin: int | None
    ) -> State | ServiceValidationError:
        """Return the light as it is now, or why it cannot fade."""
        state = self.hass.states.get(entity_id)
        if state is None or state.state not in (STATE_ON, STATE_OFF):
            return ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="fade_unavailable",
                translation_placeholders={"entity_id": entity_id},
            )

        modes = state.attributes.get(
            LightEntityCapabilityAttribute.SUPPORTED_COLOR_MODES
        )
        if not brightness_supported(modes):
            return ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="fade_no_brightness",
                translation_placeholders={"entity_id": entity_id},
            )

        if kelvin is not None and not color_temp_supported(modes):
            return ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="fade_no_color_temperature",
                translation_placeholders={"entity_id": entity_id},
            )

        if state.state == STATE_OFF and brightness_pct is None:
            # Only `light.turn_on` changes a color temperature, and it turns
            # the light on to do it, at whatever brightness the light picks.
            return ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="fade_off_color_temperature_only",
                translation_placeholders={"entity_id": entity_id},
            )

        return state

    @staticmethod
    def _async_within_range(state: State, kelvin: int | None) -> int | None:
        """Return the color temperature asked, held to what the light can reach.

        Warm white on one lamp is a number another cannot reach, and a light
        told one outside its range reports what it went to instead, which
        would read as somebody else moving it.
        """
        if kelvin is None:
            return None

        warmest = state.attributes.get(
            LightEntityCapabilityAttribute.MIN_COLOR_TEMP_KELVIN, kelvin
        )
        coolest = state.attributes.get(
            LightEntityCapabilityAttribute.MAX_COLOR_TEMP_KELVIN, kelvin
        )
        return min(max(kelvin, warmest), coolest)
