"""Spook - Your homie. Lights fading from where they are to somewhere else."""

from __future__ import annotations

from dataclasses import dataclass, fields
from typing import TYPE_CHECKING, Any

from homeassistant.components.light import (
    DOMAIN as LIGHT_DOMAIN,
    LightEntityFeature,
    LightEntityStateAttribute,
    LightServiceArgument,
)
from homeassistant.const import (
    ATTR_ENTITY_ID,
    ATTR_SUPPORTED_FEATURES,
    ENTITY_MATCH_ALL,
    SERVICE_TURN_OFF,
    SERVICE_TURN_ON,
    STATE_ON,
)
from homeassistant.core import callback
from homeassistant.exceptions import ServiceValidationError
from homeassistant.util.hass_dict import HassKey

from ...const import DOMAIN as SPOOK_DOMAIN
from ...controls.fading import (
    Fade,
    Fades,
    async_aimed_at,
    async_named_stranger,
    async_setup_fades,
    within,
)

if TYPE_CHECKING:
    from collections.abc import Callable
    from datetime import timedelta

    from homeassistant.core import (
        CALLBACK_TYPE,
        Context,
        HomeAssistant,
        ServiceCall,
        State,
    )

DATA_LIGHT_FADES: HassKey[Fades[Levels]] = HassKey("spook_light_fades")

# How far a light may report off from where Spook put it, and still be where
# Spook put it. A light keeps its own scale: 0 to 100, or 1 to 254, or color
# temperature in whole mireds, and what it hands back is what it was told,
# rounded through that scale.
_BRIGHTNESS_SLACK = 2
_MIRED_SLACK = 2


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
        brightness=state.attributes.get(LightEntityStateAttribute.BRIGHTNESS),
        color_temp_kelvin=state.attributes.get(
            LightEntityStateAttribute.COLOR_TEMP_KELVIN
        ),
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


# The longest transition Home Assistant hands a light: it clamps any longer
# one to this, see `VALID_TRANSITION` in its light component.
_LONGEST_TRANSITION = 6553


class _LightFade(Fade[Levels]):
    """One light on its way from where it was to where it is going."""

    domain = LIGHT_DOMAIN

    def __init__(  # noqa: PLR0913  # pylint: disable=too-many-arguments
        self,
        hass: HomeAssistant,
        state: State,
        target: Levels,
        *,
        duration: timedelta,
        interval: float,
        context: Context,
        done: Callable[[Fade[Levels]], None],
    ) -> None:
        """Work out the steps, nothing sent yet."""
        # An off light fading to nothing is where it is going. Setting its
        # color temperature on the way would mean turning it on to do it.
        if state.state != STATE_ON and target.brightness == 0:
            target = Levels(brightness=0)

        super().__init__(
            hass,
            state,
            target,
            duration=duration,
            interval=interval,
            context=context,
            done=done,
        )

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
            data[LightServiceArgument.TRANSITION] = self._lead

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
                            LightServiceArgument.COLOR_TEMP_KELVIN: levels.color_temp_kelvin,
                        },
                    )
                )
            calls.append((SERVICE_TURN_OFF, data))
        else:
            if levels.brightness is not None:
                data[LightServiceArgument.BRIGHTNESS] = levels.brightness
            if levels.color_temp_kelvin is not None:
                data[LightServiceArgument.COLOR_TEMP_KELVIN] = levels.color_temp_kelvin
            calls.append((SERVICE_TURN_ON, data))

        for service, service_data in calls:
            await self._async_call(service, service_data)

    @callback
    def _reported_by(self, state: State) -> Levels:
        """Return where a light says it is."""
        return _reported(state)

    @callback
    def _async_on_course(self, state: State) -> bool:
        """Return whether a light is where Spook has been putting it.

        A light on its way through a transition reports between the step
        before and the latest one, and some report it late, after the
        context of the step is long gone. What it said on the latest step
        counts too: a light that only goes as dim as 3 says 3 when told 1.
        What the fade leaves alone has to stay where it was. A light that
        is off says neither, so it is never on course.
        """
        # Off, a light says nothing about what the fade leaves alone. Turned
        # on by it, what it says the first time is where it is, also when it
        # says so after Spook's call is done, the way many lights report.
        if self._was_off:
            self._reported = _filled_in(self._reported, _reported(state), self._target)

        reported = _reported(state)

        # What the fade leaves alone has only where the light said it was.
        # What it moves has the step before and the latest, and what the
        # light said on the latest step, if it said anything on it.
        def _ends(name: str) -> list[float | None]:
            if getattr(self._target, name) is None:
                return [getattr(self._reported, name)]

            ends = [getattr(self._previous, name), getattr(self._sent, name)]
            if self._reported_on_latest_step():
                ends.append(getattr(self._reported, name))
            return ends

        return within(
            reported.brightness, _ends("brightness"), _BRIGHTNESS_SLACK
        ) and within(
            _mired(reported.color_temp_kelvin),
            [_mired(end) for end in _ends("color_temp_kelvin")],
            _MIRED_SLACK,
        )


@callback
def async_get_light_fades(hass: HomeAssistant) -> Fades[Levels]:
    """Return the fades."""
    return hass.data[DATA_LIGHT_FADES]


@callback
def async_setup_light_fades(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Start with nothing fading, and return what stops every fade."""
    return async_setup_fades(hass, DATA_LIGHT_FADES, _LightFade)


async def async_lights_aimed_at(
    hass: HomeAssistant, call: ServiceCall
) -> tuple[set[str], set[str]]:
    """Return the lights named outright, and every light a call is aimed at.

    What the fade and its stop refuse alike, refused: everything at once, and
    anything named outright that is not a light.
    """
    if call.data.get(ATTR_ENTITY_ID) == ENTITY_MATCH_ALL:
        # Every light in the house, the garden included, because a selector
        # said "all".
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="fade_everything",
        )

    if (stranger := async_named_stranger(hass, call, LIGHT_DOMAIN)) is not None:
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="fade_not_a_light",
            translation_placeholders={"entity_id": stranger},
        )

    return await async_aimed_at(hass, call, LIGHT_DOMAIN)
