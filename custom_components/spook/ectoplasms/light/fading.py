"""Spook - Your homie. Lights fading from where they are to somewhere else."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, fields
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.components.group import DOMAIN as GROUP_DOMAIN
from homeassistant.components.light import (
    ATTR_BRIGHTNESS,
    ATTR_COLOR_TEMP_KELVIN,
    ATTR_TRANSITION,
    DOMAIN as LIGHT_DOMAIN,
    LightEntityFeature,
)
from homeassistant.const import (
    ATTR_ENTITY_ID,
    ATTR_SUPPORTED_FEATURES,
    ENTITY_MATCH_ALL,
    SERVICE_TURN_OFF,
    SERVICE_TURN_ON,
    STATE_ON,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
)
from homeassistant.core import callback, split_entity_id
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers.event import (
    async_track_point_in_utc_time,
    async_track_state_change_event,
)
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ...const import DOMAIN as SPOOK_DOMAIN, LOGGER
from ...targets import async_ensure_may_control, async_named_as_given, async_targets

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

DATA_LIGHT_FADES: HassKey[LightFades] = HassKey("spook_light_fades")

# How far a light may report off from where Spook put it, and still be where
# Spook put it. A light keeps its own scale: 0 to 100, or 1 to 254, or color
# temperature in whole mireds, and what it hands back is what it was told,
# rounded through that scale.
_BRIGHTNESS_SLACK = 2
_MIRED_SLACK = 2

# Neither says where a light is, so there is nothing left to fade from.
_AWAY = (STATE_UNAVAILABLE, STATE_UNKNOWN)


@dataclass(frozen=True, slots=True)
class Levels:
    """Where a light is, or is going: brightness on 0 to 255, and kelvin.

    Nothing for what a fade leaves alone, or what a light does not say.
    A brightness of 0 is a light that is off.
    """

    brightness: int | None = None
    color_temp_kelvin: int | None = None


def _reported(state: State) -> Levels:
    """Return where a light says it is."""
    return Levels(
        brightness=state.attributes.get(ATTR_BRIGHTNESS),
        color_temp_kelvin=state.attributes.get(ATTR_COLOR_TEMP_KELVIN),
    )


def _filled_in(known: Levels, reported: Levels, target: Levels) -> Levels:
    """Return what is known, with what a fade leaves alone and did not know yet."""
    values: dict[str, int | None] = {}
    for field in fields(Levels):
        value = getattr(known, field.name)
        if value is None and getattr(target, field.name) is None:
            value = getattr(reported, field.name)
        values[field.name] = value

    return Levels(**values)


def _mired(kelvin: float | None) -> float | None:
    """Return a color temperature in mireds, the scale lights round it on."""
    return None if kelvin is None else 1_000_000 / kelvin


def _start_of(current: int | None, target: int | None) -> int | None:
    """Return where a fade starts one of its levels, nothing if it leaves it be."""
    if target is None:
        return None

    return target if current is None else current


def _within(value: float | None, ends: Iterable[float | None], slack: float) -> bool:
    """Return whether a value lies between the ends, give or take the slack.

    With no ends known, only not knowing either fits.
    """
    known = [end for end in ends if end is not None]
    if not known:
        return value is None

    return value is not None and min(known) - slack <= value <= max(known) + slack


# The longest transition Home Assistant hands a light: it clamps any longer
# one to this, see `VALID_TRANSITION` in its light component.
_LONGEST_TRANSITION = 6553


# One fade is one light's whole journey: where it started, where it is going,
# how far along it is and how it is told apart from somebody else's hand.
# Folding those into smaller bags would only move the count around.
class _Fade:  # pylint: disable=too-many-instance-attributes
    """One light on its way from where it was to where it is going."""

    def __init__(  # noqa: PLR0913  # pylint: disable=too-many-arguments
        self,
        hass: HomeAssistant,
        state: State,
        target: Levels,
        *,
        duration: timedelta,
        interval: float,
        context: Context,
        done: Callable[[_Fade], None],
    ) -> None:
        """Work out the steps, nothing sent yet."""
        self._hass = hass
        self.entity_id = state.entity_id

        # An off light fading to nothing is where it is going. Setting its
        # color temperature on the way would mean turning it on to do it.
        if state.state != STATE_ON and target.brightness == 0:
            target = Levels(brightness=0)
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

        # A light that can take its time takes the whole step for it, so it
        # glides from one to the next instead of jumping.
        features = state.attributes.get(ATTR_SUPPORTED_FEATURES, 0)
        self._transition = bool(features & LightEntityFeature.TRANSITION)

        # Off is brightness 0, so fading up from off starts from nothing. A
        # light that does not say its color temperature, because it is off
        # or in a color, has nothing to fade from: it goes there with the
        # first step.
        reported = _reported(state)
        self._start = Levels(
            brightness=_start_of(
                reported.brightness if state.state == STATE_ON else 0,
                target.brightness,
            ),
            color_temp_kelvin=_start_of(
                reported.color_temp_kelvin, target.color_temp_kelvin
            ),
        )

        # What the light was told before the latest step, and with it. A
        # light on its way from the one to the other is still on course.
        # Started from what the light says, not from where the fade counts
        # from: one showing a color says no color temperature, and taken as
        # already on the target, it would never be sent one.
        self._previous = self._sent = Levels(
            brightness=(reported.brightness if state.state == STATE_ON else 0)
            if target.brightness is not None
            else None,
            color_temp_kelvin=reported.color_temp_kelvin
            if target.color_temp_kelvin is not None
            else None,
        )
        self._reported = reported
        self._was_off = state.state != STATE_ON

        # Each step is sent so it lands at the end of its spacing. A light
        # that glides takes it over a transition, so it is sent that long
        # before: a whole spacing, or as long a transition as Home Assistant
        # takes, which is shorter than a spacing of hours. One that jumps is
        # sent it at the end. Either way the last one lands when the fade is
        # up, not a spacing or a clamped transition early.
        self._lead = min(self._spacing, _LONGEST_TRANSITION) if self._transition else 0

        self._moving = False
        self._settled = asyncio.Event()
        self._settled.set()
        self._stopped = False
        self._unsub_timer: CALLBACK_TYPE | None = None
        self._unsub_state: CALLBACK_TYPE | None = None

    @callback
    def async_start(self) -> None:
        """Start watching, and send the first step when it is due."""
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
            try:
                await self._async_send(levels)
            except HomeAssistantError as err:
                LOGGER.warning(
                    "Spook stopped fading %s, the light did not take a step: %s",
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

        # Counted from the start rather than from the step before, so a
        # light that is slow to answer does not stretch the whole fade. Never
        # closer to the last one sent than the interval, though: a light that
        # took its time over one step is not sent the next two in a row.
        self._unsub_timer = async_track_point_in_utc_time(
            self._hass,
            self._async_due,
            max(
                self._started
                + timedelta(seconds=self._spacing * (self._step + 1) - self._lead),
                self._sent_at + self._interval,
            ),
        )

    @callback
    def _levels_at(self, step: int) -> Levels:
        """Return where the light should be after a step, the last on the target."""
        if step == self._steps:
            return self._target

        share = step / self._steps
        values: dict[str, int | None] = {}
        for field in fields(Levels):
            start = getattr(self._start, field.name)
            target = getattr(self._target, field.name)
            values[field.name] = (
                None if target is None else round(start + (target - start) * share)
            )

        # Only the last step turns a light off. On the way, a step that
        # rounds down to 0 would turn it off early, and a light coming up
        # from off has to come on at something.
        brightness = values["brightness"]
        if brightness == 0 and self._start.brightness != self._target.brightness:
            values["brightness"] = 1

        return Levels(**values)

    async def _async_send(self, levels: Levels) -> None:
        """Move the light, with the caller's context, as the caller would."""
        calls: list[tuple[str, dict[str, Any]]] = []
        data: dict[str, Any] = {ATTR_ENTITY_ID: self.entity_id}

        if self._lead:
            data[ATTR_TRANSITION] = self._lead

        if levels.brightness == 0:
            # Off takes no color temperature, and the light comes back on at
            # the one it had last. So the rest of the way there goes first,
            # a single step's worth on a fade of more than one.
            if levels.color_temp_kelvin not in (None, self._previous.color_temp_kelvin):
                calls.append(
                    (
                        SERVICE_TURN_ON,
                        {
                            ATTR_ENTITY_ID: self.entity_id,
                            ATTR_COLOR_TEMP_KELVIN: levels.color_temp_kelvin,
                        },
                    )
                )
            calls.append((SERVICE_TURN_OFF, data))
        else:
            if levels.brightness is not None:
                data[ATTR_BRIGHTNESS] = levels.brightness
            if levels.color_temp_kelvin is not None:
                data[ATTR_COLOR_TEMP_KELVIN] = levels.color_temp_kelvin
            calls.append((SERVICE_TURN_ON, data))

        # Marked while it is under way, so the state it writes is read as this
        # step. The context alone cannot say it: the caller's script carries
        # the same one into whatever it does next, a light it turns up by
        # hand included. Settled only once the whole step is, so a fade
        # taking over does not start between its calls.
        self._moving = True
        self._settled.clear()
        try:
            for service, service_data in calls:
                # Stopped halfway, the rest of the step is not Spook's to send.
                if self._stopped:
                    return

                await self._hass.services.async_call(
                    LIGHT_DOMAIN,
                    service,
                    service_data,
                    blocking=True,
                    context=self._context,
                )
        finally:
            self._moving = False
            self._settled.set()

    @callback
    def _async_changed(self, event: Event[EventStateChangedData]) -> None:
        """Stop when somebody else moves the light, or it goes away."""
        new_state = event.data["new_state"]

        # Checked before whose doing it was: a light that drops off while it
        # is being told a step has nowhere to go from there either.
        if new_state is None or new_state.state in _AWAY:
            LOGGER.debug("Spook stopped fading %s, it went away", self.entity_id)
            self.async_stop()
            return

        # Only Spook's own steps move where the light counts as being. A
        # report that is merely on course leaves it be: taken as the new
        # reference, a hand turning it up a little at a time would never
        # be more than a rounding away from the last report.
        if self._moving and event.context.id == self._context.id:
            self._reported = _reported(new_state)
            return

        # Off, a light says nothing about what the fade leaves alone. Turned
        # on by it, what it says the first time is where it is, also when it
        # says so after Spook's call is done, the way many lights report.
        if self._was_off:
            self._reported = _filled_in(
                self._reported, _reported(new_state), self._target
            )

        if self._on_course(new_state):
            return

        LOGGER.debug("Spook stopped fading %s, somebody else moved it", self.entity_id)
        self.async_stop()

    @callback
    def _on_course(self, state: State) -> bool:
        """Return whether a light is where Spook has been putting it.

        A light on its way through a transition reports between the step
        before and the latest one, and some report it late, after the
        context of the step is long gone. What it says it is at last time
        counts too: a light that only goes as dim as 3 says 3 when told 1.
        What the fade leaves alone has to stay where it was. A light that
        is off says neither, so it is never on course.
        """
        reported = _reported(state)

        def _ends(name: str) -> list[float | None]:
            ends = [getattr(self._reported, name)]
            if getattr(self._target, name) is not None:
                ends += [getattr(self._previous, name), getattr(self._sent, name)]
            return ends

        return _within(
            reported.brightness, _ends("brightness"), _BRIGHTNESS_SLACK
        ) and _within(
            _mired(reported.color_temp_kelvin),
            [_mired(end) for end in _ends("color_temp_kelvin")],
            _MIRED_SLACK,
        )


