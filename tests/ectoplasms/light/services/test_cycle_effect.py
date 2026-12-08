"""Tests for stepping lights to their next or previous effect.

Not the entity contract the other next and previous actions keep: these are
light actions that adjust what is lit, like `light.set_effect`. A light
that is off is left off, a group is worked through member by member, and
an option one light lacks is passed over for that light, not refused.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

from homeassistant.components.light import (
    EFFECT_OFF,
    ColorMode,
    LightEntity,
    LightEntityFeature,
)
from homeassistant.const import STATE_OFF, Platform
import pytest
import voluptuous as vol

from tests.controls.cycling_helpers import Kind, async_set_up, async_step

from .conftest import async_set_up_group

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

PARTY = ("Colorloop", "Rainbow", "Fireworks")

EFFECT = Kind(
    platform=Platform.LIGHT,
    action="effect",
    current="effect",
    values="effect_list",
    method="async_turn_on",
    feature=LightEntityFeature.EFFECT,
    own=PARTY,
)

# The light group helper the conftest sets up.
KITCHEN = "light.kitchen"


class PartyLight(LightEntity):
    """A light with effects, that remembers every effect it was told."""

    _attr_supported_color_modes = {ColorMode.ONOFF}
    _attr_color_mode = ColorMode.ONOFF
    _attr_supported_features = LightEntityFeature.EFFECT
    _attr_should_poll = False

    def __init__(
        self,
        name: str,
        effect: str | None,
        effects: list[str] | None = None,
        *,
        on: bool = True,
        assumed: bool = False,
    ) -> None:
        """Initialize the light, at an effect, with its own list or the party's."""
        self._attr_name = name
        self._attr_unique_id = name
        self._attr_is_on = on
        self._attr_effect = effect
        self._attr_effect_list = list(PARTY if effects is None else effects)
        self._attr_assumed_state = assumed
        self.calls: list[dict[str, Any]] = []

    @property
    def told(self) -> list[str]:
        """Return every effect it was told, in order."""
        return [call["effect"] for call in self.calls if "effect" in call]

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Turn on, at an effect if one was given."""
        self.calls.append(kwargs)
        self._attr_is_on = True
        if "effect" in kwargs:
            self._attr_effect = kwargs["effect"]
        self.async_write_ha_state()

    async def async_turn_off(self, **_kwargs: Any) -> None:
        """Turn off."""
        self._attr_is_on = False
        self.async_write_ha_state()


class PlainLight(LightEntity):
    """A light without effects at all."""

    _attr_supported_color_modes = {ColorMode.ONOFF}
    _attr_color_mode = ColorMode.ONOFF
    _attr_should_poll = False

    def __init__(self, name: str) -> None:
        """Initialize the light, on."""
        self._attr_name = name
        self._attr_unique_id = name
        self._attr_is_on = True
        self.calls = 0

    async def async_turn_on(self, **_kwargs: Any) -> None:
        """Turn on."""
        self.calls += 1
        self._attr_is_on = True
        self.async_write_ha_state()


async def _step(hass: HomeAssistant, direction: str, target: Any, **data: Any) -> None:
    """Step the lights behind a target, and let them settle."""
    await async_step(hass, EFFECT, direction, target, **data)
    await hass.async_block_till_done()


@pytest.mark.parametrize(
    ("direction", "current", "expected"),
    [
        ("next", "Rainbow", "Fireworks"),
        ("previous", "Rainbow", "Colorloop"),
        ("next", "Fireworks", "Colorloop"),
        ("previous", "Colorloop", "Fireworks"),
    ],
)
async def test_a_step_along_its_own_list_and_round(
    hass: HomeAssistant, direction: str, current: str, expected: str
) -> None:
    """Test a step goes to the neighbour, and round past either end."""
    party = PartyLight("party", current)
    await async_set_up(hass, EFFECT, party)

    await _step(hass, direction, "light.party")

    assert party.told == [expected]


@pytest.mark.parametrize(
    ("direction", "current"), [("next", "Fireworks"), ("previous", "Colorloop")]
)
async def test_without_cycle_the_end_is_the_end(
    hass: HomeAssistant, direction: str, current: str
) -> None:
    """Test a light at the end stays there, and is sent nothing."""
    party = PartyLight("party", current)
    await async_set_up(hass, EFFECT, party)

    await _step(hass, direction, "light.party", cycle=False)

    assert not party.calls


@pytest.mark.parametrize("current", [None, "Strobe"])
@pytest.mark.parametrize(
    ("direction", "expected"), [("next", "Colorloop"), ("previous", "Fireworks")]
)
async def test_from_outside_the_list_to_one_end(
    hass: HomeAssistant, current: str | None, direction: str, expected: str
) -> None:
    """Test an effect not in the list, or none, goes to the first or the last."""
    party = PartyLight("party", current)
    await async_set_up(hass, EFFECT, party)

    await _step(hass, direction, "light.party")

    assert party.told == [expected]


@pytest.mark.parametrize("direction", ["next", "previous"])
async def test_a_light_that_is_off_is_left_off(
    hass: HomeAssistant, direction: str
) -> None:
    """Test a light that is off is sent nothing, also named outright.

    `light.turn_on` with an effect would light it, and these adjust what is
    lit, the way `light.set_effect` does.
    """
    party = PartyLight("party", "Colorloop", on=False)
    await async_set_up(hass, EFFECT, party)

    await _step(hass, direction, "light.party")

    assert not party.calls
    state = hass.states.get("light.party")
    assert state is not None
    assert state.state == STATE_OFF


async def test_a_group_is_worked_through_member_by_member(
    hass: HomeAssistant,
) -> None:
    """Test each member of a group steps from its own effect.

    The group's own effect is one of its members', and stepping the group
    would set every member to the same one. A member that is off stays off.
    """
    left = PartyLight("left", "Colorloop")
    right = PartyLight("right", "Rainbow")
    dark = PartyLight("dark", "Colorloop", on=False)
    await async_set_up(hass, EFFECT, left, right, dark)
    await async_set_up_group(hass, ["light.left", "light.right", "light.dark"])

    await _step(hass, "next", KITCHEN)

    assert left.told == ["Rainbow"]
    assert right.told == ["Fireworks"]
    assert not dark.calls


async def test_a_light_reached_twice_steps_once(hass: HomeAssistant) -> None:
    """Test a member named outright and through its group is sent one step.

    An area holding a group and its members reaches those members twice.
    Each is sent its step once, not once per way it was reached.
    """
    left = PartyLight("left", "Colorloop")
    right = PartyLight("right", "Colorloop")
    await async_set_up(hass, EFFECT, left, right)
    await async_set_up_group(hass, ["light.left", "light.right"])

    await _step(hass, "next", {"entity_id": [KITCHEN, "light.left"]})

    assert left.told == ["Rainbow"]
    assert right.told == ["Rainbow"]


async def test_options_are_filtered_per_light(hass: HomeAssistant) -> None:
    """Test each light steps through the options it has, and no call is refused.

    Effect names are per manufacturer, so a room is a mix. One light has all
    of the options, one has only one of them, and one has none: that one is
    passed over, and the others are stepped.
    """
    left = PartyLight("left", "Colorloop")
    right = PartyLight("right", "Candle", ["Candle", "Rainbow"])
    corner = PartyLight("corner", "Candle", ["Candle", "Fireplace"])
    plain = PlainLight("plain")
    await async_set_up(hass, EFFECT, left, right, corner, plain)
    await async_set_up_group(
        hass, ["light.left", "light.right", "light.corner", "light.plain"]
    )

    await _step(hass, "next", KITCHEN, options=list(PARTY))

    assert left.told == ["Rainbow"]
    assert right.told == ["Rainbow"]
    assert not corner.calls
    assert not plain.calls


async def test_a_light_without_effects_named_outright_is_passed_over(
    hass: HomeAssistant,
) -> None:
    """Test a light with no effects is sent nothing, and nothing is refused.

    The way `light.set_effect` treats it: there is nothing to step.
    """
    plain = PlainLight("plain")
    await async_set_up(hass, EFFECT, plain)

    await _step(hass, "next", "light.plain")

    assert not plain.calls


async def test_options_go_in_the_order_given(hass: HomeAssistant) -> None:
    """Test the options are stepped through in their order, not the light's."""
    party = PartyLight("party", "Colorloop")
    await async_set_up(hass, EFFECT, party)

    await _step(
        hass, "next", "light.party", options=["Colorloop", "Fireworks", "Rainbow"]
    )

    assert party.told == ["Fireworks"]


