"""Tests for switching Spook's rules off and on, while it runs.

A rule is one repair. Off, it costs nothing: it is not set up, listens to
nothing and looks at nothing, and what it reported goes. On again, it is a
fresh repair that looks straight away.
"""
# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order

from __future__ import annotations

import asyncio
from datetime import timedelta
from importlib import import_module
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from weakref import WeakKeyDictionary

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.helpers import entity_registry as er, issue_registry as ir
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.setup import async_setup_component

from custom_components import spook
from custom_components.spook.base import configuration_cache
from custom_components.spook.const import DOMAIN
from custom_components.spook.issues.dismissals import (
    DATA_DISMISSALS,
    async_setup_dismissals,
)
from custom_components.spook.repairs import (
    AbstractSpookRepair,
    RepairModuleState,
    RepairSetupState,
    SpookRepairManager,
)
from custom_components.spook.base.settings import (
    STORAGE_KEY,
    async_get_settings,
    async_setup_settings,
)

if TYPE_CHECKING:
    from pathlib import Path
    from types import ModuleType

    from freezegun.api import FrozenDateTimeFactory
    import pytest

    from homeassistant.core import HomeAssistant

_WAKE_UP = "mock_wake_up"


class _HauntedRepair(AbstractSpookRepair):
    """Report what is broken in the one script there is, when woken up."""

    domain = "mock"
    repair = "mock_haunted"
    automatically_clean_up_issues = True
    inspect_events = {_WAKE_UP}

    #: What every look finds.
    finds: frozenset[str] = frozenset({"light.a"})

    #: Set up only once this is set, when there is one.
    may_start: asyncio.Event | None = None

    #: Looks only once this is set, when there is one.
    may_look: asyncio.Event | None = None

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the repair."""
        super().__init__(hass)
        self.looks = 0
        self.looking = asyncio.Event()

    async def async_activate(self) -> None:
        """Wait to set up, if told to."""
        if self.may_start is not None:
            await self.may_start.wait()
        await super().async_activate()

    async def async_inspect(self) -> None:
        """Look, wait if told to, and report what is found."""
        self.looks += 1
        self.looking.set()
        if self.may_look is not None:
            await self.may_look.wait()

        self.async_create_issue(issue_id="script.haunted", references=self.finds)


class _QuietRepair(AbstractSpookRepair):
    """A repair alongside, that has nothing to do with the switching."""

    domain = "mock"
    repair = "mock_quiet"

    async def async_inspect(self) -> None:
        """Find nothing."""


def _module(repair_class: type[AbstractSpookRepair]) -> SimpleNamespace:
    """Return a stand-in repair module for the repair manager."""
    return SimpleNamespace(
        __name__=f"mock.{repair_class.repair}", SpookRepair=repair_class
    )


_HAUNTED = _module(_HauntedRepair)
_QUIET = _module(_QuietRepair)


class _StandInRepairManager(SpookRepairManager):
    """Repair manager setting up the stand-in repairs, and none of Spook's own."""

    async def _async_load_repair_modules(self) -> list[ModuleType]:
        """Return the stand-in repair modules."""
        return [_HAUNTED, _QUIET]  # type: ignore[list-item]


def _haunted(manager: SpookRepairManager) -> list[_HauntedRepair]:
    """Return the haunted repairs that run."""
    return [repair for repair in manager.repairs if isinstance(repair, _HauntedRepair)]


def _haunted_issues(issue_registry: ir.IssueRegistry) -> list[ir.IssueEntry]:
    """Return the issues of the haunted repair."""
    return [
        issue
        for (domain, issue_id), issue in issue_registry.issues.items()
        if domain == DOMAIN and issue_id.startswith("mock_haunted_")
    ]


