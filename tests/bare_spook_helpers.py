"""Set Spook up bare: no repairs, no actions, no platforms.

For tests of what Spook does around those, like its websocket API, that
should not wait for 60-odd repairs to look first.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import MockConfigEntry

from custom_components import spook
from custom_components.spook.const import DOMAIN
from custom_components.spook.repairs import RepairSetupState

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    import pytest

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant


class NoRepairs:
    """Repair manager that sets up no repairs."""

    # What Spook's happiness reads of a repair manager: no rules at all.
    setup_state = RepairSetupState.SET_UP
    repairs: frozenset[Any] = frozenset()
    rules: dict[str, Any] = {}

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the repair manager."""
        self.hass = hass

    async def async_setup(self, *, spread_first_inspections: bool = False) -> None:
        """Set up no repairs."""

    async def async_on_unload(self) -> None:
        """Unload no repairs."""

    def async_note_the_unload(self) -> None:
        """Note an unload, with no rules to stop switching."""


class NoServices:
    """Service manager that sets up no actions."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the service manager."""
        self.hass = hass

    async def async_setup(self) -> None:
        """Set up no services."""

    def async_on_unload(self) -> None:
        """Unload no services."""


def bare_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> Callable[[], Awaitable[MockConfigEntry]]:
    """Return what sets Spook up, without its repairs, actions and platforms.

    Meant for a test that skips dependency setup: the web server comes up
    here, the websocket API needs it.
    """

    async def _async_forward_no_platforms(
        _hass: HomeAssistant, _entry: ConfigEntry
    ) -> None:
        """Forward no ectoplasm setup."""

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", lambda _hass: set())
    monkeypatch.setattr(spook, "async_forward_setup_entry", _async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", NoServices)
    monkeypatch.setattr(spook, "SpookRepairManager", NoRepairs)

    async def _async_set_up() -> MockConfigEntry:
        # With dependencies skipped, the websocket API would find no web
        # server.
        assert await async_setup_component(hass, "http", {})
        await hass.async_block_till_done()

        entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
        return entry

    return _async_set_up