async def test_duplicate_options_are_refused(hass: HomeAssistant) -> None:
    """Test an option given twice is refused, rather than skipping the rest."""
    party = PartyLight("party", "Colorloop")
    await async_set_up(hass, EFFECT, party)

    with pytest.raises(vol.Invalid):
        await _step(
            hass,
            "next",
            "light.party",
            options=["Colorloop", "Rainbow", "Colorloop", "Fireworks"],
        )

    assert not party.calls


@pytest.mark.parametrize("no_effect", [EFFECT_OFF, "None"])
@pytest.mark.parametrize(
    ("direction", "current", "expected"),
    [
        ("next", "fire", "candle"),
        ("previous", "candle", "fire"),
        ("next", None, "candle"),
        ("previous", None, "fire"),
    ],
)
async def test_no_effect_is_not_a_step(
    hass: HomeAssistant,
    no_effect: str,
    direction: str,
    current: str | None,
    expected: str,
) -> None:
    """Test the entry a light lists for no effect is left out of its own list.

    Hue puts `off` first, a few others `None`. A "next effect" button should
    not turn the effect off once a round. A light at no effect goes to the
    first effect, or the last.
    """
    hue = PartyLight("hue", current or no_effect, [no_effect, "candle", "fire"])
    await async_set_up(hass, EFFECT, hue)

    await _step(hass, direction, "light.hue")

    assert hue.told == [expected]


