"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.core import SupportsResponse
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.helpers import config_validation as cv
from homeassistant.util import dt as dt_util

from ....const import DOMAIN, LOGGER
from ....controls.targets import async_permission_check
from ....services import AbstractSpookService
from ..forecast import (
    Forecast,
    ForecastNotKnownError,
    Question,
    ask,
    forecast_slots,
    forecast_type_of,
    no_entity,
    no_forecast,
    not_supported,
    units_of,
    weather_window_question,
    window_bounds,
)
from ..forecast_cache import async_fetch_forecast, weather_entity
from ..forecast_forms import (
    CONF_DRY_FOR,
    CONF_TEMPERATURE,
    CONF_WIND,
    CONF_WINDOW,
    TEMPERATURE_UNITS,
    WIND_UNITS,
    async_readable_weather_targets,
    dry_for,
    threshold,
    window,
)

if TYPE_CHECKING:
    from collections.abc import Mapping
    from datetime import datetime

    from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse


def _is_filled_in(bound: Any) -> bool:
    """Return whether a bound of a threshold has a number or an entity."""
    return isinstance(bound, dict) and ("number" in bound or "entity" in bound)


def _threshold_entities(data: Mapping[str, Any]) -> set[str]:
    """Return the entities the temperature and wind thresholds read."""
    return {
        bound["entity"]
        for key in (CONF_TEMPERATURE, CONF_WIND)
        if isinstance(threshold_config := data.get(key), dict)
        for bound in (
            threshold_config.get(name) for name in ("value", "value_min", "value_max")
        )
        if isinstance(bound, dict) and "entity" in bound
    }


async def _async_refuse_unreadable_thresholds(
    hass: HomeAssistant, call: ServiceCall
) -> None:
    """Refuse a threshold entity the caller may not read.

    The response says where the stretch starts, so asking it again and again
    with other numbers next to the entity tells what the entity holds.
    """
    if (may_read := await async_permission_check(hass, call)) is None:
        return

    for entity_id in sorted(_threshold_entities(call.data)):
        if not may_read(entity_id, POLICY_READ):
            raise Unauthorized(
                context=call.context,
                entity_id=entity_id,
                permission=POLICY_READ,
            )


def _without_unfilled_thresholds(data: Any) -> Any:
    """Leave out a temperature or wind threshold without a number in it.

    The Actions tool sends the threshold as soon as its unit is picked, with
    no number yet: that is a temperature or wind nobody asked for, not a
    broken one.
    """
    if not isinstance(data, dict):
        return data

    return {
        key: value
        for key, value in data.items()
        if key not in (CONF_TEMPERATURE, CONF_WIND)
        or not isinstance(value, dict)
        or any(
            _is_filled_in(value.get(bound))
            for bound in ("value", "value_min", "value_max")
        )
    }


class SpookService(AbstractSpookService):
    """Spook action that finds a weather window in the forecast.

    For each weather entity: the first stretch in the window that stays dry
    for long enough, within the temperature and wind given. Its start, and
    its end, which can be later than long enough. An action can wait, so it
    asks each weather entity for its forecast directly. Who may read what
    goes the way of the history actions: a weather entity named outright
    that the caller may not read refuses the call, one that only comes along
    with an area, a device or a label is left out.
    """

    domain = DOMAIN
    service = "find_weather_window"
    supports_response = SupportsResponse.ONLY
    schema = vol.All(
        _without_unfilled_thresholds,
        cv.make_entity_service_schema(
            {
                vol.Required(CONF_WINDOW): window,
                vol.Required(CONF_DRY_FOR): dry_for,
                vol.Optional(CONF_TEMPERATURE): threshold(TEMPERATURE_UNITS),
                vol.Optional(CONF_WIND): threshold(WIND_UNITS),
            }
        ),
    )

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Find the weather window, for each weather entity."""
        entity_ids = await async_readable_weather_targets(self.hass, call)
        await _async_refuse_unreadable_thresholds(self.hass, call)
        question = weather_window_question(self.hass, call.data)

        now = dt_util.utcnow()
        bounds = window_bounds(call.data[CONF_WINDOW], now)
        return {
            "window_start": dt_util.as_local(bounds.start).isoformat(
                timespec="seconds"
            ),
            "window_end": dt_util.as_local(bounds.end).isoformat(timespec="seconds"),
            "entities": {
                entity_id: await self._async_find(
                    entity_id, question, call.data[CONF_WINDOW], now
                )
                for entity_id in sorted(entity_ids)
            },
        }

    async def _async_find(
        self,
        entity_id: str,
        question: Question,
        window_config: Mapping[str, Any],
        now: datetime,
    ) -> dict[str, Any]:
        """Return the weather window of one weather entity, or why it is not known."""
        try:
            forecast = await self._async_forecast(entity_id)
        except ForecastNotKnownError as err:
            return {"error": str(err)}

        try:
            answer = ask(question, forecast, window_config, now)
        except ForecastNotKnownError as err:
            return {"forecast_type": forecast.forecast_type, "error": str(err)}

        if not answer.expected or answer.at is None or answer.end is None:
            nothing = HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="forecast_no_weather_window",
            )
            return {
                "forecast_type": forecast.forecast_type,
                "start": None,
                "end": None,
                "reason": str(nothing),
            }

        return {
            "forecast_type": forecast.forecast_type,
            "start": dt_util.as_local(answer.at).isoformat(),
            "end": dt_util.as_local(answer.end).isoformat(),
        }

    async def _async_forecast(self, entity_id: str) -> Forecast:
        """Ask a weather entity for its forecast, or raise why there is none."""
        weather = weather_entity(self.hass, entity_id)
        state = self.hass.states.get(entity_id)
        if weather is None or state is None:
            raise no_entity()

        if (forecast_type := forecast_type_of(weather.supported_features)) is None:
            raise not_supported()

        try:
            forecast = await async_fetch_forecast(weather, forecast_type)
        # A weather platform can fail in any way; that one entity is not
        # known then, the others still are.
        except Exception as err:  # pylint: disable=broad-exception-caught  # noqa: BLE001
            LOGGER.debug("Could not get the forecast of %s: %s", entity_id, err)
            forecast = None

        if forecast is None:
            raise no_forecast()

        # Read again now: the units could have changed while it was asked,
        # and the forecast is in the units of the moment it came back.
        if (state := self.hass.states.get(entity_id)) is None:
            raise no_entity()
        return Forecast(
            entity_id,
            forecast_type,
            forecast_slots(forecast, forecast_type),
            units_of(state.attributes),
        )
