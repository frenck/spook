"""Spook - Your homie. Stepping a setting to its next or previous value.

Shared by the actions that step a mode along a list: a thermostat's preset,
its fan, its swing, a fan's preset, a humidifier's mode, a water heater's
operation mode, a vacuum's fan speed, a media player's source and sound
mode, a remote's activity. Home Assistant does this for a select, with
`select.select_next` and `select.select_previous`, and for nothing else.
A button that steps a thermostat through its presets needs a template today.

Each setting is a property with the value it has now, a property with the
values it can take, and the method Home Assistant's own action calls to set
it. A light's effect is the odd one out: it is set through `light.turn_on`,
so its actions sit with the other light actions and take only the step from
here.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, TypeVar

import voluptuous as vol

from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.entity import Entity
from homeassistant.helpers.service import async_handle_entity_calls

from ..const import DOMAIN
from ..services import AbstractSpookBatchedEntityComponentService

if TYPE_CHECKING:
    from collections.abc import Sequence

    from homeassistant.core import HomeAssistant, ServiceCall

_EntityT = TypeVar("_EntityT", bound=Entity, default=Entity)

CONF_CYCLE = "cycle"
CONF_OPTIONS = "options"

# A value twice in the options leaves no way to tell which of the two a
# thermostat is at, so stepping on from the first would skip everything
# after the second. Refused rather than quietly cut down to one: whoever
# wrote it twice meant something by it, and that something cannot be done.
CYCLE_SCHEMA = {
    vol.Optional(CONF_CYCLE, default=True): cv.boolean,
    vol.Optional(CONF_OPTIONS): vol.All(
        cv.ensure_list, [cv.string], vol.Length(min=1), vol.Unique()
    ),
}


@dataclass(frozen=True, kw_only=True, slots=True)
class Setting:
    """A setting that takes one value out of a list, and how to change it."""

    #: The property with the value it has now, like `preset_mode`.
    current: str
    #: The property with the values it can take, like `preset_modes`.
    values: str
    #: The method Home Assistant's own action calls to set it, and the
    #: argument it takes the value as. That method checks the value the
    #: way that action does.
    method: str
    argument: str
    #: The features that bring this setting, any one of them will do, the
    #: way Home Assistant reads `required_features`. None for a setting
    #: every entity of the domain has.
    features: tuple[int, ...] | None = None


def stepped_value[ValueT](
    values: Sequence[ValueT],
    current: object,
    direction: int,
    *,
    cycle: bool,
) -> ValueT | None:
    """Return the value a step on from the current one, or None for no move.

    A current value that is not in the list, or none at all, steps on to the
    first, or back to the last. Past the end, a cycle starts over, and no
    cycle stays where it is.
    """
    if not values:
        return None

    if current not in values:
        return values[0] if direction > 0 else values[-1]

    position = values.index(current) + direction
    if not 0 <= position < len(values):
        if not cycle:
            return None
        position %= len(values)

    # A list of one wraps around to where it was.
    stepped = values[position]
    return None if stepped == current else stepped


class AbstractCycleService(AbstractSpookBatchedEntityComponentService[_EntityT]):
    """Shared half of stepping a setting to its next or previous value.

    Batched, so the options are checked against every entity before any of
    them is changed: a typo in them refuses the whole call, rather than
    stepping the entities that happened to come first.

    No action is called from in here. The value goes to the entity's own
    method, the one Home Assistant's action calls, so the same checks run.
    """

    schema = CYCLE_SCHEMA

    #: What this one steps.
    setting: Setting
    #: Which way this one goes.
    direction: int

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the service, needing the feature the setting needs."""
        super().__init__(hass)
        if self.setting.features is not None:
            self.required_features = list(self.setting.features)

    async def async_handle_service(
        self,
        entities: list[_EntityT],
        call: ServiceCall,
    ) -> None:
        """Handle the service call, for all its entities at once."""
        options: list[str] | None = call.data.get(CONF_OPTIONS)

        # All of them first: nothing is sent until every one has passed.
        steps = [(entity, self._values(entity, options)) for entity in entities]

        changes: list[tuple[Entity, dict[str, Any]]] = []
        for entity, values in steps:
            stepped = stepped_value(
                values,
                getattr(entity, self.setting.current),
                self.direction,
                cycle=call.data[CONF_CYCLE],
            )
            if stepped is not None:
                changes.append((entity, {self.setting.argument: stepped}))

        if not changes:
            return

        # The way Home Assistant runs an entity action: with the call's
        # context, through the platform's limit on updates at once, and a
        # poll afterwards for an entity that polls.
        await async_handle_entity_calls(
            self.setting.method, changes, context=call.context
        )

    def _values(self, entity: _EntityT, options: list[str] | None) -> list[Any]:
        """Return the values to step through, in order, for this entity.

        The entity's own list, or the options in the order they were given.
        Those must all be the entity's own: refused otherwise, naming the
        ones that are not. An entity with an empty list of its own gets
        nothing to step through, options or not.
        """
        own = list(getattr(entity, self.setting.values) or [])
        if options is None:
            return own

        # Nowhere to step, and no list to catch a typo against. Refusing it
        # would let one fan with speeds and no presets block the call for
        # every fan in its area.
        if not own:
            return own

        if unsupported := [value for value in options if value not in own]:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="cycle_options_unsupported",
                translation_placeholders={
                    "entity_id": entity.entity_id,
                    "options": ", ".join(unsupported),
                    "values": ", ".join(own),
                },
            )

        # The entity's own value rather than the text asked for: `heat`
        # asked for is `HVACMode.HEAT` listed, and the method takes the
        # latter.
        return [own[own.index(value)] for value in options]
