"""A home with its configuration folder open to VS Code."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from tests.writing.config_folder_home import fill

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import MockHAClientWebSocket

    from homeassistant.config_entries import ConfigEntry


@pytest.fixture(name="home")
def fixture_home(editor_home: ConfigEntry, tmp_path: Path) -> Path:
    """Return the configuration folder of a home that runs, with secrets in it."""
    _ = editor_home
    return fill(tmp_path)


@pytest.fixture(name="client")
def fixture_client(home: Path, client: MockHAClientWebSocket) -> MockHAClientWebSocket:
    """Connect VS Code to that home."""
    _ = home
    return client
