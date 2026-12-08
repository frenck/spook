"""Spook - Your homie. Fading something from where it is to somewhere else, in steps.

The part every fade shares: when the steps go, how a fade tells its own
steps apart from somebody else's hand, and one fade per entity at most.
What a level is, how a step is worked out and sent, and what counts as on
course is up to the domain doing the fading.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
import asyncio
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.components.group import DOMAIN as GROUP_DOMAIN
from homeassistant.const import STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.core import callback, split_entity_id
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.event import (
    async_track_point_in_utc_time,
    async_track_state_change_event,
)
from homeassistant.util import dt as dt_util

from ..const import LOGGER
from .targets import async_ensure_may_control, async_named_as_given, async_targets

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable
    from datetime import datetime

    from homeassistant.core import (
        CALLBACK_TYPE,
        Context,
        Event,
        HomeAssistant,
        ServiceCall,
        State,
    )
    from homeassistant.helpers.event import EventStateChangedData
    from homeassistant.util.hass_dict import HassKey

# Neither says where something is, so there is nothing left to fade from.
AWAY = (STATE_UNAVAILABLE, STATE_UNKNOWN)


def within(value: float | None, ends: Iterable[float | None], slack: float) -> bool:
    """Return whether a value lies between the ends, give or take the slack.

    With no ends known, only not knowing either fits.
    """
    known = [end for end in ends if end is not None]
    if not known:
        return value is None

    return value is not None and min(known) - slack <= value <= max(known) + slack


# One fade is one entity's whole journey: where it is going, how far along it
# is and how it is told apart from somebody else's hand. Folding those into
# smaller bags would only move the count around.
class Fade[LevelsT](ABC):  # pylint: disable=too-many-instance-attributes
    """One entity on its way from where it was to where it is going."""

    #: The domain whose actions take the steps.
    domain: str

    #: What the entity was told before the latest step, and with it. One on
    #: its way from the one to the other is still on course. Set by the
    #: domain, from where the entity says it is.
    _previous: LevelsT
    _sent: LevelsT

    #: Where the entity counts as being: what it said on Spook's own steps.
    _reported: LevelsT

    def __init__(  # noqa: PLR0913  # pylint: disable=too-many-arguments
        self,
        hass: HomeAssistant,
        state: State,
        target: LevelsT,
        *,
        duration: timedelta,
        interval: float,
        context: Context,
        done: Callable[[Fade[LevelsT]], None],
    ) -> None:
        """Work out when the steps go, nothing sent yet."""
        self._hass = hass
        self.entity_id = state.entity_id
        self._target = target
        self._context = context
        self._done = done

        # As many steps as fit at one per interval, spread evenly, so the
        # last one comes exactly when it should.
        seconds = duration.total_seconds()
        self._interval = timedelta(seconds=interval)
        self._steps = max(1, int(seconds // interval))
        self._spacing = seconds / self._steps
        self._started = dt_util.utcnow()
        self._step = 0
        self._sent_at = self._started

        # Which step was sent last, and which one the entity last said where
        # it is on. Where it said it was on an older step is no help: on its
        # way since, it could be anywhere between there and the latest.
        self._sent_step = 0
        self._reported_step = 0

        # How long before the end of its spacing a step is sent. Nothing, so
        # it lands right then, unless the domain takes its time over a step.
        self._lead: float = 0

        # The fade this one took over from, until this one sends a step.
        self._replaced: Fade[LevelsT] | None = None

        self._moving = False
        self._settled = asyncio.Event()
        self._settled.set()
        self._stopped = False
        self._unsub_timer: CALLBACK_TYPE | None = None
        self._unsub_state: CALLBACK_TYPE | None = None

    @abstractmethod
    def _levels_at(self, step: int) -> LevelsT:
        """Return where the entity should be after a step, the last on the target."""

    @abstractmethod
    async def _async_send(self, levels: LevelsT) -> None:
        """Move the entity to the levels of a step, through `_async_call`."""

    @abstractmethod
    def _reported_by(self, state: State) -> LevelsT:
        """Return where an entity says it is."""

    @abstractmethod
    def _async_on_course(self, state: State) -> bool:
        """Return whether a report by somebody else has the entity on course."""

    @callback
    def _reported_on_latest_step(self) -> bool:
        """Return whether the entity said where it is on the latest step sent.

        Only then does it count for what the fade is moving. An entity that
        only reports after Spook's call is done never says so on a step, and
        the start of the fade, kept as where it is, would let a hand putting
        it back there pass as on course.
        """
        return self._reported_step == self._sent_step

    @callback
    def _async_on_course_for_replaced(self, state: State) -> bool:
        """Return whether a report is on course for the fade this one took over from.

        Until this fade sends a step, the one it took over from can still be
        heard from: an entity that says where it is late says where the old
        fade put it after this one read where it was.
        """
        return self._replaced is not None and self._replaced._async_on_course(state)  # noqa: SLF001  # pylint: disable=protected-access

    @callback
    def _gone(self, state: State) -> bool:
        """Return whether an entity no longer says where it is."""
        return state.state in AWAY

    @callback
    def async_start(self, replaced: Fade[LevelsT] | None = None) -> None:
        """Start watching, and send the first step when it is due."""
        # One that never sent a step has nothing of its own to be heard from,
        # so what it took over from goes on in its place. What this one keeps
        # is then always a fade that sent a step, or nothing: a fade asked
        # for again and again on an entity already where it goes does not
        # pile up every one before it.
        while replaced is not None and replaced._sent_step == 0:  # noqa: SLF001  # pylint: disable=protected-access
            replaced = replaced._replaced  # noqa: SLF001  # pylint: disable=protected-access
        self._replaced = replaced
        self._unsub_state = async_track_state_change_event(
            self._hass, [self.entity_id], self._async_changed
        )

        if (first := self._spacing - self._lead) > 0:
            self._unsub_timer = async_track_point_in_utc_time(
                self._hass,
                self._async_due,
                self._started + timedelta(seconds=first),
            )
            return

        self._hass.async_create_task(
            self._async_next_step(), f"Spook fading {self.entity_id}"
        )

    async def async_settled(self) -> None:
        """Wait for a step on its way to have landed."""
        await self._settled.wait()

    @callback
    def async_is_settled(self) -> bool:
        """Return whether no step of this fade is on its way."""
        return self._settled.is_set()

    @callback
    def async_stop(self) -> None:
        """Stop where it is. A step on its way still lands, nothing after it."""
        if self._stopped:
            return

        self._stopped = True

        if self._unsub_timer is not None:
            self._unsub_timer()
            self._unsub_timer = None

        if self._unsub_state is not None:
            self._unsub_state()
            self._unsub_state = None

        self._done(self)

    async def _async_due(self, _now: datetime) -> None:
        """Take the step that came due."""
        self._unsub_timer = None
        await self._async_next_step()

    async def _async_next_step(self) -> None:
        """Send the next step, if it changes anything, and wait for the one after."""
        self._step += 1
        levels = self._levels_at(self._step)

        if levels != self._sent:
            self._previous, self._sent = self._sent, levels
            self._sent_at = dt_util.utcnow()
            self._sent_step = self._step
            # From here on the entity is on this fade's way, not the old one's.
            self._replaced = None
            try:
                await self._async_take(levels)
            except HomeAssistantError as err:
                LOGGER.warning(
                    "Spook stopped fading %s, it did not take a step: %s",
                    self.entity_id,
                    err,
                )
                self.async_stop()
                return

        if self._stopped:
            # Stopped while the step was on its way.
            return

        if self._step == self._steps:
            self.async_stop()
            return

        # Counted from the start rather than from the step before, so an
        # entity that is slow to answer does not stretch the whole fade.
        # Never closer to the last one sent than the interval, though: one
        # that took its time over a step is not sent the next two in a row.
        self._unsub_timer = async_track_point_in_utc_time(
            self._hass,
            self._async_due,
            max(
                self._started
                + timedelta(seconds=self._spacing * (self._step + 1) - self._lead),
                self._sent_at + self._interval,
            ),
        )

    async def _async_take(self, levels: LevelsT) -> None:
        """Send a step, marked as under way until it has landed."""
        # Marked while it is under way, so the state it writes is read as this
        # step. The context alone cannot say it: the caller's script carries
        # the same one into whatever it does next, an entity it changes by
        # hand included. Settled only once the whole step is, so a fade
        # taking over does not start between its calls.
        self._moving = True
        self._settled.clear()
        try:
            await self._async_send(levels)
        finally:
            self._moving = False
            self._settled.set()

    async def _async_call(self, service: str, data: dict[str, Any]) -> None:
        """Send one call of a step, with the caller's context, as the caller would."""
        # Stopped halfway, the rest of the step is not Spook's to send.
        if self._stopped:
            return

        await self._hass.services.async_call(
            self.domain,
            service,
            data,
            blocking=True,
            context=self._context,
        )

    @callback
    def _async_changed(self, event: Event[EventStateChangedData]) -> None:
        """Stop when somebody else moves the entity, or it goes away."""
        new_state = event.data["new_state"]

        # Checked before whose doing it was: an entity that drops off while
        # it is being told a step has nowhere to go from there either.
        if new_state is None or self._gone(new_state):
            LOGGER.debug("Spook stopped fading %s, it went away", self.entity_id)
            self.async_stop()
            return

        # Only Spook's own steps move where the entity counts as being. A
        # report that is merely on course leaves it be: taken as the new
        # reference, a hand turning it up a little at a time would never
        # be more than a rounding away from the last report.
        if self._moving and event.context.id == self._context.id:
            self._reported = self._reported_by(new_state)
            self._reported_step = self._sent_step
            return

        # Nothing the fade tracks moved: the next song, or being muted. That
        # is nobody's hand, whatever the steps did meanwhile. A player that
        # rounds two steps to the same volume never says it took them, so
        # the steps can be well past what it last said. Checked after Spook's
        # own steps, so one that changes nothing still counts as said.
        old_state = event.data["old_state"]
        if (
            old_state is not None
            and not self._gone(old_state)
            and self._reported_by(old_state) == self._reported_by(new_state)
        ):
            return

        if self._async_on_course(new_state):
            return

        if self._async_on_course_for_replaced(new_state):
            return

        LOGGER.debug("Spook stopped fading %s, somebody else moved it", self.entity_id)
        self.async_stop()


