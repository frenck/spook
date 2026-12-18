"""Spook - Your homie. Stepping lights to their next or previous effect."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

from homeassistant.components.light import (
    DOMAIN,
    EFFECT_OFF,
    LightEntityCapabilityAttribute,
    LightEntityStateAttribute,
    LightServiceArgument,
)
from homeassistant.const import ATTR_ENTITY_ID, SERVICE_TURN_ON
from homeassistant.helpers import config_validation as cv

from ...controls.cycling import CONF_CYCLE, CONF_OPTIONS, CYCLE_SCHEMA, stepped_value
from . import async_lights_that_are_on
from .adjusting import AbstractAdjustLightService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, State

# What a light lists for no effect at all, rather than an effect. Hue puts
# `off` first in its list, a few others `None`; Home Assistant's own light
# group knows the two by name. Stepping to the next effect should not land
# on no effect once a round, so they are left out of a light's own list.
# Named in the options, they are a step like any other.
NO_EFFECT = frozenset({EFFECT_OFF, "None"})


def effects_to_step_through(light: State, options: list[str] | None) -> list[str]:
    """Return the effects to step through, in order, for this light.

    Its own effects, or the options it has, in the order they were given.
    Effect names are per manufacturer and rarely agree, so a room is a mix:
    an option one light lacks is passed over for that light, not refused.
    A light with none of them gets nothing to step through.
    """
    own = light.attributes.get(LightEntityCapabilityAttribute.EFFECT_LIST) or []
    if options is None:
        return [effect for effect in own if effect not in NO_EFFECT]

    return [option for option in options if option in own]


class AbstractCycleEffectService(AbstractAdjustLightService):
    """Shared half of stepping lights to their next or previous effect.

    One of the light actions that adjust what is lit: a light that is off
    stays off, and a group is worked through member by member. Not an
    entity action like the other next and previous actions: the effect goes
    through `light.turn_on`, which would wait on the platform lock an entity
    action holds.
    """

    schema = cv.make_entity_service_schema(CYCLE_SCHEMA)

    #: Which way this one goes.
    direction: int

    async def async_adjust_targets(
        self, entity_ids: list[str], call: ServiceCall
    ) -> None:
        """Step every light behind the targets, each once, all at once.

        An area with a group and its members in it reaches those members
        twice: once by name and once through the group. Stepped twice, it
        comes down to timing whether the second step starts from the first
        one's effect: the same effect sent twice, or two steps for one
        press. Each light is stepped once.
        """
        lights = {
            light.entity_id: light
            for entity_id in entity_ids
            for light in async_lights_that_are_on(self.hass, entity_id)
        }
        await asyncio.gather(
            *(self._async_step(light, call) for light in lights.values())
        )

    async def async_adjust(self, entity_id: str, call: ServiceCall) -> None:
        """Step the lights behind one target."""
        await self.async_adjust_targets([entity_id], call)

    async def _async_step(self, light: State, call: ServiceCall) -> None:
        """Step one light from the effect it is at."""
        effect = stepped_value(
            effects_to_step_through(light, call.data.get(CONF_OPTIONS)),
            light.attributes.get(LightEntityStateAttribute.EFFECT),
            self.direction,
            cycle=call.data[CONF_CYCLE],
        )
        if effect is None:
            return

        await self.hass.services.async_call(
            DOMAIN,
            SERVICE_TURN_ON,
            {ATTR_ENTITY_ID: light.entity_id, LightServiceArgument.EFFECT: effect},
            blocking=True,
            context=call.context,
        )