class LightFades:
    """The fades running, one per light at most."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Nothing fading yet."""
        self._hass = hass
        self._fades: dict[str, _Fade] = {}
        # Fades stopped with a step still on its way: the light is not done
        # moving for them yet, and the next fade has to wait for it.
        self._landing: dict[str, _Fade] = {}
        # One count per light of who asked for it last. A request that waited
        # for a step to land and finds a newer one since gives way to it.
        self._asked: dict[str, int] = {}
        self._unloaded = False

    @callback
    def async_start(
        self,
        state: State,
        target: Levels,
        *,
        duration: timedelta,
        interval: float,
        context: Context,
    ) -> None:
        """Fade a light, in place of a fade already running on it."""
        self.async_stop(state.entity_id)

        fade = self._fades[state.entity_id] = _Fade(
            self._hass,
            state,
            target,
            duration=duration,
            interval=interval,
            context=context,
            done=self._async_done,
        )
        fade.async_start()

    @callback
    def async_ask(self, entity_id: str) -> int:
        """Take a turn for a light, in front of every request before it."""
        self._asked[entity_id] = turn = self._asked.get(entity_id, 0) + 1
        return turn

    @callback
    def async_has_turn(self, entity_id: str, turn: int) -> bool:
        """Return whether a request is still the latest for a light, and may go.

        Not once the fades are unloaded either: Spook went away while it was
        waiting, and a fade started now would have nothing left to stop it.
        """
        return not self._unloaded and self._asked.get(entity_id) == turn

    async def async_stop_and_settle(self, entity_id: str) -> None:
        """Stop the fade on a light, and wait for its step on the way to land.

        Before a new fade reads where the light is: the old step landing
        after that, in a context of its own and somewhere off the new course,
        would read as somebody else moving the light and stop the new fade.
        One stopped earlier, by `light.stop_fade` say, counts the same.
        """
        if (fade := self._fades.get(entity_id)) is not None:
            fade.async_stop()

        if (landing := self._landing.get(entity_id)) is not None:
            await landing.async_settled()
            if self._landing.get(entity_id) is landing:
                del self._landing[entity_id]

    @callback
    def async_stop(self, entity_id: str) -> None:
        """Stop the fade on a light, if there is one."""
        if (fade := self._fades.get(entity_id)) is not None:
            fade.async_stop()

    @callback
    def async_fading(self) -> set[str]:
        """Return the lights fading right now."""
        return set(self._fades)

    @callback
    def async_unload(self) -> None:
        """Stop every fade, Spook going away."""
        self._unloaded = True
        for fade in list(self._fades.values()):
            fade.async_stop()

    @callback
    def _async_done(self, fade: _Fade) -> None:
        """Forget a fade that finished or was stopped.

        A fade stops once, and one being replaced stops before the new one
        takes its place, so what goes is always this one.
        """
        self._fades.pop(fade.entity_id, None)

        if not fade.async_is_settled():
            self._landing[fade.entity_id] = fade


