"""Tests for telling one loaded configuration from another."""

from __future__ import annotations

from typing import TYPE_CHECKING

from custom_components.spook.runs import loaded

if TYPE_CHECKING:
    import pytest


def test_a_revision_is_not_one_to_guess(monkeypatch: pytest.MonkeyPatch) -> None:
    """Give another revision after every start, and to every key and value."""
    first = loaded.loaded_revision("hall", {"code": 1})
    assert loaded.loaded_revision("hall", {"code": 1}) == first
    assert loaded.loaded_revision("attic", {"code": 1}) != first
    assert loaded.loaded_revision("hall", {"code": True}) != first
    assert loaded.loaded_revision("hall", {"code": "1"}) != first

    monkeypatch.setattr(loaded, "_OF_THIS_START", b"another")
    assert loaded.loaded_revision("hall", {"code": 1}) != first