class Fades[LevelsT]:
    """The fades running in one domain, one per entity at most."""

    def __init__(self, hass: HomeAssistant, fade: type[Fade[LevelsT]]) -> None:
        """Nothing fading yet."""
        self._hass = hass
        self._fade = fade
        self._fades: dict[str, Fade[LevelsT]] = {}
        # Fades stopped with a step still on its way: the entity is not done
        # moving for them yet, and the next fade has to wait for it.
        self._landing: dict[str, Fade[LevelsT]] = {}
        # One count per entity of who asked for it last. A request that
        # waited for a step to land and finds a newer one since gives way.
        self._asked: dict[str, int] = {}
        self._unloaded = False

    @callback
    def async_ask(self, entity_id: str) -> int:
        """Take a turn for an entity, in front of every request before it."""
        self._asked[entity_id] = turn = self._asked.get(entity_id, 0) + 1
        return turn

    @callback
    def async_has_turn(self, entity_id: str, turn: int) -> bool:
        """Return whether a request is still the latest for an entity, and may go.

        Not once the fades are unloaded either: Spook went away while it was
        waiting, and a fade started now would have nothing left to stop it.
        """
        return not self._unloaded and self._asked.get(entity_id) == turn

    async def async_take_over(
        self,
        entity_ids: Iterable[str],
        ready: Callable[[str], tuple[State, LevelsT] | None],
        *,
        duration: timedelta,
        interval: float,
        context: Context,
    ) -> None:
        """Fade entities in place of the fades they have, each on its own time.

        Every turn is taken up front, so a request after this one wins on
        every entity it shares. Then each entity waits for its own old step
        to land, and none waits for another: one slow entity is no reason for
        the old fade on the next one to keep going.

        Once an entity is free, `ready` says where it is and where it goes,
        or nothing when it can no longer fade.
        """
        turns = {entity_id: self.async_ask(entity_id) for entity_id in entity_ids}

        async def _async_take_over_one(entity_id: str, turn: int) -> None:
            # Asked for since, by somebody newer: theirs to stop, not ours.
            if not self.async_has_turn(entity_id, turn):
                return

            # Read where the entity is only after the old step landed.
            # Somebody asking for it meanwhile, or Spook going away, has the
            # last word.
            replaced = await self._async_stop_and_settle(entity_id)
            if not self.async_has_turn(entity_id, turn):
                return

            if (fading := ready(entity_id)) is None:
                return

            state, target = fading
            self.async_stop(entity_id)
            fade = self._fades[entity_id] = self._fade(
                self._hass,
                state,
                target,
                duration=duration,
                interval=interval,
                context=context,
                done=self._async_done,
            )
            fade.async_start(replaced)

        await asyncio.gather(
            *(
                _async_take_over_one(entity_id, turn)
                for entity_id, turn in turns.items()
            )
        )

    async def _async_stop_and_settle(self, entity_id: str) -> Fade[LevelsT] | None:
        """Stop the fade on an entity, wait for its step on the way, return it.

        Before a new fade reads where the entity is: the old step landing
        after that, in a context of its own and somewhere off the new course,
        would read as somebody else moving it and stop the new fade. One
        stopped earlier, by its stop action say, counts the same.
        """
        replaced = self._fades.get(entity_id) or self._landing.get(entity_id)

        if (fade := self._fades.get(entity_id)) is not None:
            fade.async_stop()

        if (landing := self._landing.get(entity_id)) is not None:
            await landing.async_settled()

        return replaced

    @callback
    def async_stop(self, entity_id: str) -> None:
        """Stop the fade on an entity, if there is one."""
        if (fade := self._fades.get(entity_id)) is not None:
            fade.async_stop()

    @callback
    def async_fading(self) -> set[str]:
        """Return the entities fading right now."""
        return set(self._fades)

    @callback
    def async_unload(self) -> None:
        """Stop every fade, Spook going away."""
        self._unloaded = True
        for fade in list(self._fades.values()):
            fade.async_stop()

    @callback
    def _async_done(self, fade: Fade[LevelsT]) -> None:
        """Forget a fade that finished or was stopped.

        A fade stops once, and one being replaced stops before the new one
        takes its place, so what goes is always this one.
        """
        self._fades.pop(fade.entity_id, None)

        if not fade.async_is_settled():
            self._landing[fade.entity_id] = fade
            self._hass.async_create_background_task(
                self._async_forget_landed(fade),
                f"Spook landing the last step on {fade.entity_id}",
            )

    async def _async_forget_landed(self, fade: Fade[LevelsT]) -> None:
        """Forget a stopped fade once its last step landed.

        Only if it is still the one there: a newer one may have stopped with
        a step on its way since.
        """
        await fade.async_settled()
        if self._landing.get(fade.entity_id) is fade:
            del self._landing[fade.entity_id]