@callback
def async_get_light_fades(hass: HomeAssistant) -> LightFades:
    """Return the fades."""
    return hass.data[DATA_LIGHT_FADES]


@callback
def async_setup_light_fades(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Start with nothing fading, and return what stops every fade.

    Nothing is written down: a restart stops a fade where it is, the same as
    Spook going away does.
    """
    fades = hass.data[DATA_LIGHT_FADES] = LightFades(hass)

    @callback
    def _async_unload() -> None:
        fades.async_unload()
        if hass.data.get(DATA_LIGHT_FADES) is fades:
            del hass.data[DATA_LIGHT_FADES]

    return _async_unload


async def async_lights_aimed_at(
    hass: HomeAssistant, call: ServiceCall
) -> tuple[set[str], set[str]]:
    """Return the lights named outright, and every light a call is aimed at.

    What `light.fade` and `light.stop_fade` refuse alike, refused: everything
    at once, and anything named outright that is not a light. Picked up
    through an area or a group, anything else is passed over, its
    permissions included. Who called has to be allowed to control all the
    lights, before any of them is touched.
    """
    if call.data.get(ATTR_ENTITY_ID) == ENTITY_MATCH_ALL:
        # Every light in the house, the garden included, because a selector
        # said "all".
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="fade_everything",
        )

    named, everything = async_targets(hass, call)

    # Read before the groups are opened up, so a switch named in the call is
    # refused, and a light group is not. An old-style group belongs to no
    # domain, so it is not refused for that.
    for entity_id in sorted(async_named_as_given(hass, call)):
        domain = split_entity_id(entity_id)[0]
        if domain not in (LIGHT_DOMAIN, GROUP_DOMAIN):
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="fade_not_a_light",
                translation_placeholders={"entity_id": entity_id},
            )

    lights = {
        entity_id
        for entity_id in everything
        if split_entity_id(entity_id)[0] == LIGHT_DOMAIN
    }
    await async_ensure_may_control(hass, call, sorted(lights))

    return named & lights, lights
