"""Spook - Your homie."""

from __future__ import annotations

import voluptuous as vol

from homeassistant.components.statistics import DOMAIN as STATISTICS_DOMAIN
from homeassistant.components.statistics.sensor import (
    CONF_KEEP_LAST_SAMPLE,
    CONF_MAX_AGE,
    CONF_PERCENTILE,
    CONF_SAMPLES_MAX_BUFFER_SIZE,
)
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN
from ....ui_helpers.options import (
    DURATION,
    AbstractSpookHelperOptionsService,
    HelperOption,
)


def _longer_than_nothing(value: dict[str, float]) -> dict[str, float]:
    """Refuse a maximum age of nothing.

    The dialog takes it, and the helper then keeps every sample, as if it
    had no maximum age at all. Clearing it says that plainly.
    """
    if not any(value.values()):
        msg = "a maximum age of 0 keeps every sample; use null to clear it"
        raise vol.Invalid(msg)
    return value


def _needs_size_or_age(entity_id: str) -> ServiceValidationError:
    """Return the error for a statistics helper left without either."""
    return ServiceValidationError(
        translation_domain=DOMAIN,
        translation_key="statistics_needs_size_or_age",
        translation_placeholders={"entity_id": entity_id},
    )


def _keeps_last_sample_without_age(entity_id: str) -> ServiceValidationError:
    """Return the error for keeping the last sample without a maximum age."""
    return ServiceValidationError(
        translation_domain=DOMAIN,
        translation_key="statistics_keep_last_sample_needs_age",
        translation_placeholders={"entity_id": entity_id},
    )


class SpookService(AbstractSpookHelperOptionsService):
    """Statistics service to change which samples its helpers keep.

    What the options dialog of a statistics helper changes, from an
    automation: how many samples it keeps, how old they may get, whether it
    keeps the last one past that age, and its percentile. A helper can be
    without the number or without the age, so null clears one. Not both:
    Home Assistant refuses a helper that would keep every sample forever.
    """

    domain = STATISTICS_DOMAIN
    service = "set_sampling"
    fields = {
        "sampling_size": HelperOption(
            CONF_SAMPLES_MAX_BUFFER_SIZE,
            vol.All(vol.Coerce(int), vol.Range(min=1)),
            clearable=True,
        ),
        "max_age": HelperOption(
            CONF_MAX_AGE, vol.All(DURATION, _longer_than_nothing), clearable=True
        ),
        "keep_last_sample": HelperOption(CONF_KEEP_LAST_SAMPLE, cv.boolean),
        "percentile": HelperOption(
            CONF_PERCENTILE, vol.All(vol.Coerce(int), vol.Range(min=1, max=99))
        ),
    }
    # The options flow's own words for both left empty, and for keeping the
    # last sample with no age to keep it past.
    flow_errors = {
        "missing_max_age_or_sampling_size": _needs_size_or_age,
        "missing_keep_last_sample": _keeps_last_sample_without_age,
    }
