"""Shared helpers for testing Spook's exclusions.

A running Spook with only the repairs a test chose, and the commands the
panel sends to change the list and read it back.
"""

from __future__ import annotations

from datetime import timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.core import CoreState
from homeassistant.setup import async_setup_component

from custom_components import spook
from custom_components.spook.const import DOMAIN
from custom_components.spook.repairs import SpookRepairManager

if TYPE_CHECKING:
    from collections.abc import Callable
    from datetime import datetime
    from types import ModuleType

    from freezegun.api import FrozenDateTimeFactory
    import pytest
    from pytest_homeassistant.typing import MockHAClientWebSocket

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from custom_components.spook.repairs import AbstractSpookRepair, LastLook


class NoServices:
    """Service manager that sets up no actions."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the service manager."""
        self.hass = hass

    async def async_setup(self) -> None:
        """Set up no services."""

    def async_on_unload(self) -> None:
        """Unload no services."""


async def async_forward_no_platforms(_hass: HomeAssistant, _entry: ConfigEntry) -> None:
    """Forward no ectoplasm setup."""


def stand_in_module(repair_class: type[AbstractSpookRepair]) -> SimpleNamespace:
    """Return a stand-in repair module for the repair manager."""
    return SimpleNamespace(
        __name__=f"mock.{repair_class.repair}", SpookRepair=repair_class
    )


def chosen_repair_manager(
    repair_modules: Callable[[], list[ModuleType]],
) -> type[SpookRepairManager]:
    """Return a repair manager that loads these repair modules, and no others.

    Asked for when Spook loads its repairs, the way it loads its own.
    """

    class _ChosenRepairManager(SpookRepairManager):
        """Repair manager with the repairs a test chose."""

        async def _async_load_repair_modules(self) -> list[ModuleType]:
            """Return the chosen repair modules."""
            return repair_modules()

    return _ChosenRepairManager


async def async_let_the_repairs_look(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Let one debounce pass, and the looks it brings end."""
    freezer.tick(timedelta(seconds=4))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


async def async_set_up_spook(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    repair_manager: type[SpookRepairManager],
) -> MockConfigEntry:
    """Set up a running Spook, with the chosen repairs and nothing else."""
    # With dependencies skipped, the websocket API would find no web server.
    assert await async_setup_component(hass, "http", {})

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", lambda _hass: set())
    monkeypatch.setattr(spook, "async_forward_setup_entry", async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", NoServices)
    monkeypatch.setattr(spook, "SpookRepairManager", repair_manager)

    hass.set_state(CoreState.running)
    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await async_let_the_repairs_look(hass, freezer)

    return entry


async def ask(client: MockHAClientWebSocket, message: dict[str, Any]) -> dict[str, Any]:
    """Send one command the way the frontend does, and return the answer."""
    await client.send_json_auto_id(message)
    return await client.receive_json()


async def async_exclude(
    client: MockHAClientWebSocket, kind: str, thing_id: str
) -> dict[str, Any]:
    """Put one on Spook's own list, the way the panel does."""
    return await ask(
        client, {"type": "spook/exclusions/add", "kind": kind, "thing_id": thing_id}
    )


async def async_include(
    client: MockHAClientWebSocket, kind: str, thing_id: str
) -> dict[str, Any]:
    """Take one off Spook's own list, the way the panel does."""
    return await ask(
        client,
        {"type": "spook/exclusions/remove", "kind": kind, "thing_id": thing_id},
    )


def last_look(hass: HomeAssistant, rule_id: str) -> LastLook:
    """Return how the running repair of this rule last looked."""
    (entry,) = hass.config_entries.async_entries(DOMAIN)
    manager = entry.runtime_data
    assert isinstance(manager, SpookRepairManager)
    repair = next(repair for repair in manager.repairs if repair.repair == rule_id)
    assert repair.last_look is not None
    return repair.last_look


def rules_woken(before: dict[str, datetime], after: dict[str, datetime]) -> set[str]:
    """Return the rules that looked again in between."""
    return {
        rule_id for rule_id, finished in after.items() if finished != before[rule_id]
    }
