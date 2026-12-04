"""Spook - Your homie."""

from __future__ import annotations

from decimal import Decimal
from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.counter import DOMAIN, CounterEntityStateAttribute
from homeassistant.components.counter.entity import Counter
from homeassistant.exceptions import ServiceValidationError

from ...const import DOMAIN as SPOOK_DOMAIN
from ...services import AbstractSpookEntityComponentService, ReplaceExistingService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall

CONF_AMOUNT = "amount"


def _whole_amount(value: Any) -> int:
    """Validate an amount that is a whole number, at least one.

    A counter counts in whole numbers, so 2.5 is refused rather than quietly
    taken as 2. The value is read through its text, the same as a whole
    percentage in `setpoints`: `int(True)` is 1, but "True" is no number.
    """
    try:
        amount = Decimal(str(value))
    except (ArithmeticError, TypeError, ValueError) as err:
        message = "The amount must be a whole number"
        raise vol.Invalid(message) from err

    if not amount.is_finite() or amount != amount.to_integral_value():
        message = f"The amount must be a whole number, got '{value}'"
        raise vol.Invalid(message)

    if amount < 1:
        message = "The amount must be at least one"
        raise vol.Invalid(message)

    return int(amount)


class AbstractStepCounterService(
    AbstractSpookEntityComponentService[Counter], ReplaceExistingService
):
    """Shared half of a counter's increment and decrement, with an amount.

    These take over the ones Home Assistant ships, which only move a counter
    by the step it was set up with. Without an amount, they do exactly that,
    through the counter itself.
    """

    domain = DOMAIN
    schema = {vol.Optional(CONF_AMOUNT): _whole_amount}

    #: Which way this one goes.
    direction: int

    async def async_handle_service(
        self,
        entity: Counter,
        call: ServiceCall,
    ) -> None:
        """Handle the service call."""
        if (amount := call.data.get(CONF_AMOUNT)) is None:
            if self.direction > 0:
                entity.async_increment()
            else:
                entity.async_decrement()
            return

        step = entity.extra_state_attributes[CounterEntityStateAttribute.STEP]
        if amount % step:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="amount_not_a_multiple_of_step",
                translation_placeholders={
                    "amount": str(amount),
                    "entity_id": entity.entity_id,
                    "step": str(step),
                },
            )

        if (current := entity.state) is None:
            return

        # The counter's own rule for its limits, the one a step stops at too.
        value = entity.compute_next_state(current + self.direction * amount)

        # Already at a limit. Setting it again would only be refused, for a
        # limit that is off the step.
        if value == current:
            return

        try:
            entity.async_set_value(value)
        except ValueError as err:
            # Home Assistant only sets a counter to a multiple of its step. A
            # counter that starts or ends off that grid can still be stepped
            # by one step, which does not ask.
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="counter_amount_off_the_step",
                translation_placeholders={
                    "entity_id": entity.entity_id,
                    "step": str(step),
                    "value": str(value),
                },
            ) from err
