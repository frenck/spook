"""Shared helpers for testing how Spook's happiness reads the home."""

from __future__ import annotations

import asyncio
from datetime import timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    async_fire_time_changed,
    mock_integration,
)

from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import issue_registry as ir

from custom_components.spook.happiness.sources.supervisor import (
    DATA_SUPERVISOR_ISSUES,
)
from custom_components.spook.repairs import AbstractSpookRepair, SpookRepairManager

if TYPE_CHECKING:
    from types import ModuleType

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant


def stand_in_rule(  # noqa: PLR0913  # pylint: disable=too-many-arguments
    repair: str,
    domain: str,
    *,
    finds: tuple[str, ...] = (),
    fails_with: type[Exception] | None = None,
    fails_to_set_up: bool = False,
    finds_nothing_to_look_at: bool = False,
    first_look_after: timedelta | None = None,
) -> type[AbstractSpookRepair]:
    """Return a repair under the name of one of Spook's rules.

    It reports what it is told to find, or fails its look, or fails to set
    up at all, or waits this long before its first look. Told it finds
    nothing to look at, it says so on every look.
    """

    class _StandIn(AbstractSpookRepair):
        """Look the way the test says."""

        async def async_activate(self) -> None:
            """Set up, unless told to fail doing so."""
            if fails_to_set_up:
                msg = "Told to fail setting up"
                raise RuntimeError(msg)
            await super().async_activate()

        async def async_inspect(self) -> None:
            """Report what it is told to find, or fail."""
            if finds_nothing_to_look_at:
                self.async_found_nothing_to_look_at()

            if fails_with is not None:
                msg = "Told to fail looking"
                raise fails_with(msg)

            for found in finds:
                self.async_create_issue(issue_id=found)

    _StandIn.repair = repair
    _StandIn.domain = domain
    _StandIn.first_inspection_delay = first_look_after
    return _StandIn


def _module(repair_class: type[AbstractSpookRepair]) -> SimpleNamespace:
    """Return a stand-in repair module for the repair manager."""
    return SimpleNamespace(
        __name__=f"mock.{repair_class.repair}", SpookRepair=repair_class
    )


class StandInRepairManager(SpookRepairManager):
    """Repair manager setting up the stand-in rules, and none of Spook's own."""

    stand_ins: tuple[type[AbstractSpookRepair], ...] = ()

    async def _async_load_repair_modules(self) -> list[ModuleType]:
        """Return the stand-in repair modules."""
        return [_module(rule) for rule in self.stand_ins]  # type: ignore[misc]


async def let_tasks_run() -> None:
    """Give tasks their turns."""
    for _ in range(10):
        await asyncio.sleep(0)


async def pass_time(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, passing: timedelta
) -> None:
    """Let time pass, and whatever comes due in it run."""
    freezer.tick(passing)
    async_fire_time_changed(hass)
    await let_tasks_run()
    await hass.async_block_till_done()


async def set_up_rules(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    *rules: type[AbstractSpookRepair],
    look: bool = True,
) -> SpookRepairManager:
    """Set up these stand-in rules, and let them look unless told not to."""
    manager = StandInRepairManager(hass)
    manager.stand_ins = rules
    await manager.async_setup()

    if look:
        await pass_time(hass, freezer, timedelta(seconds=5))

    return manager


def raise_issue(
    hass: HomeAssistant,
    domain: str,
    issue_id: str,
    **kwargs: Any,
) -> None:
    """Raise an issue the way an integration does."""
    ir.async_create_issue(
        hass,
        domain,
        issue_id,
        is_fixable=kwargs.pop("is_fixable", False),
        severity=kwargs.pop("severity", ir.IssueSeverity.ERROR),
        translation_key=kwargs.pop("translation_key", issue_id),
        **kwargs,
    )


async def restart_the_issue_registry(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Load the issue registry back from what it wrote down, as at a start."""
    issue_registry = ir.async_get(hass)
    hass_storage[ir.STORAGE_KEY] = {
        "version": ir.STORAGE_VERSION_MAJOR,
        "minor_version": ir.STORAGE_VERSION_MINOR,
        "key": ir.STORAGE_KEY,
        "data": {
            "issues": [issue.to_json() for issue in issue_registry.issues.values()]
        },
    }
    await issue_registry.async_load()


async def _unload(_: HomeAssistant, __: Any) -> bool:
    """Unload a stand-in integration's entry."""
    return True


def stand_in_entry(
    hass: HomeAssistant,
    domain: str,
    state: ConfigEntryState = ConfigEntryState.LOADED,
    **kwargs: Any,
) -> MockConfigEntry:
    """Add a config entry of an integration that is only stood in for.

    The stand-in integration only lets the test unload its entry at the
    end, without importing the real one and its libraries.
    """
    mock_integration(hass, MockModule(domain, async_unload_entry=_unload))
    entry = MockConfigEntry(domain=domain, state=state, **kwargs)
    entry.add_to_hass(hass)
    return entry


def with_supervisor(
    hass: HomeAssistant, *, loaded: bool = True, issues_read: bool = True
) -> None:
    """Stand in for a Supervisor, with its config entry loaded or not yet.

    The Supervisor cannot load in a test: its client library is not
    installed. So it is stood in for at exactly the boundary Spook reads:
    `hassio` among the loaded components, a loaded config entry of it, and
    whether its issues coordinator holds data, and what it holds of the
    issues. The repairs it raises of them are in the issue registry, as in a
    real home.
    """
    hass.config.components.add("hassio")
    stand_in_entry(
        hass,
        "hassio",
        ConfigEntryState.LOADED if loaded else ConfigEntryState.SETUP_RETRY,
    )
    hass.data[DATA_SUPERVISOR_ISSUES] = SimpleNamespace(
        data=SimpleNamespace(issues={}) if issues_read else None
    )
