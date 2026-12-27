"""Tests for asking what a dry run no longer knows."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from custom_components.spook.dry_run import taint
from custom_components.spook.dry_run.taint import Taint
from custom_components.spook.dry_run.why import why

if TYPE_CHECKING:
    from collections.abc import Callable

CHANGED = why("step_changes", step="action/0")


@pytest.fixture(name="changed")
def fixture_changed() -> Taint:
    """Return what is not known after a step that changed three things."""
    names = ("light.hall", "light.desk", "switch.coffee")
    return Taint(entities=dict.fromkeys(names, CHANGED))


@pytest.mark.parametrize(
    ("ask", "entity_id"),
    [
        (lambda changed: changed.read(["light.porch", "light.hall"]), "light.hall"),
        (lambda changed: changed.read(["light.porch"]), None),
        (lambda changed: changed.read(domains=["light"]), "light.desk"),
        (lambda changed: changed.read(domains=["sensor", "switch"]), "switch.coffee"),
        (lambda changed: changed.read(domains=["sensor"]), None),
        (lambda changed: changed.read(["light.porch"], ["switch"]), "switch.coffee"),
        (lambda changed: changed.read(["light.porch"], all_states=True), "light.desk"),
        (lambda changed: changed.read(), None),
    ],
)
def test_read(
    changed: Taint, ask: Callable[[Taint], str | None], entity_id: str | None
) -> None:
    """Test which of the changed entities is why something is not known."""
    expected = (
        None
        if entity_id is None
        else why("reads_changed", entity_id=entity_id, because=CHANGED)
    )
    assert ask(changed) == expected


def test_one_entity_does_not_look_at_all_of_them(
    changed: Taint, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a call to many entities, after one to many others, stays quick."""

    def never(entity_id: str) -> tuple[str, str]:
        """Fail: only a question about a domain needs the domains."""
        pytest.fail(f"Looked at {entity_id}")

    monkeypatch.setattr(taint, "split_entity_id", never)
    assert changed.read(["light.porch"]) is None
