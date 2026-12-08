"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.tod.const import (
    CONF_AFTER_TIME,
    CONF_BEFORE_TIME,
    DOMAIN as TOD_DOMAIN,
)
from homeassistant.helpers import config_validation as cv

from ....ui_helpers.options import AbstractSpookHelperOptionsService, HelperOption

if TYPE_CHECKING:
    from datetime import time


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
