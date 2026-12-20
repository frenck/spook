"""Spook - Your homie. The forecast of a weather entity, kept in memory.

Conditions in Home Assistant are asked without waiting: only their setup
can wait. So a Weather expected condition cannot ask the weather entity for
its forecast when it is checked. The forecast is kept here, one per weather
entity, shared by every trigger and condition that asks about it, and let
go when the last of them is unloaded.

It follows the weather entity the way the frontend's forecast card does:
it subscribes to the forecast the entity pushes. Subscribing does not
fetch, so the first forecast is asked for once. A few platforms never push;
for those the forecast is asked for again when the weather entity's state
changes and the one in memory is half an hour old. That call reads the
integration's own data, it does not go out to the weather service.

The forecast is the finest one the entity has: hourly, then twice daily,
then daily. It comes in the units the weather entity shows its state in,
and those units are kept with it: a change of units in the settings of the
entity does not push a forecast, so it is asked for again.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import timedelta
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.weather import DATA_COMPONENT
from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ...const import LOGGER
from .forecast import (
    Forecast,
    Slot,
    forecast_slots,
    forecast_type_of,
    no_entity,
    no_forecast,
    not_supported,
    units_of,
)

if TYPE_CHECKING:
    from collections.abc import Callable
    from datetime import datetime

    from homeassistant.components.weather import WeatherEntity
    from homeassistant.core import Event, EventStateChangedData

# How long a condition's setup waits for the first forecast. The automation
# is not held up longer than this; until the forecast is in, the condition
# says it does not know yet.
SETUP_WAITS: Final = 10

# How old the forecast in memory may get before a state change of the
# weather entity asks for it again. Only platforms that do not push ever
# get there.
ASK_AGAIN_AFTER: Final = timedelta(minutes=30)

DATA_FORECASTS: HassKey[dict[str, ForecastEntry]] = HassKey("spook_weather_forecasts")


def weather_entity(hass: HomeAssistant, entity_id: str) -> WeatherEntity | None:
    """Return the weather entity object of an entity ID, if it is loaded."""
    if (component := hass.data.get(DATA_COMPONENT)) is None:
        return None
    return component.get_entity(entity_id)


async def async_fetch_forecast(
    weather: WeatherEntity, forecast_type: str
) -> list[dict[str, Any]] | None:
    """Ask a weather entity for its forecast, in the units of its state.

    The entity gives its forecast in its native units and converts it for
    what it pushes. Converted the same way here, so a forecast asked for and
    a forecast pushed are alike. Home Assistant's own get forecasts action
    does it like this too.
    """
    native = await getattr(weather, f"async_forecast_{forecast_type}")()
    if native is None:
        return None
    # pylint: disable-next=protected-access
    return weather._convert_forecast(native)  # type: ignore[return-value]  # noqa: SLF001


@dataclass(slots=True, eq=False)
class ForecastEntry:  # pylint: disable=too-many-instance-attributes
    """The forecast of one weather entity, and who uses it."""

    hass: HomeAssistant
    entity_id: str
    users: set[object] = field(default_factory=set)
    # Called when a different forecast comes in, or the entity comes or goes.
    listeners: list[Callable[[], None]] = field(default_factory=list)
    # The entity object followed, and the forecast type it gives.
    weather: WeatherEntity | None = None
    forecast_type: str | None = None
    # The forecast as it came in, its slots, and the units it came in.
    # `None` until one is in.
    received: list[dict[str, Any]] | None = None
    slots: tuple[Slot, ...] | None = None
    units: dict[str, str | None] = field(default_factory=dict)
    # Counts the pushes, so a fetch knows a newer forecast came in meanwhile.
    pushes: int = 0
    received_at: datetime | None = None
    asked_at: datetime | None = None
    fetching: asyncio.Task[None] | None = None
    unsubscribe_push: CALLBACK_TYPE | None = None
    stop_following_state: CALLBACK_TYPE | None = None

    @callback
    def async_start(self) -> None:
        """Follow the weather entity, and get its first forecast."""
        self.stop_following_state = async_track_state_change_event(
            self.hass, [self.entity_id], self._async_state_changed
        )
        self._async_follow()

    @callback
    def async_stop(self) -> None:
        """Stop following the weather entity."""
        if self.stop_following_state is not None:
            self.stop_following_state()
            self.stop_following_state = None
        self._async_unsubscribe()
        self._async_cancel_fetch()
        self.listeners.clear()

    @callback
    def async_listen(self, listener: Callable[[], None]) -> CALLBACK_TYPE:
        """Call a listener when the forecast changes; returns what stops it."""
        self.listeners.append(listener)

        @callback
        def _async_stop_listening() -> None:
            if listener in self.listeners:
                self.listeners.remove(listener)

        return _async_stop_listening

    async def async_wait_for_first(self) -> None:
        """Wait a while for the first forecast to come in."""
        if self.received is not None:
            return
        if (fetching := self.fetching) is None or fetching.done():
            return
        # Waited for rather than awaited: the fetch belongs to the entry, not
        # to whoever happens to wait for it.
        await asyncio.wait({fetching}, timeout=SETUP_WAITS)

    @callback
    def async_forecast(self) -> Forecast:
        """Return the forecast to ask, or raise why there is none."""
        state = self.hass.states.get(self.entity_id)
        if self.weather is None or state is None:
            raise no_entity()
        if self.forecast_type is None:
            raise not_supported()
        if self.slots is None:
            raise no_forecast()

        return Forecast(self.entity_id, self.forecast_type, self.slots, self.units)

    @callback
    def _async_follow(self) -> None:
        """Subscribe to the weather entity object there is now.

        A reload of its integration makes a new object, which knows nothing
        of the subscription to the old one.
        """
        weather = weather_entity(self.hass, self.entity_id)
        if weather is self.weather:
            return

        self._async_unsubscribe()
        # What the old object is still busy with is not the new one's
        # forecast, and would keep the new one from being asked.
        self._async_cancel_fetch()
        previous_type = self.forecast_type
        self.weather = weather
        self.forecast_type = None
        if weather is None:
            # Gone: what it said before is not its forecast any more.
            self._async_keep(None)
            return

        self.forecast_type = forecast_type_of(weather.supported_features)
        if self.forecast_type is None:
            self._async_keep(None)
            return

        # Another kind of forecast now: the slots of the old one do not fit.
        if self.forecast_type != previous_type:
            self._async_keep(None)

        self.unsubscribe_push = weather.async_subscribe_forecast(
            self.forecast_type,  # type: ignore[arg-type]
            self._async_pushed,
        )
        self.async_ask()

    @callback
    def _async_unsubscribe(self) -> None:
        """Let go of the subscription to the forecast."""
        if self.unsubscribe_push is not None:
            self.unsubscribe_push()
            self.unsubscribe_push = None

    @callback
    def _async_cancel_fetch(self) -> None:
        """Stop asking for the forecast, if that is still going on."""
        if self.fetching is not None and not self.fetching.done():
            self.fetching.cancel()
        self.fetching = None

    @callback
    def _async_state_changed(self, event: Event[EventStateChangedData]) -> None:
        """Follow a new entity object, or ask again for a forecast that is behind."""
        self._async_follow()
        if self.weather is None or self.forecast_type is None:
            return

        # Other units in the settings: the forecast in memory is in the old
        # ones, and nothing pushes it in the new ones.
        state = event.data["new_state"]
        units_changed = (
            self.received is not None
            and state is not None
            and units_of(state.attributes) != self.units
        )

        now = dt_util.utcnow()
        old = self.received_at is None or now - self.received_at >= ASK_AGAIN_AFTER
        asked_long_ago = self.asked_at is None or now - self.asked_at >= ASK_AGAIN_AFTER
        if units_changed or (old and asked_long_ago):
            self.async_ask()

    @callback
    def async_ask(self) -> None:
        """Ask the weather entity for its forecast, in the background."""
        if self.fetching is not None and not self.fetching.done():
            return
        if self.weather is None or self.forecast_type is None:
            return

        self.asked_at = dt_util.utcnow()
        self.fetching = self.hass.async_create_background_task(
            self._async_fetch(self.weather, self.forecast_type, self.pushes),
            f"Spook asks {self.entity_id} for its forecast",
            eager_start=True,
        )

    async def _async_fetch(
        self, weather: WeatherEntity, forecast_type: str, pushes: int
    ) -> None:
        """Get the forecast of the weather entity, and keep it."""
        try:
            forecast = await async_fetch_forecast(weather, forecast_type)
        # A weather platform can fail in any way; that is no reason for
        # Spook to fail with it. Not known until the next forecast.
        except Exception as err:  # pylint: disable=broad-exception-caught  # noqa: BLE001
            LOGGER.debug("Could not get the forecast of %s: %s", self.entity_id, err)
            return

        # Followed another entity object meanwhile: this one is not it.
        if weather is not self.weather:
            return
        # Pushed meanwhile: what the entity pushed is newer than this.
        if pushes != self.pushes:
            return
        self._async_keep(forecast)

    @callback
    def _async_pushed(self, forecast: list[Any] | None) -> None:
        """Keep a forecast the weather entity pushed."""
        self.pushes += 1
        self._async_keep(forecast)

    @callback
    def _async_keep(self, forecast: list[Any] | None) -> None:
        """Keep a forecast, and tell the listeners when it is a different one.

        Platforms push the same forecast again on every update of their
        data; nothing changed then.
        """
        units: dict[str, str | None] = {}
        if forecast is not None:
            self.received_at = dt_util.utcnow()
            # Read right after the forecast was converted, nothing awaited in
            # between: these are the units it was converted to.
            if (state := self.hass.states.get(self.entity_id)) is not None:
                units = units_of(state.attributes)
        if forecast == self.received and units == self.units:
            return

        self.received = forecast
        self.units = units
        self.slots = (
            None
            if forecast is None or self.forecast_type is None
            else forecast_slots(forecast, self.forecast_type)
        )
        for listener in list(self.listeners):
            listener()


@callback
def async_use_forecast(
    hass: HomeAssistant, entity_id: str
) -> tuple[ForecastEntry, CALLBACK_TYPE]:
    """Get the shared forecast of a weather entity.

    Returns the entry and what to call to let it go. The first forecast is
    on its way then; `async_wait_for_first` waits for it.
    """
    entries = hass.data.setdefault(DATA_FORECASTS, {})
    if (entry := entries.get(entity_id)) is None:
        entry = entries[entity_id] = ForecastEntry(hass, entity_id)
        entry.async_start()

    user = object()
    entry.users.add(user)

    @callback
    def _async_release() -> None:
        entry.users.discard(user)
        if entry.users:
            return
        entry.async_stop()
        if entries.get(entity_id) is entry:
            del entries[entity_id]
        if not entries and hass.data.get(DATA_FORECASTS) is entries:
            del hass.data[DATA_FORECASTS]

    return entry, _async_release
