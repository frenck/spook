"""Fixtures for testing Spook's happiness over the websocket API."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


@pytest.fixture(name="set_up_spook")
def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> Any:
    """Return what sets Spook up, without its repairs, actions and platforms.

    The subscription follows the happiness, whatever it is made of.
    """
    _ = skip_dependency_setup
    return bare_spook(hass, monkeypatch)
