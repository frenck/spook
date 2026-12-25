"""A configuration folder to try to get out of."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from .config_folder_home import SIGN_IN, fill, write

if TYPE_CHECKING:
    from pathlib import Path


@pytest.fixture(name="home")
def fixture_home(tmp_path: Path) -> Path:
    """Return a home in a folder of its own, with something next to it."""
    write(tmp_path / "outside" / "passwords", SIGN_IN)
    return fill(tmp_path / "config")
