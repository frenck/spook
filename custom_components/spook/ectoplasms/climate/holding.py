"""Spook - Your homie. Holding a thermostat in a mode for a while."""

from __future__ import annotations

from homeassistant.components.climate import (
    DOMAIN,
    ClimateEntityCapabilityAttribute,
    HVACMode,
)
from homeassistant.const import (
    ATTR_SUPPORTED_FEATURES,
    STATE_ON,
    STATE_UNAVAILABLE,
)
from homeassistant.core import callback
from homeassistant.exceptions import ServiceValidationError

from ...const import DOMAIN as SPOOK_DOMAIN
from ...controls.holding import SWITCHING_FEATURES, AbstractHoldService


class AbstractClimateHoldService(AbstractHoldService):
    """Shared half of holding a thermostat in a mode, or on, for a while.

    "Heat for eight hours" has the same trouble as the bathroom fan for
    fifteen minutes: a delay in a script, and a restart in the middle of it.
    A thermostat has more than two states, though. Turned off and back on, it
    comes back in whatever mode it picks, so the register remembers the mode
    it had and puts it back in that one, through `climate.set_hvac_mode`.

    Held on, it is on in any mode but `off`, and turned off again when the
    time is up: there is no mode to remember on the way in, so none to go
    back to either.
    """

    domain = DOMAIN

    @callback
    def _async_why_not_holdable(
        self,
        entity_id: str,
        state: str,
    ) -> ServiceValidationError | None:
        """Return why a thermostat cannot be held in a state, or nothing.

        It has to say which mode it is in, or there is no telling where it
        stands. Held on, it has to be switchable both ways, which is what
        `climate.turn_on` and `climate.turn_off` ask of it. Held in a mode,
        both that mode and the one it goes back to have to be among its own:
        `climate.set_hvac_mode` refuses any other.
        """
        current = self.hass.states.get(entity_id)
        if current is None or current.state == STATE_UNAVAILABLE:
            return ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="hold_unavailable",
                translation_placeholders={"entity_id": entity_id},
            )

        if current.state not in HVACMode:
            return ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="hold_no_mode",
                translation_placeholders={
                    "entity_id": entity_id,
                    "state": current.state,
                },
            )

        if state == STATE_ON:
            needed = SWITCHING_FEATURES[DOMAIN]
            if (current.attributes.get(ATTR_SUPPORTED_FEATURES, 0) & needed) != needed:
                return ServiceValidationError(
                    translation_domain=SPOOK_DOMAIN,
                    translation_key="hold_cannot_switch",
                    translation_placeholders={"entity_id": entity_id},
                )

            return None

        modes = (
            current.attributes.get(ClimateEntityCapabilityAttribute.HVAC_MODES) or []
        )
        for mode in (state, current.state):
            if mode not in modes:
                return ServiceValidationError(
                    translation_domain=SPOOK_DOMAIN,
                    translation_key="hold_hvac_mode_unsupported",
                    translation_placeholders={
                        "entity_id": entity_id,
                        "hvac_mode": mode,
                        "hvac_modes": ", ".join(modes),
                    },
                )

        return None
