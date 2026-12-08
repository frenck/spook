"""Spook - Your homie."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Final

import voluptuous as vol

from homeassistant.components.filter.const import (
    CONF_FILTER_LOWER_BOUND,
    CONF_FILTER_NAME,
    CONF_FILTER_PRECISION,
    CONF_FILTER_RADIUS,
    CONF_FILTER_TIME_CONSTANT,
    CONF_FILTER_UPPER_BOUND,
    CONF_FILTER_WINDOW_SIZE,
    DOMAIN as FILTER_DOMAIN,
    FILTER_NAME_LOWPASS,
    FILTER_NAME_OUTLIER,
    FILTER_NAME_RANGE,
    FILTER_NAME_THROTTLE,
    FILTER_NAME_TIME_SMA,
    FILTER_NAME_TIME_THROTTLE,
)
from homeassistant.exceptions import ServiceValidationError

from ....const import DOMAIN
from ....ui_helpers.options import (
    DURATION,
    AbstractSpookHelperOptionsService,
    HelperOption,
)

# The settings each kind of filter has, as its options dialog asks them.
_SETTINGS: Final = {
    FILTER_NAME_LOWPASS: {
        CONF_FILTER_WINDOW_SIZE,
        CONF_FILTER_TIME_CONSTANT,
        CONF_FILTER_PRECISION,
    },
    FILTER_NAME_OUTLIER: {
        CONF_FILTER_WINDOW_SIZE,
        CONF_FILTER_RADIUS,
        CONF_FILTER_PRECISION,
    },
    FILTER_NAME_RANGE: {
        CONF_FILTER_LOWER_BOUND,
        CONF_FILTER_UPPER_BOUND,
        CONF_FILTER_PRECISION,
    },
    FILTER_NAME_THROTTLE: {CONF_FILTER_WINDOW_SIZE, CONF_FILTER_PRECISION},
    FILTER_NAME_TIME_SMA: {CONF_FILTER_WINDOW_SIZE, CONF_FILTER_PRECISION},
    FILTER_NAME_TIME_THROTTLE: {CONF_FILTER_WINDOW_SIZE, CONF_FILTER_PRECISION},
}

# The kinds whose window is a duration. The others count samples.
_WINDOW_IN_TIME: Final = {FILTER_NAME_TIME_SMA, FILTER_NAME_TIME_THROTTLE}

# A whole number from one: a window of no samples leaves nothing to filter
# with, and a low-pass filter divides by its time constant.
_AT_LEAST_ONE = vol.All(vol.Coerce(int), vol.Range(min=1))

# The dialog takes no bound below 0, even though a filter in YAML does.
_BOUND = vol.All(
    vol.Coerce(float),
    vol.Range(min=0, msg="the options of a filter take no bound below 0"),
)


def _longer_than_nothing(value: dict[str, float]) -> dict[str, float]:
    """Refuse a window of no time.

    The dialog takes it, and a moving average over no time then fails on
    every new value: it divides by the length of its window.
    """
    if not any(value.values()):
        msg = "a window of no time leaves nothing to filter with"
        raise vol.Invalid(msg)
    return value


def _window_size(value: Any) -> int | dict[str, float]:
    """Return a window the way the dialog stores it.

    A number is a number of samples. Anything else is a duration, like
    "00:05:00" or {"minutes": 5}: a string of digits counts as seconds,
    the way Home Assistant reads durations.
    """
    if isinstance(value, int | float):
        return _AT_LEAST_ONE(value)
    return vol.All(DURATION, _longer_than_nothing)(value)


def _not_there(
    entity_id: str, kind: str, settings: list[str]
) -> ServiceValidationError:
    """Return the error for settings a filter of this kind does not have."""
    return ServiceValidationError(
        translation_domain=DOMAIN,
        translation_key="filter_setting_not_there",
        translation_placeholders={
            "entity_id": entity_id,
            "filter": kind,
            "settings": ", ".join(settings),
        },
    )


def _window_of_another_shape(entity_id: str, kind: str) -> ServiceValidationError:
    """Return the error for a window that does not fit this kind of filter."""
    return ServiceValidationError(
        translation_domain=DOMAIN,
        translation_key=(
            "filter_window_is_a_duration"
            if kind in _WINDOW_IN_TIME
            else "filter_window_is_samples"
        ),
        translation_placeholders={"entity_id": entity_id, "filter": kind},
    )


class SpookService(AbstractSpookHelperOptionsService):
    """Filter service to change the settings of its sensors.

    What the options dialog of a filter sensor changes, from an
    automation. Which settings a filter has depends on its kind, the one
    thing its dialog does not change: a low-pass filter has no radius, a
    range filter no window.
    """

    domain = FILTER_DOMAIN
    service = "set_options"
    fields = {
        "window_size": HelperOption(CONF_FILTER_WINDOW_SIZE, _window_size),
        "radius": HelperOption(
            CONF_FILTER_RADIUS, vol.All(vol.Coerce(float), vol.Range(min=0))
        ),
        "time_constant": HelperOption(CONF_FILTER_TIME_CONSTANT, _AT_LEAST_ONE),
        "lower_bound": HelperOption(CONF_FILTER_LOWER_BOUND, _BOUND, clearable=True),
        "upper_bound": HelperOption(CONF_FILTER_UPPER_BOUND, _BOUND, clearable=True),
        "precision": HelperOption(
            CONF_FILTER_PRECISION, vol.All(vol.Coerce(int), vol.Range(min=0))
        ),
    }

    def _check_given(
        self, entity_id: str, current: Mapping[str, Any], given: Mapping[str, Any]
    ) -> None:
        """Refuse what this kind of filter does not have, or not in this shape."""
        kind = current[CONF_FILTER_NAME]
        if missing := sorted(set(given) - _SETTINGS.get(kind, set())):
            raise _not_there(entity_id, kind, missing)

        window = given.get(CONF_FILTER_WINDOW_SIZE)
        if window is not None and isinstance(window, Mapping) != (
            kind in _WINDOW_IN_TIME
        ):
            raise _window_of_another_shape(entity_id, kind)

    def _check(self, entity_id: str, settings: Mapping[str, Any]) -> None:
        """Refuse a lower bound above the upper bound.

        The dialog lets it through, but the filter checks the upper bound
        first: anything above it becomes the upper bound, anything else the
        lower bound. Only those two values would ever come out.
        """
        lower = settings.get(CONF_FILTER_LOWER_BOUND)
        upper = settings.get(CONF_FILTER_UPPER_BOUND)
        if lower is not None and upper is not None and lower > upper:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="filter_lower_bound_above_upper",
                translation_placeholders={
                    "entity_id": entity_id,
                    "lower_bound": f"{lower:g}",
                    "upper_bound": f"{upper:g}",
                },
            )