def _switched_off_on_disk(
    hass_storage: dict[str, Any], *rule_ids: str
) -> dict[str, Any]:
    """Write down these rules as switched off, the way Spook does."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {rule_id: {"enabled": False} for rule_id in rule_ids}},
    }
    return hass_storage


def _switch(hass: HomeAssistant, rule_id: str, *, enabled: bool) -> None:
    """Switch a rule, the way somebody would."""
    async_get_settings(hass).async_set_rules_enabled({rule_id: enabled})


def _leftover(hass: HomeAssistant, issue_id: str, *, ignored: bool = False) -> None:
    """File an issue the way an earlier run of Spook left it behind."""
    ir.async_create_issue(
        hass,
        DOMAIN,
        issue_id,
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="mock_haunted",
    )
    if ignored:
        ir.async_ignore_issue(hass, DOMAIN, issue_id, ignore=True)


async def _let_tasks_run() -> None:
    """Give tasks their turns, without waiting for a look that waits."""
    for _ in range(10):
        await asyncio.sleep(0)


async def _come_due(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
    """Let the time pass a repair waits before it looks, and its round run."""
    freezer.tick(timedelta(seconds=5))
    async_fire_time_changed(hass)
    await _let_tasks_run()


async def _set_up(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> SpookRepairManager:
    """Set up the settings and the stand-in repairs, and let them look."""
    await async_setup_dismissals(hass)
    await async_setup_settings(hass)
    manager = _StandInRepairManager(hass)
    await manager.async_setup()
    await _come_due(hass, freezer)
    await hass.async_block_till_done()
    return manager


async def test_every_rule_is_on_by_default(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a Spook nobody told anything sets up and runs every repair."""
    manager = await _set_up(hass, freezer)

    (haunted,) = _haunted(manager)
    assert haunted.looks == 1
    assert len(_haunted_issues(issue_registry)) == 1
    assert manager.module_states == {
        "mock.mock_haunted": RepairModuleState.SET_UP,
        "mock.mock_quiet": RepairModuleState.SET_UP,
    }

    await manager.async_on_unload()