async def test_no_effect_named_in_the_options_is_a_step(
    hass: HomeAssistant,
) -> None:
    """Test `off` in the options is stepped to, like any other option."""
    hue = PartyLight("hue", "candle", [EFFECT_OFF, "candle", "fire"])
    await async_set_up(hass, EFFECT, hue)

    await _step(hass, "next", "light.hue", options=["candle", EFFECT_OFF])

    assert hue.told == [EFFECT_OFF]


async def test_a_light_with_an_assumed_state_is_stepped_like_any_other(
    hass: HomeAssistant,
) -> None:
    """Test a light that only assumes its state is not treated differently.

    `light.set_effect` goes by what a light reports, assumed or not, and so
    does this.
    """
    party = PartyLight("party", "Colorloop", assumed=True)
    await async_set_up(hass, EFFECT, party)

    await _step(hass, "next", "light.party")

    assert party.told == ["Rainbow"]


async def test_one_at_a_time_platforms_are_not_held_up(hass: HomeAssistant) -> None:
    """Test a platform that updates one light at a time gets every step.

    The effect goes through `light.turn_on`, which waits on the platform's
    lock. These are not entity actions, so they hold no such lock.
    """
    left = PartyLight("left", "Colorloop")
    right = PartyLight("right", "Rainbow")
    await async_set_up(hass, EFFECT, left, right, parallel_updates=1)

    async with asyncio.timeout(5):
        await _step(hass, "next", {"entity_id": ["light.left", "light.right"]})

    assert left.told == ["Rainbow"]
    assert right.told == ["Fireworks"]
