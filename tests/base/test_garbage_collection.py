"""Tests for pausing garbage collection: it always comes back."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import gc
from itertools import permutations
from threading import Barrier
from typing import TYPE_CHECKING

import pytest

from custom_components.spook.base.garbage_collection import GARBAGE_COLLECTION

if TYPE_CHECKING:
    from collections.abc import Iterator


@pytest.fixture(autouse=True)
def _collecting() -> Iterator[None]:
    """Start with garbage collection on, and leave it on."""
    gc.enable()
    yield
    gc.enable()


def test_off_and_on_again() -> None:
    """It is off for as long as it takes."""
    with GARBAGE_COLLECTION.paused():
        assert not gc.isenabled()
    assert gc.isenabled()


def test_on_again_after_an_error() -> None:
    """Work that fails does not leave it off."""
    message = "No YAML"
    with pytest.raises(ValueError, match=message), GARBAGE_COLLECTION.paused():
        raise ValueError(message)
    assert gc.isenabled()


def test_left_alone_when_it_was_off() -> None:
    """Whoever turned it off turns it on again, not Spook."""
    gc.disable()
    with GARBAGE_COLLECTION.paused(), GARBAGE_COLLECTION.paused():
        assert not gc.isenabled()
    assert not gc.isenabled()


@pytest.mark.parametrize("leaves", permutations(range(3)))
def test_on_again_after_the_last(leaves: tuple[int, ...]) -> None:
    """In whatever order they are done, only the last one turns it on."""
    pauses = [GARBAGE_COLLECTION.paused() for _ in leaves]
    for pause in pauses:
        pause.__enter__()  # pylint: disable=unnecessary-dunder-call

    for left, number in enumerate(leaves, 1):
        pauses[number].__exit__(None, None, None)
        assert gc.isenabled() == (left == len(leaves))


def test_many_threads() -> None:
    """It is off for all of them, and on when they are done."""
    together = Barrier(8)

    def work(_: int) -> bool:
        together.wait(10)
        off = True
        for _ in range(500):
            with GARBAGE_COLLECTION.paused():
                off = off and not gc.isenabled()
        return off

    with ThreadPoolExecutor(8) as threads:
        assert all(threads.map(work, range(8)))
    assert gc.isenabled()
