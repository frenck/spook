"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.trend.const import (
    CONF_MAX_SAMPLES,
    CONF_MIN_GRADIENT,
    CONF_MIN_SAMPLES,
    CONF_SAMPLE_DURATION,
    DEFAULT_MAX_SAMPLES,
    DEFAULT_MIN_SAMPLES,
    DOMAIN as TREND_DOMAIN,
)
from homeassistant.exceptions import ServiceValidationError

from ....const import DOMAIN
from ....ui_helpers.options import AbstractSpookHelperOptionsService, HelperOption

if TYPE_CHECKING:
    from collections.abc import Mapping

# A number of samples, from two: a line needs two points.
_SAMPLES = vol.All(vol.Coerce(int), vol.Range(min=2))


class SpookService(AbstractSpookHelperOptionsService):
    """Trend service to change how its helpers decide.

    What the options dialog of a trend helper changes, from an automation:
    how steep the trend has to be, over how long and over how many samples.
    """

    domain = TREND_DOMAIN
    service = "set_sampling"
    fields = {
        "min_gradient": HelperOption(CONF_MIN_GRADIENT, vol.Coerce(float)),
        "sample_duration": HelperOption(
            CONF_SAMPLE_DURATION, vol.All(vol.Coerce(int), vol.Range(min=0))
        ),
        "max_samples": HelperOption(CONF_MAX_SAMPLES, _SAMPLES),
        "min_samples": HelperOption(CONF_MIN_SAMPLES, _SAMPLES),
    }

    def _check(self, entity_id: str, settings: Mapping[str, Any]) -> None:
        """Refuse needing more samples than the helper keeps.

        The dialog lets it through, but the helper never gets there: it
        keeps no more than the most, and decides from the least on. It
        would stay as it is, for good. Home Assistant refuses it in YAML.
        """
        max_samples = settings.get(CONF_MAX_SAMPLES, DEFAULT_MAX_SAMPLES)
        min_samples = settings.get(CONF_MIN_SAMPLES, DEFAULT_MIN_SAMPLES)
        if min_samples > max_samples:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="trend_min_samples_above_max",
                translation_placeholders={
                    "entity_id": entity_id,
                    "min_samples": f"{min_samples:g}",
                    "max_samples": f"{max_samples:g}",
                },
            )