async def test_a_rule_off_at_setup_is_never_set_up(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test a rule that is off costs nothing: no repair, nothing listening."""
    _switched_off_on_disk(hass_storage, "mock_haunted")

    manager = await _set_up(hass, freezer)

    assert _haunted(manager) == []
    assert _WAKE_UP not in hass.bus.async_listeners()
    assert manager.module_states == {
        "mock.mock_haunted": RepairModuleState.SWITCHED_OFF,
        "mock.mock_quiet": RepairModuleState.SET_UP,
    }

    await manager.async_on_unload()


async def test_a_rule_off_at_setup_takes_down_what_it_left(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issues an earlier run left go, as the rule never looks again.

    Except one that is ignored and that no repair said anything about this
    run. Its ignore lives on the issue alone, and deleting it would lose it.
    """
    _switched_off_on_disk(hass_storage, "mock_haunted")
    _leftover(hass, "mock_haunted_script.haunted_0badf00d")
    _leftover(hass, "mock_haunted_script.old_deadbeef", ignored=True)
    _leftover(hass, "mock_quiet_something")

    manager = await _set_up(hass, freezer)

    assert (
        issue_registry.async_get_issue(DOMAIN, "mock_haunted_script.haunted_0badf00d")
        is None
    )
    assert issue_registry.async_get_issue(DOMAIN, "mock_haunted_script.old_deadbeef")
    assert issue_registry.async_get_issue(DOMAIN, "mock_quiet_something")

    await manager.async_on_unload()


async def test_switching_off_takes_the_repair_down(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a rule switched off stops listening, and what it reported goes."""
    manager = await _set_up(hass, freezer)
    (haunted,) = _haunted(manager)

    _switch(hass, "mock_haunted", enabled=False)
    await hass.async_block_till_done()

    assert _haunted(manager) == []
    assert haunted.inspect_debouncer._shutdown_requested
    assert _WAKE_UP not in hass.bus.async_listeners()
    assert _haunted_issues(issue_registry) == []
    assert manager.module_states["mock.mock_haunted"] is RepairModuleState.SWITCHED_OFF

    # The premise: nothing that would have woken it does.
    hass.bus.async_fire(_WAKE_UP)
    await _come_due(hass, freezer)
    assert haunted.looks == 1

    await manager.async_on_unload()


async def test_switching_off_leaves_the_other_rules(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test switching one rule off leaves the repairs alongside it running."""
    manager = await _set_up(hass, freezer)
    (quiet,) = [
        repair for repair in manager.repairs if isinstance(repair, _QuietRepair)
    ]

    _switch(hass, "mock_haunted", enabled=False)
    await hass.async_block_till_done()

    assert manager.repairs == frozenset({quiet})
    assert manager.module_states["mock.mock_quiet"] is RepairModuleState.SET_UP

    await manager.async_on_unload()


async def test_switching_on_looks_straight_away(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a rule switched on is set up, and looks without waiting its turn."""
    _switched_off_on_disk(hass_storage, "mock_haunted")
    manager = await _set_up(hass, freezer)

    _switch(hass, "mock_haunted", enabled=True)
    await _come_due(hass, freezer)
    await hass.async_block_till_done()

    (haunted,) = _haunted(manager)
    assert haunted.looks == 1
    assert haunted.inspection_turn is manager.inspection_turn
    assert len(_haunted_issues(issue_registry)) == 1
    assert manager.module_states["mock.mock_haunted"] is RepairModuleState.SET_UP

    await manager.async_on_unload()


async def test_switching_on_again_is_a_fresh_repair(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a rule back on is a new repair, as a deactivated one stays that way."""
    manager = await _set_up(hass, freezer)
    (before,) = _haunted(manager)

    _switch(hass, "mock_haunted", enabled=False)
    await hass.async_block_till_done()
    _switch(hass, "mock_haunted", enabled=True)
    await _come_due(hass, freezer)
    await hass.async_block_till_done()

    (after,) = _haunted(manager)
    assert after is not before
    assert after.looks == 1

    # Woken up, the one that runs looks, and the one that went does not.
    hass.bus.async_fire(_WAKE_UP)
    await _come_due(hass, freezer)
    await hass.async_block_till_done()
    assert (before.looks, after.looks) == (1, 2)

    await manager.async_on_unload()


async def test_an_ignore_survives_off_and_on(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the same finding comes back ignored once its rule is back on.

    Switching off deletes the issue and the ignore on it, but Spook wrote the
    ignore down when it was pressed, and puts it back on the new issue.
    """
    manager = await _set_up(hass, freezer)
    (issue,) = _haunted_issues(issue_registry)
    ir.async_ignore_issue(hass, DOMAIN, issue.issue_id, ignore=True)

    _switch(hass, "mock_haunted", enabled=False)
    await hass.async_block_till_done()
    assert _haunted_issues(issue_registry) == []

    _switch(hass, "mock_haunted", enabled=True)
    await _come_due(hass, freezer)
    await hass.async_block_till_done()

    (back,) = _haunted_issues(issue_registry)
    assert back.issue_id == issue.issue_id
    assert back.dismissed_version is not None

    await manager.async_on_unload()


async def test_switched_off_while_it_looks_leaves_nothing(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a look under way when its rule goes off files nothing afterwards."""
    manager = await _set_up(hass, freezer)
    (haunted,) = _haunted(manager)
    may_look = asyncio.Event()
    monkeypatch.setattr(_HauntedRepair, "may_look", may_look)
    monkeypatch.setattr(_HauntedRepair, "finds", frozenset({"light.b"}))
    haunted.looking.clear()

    hass.bus.async_fire(_WAKE_UP)
    await _come_due(hass, freezer)
    assert haunted.looking.is_set()

    _switch(hass, "mock_haunted", enabled=False)
    await _let_tasks_run()
    may_look.set()
    await hass.async_block_till_done()

    assert _haunted_issues(issue_registry) == []
    assert _haunted(manager) == []

    await manager.async_on_unload()


async def test_off_and_on_again_quickly_runs_one_repair(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_storage: dict[str, Any],
) -> None:
    """Test switching back and forth ends where the settings end, once.

    Switching on waits for the repair to set up. Off and on again while it
    does wait their turn, and find the rule on: one repair, not two.
    """
    _switched_off_on_disk(hass_storage, "mock_haunted")
    manager = await _set_up(hass, freezer)
    may_start = asyncio.Event()
    monkeypatch.setattr(_HauntedRepair, "may_start", may_start)

    _switch(hass, "mock_haunted", enabled=True)
    await _let_tasks_run()
    _switch(hass, "mock_haunted", enabled=False)
    _switch(hass, "mock_haunted", enabled=True)
    may_start.set()
    await _let_tasks_run()
    await _come_due(hass, freezer)
    await hass.async_block_till_done()

    (haunted,) = _haunted(manager)
    assert haunted.looks == 1
    assert hass.bus.async_listeners()[_WAKE_UP] == 1
    assert manager.module_states["mock.mock_haunted"] is RepairModuleState.SET_UP

    await manager.async_on_unload()


async def test_on_and_off_again_quickly_runs_nothing(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_storage: dict[str, Any],
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test switched off while it sets up, the rule ends off and leaves nothing."""
    _switched_off_on_disk(hass_storage, "mock_haunted")
    manager = await _set_up(hass, freezer)
    may_start = asyncio.Event()
    monkeypatch.setattr(_HauntedRepair, "may_start", may_start)

    _switch(hass, "mock_haunted", enabled=True)
    await _let_tasks_run()
    _switch(hass, "mock_haunted", enabled=False)
    may_start.set()
    await _come_due(hass, freezer)
    await hass.async_block_till_done()

    assert _haunted(manager) == []
    assert _WAKE_UP not in hass.bus.async_listeners()
    assert _haunted_issues(issue_registry) == []
    assert manager.module_states["mock.mock_haunted"] is RepairModuleState.SWITCHED_OFF

    await manager.async_on_unload()


async def test_switched_off_while_setting_up_ends_off(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a rule switched off while the repairs set up is off once they are."""
    await async_setup_dismissals(hass)
    await async_setup_settings(hass)
    may_start = asyncio.Event()
    monkeypatch.setattr(_HauntedRepair, "may_start", may_start)
    manager = _StandInRepairManager(hass)
    setting_up = hass.async_create_task(manager.async_setup())
    await _let_tasks_run()
    assert manager.setup_state is RepairSetupState.SETTING_UP

    _switch(hass, "mock_haunted", enabled=False)
    may_start.set()
    await setting_up
    await _come_due(hass, freezer)
    await hass.async_block_till_done()

    assert manager.setup_state is RepairSetupState.SET_UP
    assert _haunted(manager) == []
    assert _WAKE_UP not in hass.bus.async_listeners()
    assert _haunted_issues(issue_registry) == []
    assert manager.module_states["mock.mock_haunted"] is RepairModuleState.SWITCHED_OFF

    await manager.async_on_unload()


async def test_switched_on_while_setting_up_ends_on(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_storage: dict[str, Any],
) -> None:
    """Test a rule switched on while the repairs set up runs once they are."""
    _switched_off_on_disk(hass_storage, "mock_haunted")
    await async_setup_dismissals(hass)
    await async_setup_settings(hass)
    may_start = asyncio.Event()
    monkeypatch.setattr(_QuietRepair, "async_activate", _waiting_for(may_start))
    manager = _StandInRepairManager(hass)
    setting_up = hass.async_create_task(manager.async_setup())
    await _let_tasks_run()
    assert manager.setup_state is RepairSetupState.SETTING_UP

    _switch(hass, "mock_haunted", enabled=True)
    may_start.set()
    await setting_up
    await _come_due(hass, freezer)
    await hass.async_block_till_done()

    (haunted,) = _haunted(manager)
    assert haunted.looks == 1
    assert manager.module_states["mock.mock_haunted"] is RepairModuleState.SET_UP

    await manager.async_on_unload()


def _waiting_for(event: asyncio.Event) -> Any:
    """Return an activation that waits for this event before it activates."""
    activate = AbstractSpookRepair.async_activate

    async def _async_activate(self: AbstractSpookRepair) -> None:
        await event.wait()
        await activate(self)

    return _async_activate


async def test_switched_while_unloading_changes_nothing(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_storage: dict[str, Any],
) -> None:
    """Test a rule on its way up when Spook goes does not stay behind running."""
    _switched_off_on_disk(hass_storage, "mock_haunted")
    manager = await _set_up(hass, freezer)
    may_start = asyncio.Event()
    monkeypatch.setattr(_HauntedRepair, "may_start", may_start)

    _switch(hass, "mock_haunted", enabled=True)
    await _let_tasks_run()
    await manager.async_on_unload()
    may_start.set()
    await _come_due(hass, freezer)
    await hass.async_block_till_done()

    assert _haunted(manager) == []
    assert _WAKE_UP not in hass.bus.async_listeners()


async def test_switched_after_unloading_changes_nothing(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a Spook that went neither takes down nor sets up any rule.

    What its repairs reported stays, the way it stays over any unload.
    """
    manager = await _set_up(hass, freezer)
    await manager.async_on_unload()

    _switch(hass, "mock_haunted", enabled=False)
    await hass.async_block_till_done()

    assert len(_haunted_issues(issue_registry)) == 1
    assert manager.module_states["mock.mock_haunted"] is RepairModuleState.SET_UP


async def test_a_rule_that_failed_to_set_up_is_not_tried_again(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test reading the settings again does not retry a rule that failed."""
    attempts: list[None] = []

    async def _async_activate(_: AbstractSpookRepair) -> None:
        attempts.append(None)
        msg = "Boo"
        raise RuntimeError(msg)

    monkeypatch.setattr(_HauntedRepair, "async_activate", _async_activate)
    manager = await _set_up(hass, freezer)

    _switch(hass, "mock_quiet", enabled=False)
    _switch(hass, "mock_quiet", enabled=True)
    await hass.async_block_till_done()

    assert len(attempts) == 1
    assert (
        manager.module_states["mock.mock_haunted"] is RepairModuleState.FAILED_TO_SET_UP
    )

    await manager.async_on_unload()


async def test_removing_spook_removes_the_settings(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test removing Spook takes its settings, and a save waiting stays away."""
    monkeypatch.setattr(hass.config, "config_dir", str(tmp_path))
    await async_setup_settings(hass)
    _switch(hass, "mock_haunted", enabled=False)

    await spook.async_remove_entry(hass, MockConfigEntry(domain=DOMAIN, data={}))
    freezer.tick(timedelta(minutes=1))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert STORAGE_KEY not in hass_storage


async def test_a_real_rule_off_on_disk_is_not_set_up(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Test the rule ID is the name of the repair in Spook's own modules."""
    # The Lovelace repairs need the Lovelace data container to activate.
    hass.data["lovelace"] = SimpleNamespace(dashboards={}, resources=None)
    _switched_off_on_disk(hass_storage, "automation_unknown_entity_references")
    await async_setup_settings(hass)
    switched_off = (
        "custom_components.spook.ectoplasms.automation.repairs."
        "unknown_entity_references"
    )

    manager = SpookRepairManager(hass)
    await manager.async_setup()

    rule_ids = {repair.repair for repair in manager.repairs}
    assert "automation_unknown_entity_references" not in rule_ids
    assert "automation_unknown_area_references" in rule_ids

    states = dict(manager.module_states)
    assert states.pop(switched_off) is RepairModuleState.SWITCHED_OFF
    assert set(states.values()) == {RepairModuleState.SET_UP}
    assert len(manager.repairs) == len(states)

    await manager.async_on_unload()


class _TickingRepair(AbstractSpookRepair):
    """A repair that looks again every minute, whatever happens."""

    domain = "mock"
    repair = "mock_ticking"
    inspect_interval = timedelta(minutes=1)

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the repair."""
        super().__init__(hass)
        self.looks = 0

    async def async_inspect(self) -> None:
        """Count the look."""
        self.looks += 1


class _TickingRepairManager(SpookRepairManager):
    """Repair manager setting up the ticking stand-in repair alone."""

    async def _async_load_repair_modules(self) -> list[ModuleType]:
        """Return the ticking stand-in repair module."""
        return [_module(_TickingRepair)]  # type: ignore[list-item]


async def _an_interval_passes(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Let one interval of the ticking repair pass, and its look run."""
    freezer.tick(timedelta(minutes=1))
    async_fire_time_changed(hass)
    await _come_due(hass, freezer)
    await hass.async_block_till_done()


async def test_a_rule_off_has_nothing_on_the_clock(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a repair that looks on an interval stops looking once it is off."""
    await async_setup_settings(hass)
    manager = _TickingRepairManager(hass)
    await manager.async_setup()
    await _come_due(hass, freezer)
    await hass.async_block_till_done()
    (ticking,) = manager.repairs
    assert isinstance(ticking, _TickingRepair)

    # The premise: on, the interval does bring a look.
    looks_while_on = ticking.looks
    await _an_interval_passes(hass, freezer)
    assert ticking.looks == looks_while_on + 1
    looks_while_on = ticking.looks

    _switch(hass, "mock_ticking", enabled=False)
    await hass.async_block_till_done()
    await _an_interval_passes(hass, freezer)
    await _an_interval_passes(hass, freezer)
    await _an_interval_passes(hass, freezer)

    assert ticking.looks == looks_while_on
    assert manager.repairs == frozenset()

    await manager.async_on_unload()


_AUTOMATION_RULE = "automation_unknown_entity_references"


class _AutomationReadingRepairManager(SpookRepairManager):
    """Repair manager setting up the automation entity references rule alone."""

    async def _async_load_repair_modules(self) -> list[ModuleType]:
        """Return the real module of the rule."""
        return [
            import_module(
                "custom_components.spook.ectoplasms.automation.repairs."
                "unknown_entity_references"
            )
        ]


async def test_switching_off_lets_go_of_what_the_rule_read(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a rule switched off and on keeps no more than one setup of it does.

    A repair that goes takes what it read along, the same as on an unload.
    Switched back and forth, every fresh repair would otherwise leave another
    set of readings with the automation, for a repair long gone.
    """
    owned: WeakKeyDictionary[Any, Any] = WeakKeyDictionary()
    monkeypatch.setattr(configuration_cache, "_READINGS", owned)
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "evening",
                "alias": "Evening",
                "triggers": [{"trigger": "event", "event_type": "dusk"}],
                "actions": [
                    {"action": "light.turn_on", "target": {"entity_id": "light.gone"}}
                ],
            }
        },
    )
    automation = hass.data[DATA_INSTANCES]["automation"].get_entity(
        "automation.evening"
    )
    await async_setup_settings(hass)
    manager = _AutomationReadingRepairManager(hass)
    await manager.async_setup()
    await _come_due(hass, freezer)
    await hass.async_block_till_done()
    (first,) = manager.repairs

    # The premise: the rule read the automation, and kept what it read.
    assert first._remembered in owned[automation]
    readers_kept = len(owned[automation])

    _switch(hass, _AUTOMATION_RULE, enabled=False)
    await hass.async_block_till_done()
    assert first._remembered not in owned[automation]

    for _ in range(3):
        _switch(hass, _AUTOMATION_RULE, enabled=True)
        await _come_due(hass, freezer)
        await hass.async_block_till_done()
        _switch(hass, _AUTOMATION_RULE, enabled=False)
        await hass.async_block_till_done()

    _switch(hass, _AUTOMATION_RULE, enabled=True)
    await _come_due(hass, freezer)
    await hass.async_block_till_done()

    (last,) = manager.repairs
    assert last._remembered in owned[automation]
    assert len(owned[automation]) == readers_kept

    await manager.async_on_unload()


class _EntityOwnedRepair(_QuietRepair):
    """A repair that files its issues under an entity, by its entity ID."""

    repair = "mock_entity_owned"
    excluded_by_label = "entity"


class _WithEntityOwnedRepairManager(SpookRepairManager):
    """Repair manager with a repair that files under entities."""

    async def _async_load_repair_modules(self) -> list[ModuleType]:
        """Return the stand-in repair modules."""
        return [_module(_EntityOwnedRepair), _QUIET]  # type: ignore[list-item]


async def test_an_ignore_of_a_rule_off_follows_a_rename(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
    entity_registry: er.EntityRegistry,
) -> None:
    """Test what was ignored while a rule was on moves while it is off.

    Switched on again, it finds the entity under its new ID, and what was
    ignored in it has to be there.
    """
    _switched_off_on_disk(hass_storage, "mock_entity_owned")
    await async_setup_dismissals(hass)
    await async_setup_settings(hass)
    manager = _WithEntityOwnedRepairManager(hass)
    await manager.async_setup()
    await _come_due(hass, freezer)
    await hass.async_block_till_done()

    dismissals = hass.data[DATA_DISMISSALS]
    entry = entity_registry.async_get_or_create("light", "hue", "old")
    dismissals.async_dismiss("mock_entity_owned", entry.entity_id, {"light.a"})
    dismissals.async_dismiss("mock_quiet", entry.entity_id, {"light.a"})

    entity_registry.async_update_entity(entry.entity_id, new_entity_id="light.new")

    assert dismissals.async_dismissed("mock_entity_owned", "light.new") == {"light.a"}
    # Not a repair that files under entities: what looks like one is not.
    assert dismissals.async_dismissed("mock_quiet", entry.entity_id) == {"light.a"}

    await manager.async_on_unload()
