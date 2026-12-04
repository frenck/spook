"""Spook - Your homie."""

from __future__ import annotations

import voluptuous as vol

from homeassistant.components.input_number import (
    CONF_MAX,
    CONF_MIN,
    CONF_STEP,
    DOMAIN,
    STORAGE_FIELDS,
)

from ....helper_collections import AbstractSpookUpdateHelperService
from . import finite

# Core's fields, with the range kept to numbers it can store, as with
# `input_number.set_range`. Core's own markers stay: they tell which fields
# a number can be without.
_RANGE = {
    CONF_MIN: finite,
    CONF_MAX: finite,
    CONF_STEP: vol.All(finite, vol.Range(min=1e-9)),
}
_FIELDS = {
    marker: _RANGE.get(str(marker), validator)
    for marker, validator in STORAGE_FIELDS.items()
}


class SpookService(AbstractSpookUpdateHelperService):
    """Input number service to change a number helper made in the UI, and keep it."""

    domain = DOMAIN
    fields = _FIELDS
