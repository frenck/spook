"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.derivative.const import (
    CONF_TIME_WINDOW,
    DOMAIN as DERIVATIVE_DOMAIN,
)
from homeassistant.const import CONF_ENTITY_ID, CONF_SOURCE
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN
from ....ui_helpers.options import (
    DURATION,
    AbstractSpookHelperOptionsService,
    HelperOption,
)

if TYPE_CHECKING:
    from collections.abc import Mapping


class SpookService(AbstractSpookHelperOptionsService):
    """Derivative service to change the time window of its helpers.

    What the options dialog of a derivative sensor changes, from an
    automation: the window it smooths its value over.
    """

    domain = DERIVATIVE_DOMAIN
    service = "set_time_window"
    fields = {
        "time_window": HelperOption(CONF_TIME_WINDOW, DURATION),
    }
    # One thing to change, so it is not optional.
    schema = {
        vol.Required(CONF_ENTITY_ID): cv.entity_ids,
        vol.Required("time_window"): DURATION,
    }

    def _check(self, entity_id: str, settings: Mapping[str, Any]) -> None:
        """Refuse a derivative whose source is not there.

        The dialog offers only sources with the unit of the current one,
        and reads that unit from its state. Without a state, the current
        source is not among them, and the dialog refuses to keep it.
        """
        if self.hass.states.get(source := settings[CONF_SOURCE]) is None:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="derivative_source_missing",
                translation_placeholders={"entity_id": entity_id, "source": source},
            )
