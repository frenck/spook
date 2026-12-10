"""Tests for the guard on listeners of signals, in `conftest.py`.

A plain function connected to a signal runs in the executor, a moment
later. The guard fails a test in which a signal reached one.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.core import callback
from homeassistant.helpers.dispatcher import (
    async_dispatcher_connect,
    async_dispatcher_send,
)

from tests.dispatcher_helpers import listen

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

SIGNAL = "spook_test_guard"


async def test_a_plain_listener_trips_the_guard(
    hass: HomeAssistant, dispatcher_listeners_are_callbacks: list[str]
) -> None:
    """Test a plain function that hears a signal is noted."""
    heard: list[str] = []
    async_dispatcher_connect(hass, SIGNAL, heard.append)

    async_dispatcher_send(hass, SIGNAL, "boo")
    await hass.async_block_till_done()

    assert heard == ["boo"]
    assert len(dispatcher_listeners_are_callbacks) == 1
    assert dispatcher_listeners_are_callbacks[0].endswith(f"on {SIGNAL}")
    # Noted is what this test is about: let it pass the teardown.
    dispatcher_listeners_are_callbacks.clear()


async def test_a_callback_and_a_coroutine_do_not(
    hass: HomeAssistant, dispatcher_listeners_are_callbacks: list[str]
) -> None:
    """Test a callback and a coroutine function hear it without a note."""
    heard: list[str] = []

    @callback
    def _hear(word: str) -> None:
        heard.append(f"callback {word}")

    async def _async_hear(word: str) -> None:
        heard.append(f"coroutine {word}")

    async_dispatcher_connect(hass, SIGNAL, _hear)
    async_dispatcher_connect(hass, SIGNAL, _async_hear)

    async_dispatcher_send(hass, SIGNAL, "boo")
    await hass.async_block_till_done()

    assert sorted(heard) == ["callback boo", "coroutine boo"]
    assert not dispatcher_listeners_are_callbacks


async def test_listen_makes_a_plain_listener_a_callback(
    hass: HomeAssistant, dispatcher_listeners_are_callbacks: list[str]
) -> None:
    """Test `listen` hears with a plain function, as it is sent."""
    heard: list[str] = []
    stop = listen(hass, SIGNAL, heard.append)

    async_dispatcher_send(hass, SIGNAL, "boo")
    # A callback: heard before anything else ran.
    assert heard == ["boo"]

    stop()
    async_dispatcher_send(hass, SIGNAL, "again")
    await hass.async_block_till_done()
    assert heard == ["boo"]
    assert not dispatcher_listeners_are_callbacks
