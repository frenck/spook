"""Spook - Your homie.

The forms of the value history condition and action: what to take from the
window, what to compare it with and the threshold it has to meet. The window
is the one of the History conditions, see `history_forms.py`. The numbers
themselves are read in `recorder_database/value_history.py`.
"""

from __future__ import annotations

import math
from typing import TYPE_CHECKING, Any, Final

import voluptuous as vol

from homeassistant.components.sensor import DOMAIN as SENSOR_DOMAIN
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import split_entity_id, valid_entity_id
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers.selector import (
    NumericThresholdMode,
    NumericThresholdSelector,
    NumericThresholdSelectorConfig,
    NumericThresholdType,
)
from homeassistant.helpers.target import TargetSelection

from ...const import DOMAIN

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.typing import ConfigType

CONF_STATISTIC: Final = "statistic"
CONF_COMPARED_TO: Final = "compared_to"
CONF_THRESHOLD: Final = "threshold"

_THRESHOLD_SELECTOR = NumericThresholdSelector(
    NumericThresholdSelectorConfig(mode=NumericThresholdMode.IS)
)


def is_sensor(entity_id: str) -> bool:
    """Return whether an entity is a sensor: only sensors keep statistics."""
    return split_entity_id(entity_id)[0] == SENSOR_DOMAIN


def only_sensors(entity_ids: Iterable[str]) -> set[str]:
    """Return the sensors among entities an area, a device or a label brings.

    A light in the same area has no statistics, and asking it anyway would
    leave the whole target not known.
    """
    return {entity_id for entity_id in entity_ids if is_sensor(entity_id)}


def _named_not_sensors(target: ConfigType) -> list[str]:
    """Return the entities a target names outright that are not sensors.

    An entity registry ID cannot tell its domain here: it is left to what
    the target picks up later.
    """
    return sorted(
        entity_id
        for entity_id in TargetSelection(target).entity_ids
        if valid_entity_id(entity_id) and not is_sensor(entity_id)
    )


def sensors_target(target: ConfigType) -> ConfigType:
    """Validate a condition target: an entity named outright must be a sensor."""
    if not_sensors := _named_not_sensors(target):
        message = (
            "Value history only looks at sensors, which keep statistics: "
            f"{', '.join(not_sensors)} is not one"
        )
        raise vol.Invalid(message, path=[ATTR_ENTITY_ID])
    return target


def refuse_named_not_sensors(target: ConfigType) -> None:
    """Refuse an action that names an entity outright that is not a sensor."""
    if not_sensors := _named_not_sensors(target):
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="value_history_not_a_sensor",
            translation_placeholders={"entity_id": ", ".join(not_sensors)},
        )


def threshold(value: Any) -> dict[str, Any]:
    """Validate the threshold: above, below, between or outside.

    Each bound is a number, or an entity whose state is read as a number
    when the condition is checked.
    """
    return _THRESHOLD_SELECTOR(value)  # type: ignore[no-any-return]


def _bound(hass: HomeAssistant, bound: dict[str, Any]) -> float:
    """Return a bound of the threshold, or raise when it is not a number now."""
    if "number" in bound:
        return float(bound["number"])

    entity_id = bound["entity"]
    state = hass.states.get(entity_id)
    try:
        number = float(state.state)  # type: ignore[union-attr]
    except AttributeError, TypeError, ValueError:
        number = math.nan

    # Python reads "nan" and "inf" as numbers, a threshold cannot use them.
    if not math.isfinite(number):
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="value_history_threshold_not_a_number",
            translation_placeholders={"entity_id": entity_id},
        )
    return number


def threshold_bounds(
    hass: HomeAssistant, config: dict[str, Any]
) -> tuple[float | None, float | None]:
    """Return the bounds of the threshold, now: the lower and the upper one.

    Above has only a lower one, below only an upper one. Raises when an
    entity of the threshold has no number for a state.
    """
    kind = config["type"]
    if kind == NumericThresholdType.ABOVE:
        return _bound(hass, config["value"]), None
    if kind == NumericThresholdType.BELOW:
        return None, _bound(hass, config["value"])
    return _bound(hass, config["value_min"]), _bound(hass, config["value_max"])


def passes_threshold(
    config: dict[str, Any], number: float, bounds: tuple[float | None, float | None]
) -> bool:
    """Return whether a number meets the threshold, the way Home Assistant does.

    Above and below leave the bound itself out, between takes both bounds
    in, outside is the other side of between.
    """
    lower, upper = bounds
    kind = config["type"]
    if kind == NumericThresholdType.ABOVE:
        return number > lower  # type: ignore[operator]
    if kind == NumericThresholdType.BELOW:
        return number < upper  # type: ignore[operator]

    between = lower <= number <= upper  # type: ignore[operator]
    if kind == NumericThresholdType.BETWEEN:
        return between
    return not between
