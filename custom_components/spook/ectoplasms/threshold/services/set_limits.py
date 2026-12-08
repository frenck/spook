"""Spook - Your homie."""

from __future__ import annotations

import voluptuous as vol

from homeassistant.components.threshold.const import (
    CONF_HYSTERESIS,
    CONF_LOWER,
    CONF_UPPER,
    DOMAIN as THRESHOLD_DOMAIN,
)
from homeassistant.exceptions import ServiceValidationError

from ....const import DOMAIN
from ....ui_helpers.options import AbstractSpookHelperOptionsService, HelperOption


def _needs_a_limit(entity_id: str) -> ServiceValidationError:
    """Return the error for a threshold left without a limit."""
    return ServiceValidationError(
        translation_domain=DOMAIN,
        translation_key="threshold_needs_a_limit",
        translation_placeholders={"entity_id": entity_id},
    )


class SpookService(AbstractSpookHelperOptionsService):
    """Threshold service to change the limits of threshold helpers.

    What the options dialog of a threshold helper changes, from an
    automation: its lower and upper limit, and its hysteresis. A helper can
    be without one of the two limits, so null clears one. Not both:
    Home Assistant refuses a threshold without any limit.
    """

    domain = THRESHOLD_DOMAIN
    service = "set_limits"
    fields = {
        "lower": HelperOption(CONF_LOWER, vol.Coerce(float), clearable=True),
        "upper": HelperOption(CONF_UPPER, vol.Coerce(float), clearable=True),
        "hysteresis": HelperOption(CONF_HYSTERESIS, vol.Coerce(float)),
    }
    # The options flow's own words for both limits left empty.
    flow_errors = {"need_lower_upper": _needs_a_limit}
