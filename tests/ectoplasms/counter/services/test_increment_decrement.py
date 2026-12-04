"""Tests for the counter increment and decrement actions, with an amount."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.exceptions import ServiceValidationError
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.counter.services.decrement import (
    SpookService as DecrementService,
)
from custom_components.spook.ectoplasms.counter.services.increment import (
    SpookService as IncrementService,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("spook_translations")

PEOPLE = "counter.people"

# Where the counter starts, and a maximum off a step of five.
_START = 10
_OFF_THE_STEP = 12


async def _setup(hass: HomeAssistant, **config: Any) -> None:
    """Set up one counter, then Spook's actions over Home Assistant's own."""
    assert await async_setup_component(
        hass, "counter", {"counter": {"people": {"initial": _START, **config}}}
    )
    IncrementService(hass).async_register()
    DecrementService(hass).async_register()
    await hass.async_block_till_done()


async def _count(hass: HomeAssistant, service: str, **data: Any) -> None:
    """Call increment or decrement on the counter."""
    await hass.services.async_call(
        "counter", service, {"entity_id": PEOPLE, **data}, blocking=True
    )


def _value(hass: HomeAssistant) -> int:
    """Return what the counter is at."""
    return int(hass.states.get(PEOPLE).state)


@pytest.mark.parametrize(("service", "expected"), [("increment", 15), ("decrement", 5)])
async def test_without_an_amount_it_moves_one_step(
    hass: HomeAssistant, service: str, expected: int
) -> None:
    """Test leaving the amount out does what Home Assistant's own one does."""
    await _setup(hass, step=5)

    await _count(hass, service)

    assert _value(hass) == expected


@pytest.mark.parametrize(("service", "expected"), [("increment", 13), ("decrement", 7)])
async def test_an_amount_moves_that_far(
    hass: HomeAssistant, service: str, expected: int
) -> None:
    """Test three people walking in at once count as three."""
    await _setup(hass)

    await _count(hass, service, amount=3)

    assert _value(hass) == expected


async def test_an_amount_that_is_a_multiple_of_the_step(hass: HomeAssistant) -> None:
    """Test two steps at once on a counter that steps by five."""
    await _setup(hass, step=5)

    await _count(hass, "increment", amount=10)

    assert _value(hass) == _START + 10


@pytest.mark.parametrize(("service", "expected"), [("increment", 12), ("decrement", 8)])
async def test_an_amount_stops_at_a_limit(
    hass: HomeAssistant, service: str, expected: int
) -> None:
    """Test a counter stops at its limits, the same as a step does.

    Through `counter.set_value`, a value past a limit is an error instead.
    """
    await _setup(hass, minimum=8, maximum=12)

    await _count(hass, service, amount=5)

    assert _value(hass) == expected


async def test_at_a_limit_nothing_changes(hass: HomeAssistant) -> None:
    """Test a counter at its maximum gets no new state to trigger on."""
    await _setup(hass, maximum=10)
    before = hass.states.get(PEOPLE)

    await _count(hass, "increment", amount=5)

    assert hass.states.get(PEOPLE) is before


async def test_an_amount_off_the_step_is_refused(hass: HomeAssistant) -> None:
    """Test seven on a counter that steps by five says why it cannot."""
    await _setup(hass, step=5)

    with pytest.raises(ServiceValidationError, match="steps of 5"):
        await _count(hass, "increment", amount=7)

    assert _value(hass) == _START


async def test_a_limit_off_the_step_is_explained(hass: HomeAssistant) -> None:
    """Test a maximum of 12 on a counter stepping by five.

    Home Assistant only sets a counter to a multiple of its step, and stopping
    at the limit would need 12.
    """
    await _setup(hass, step=5, maximum=_OFF_THE_STEP)

    with pytest.raises(ServiceValidationError, match="only sets a counter"):
        await _count(hass, "increment", amount=5)

    assert _value(hass) == _START


async def test_a_limit_off_the_step_still_takes_a_step(hass: HomeAssistant) -> None:
    """Test leaving the amount out still reaches that limit, the way it did."""
    await _setup(hass, step=5, maximum=_OFF_THE_STEP)

    await _count(hass, "increment")

    assert _value(hass) == _OFF_THE_STEP


async def test_at_a_limit_off_the_step_another_amount_does_nothing(
    hass: HomeAssistant,
) -> None:
    """Test a counter already at a maximum of 12 is left there quietly.

    There is nowhere to go, so there is nothing to refuse either.
    """
    await _setup(hass, step=5, maximum=_OFF_THE_STEP)
    await _count(hass, "increment")

    await _count(hass, "increment", amount=5)

    assert _value(hass) == _OFF_THE_STEP


@pytest.mark.parametrize("amount", [0, -1, 2.5, "2.5", True])
async def test_an_amount_is_a_whole_number_of_at_least_one(
    hass: HomeAssistant, amount: Any
) -> None:
    """Test 2.5 is refused rather than quietly taken as 2."""
    await _setup(hass)

    with pytest.raises(vol.Invalid):
        await _count(hass, "increment", amount=amount)

    assert _value(hass) == _START
