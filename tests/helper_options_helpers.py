"""Watching what an action on Spook's helper options base starts and reloads."""

from __future__ import annotations

import asyncio
from contextlib import contextmanager
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock, patch

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.core import HomeAssistant


@dataclass(frozen=True, slots=True)
class Watched:
    """The options flows started, and the reloads of integration entries."""

    flows: AsyncMock
    reloads: AsyncMock

    def reset(self) -> None:
        """Forget what happened so far, like the reload of a setup."""
        self.flows.reset_mock()
        self.reloads.reset_mock()

    def assert_untouched(self) -> None:
        """Assert no options flow started, and nothing reloaded."""
        self.flows.assert_not_called()
        self.reloads.assert_not_called()


@contextmanager
def watching(hass: HomeAssistant) -> Iterator[Watched]:
    """Watch the options flows and the reloads, and let them through."""
    entries = hass.config_entries
    with (
        patch.object(
            entries.options, "async_init", wraps=entries.options.async_init
        ) as flows,
        patch.object(entries, "async_reload", wraps=entries.async_reload) as reloads,
    ):
        yield Watched(flows, reloads)


@contextmanager
def reloads_that_wait(hass: HomeAssistant) -> Iterator[None]:
    """Make a reload wait once, between unloading and setting up again.

    Home Assistant starts the reload in a task of its own. In a test,
    nothing in a helper's reload has to wait, so that task finishes before
    the options flow even returns, and an action that does not wait for it
    looks as if it did. A reload that waits on anything shows the gap.
    """
    entries = hass.config_entries
    set_up = entries.async_setup

    async def _async_setup_after_a_wait(entry_id: str, **kwargs: Any) -> bool:
        await asyncio.sleep(0)
        return await set_up(entry_id, **kwargs)

    with patch.object(entries, "async_setup", _async_setup_after_a_wait):
        yield
