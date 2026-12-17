"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.tod.const import (
    CONF_AFTER_TIME,
    CONF_BEFORE_TIME,
    DOMAIN as TOD_DOMAIN,
)
from homeassistant.const import CONF_AFTER, CONF_BEFORE
from homeassistant.helpers import config_validation as cv

from ....ui_helpers.options import AbstractSpookHelperOptionsService, HelperOption

# Home Assistant 2027.1 lets a helper turn on or off at sunrise or sunset
# instead of at a time (home-assistant/core#192274). Its dialog picks a
# time or the sun first, and stores each as {"time": ...} or {"event": ...}
# under after and before. A helper this action changes gets times. Before
# 2027.1 a helper has times only, stored as they are. Can go once Spook
# requires Home Assistant 2027.1 or later.
try:
    from homeassistant.components.tod.const import CONF_TIME
except ImportError:
    CONF_TIME = None

if TYPE_CHECKING:
    from collections.abc import Mapping
    from datetime import time

# Each moment, and the dialog's field of its time.
_MOMENTS = {CONF_AFTER: CONF_AFTER_TIME, CONF_BEFORE: CONF_BEFORE_TIME}


def _as_stored(value: time) -> str:
    """Return a time the way the options dialog stores it, like 22:00:00."""
    return value.isoformat()


# Any time Home Assistant takes, like 22:00, stored as the dialog does.
_TIME = vol.All(cv.time, _as_stored)


class SpookService(AbstractSpookHelperOptionsService):
    """Times of the Day service to change the times of its helpers.

    What the options dialog of a Times of the Day helper changes, from an
    automation: when it turns on, and when it turns off. A helper that turns
    off earlier than it turns on spans midnight, as it does in the dialog.
    """

    domain = TOD_DOMAIN
    service = "set_times"
    fields = {
        "after": HelperOption(CONF_AFTER_TIME, _TIME),
        "before": HelperOption(CONF_BEFORE_TIME, _TIME),
    }

    def _settings(self, data: Mapping[str, Any]) -> dict[str, Any]:
        """Return the settings the call changes, a time picked for each."""
        settings = super()._settings(data)
        if CONF_TIME is not None:
            for moment, time_field in _MOMENTS.items():
                if time_field in settings:
                    settings[moment] = CONF_TIME
        return settings

    def _current(self, options: Mapping[str, Any]) -> Mapping[str, Any]:
        """Return the settings of a helper as its dialog shows them."""
        if CONF_TIME is None:
            return options

        current = dict(options)
        for moment, time_field in _MOMENTS.items():
            stored = options.get(moment)
            if isinstance(stored, dict) and CONF_TIME in stored:
                current[moment] = CONF_TIME
                current[time_field] = stored[CONF_TIME]
        return current
