"""Spook - Your homie."""

from __future__ import annotations

import voluptuous as vol

from homeassistant.components.generic_hygrostat.const import (
    CONF_DRY_TOLERANCE,
    CONF_WET_TOLERANCE,
    DOMAIN as GENERIC_HYGROSTAT_DOMAIN,
)

from ....ui_helpers.options import AbstractSpookHelperOptionsService, HelperOption

# A percentage, as the options dialog takes it.
_TOLERANCE = vol.All(vol.Coerce(float), vol.Range(min=0, max=100))


class SpookService(AbstractSpookHelperOptionsService):
    """Generic hygrostat service to change the tolerances of its helpers.

    What the options dialog of a generic hygrostat changes, from an
    automation: how far the humidity may drift below and above the target
    before the humidifier or dehumidifier switches.
    """

    domain = GENERIC_HYGROSTAT_DOMAIN
    service = "set_tolerances"
    fields = {
        "dry_tolerance": HelperOption(CONF_DRY_TOLERANCE, _TOLERANCE),
        "wet_tolerance": HelperOption(CONF_WET_TOLERANCE, _TOLERANCE),
    }