@callback
def async_setup_fades[LevelsT](
    hass: HomeAssistant, key: HassKey[Fades[LevelsT]], fade: type[Fade[LevelsT]]
) -> CALLBACK_TYPE:
    """Start with nothing fading, and return what stops every fade.

    Nothing is written down: a restart stops a fade where it is, the same as
    Spook going away does.
    """
    fades = hass.data[key] = Fades(hass, fade)

    @callback
    def _async_unload() -> None:
        fades.async_unload()
        if hass.data.get(key) is fades:
            del hass.data[key]

    return _async_unload


@callback
def async_named_stranger(
    hass: HomeAssistant, call: ServiceCall, domain: str
) -> str | None:
    """Return the first entity named outright that is not of the domain, if any.

    Read before the groups are opened up, so a switch named in a light call
    is caught, and a light group is not. An old-style group belongs to no
    domain, so it is not caught for that.
    """
    for entity_id in sorted(async_named_as_given(hass, call)):
        if split_entity_id(entity_id)[0] not in (domain, GROUP_DOMAIN):
            return entity_id

    return None


async def async_aimed_at(
    hass: HomeAssistant, call: ServiceCall, domain: str
) -> tuple[set[str], set[str]]:
    """Return the entities of a domain named outright, and every one a call is aimed at.

    Picked up through an area or a group, anything of another domain is
    passed over, its permissions included. Who called has to be allowed to
    control all of the rest, before any of them is touched.
    """
    named, everything = async_targets(hass, call)

    aimed_at = {
        entity_id for entity_id in everything if split_entity_id(entity_id)[0] == domain
    }
    await async_ensure_may_control(hass, call, sorted(aimed_at))

    return named & aimed_at, aimed_at
