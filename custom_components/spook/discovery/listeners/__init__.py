"""Spook - Your homie. Discovery's listeners, one module per protocol.

Each one hears what devices announce for the rules of the catalog, and only
for those. A match goes to discovery, which decides whether to suggest it.
"""

from __future__ import annotations

from typing import Protocol


class Listener(Protocol):
    """What discovery needs of a listener: to start it, and to stop it."""

    async def async_start(self) -> None:
        """Start listening. Staying silent is fine, failing stops discovery."""

    async def async_stop(self) -> None:
        """Stop listening, and forget what was heard."""
