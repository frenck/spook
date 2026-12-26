"""Work that makes so many objects that garbage collection gets in the way.

Python looks for objects to clean up after it made a number of new ones. That
goes over all the memory of Home Assistant, and every other thread waits for it.
Parsing a large YAML file can set that off more than once.

A pause does not make it go away: in a very large home Python often still does
it once, when the work is done.
"""

from __future__ import annotations

from contextlib import contextmanager
import gc
from threading import Lock
from typing import TYPE_CHECKING, Final

if TYPE_CHECKING:
    from collections.abc import Iterator


# pylint: disable-next=too-few-public-methods
class _GarbageCollection:
    """Garbage collection, for all threads that want it off for a while."""

    def __init__(self) -> None:
        """Start with no thread that wants it off."""
        self._lock = Lock()
        self._wanted_off = 0
        self._was_on = False

    @contextmanager
    def paused(self) -> Iterator[None]:
        """Keep it off until the last thread in here is done.

        Then it is what it was before the first came in: whoever had it off
        already finds it off.
        """
        with self._lock:
            if not self._wanted_off:
                self._was_on = gc.isenabled()
                gc.disable()
            self._wanted_off += 1

        try:
            yield
        finally:
            with self._lock:
                self._wanted_off -= 1
                if not self._wanted_off and self._was_on:
                    gc.enable()


GARBAGE_COLLECTION: Final = _GarbageCollection()
