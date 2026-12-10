"""Shared helpers for listening to Spook's signals in tests."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.core import HassJobType, callback, get_hassjob_callable_job_type
from homeassistant.helpers.dispatcher import async_dispatcher_connect

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant


def listen(
    hass: HomeAssistant, signal: str, listener: Callable[..., Any]
) -> Callable[[], None]:
    """Connect a listener to a signal, heard in the event loop as it is sent.

    The dispatcher runs a plain function, like `ticks.append`, in the
    executor: a moment later, from another thread. A test counting what it
    heard then counts what it happened to catch. A callback or a coroutine
    function is connected as it is; anything else is wrapped in a callback.
    """
    if get_hassjob_callable_job_type(listener) is not HassJobType.Executor:
        return async_dispatcher_connect(hass, signal, listener)

    @callback
    def _heard(*args: Any) -> None:
        """Hear the signal in the event loop."""
        listener(*args)

    return async_dispatcher_connect(hass, signal, _heard)
