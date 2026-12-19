"""Spook - Your homie.

The forms of the value history condition and action: what to take from the
window, what to compare it with and the threshold it has to meet. The window
is the one of the History conditions, see `history_forms.py`. The numbers
themselves are read in `recorder_database/value_history.py`.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.selector import (
    NumericThresholdMode,
    NumericThresholdSelector,
    NumericThresholdSelectorConfig,
    NumericThresholdType,
)

from ...const import DOMAIN

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

CONF_STATISTIC: Final = "statistic"
CONF_COMPARED_TO: Final = "compared_to"
CONF_THRESHOLD: Final = "threshold"

_THRESHOLD_SELECTOR = NumericThresholdSelector(
    NumericThresholdSelectorConfig(mode=NumericThresholdMode.IS)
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
        return float(state.state)  # type: ignore[union-attr]
    except AttributeError, TypeError, ValueError:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="value_history_threshold_not_a_number",
            translation_placeholders={"entity_id": entity_id},
        ) from None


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
