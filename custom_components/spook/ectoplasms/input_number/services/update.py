"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.input_number import (
    CONF_INITIAL,
    CONF_MAX,
    CONF_MIN,
    CONF_STEP,
    DOMAIN,
    STORAGE_FIELDS,
    InputNumber,
)

from ....helper_collections import AbstractSpookUpdateHelperService
from . import finite

if TYPE_CHECKING:
    from homeassistant.helpers.entity import Entity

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

    def _held(self, entity: Entity) -> float | None:
        """Return the value, which Home Assistant moves inside a new range."""
        return entity.native_value if isinstance(entity, InputNumber) else None

    def _hold(self, entity: Entity, held: float) -> None:
        """Give the number back the value it had."""
        if isinstance(entity, InputNumber):
            # pylint: disable-next=protected-access
            entity._attr_native_value = held  # noqa: SLF001
