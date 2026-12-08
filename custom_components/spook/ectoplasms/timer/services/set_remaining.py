"""Spook - Your homie."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.timer import DOMAIN, Timer
from homeassistant.components.timer.const import (
    EVENT_TIMER_CHANGED,
    STATUS_ACTIVE,
    STATUS_PAUSED,
)
from homeassistant.const import ATTR_ENTITY_ID, CONF_MODE, ENTITY_MATCH_ALL
from homeassistant.core import split_entity_id
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.event import async_track_point_in_utc_time
from homeassistant.util import dt as dt_util

from ....const import DOMAIN as SPOOK_DOMAIN
from ....controls.targets import async_ensure_may_control, async_excluded, async_targets
from ....services import AbstractSpookService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall
    from homeassistant.helpers.entity_component import EntityComponent

CONF_REMAINING = "remaining"

MODE_EXACT = "exact"
MODE_AT_LEAST = "at_least"
MODE_AT_MOST = "at_most"


def _whole_seconds(value: Any) -> timedelta:
    """Return the time asked for, in whole seconds, and at least one of them.

    A timer counts in whole seconds: Home Assistant drops the fraction of
    every moment it works with. Zero is no time left at all, which is a
    finished timer, and finishing one is what `timer.finish` is for.
    """
    remaining = cv.time_period(value)
    remaining = timedelta(seconds=int(remaining.total_seconds()))

    if remaining < timedelta(seconds=1):
        msg = "The remaining time must be at least one second"
        raise vol.Invalid(msg)

    return remaining


# Home Assistant's timer has no way in for this. `timer.change` refuses a
# paused timer, and up to Home Assistant 2026.11 a remaining time beyond
# the duration the timer was started with. So this works on the timer
# itself, the way `timer.change` does in Home Assistant 2026.12. All of the
# timer's private parts it touches are in the two functions below, so a
# change to the timer in Home Assistant is fixed here, in one place. A test
# pins every one of them.


def _time_left(timer: Timer, now: datetime) -> timedelta | None:
    """Return how long the timer has left, or None for one that is idle."""
    if timer.state == STATUS_ACTIVE:
        # pylint: disable-next=protected-access
        return timer._end - now  # type: ignore[operator] # noqa: SLF001

    if timer.state == STATUS_PAUSED:
        # pylint: disable-next=protected-access
        return timer._remaining  # noqa: SLF001

    return None


def _set_time_left(timer: Timer, remaining: timedelta, now: datetime) -> None:
    """Have the timer finish once the remaining time is up.

    A paused timer stays paused, with this as the time it resumes from.
    The duration grows along when the remaining time is longer than it:
    the duration is what the timer started at, and a timer cannot have
    more time left than it started with. `timer.change` in Home Assistant
    2026.11 checks the time left against it, and would refuse any change
    after this one otherwise.
    """
    # pylint: disable=protected-access
    timer._remaining = remaining  # noqa: SLF001
    timer._running_duration = max(timer._running_duration, remaining)  # noqa: SLF001

    if timer.state == STATUS_ACTIVE:
        # The moment it was going to finish is gone: otherwise the timer
        # would still finish then, whatever it says it has left.
        if timer._listener is not None:  # noqa: SLF001
            timer._listener()  # noqa: SLF001

        timer._end = now + remaining  # noqa: SLF001
        timer._listener = async_track_point_in_utc_time(  # noqa: SLF001
            timer.hass,
            timer._async_finished,  # noqa: SLF001
            timer._end,  # noqa: SLF001
        )
    # pylint: enable=protected-access


class SpookService(AbstractSpookService):
    """Home Assistant service to set the time a timer has left.

    A plain action that finds its own timers, rather than an entity action.
    Every timer is checked before any of them changes, and an idle timer
    named outright refuses the whole call, while one that came along with
    an area is passed over. An entity action can tell neither: Home
    Assistant hands it the timers one at a time, or all at once with what
    was named taken out of the call.
    """

    domain = DOMAIN
    service = "set_remaining"
    schema = cv.make_entity_service_schema(
        {
            vol.Required(CONF_REMAINING): _whole_seconds,
            vol.Optional(CONF_MODE, default=MODE_EXACT): vol.In(
                [MODE_EXACT, MODE_AT_LEAST, MODE_AT_MOST]
            ),
        }
    )

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call, for all its timers at once."""
        asked: timedelta = call.data[CONF_REMAINING]
        mode: str = call.data[CONF_MODE]

        named, timers = await self._async_timers_aimed_at(call)

        # One moment for all of them, in whole seconds like the timer's own.
        now = dt_util.utcnow().replace(microsecond=0)

        # All of them first: nothing changes until every one has passed.
        changes: list[tuple[Timer, timedelta]] = []
        for timer in timers:
            time_left = _time_left(timer, now)

            # An idle timer has no time left to set. Starting it is what
            # `timer.start` is for: "at most five minutes" starting a timer
            # that was not running is not what anybody asked. One that came
            # along with an area or a label is passed over.
            if time_left is None:
                if timer.entity_id in named:
                    raise ServiceValidationError(
                        translation_domain=SPOOK_DOMAIN,
                        translation_key="timer_set_remaining_idle",
                        translation_placeholders={
                            "entity_id": timer.entity_id,
                        },
                    )
                continue

            remaining = asked
            if mode == MODE_AT_LEAST:
                remaining = max(time_left, asked)
            elif mode == MODE_AT_MOST:
                remaining = min(time_left, asked)

            # Already there: no change to tell anybody about.
            if remaining == time_left:
                continue

            # A duration can be longer than any date goes. Found out here,
            # before a timer has lost the moment it was going to finish.
            try:
                _ = now + remaining
            except OverflowError as err:
                raise ServiceValidationError(
                    translation_domain=SPOOK_DOMAIN,
                    translation_key="timer_set_remaining_too_long",
                    translation_placeholders={
                        "entity_id": timer.entity_id,
                    },
                ) from err

            changes.append((timer, remaining))

        for timer, remaining in changes:
            _set_time_left(timer, remaining, now)

            # Like `timer.change`: a change, not a transition, so the last
            # transition stays what it was. With the caller's context, so
            # the state and the event say who asked for it.
            timer.async_set_context(call.context)
            timer.async_write_ha_state()
            self.hass.bus.async_fire(
                EVENT_TIMER_CHANGED,
                {ATTR_ENTITY_ID: timer.entity_id},
                context=call.context,
            )

    async def _async_timers_aimed_at(
        self, call: ServiceCall
    ) -> tuple[set[str], list[Timer]]:
        """Return the timers named outright, and every timer the call reaches.

        Anything that is not a timer is passed over, as Home Assistant's
        own timer actions do. Who called has to be allowed to control every
        timer reached, before any of them is touched.
        """
        component: EntityComponent[Timer] = self.hass.data[DATA_INSTANCES][DOMAIN]

        if call.data.get(ATTR_ENTITY_ID) == ENTITY_MATCH_ALL:
            named: set[str] = set()
            aimed_at = {
                timer.entity_id for timer in component.entities
            } - async_excluded(self.hass, call)
        else:
            named, everything = async_targets(self.hass, call)
            aimed_at = {
                entity_id
                for entity_id in everything
                if split_entity_id(entity_id)[0] == DOMAIN
            }

        await async_ensure_may_control(self.hass, call, sorted(aimed_at))

        # A timer that is not there right now has no time left to set.
        timers = [
            timer
            for entity_id in sorted(aimed_at)
            if (timer := component.get_entity(entity_id)) is not None
        ]
        return named & aimed_at, timers
