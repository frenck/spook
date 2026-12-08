"""Spook - Your homie."""

from __future__ import annotations

import voluptuous as vol

from homeassistant.components.alarm_control_panel import DOMAIN
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.helpers import config_validation as cv

from ....controls.entity_settings import (
    CONF_DEFAULT_CODE,
    AbstractSpookDefaultCodeService,
)


class SpookService(AbstractSpookDefaultCodeService):
    """Alarm control panel service to set the code used when none is given.

    The same setting as Default code in the entity settings dialog, for
    many alarm panels at once. Empty or null takes it away again.
    """

    domain = DOMAIN
    service = "set_default_code"
    schema = {
        vol.Required(ATTR_ENTITY_ID): cv.entity_ids,
        vol.Required(CONF_DEFAULT_CODE): vol.Any(None, cv.string),
    }
