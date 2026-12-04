"""Spook - Your homie."""

from __future__ import annotations

import voluptuous as vol

from homeassistant.components.input_number import (
    CONF_INITIAL,
    CONF_MAX,
    CONF_MIN,
    CONF_STEP,
    DOMAIN,
    STORAGE_FIELDS,
)

from ....helper_collections import AbstractSpookUpdateHelperService
from . import finite

# Core's fields, with the numbers kept to ones it can store, as with
# `input_number.set_range`: Core's range check lets an initial value of
# `nan` through. Core's own markers stay: they tell which fields a number
# can be without.
_NUMBERS = {
    CONF_MIN: finite,
    CONF_MAX: finite,
    CONF_INITIAL: finite,
    CONF_STEP: vol.All(finite, vol.Range(min=1e-9)),
}
_FIELDS = {
    marker: _NUMBERS.get(str(marker), validator)
    for marker, validator in STORAGE_FIELDS.items()
}


class SpookService(AbstractSpookUpdateHelperService):
    """Input number service to change a number helper made in the UI, and keep it."""

    domain = DOMAIN
    fields = _FIELDS
