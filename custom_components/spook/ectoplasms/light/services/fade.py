"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.light import (
    ATTR_BRIGHTNESS_PCT,
    ATTR_COLOR_TEMP_KELVIN,
    ATTR_MAX_COLOR_TEMP_KELVIN,
    ATTR_MIN_COLOR_TEMP_KELVIN,
    ATTR_SUPPORTED_COLOR_MODES,
    DOMAIN,
    brightness_supported,
    color_temp_supported,
)
from homeassistant.const import STATE_OFF, STATE_ON
from homeassistant.core import callback
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN as SPOOK_DOMAIN
from ....services import AbstractSpookService
from ....timed_states import a_stretch_of_time
from ..fading import Levels, async_get_light_fades, async_lights_aimed_at

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, State

CONF_DURATION = "duration"
CONF_INTERVAL = "interval"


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
            vol.Optional(ATTR_BRIGHTNESS_PCT): vol.All(
                vol.Coerce(float), vol.Range(min=0, max=100)
            ),
            vol.Optional(ATTR_COLOR_TEMP_KELVIN): vol.All(
                vol.Coerce(int), vol.Range(min=1)
            ),
            vol.Optional(CONF_INTERVAL, default=5): vol.All(
                vol.Coerce(float), vol.Range(min=1)
            ),
        }
    )

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Start a fade on every light the call is aimed at, and return."""
        brightness_pct = call.data.get(ATTR_BRIGHTNESS_PCT)
        kelvin = call.data.get(ATTR_COLOR_TEMP_KELVIN)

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

        fades = async_get_light_fades(self.hass)
        turns = {entity_id: fades.async_ask(entity_id) for entity_id in fadeable}
        for entity_id in fadeable:
            # Asked for since, while this was waiting on a light before it:
            # that one is newer, and stopping its fade is not this call's to do.
            if not fades.async_has_turn(entity_id, turns[entity_id]):
                continue

            # A fade it replaces is let go first, and its step on the way is
            # waited for, so where the light is gets read after that landed.
            # Somebody asking for the light meanwhile, or Spook going away,
            # has the last word.
            await fades.async_stop_and_settle(entity_id)
            if not fades.async_has_turn(entity_id, turns[entity_id]):
                continue

            state = self._async_fadeable(entity_id, brightness_pct, kelvin)
            if isinstance(state, ServiceValidationError):
                continue

            fades.async_start(
                state,
                Levels(
                    brightness=brightness,
                    color_temp_kelvin=self._async_within_range(state, kelvin),
                ),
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

        modes = state.attributes.get(ATTR_SUPPORTED_COLOR_MODES)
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

        warmest = state.attributes.get(ATTR_MIN_COLOR_TEMP_KELVIN, kelvin)
        coolest = state.attributes.get(ATTR_MAX_COLOR_TEMP_KELVIN, kelvin)
        return min(max(kelvin, warmest), coolest)
