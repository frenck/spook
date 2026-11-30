"""Tests that the panel's types of Spook's happiness match the Python ones.

The panel reads the answer of spook/happiness/subscribe through the types in
`frontend/shared/src/websocket/happiness-subscribe.ts`. TypeScript cannot see
Python, so a lens, a state or a mood added on one side only would type check
fine and break at runtime. These tests read the file and hold both sides to
the same values.
"""

from __future__ import annotations

from dataclasses import fields
from pathlib import Path
import re
from typing import TYPE_CHECKING

import pytest

from custom_components.spook.happiness.catalogue import Lens, Part
from custom_components.spook.happiness.model import Counts, Mood
from custom_components.spook.happiness.readings import CheckState

if TYPE_CHECKING:
    from enum import StrEnum

TYPES = (
    Path(__file__).parents[3]
    / "frontend"
    / "shared"
    / "src"
    / "websocket"
    / "happiness-subscribe.ts"
).read_text(encoding="utf-8")


def _union(name: str) -> list[str]:
    """Return the string values of an exported TypeScript union type."""
    match = re.search(rf"export type {name} =(.*?);", TYPES, re.DOTALL)
    assert match, f"{name} is not in happiness-subscribe.ts"

    return re.findall(r'"([^"]+)"', match.group(1))


def _interface_keys(name: str) -> list[str]:
    """Return the keys of an exported TypeScript interface."""
    match = re.search(rf"export interface {name} \{{(.*?)\}}", TYPES, re.DOTALL)
    assert match, f"{name} is not in happiness-subscribe.ts"

    return re.findall(r"^\s*(\w+)\??:", match.group(1), re.MULTILINE)


@pytest.mark.parametrize(
    ("union", "enum"),
    [
        ("HappinessLens", Lens),
        ("HappinessPart", Part),
        ("HappinessCheckState", CheckState),
        ("HappinessMood", Mood),
    ],
)
def test_union_has_every_value_of_the_enum(union: str, enum: type[StrEnum]) -> None:
    """Test a union lists exactly the values of its Python enum, once each."""
    values = _union(union)

    assert len(values) == len(set(values)), f"{union} lists a value twice"
    assert set(values) == {member.value for member in enum}


def test_counts_have_every_count_of_the_model() -> None:
    """Test the panel's counts have exactly the fields of the model's."""
    keys = _interface_keys("HappinessCounts")

    assert set(keys) == {field.name for field in fields(Counts)}
