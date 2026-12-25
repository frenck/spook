"""Tests for the Spook config entry setup."""

from __future__ import annotations

import asyncio

from datetime import timedelta
from pathlib import Path
from textwrap import dedent
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock
import json
import logging
import sys

import pytest
from pytest_homeassistant.common import (
    MockConfigEntry,
    MockUser,
    async_capture_events,
    async_fire_time_changed,
)

from homeassistant.config_entries import (
    SOURCE_USER,
    ConfigEntryDisabler,
    ConfigEntryState,
)
from homeassistant.const import (
    EVENT_HOMEASSISTANT_FINAL_WRITE,
    EVENT_HOMEASSISTANT_START,
    EVENT_HOMEASSISTANT_STARTED,
    RESTART_EXIT_CODE,
)
from homeassistant.components.automation import EVENT_AUTOMATION_TRIGGERED
from homeassistant.core import Context, CoreState
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import entity_registry as er, issue_registry as ir, llm
from homeassistant.helpers.llm import LLMContext
from homeassistant.util import dt as dt_util
from homeassistant.loader import (
    IntegrationNotFound,
    async_get_custom_components,
    async_get_integration,
)
from homeassistant.setup import async_setup_component

import custom_components
from custom_components import spook
from custom_components.spook.runs.automation_runs import async_get_automation_runs
from custom_components.spook.const import DOMAIN, LLM_API_ID
from custom_components.spook.xray.device_availability import DATA_DEVICE_AVAILABILITY
from custom_components.spook.ectoplasms.light.fading import DATA_LIGHT_FADES
from custom_components.spook.ectoplasms.script.services import (
    cancel_scheduled_run,
    list_scheduled_runs,
    run_at,
    run_in,
)
from custom_components.spook.ectoplasms.spook.editor.handoff import issue_template
from custom_components.spook.ectoplasms.media_player.fading import (
    DATA_VOLUME_FADES,
)
from custom_components.spook.issues.dismissals import (
    DATA_DISMISSALS,
    STORAGE_KEY as DISMISSALS_KEY,
    async_get_dismissals,
)
from custom_components.spook.references.entity_renames import (
    DATA_ENTITY_RENAMES,
    STORAGE_KEY as RENAMES_KEY,
    async_get_entity_renames,
)
from custom_components.spook.writing.managed_editor import AUTOMATIONS
from custom_components.spook.happiness.gathering import DATA_HAPPINESS
from custom_components.spook.happiness.lasts import STORAGE_KEY as LASTS_KEY
from custom_components.spook.repairs import RepairSetupState
from custom_components.spook.runs.history import async_get_run_history
from custom_components.spook.runs.scheduled_runs import (
    STORAGE_KEY as SCHEDULED_RUNS_KEY,
    async_get_scheduled_runs,
)
from custom_components.spook.controls.timed_states import (
    DATA_TIMED_STATES,
    STORAGE_KEY as TIMED_STATES_KEY,
)
from custom_components.spook.xray.unreachable import (
    DATA_XRAY_UNREACHABLE,
    STORAGE_KEY as XRAY_UNREACHABLE_KEY,
)
from custom_components.spook.base.integration_linking import (
    link_sub_integrations,
    unlink_sub_integrations,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant


pytestmark = pytest.mark.usefixtures("skip_dependency_setup")


class _NoopSpookServiceManager:
    """No-op service manager for setup lifecycle tests."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the no-op service manager."""
        self.hass = hass

    async def async_setup(self) -> None:
        """Set up no services."""

    def async_on_unload(self) -> None:
        """Unload no services."""


class _NoopSpookRepairManager:
    """No-op repair manager for setup lifecycle tests."""

    # What Spook's happiness reads of a repair manager: no rules at all.
    setup_state = RepairSetupState.SET_UP
    repairs: frozenset[Any] = frozenset()
    rules: dict[str, Any] = {}

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the no-op repair manager."""
        self.hass = hass

    async def async_setup(self, *, spread_first_inspections: bool = False) -> None:
        """Set up no repairs."""

    async def async_on_unload(self) -> None:
        """Unload no repairs."""

    def async_note_the_unload(self) -> None:
        """Note an unload, with no rules to stop switching."""


class _RegisterCheckingServiceManager:
    """Service manager that records what was in place before it registered."""

    had_the_register: bool | None = None

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the checking service manager."""
        self.hass = hass

    async def async_setup(self) -> None:
        """Record whether the timed-state register and the fades were there."""
        type(self).had_the_register = all(
            key in self.hass.data
            for key in (DATA_TIMED_STATES, DATA_LIGHT_FADES, DATA_VOLUME_FADES)
        )

    def async_on_unload(self) -> None:
        """Unload no services."""


class _ScriptActionsServiceManager:
    """Service manager that sets up the actions that schedule script runs."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the service manager."""
        self.hass = hass
        self.services = [
            module.SpookService(hass)
            for module in (run_in, run_at, cancel_scheduled_run, list_scheduled_runs)
        ]

    async def async_setup(self) -> None:
        """Set up the four actions."""
        for service in self.services:
            assert service.async_register()

    def async_on_unload(self) -> None:
        """Take the four actions away again."""
        for service in self.services:
            service.async_unregister()


class _FailingSpookServiceManager:
    """Service manager that fails halfway through setting up."""

    unloads = 0

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the failing service manager."""
        self.hass = hass

    async def async_setup(self) -> None:
        """Fail, as an injection that raised would."""
        msg = "Boo! Halfway through"
        raise RuntimeError(msg)

    def async_on_unload(self) -> None:
        """Record that it was torn down."""
        type(self).unloads += 1


class _RecordingSpookRepairManager:
    """Repair manager that records whether it was set up."""

    # What Spook's happiness reads of a repair manager: no rules at all.
    setup_state = RepairSetupState.SET_UP
    repairs: frozenset[Any] = frozenset()
    rules: dict[str, Any] = {}

    setups = 0
    spread: list[bool] = []

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the recording repair manager."""
        self.hass = hass

    async def async_setup(self, *, spread_first_inspections: bool = False) -> None:
        """Record that repairs were set up, and whether they take turns."""
        type(self).setups += 1
        type(self).spread.append(spread_first_inspections)

    async def async_on_unload(self) -> None:
        """Unload no repairs."""

    def async_note_the_unload(self) -> None:
        """Note an unload, with no rules to stop switching."""


def _sub_integration_names() -> set[str]:
    """Return bundled Spook sub-integration names."""
    return {
        manifest.parent.name
        for manifest in (
            Path(__file__).parents[1] / "custom_components" / DOMAIN / "integrations"
        ).rglob("*/manifest.json")
    }


def _create_sub_integration_sources(config_dir: Path) -> None:
    """Create matching config-dir source folders for Spook sub-integrations."""
    for name in _sub_integration_names():
        (config_dir / "custom_components" / DOMAIN / "integrations" / name).mkdir(
            parents=True,
            exist_ok=True,
        )


def _link_sub_integrations_noop(_hass: HomeAssistant) -> set[str]:
    """Skip sub-integration symlink creation during lifecycle tests."""
    return set()


def _link_spook_inverse(_hass: HomeAssistant) -> set[str]:
    """Pretend the inverse sub integration was linked again."""
    return {"spook_inverse"}


async def test_setup_entry_loads_and_unloads(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test Spook can be loaded and unloaded as a config entry."""

    async def async_forward_no_platforms(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
    ) -> None:
        """Forward no ectoplasm setup during the lifecycle smoke test."""

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", _link_sub_integrations_noop)
    monkeypatch.setattr(spook, "async_forward_setup_entry", async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoopSpookServiceManager)
    monkeypatch.setattr(spook, "SpookRepairManager", _NoopSpookRepairManager)

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    assert entry.state is ConfigEntryState.LOADED

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()

    assert entry.state is ConfigEntryState.NOT_LOADED


async def test_a_service_setup_that_fails_is_torn_down(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test services that fail to set up are unloaded again.

    By then the manager is already listening for components that load later.
    Left like that, it would go on registering actions for a Spook that
    never loaded.
    """

    async def async_forward_no_platforms(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
    ) -> None:
        """Forward no ectoplasm setup."""

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", _link_sub_integrations_noop)
    monkeypatch.setattr(spook, "async_forward_setup_entry", async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _FailingSpookServiceManager)
    monkeypatch.setattr(spook, "SpookRepairManager", _NoopSpookRepairManager)

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)

    assert not await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    assert entry.state is ConfigEntryState.SETUP_ERROR
    assert _FailingSpookServiceManager.unloads == 1


async def test_setup_entry_starts_and_stops_the_automation_run_register(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the config entry owns the automation run register.

    A condition inside an action sequence is only built once that sequence
    runs, which is after the automation announced itself, so the register has
    to be listening before any of that. Nothing else in the suite proves the
    entry is what starts it: the condition tests all have a register running
    for their own reasons.
    """

    async def async_forward_no_platforms(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
    ) -> None:
        """Forward no ectoplasm setup during the lifecycle smoke test."""

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", _link_sub_integrations_noop)
    monkeypatch.setattr(spook, "async_forward_setup_entry", async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoopSpookServiceManager)
    monkeypatch.setattr(spook, "SpookRepairManager", _NoopSpookRepairManager)

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)

    assert EVENT_AUTOMATION_TRIGGERED not in hass.bus.async_listeners()

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    assert EVENT_AUTOMATION_TRIGGERED in hass.bus.async_listeners()

    hass.bus.async_fire(
        EVENT_AUTOMATION_TRIGGERED,
        {"entity_id": "automation.goodnight"},
        context=Context(id="a-run"),
    )
    await hass.async_block_till_done()

    runs = async_get_automation_runs(hass)
    assert runs.async_which("a-run") == "automation.goodnight"

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()

    assert EVENT_AUTOMATION_TRIGGERED not in hass.bus.async_listeners()
    assert runs.async_which("a-run") is None, "kept remembering after unloading"


async def test_setup_entry_has_the_register_before_the_actions(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the timed-state register is in place before any action can be called.

    `automation.snooze` and `automation.turn_on_for` reach for it the moment
    somebody calls one, so registering the actions first leaves a window where
    the action exists and the register does not. That window is a real one: an
    automation set off by Home Assistant starting can call it.
    """

    async def async_forward_no_platforms(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
    ) -> None:
        """Forward no ectoplasm setup during the lifecycle smoke test."""

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", _link_sub_integrations_noop)
    monkeypatch.setattr(spook, "async_forward_setup_entry", async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _RegisterCheckingServiceManager)
    monkeypatch.setattr(spook, "SpookRepairManager", _NoopSpookRepairManager)
    monkeypatch.setattr(_RegisterCheckingServiceManager, "had_the_register", None)

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    assert _RegisterCheckingServiceManager.had_the_register is True, (
        "the actions were registered before the register they reach for"
    )

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()

    assert DATA_TIMED_STATES not in hass.data, "the register outlived the entry"
    assert DATA_LIGHT_FADES not in hass.data, "the fades outlived the entry"
    assert DATA_VOLUME_FADES not in hass.data, "the volume fades outlived the entry"


async def test_nothing_of_an_editor_outlives_the_entry(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test what is kept for the VS Code extension goes with Spook."""

    async def async_forward_no_platforms(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
    ) -> None:
        """Forward no ectoplasm setup during the lifecycle smoke test."""

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", _link_sub_integrations_noop)
    monkeypatch.setattr(spook, "async_forward_setup_entry", async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoopSpookServiceManager)
    monkeypatch.setattr(spook, "SpookRepairManager", _NoopSpookRepairManager)

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    issue_template(hass, "somebody", "{{ now() }}")
    await AUTOMATIONS.async_files(hass)
    kept = {"spook_editor_handoffs", "spook_editor_snapshots"}
    assert kept <= hass.data.keys()

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()

    assert not kept & hass.data.keys()


async def test_setup_entry_starts_and_stops_the_run_history(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the config entry owns the run history as well.

    Same reason as the register above: a condition inside an action sequence
    is only built once that sequence runs, and a history that started then
    would have missed the runs it is being asked to count.
    """

    async def async_forward_no_platforms(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
    ) -> None:
        """Forward no ectoplasm setup during the lifecycle smoke test."""

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", _link_sub_integrations_noop)
    monkeypatch.setattr(spook, "async_forward_setup_entry", async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoopSpookServiceManager)
    monkeypatch.setattr(spook, "SpookRepairManager", _NoopSpookRepairManager)

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)

    # Asserted through behaviour rather than the listener list: the context
    # register listens to the same event, so its presence proves nothing.
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    history = async_get_run_history(hass)
    hass.bus.async_fire(EVENT_AUTOMATION_TRIGGERED, {"entity_id": "automation.nightly"})
    await hass.async_block_till_done()
    assert history.async_runs_within("automation.nightly", timedelta(hours=1)) == 1

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()

    assert history.async_runs_within("automation.nightly", timedelta(hours=1)) == 0

    hass.bus.async_fire(EVENT_AUTOMATION_TRIGGERED, {"entity_id": "automation.nightly"})
    await hass.async_block_till_done()
    assert history.async_runs_within("automation.nightly", timedelta(hours=1)) == 0, (
        "carried on listening after unloading"
    )


async def test_setup_entry_offers_the_tools_while_loaded(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the tools come with Spook, go when it unloads, and return on a reload.

    A tool of an unloaded Spook would hand an assistant repairs nobody
    keeps an eye on anymore.
    """

    async def async_forward_no_platforms(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
    ) -> None:
        """Forward no ectoplasm setup during the lifecycle smoke test."""

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", _link_sub_integrations_noop)
    monkeypatch.setattr(spook, "async_forward_setup_entry", async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoopSpookServiceManager)
    monkeypatch.setattr(spook, "SpookRepairManager", _NoopSpookRepairManager)

    # Set up alongside Spook as its dependencies, which these tests skip.
    hass.config.components.update({"homeassistant", "repairs"})

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)

    async def _offered() -> set[str]:
        """Return the names of the tools Spook's API hands out right now."""
        if LLM_API_ID not in {api.id for api in llm.async_get_apis(hass)}:
            return set()

        llm_context = LLMContext(
            platform="test",
            context=Context(user_id=hass_admin_user.id),
            language="en",
            assistant=None,
            device_id=None,
        )
        api = await llm.async_get_api(hass, LLM_API_ID, llm_context)
        return {tool.name for tool in api.tools}

    assert not await _offered()

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert "spook__list_ghosts" in await _offered()

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
    assert not await _offered()

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert "spook__list_ghosts" in await _offered()

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()


async def test_unload_after_start_does_not_remove_fired_one_time_listeners(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test unloading after start does not remove fired one-time listeners again."""

    async def async_forward_no_platforms(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
    ) -> None:
        """Forward no ectoplasm setup during the lifecycle smoke test."""

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", _link_sub_integrations_noop)
    monkeypatch.setattr(spook, "async_forward_setup_entry", async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoopSpookServiceManager)
    monkeypatch.setattr(spook, "SpookRepairManager", _NoopSpookRepairManager)

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)
    await hass.async_block_till_done()

    with caplog.at_level(logging.ERROR, logger="homeassistant.core"):
        assert await hass.config_entries.async_unload(entry.entry_id)
        await hass.async_block_till_done()

    assert "Unable to remove unknown job listener" not in caplog.text


def test_link_sub_integrations_creates_links_idempotently_and_unlinks(
    tmp_path: Path,
) -> None:
    """Test sub-integration links are created, skipped, and removed."""
    fake_hass = SimpleNamespace(config=SimpleNamespace(config_dir=tmp_path))
    _create_sub_integration_sources(tmp_path)

    assert link_sub_integrations(fake_hass) == set(_sub_integration_names())

    for name in _sub_integration_names():
        link = tmp_path / "custom_components" / name
        assert link.is_symlink()
        assert link.readlink() == (
            tmp_path / "custom_components" / DOMAIN / "integrations" / name
        )

    assert link_sub_integrations(fake_hass) == set()

    unlink_sub_integrations(fake_hass)

    for name in _sub_integration_names():
        assert not (tmp_path / "custom_components" / name).exists()


async def test_remove_entry_unlinks_sub_integrations(
    hass: HomeAssistant,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test removing Spook unlinks the sub-integrations."""
    monkeypatch.setattr(hass.config, "config_dir", str(tmp_path))
    _create_sub_integration_sources(tmp_path)
    assert link_sub_integrations(hass)

    await spook.async_remove_entry(hass, MockConfigEntry(domain=DOMAIN, data={}))

    for name in _sub_integration_names():
        assert not (tmp_path / "custom_components" / name).exists()


_FRESH_SUB_INTEGRATION = "spook_freshly_linked"


@pytest.fixture(name="fresh_sub_integration")
def fixture_fresh_sub_integration(
    hass: HomeAssistant,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> Iterator[Callable[[], None]]:
    """Return a callable that links a sub integration nothing has seen yet.

    The test config dir is shared, and other tests leave the real sub
    integrations linked in it. A name of its own keeps this one new to the
    loader, which is the point.
    """
    source = tmp_path / _FRESH_SUB_INTEGRATION
    source.mkdir()
    (source / "manifest.json").write_text(
        json.dumps(
            {
                "domain": _FRESH_SUB_INTEGRATION,
                "name": "Spook freshly linked",
                "codeowners": [],
                "config_flow": True,
                "documentation": "https://spook.boo",
                "integration_type": "helper",
                "iot_class": "calculated",
                "version": "0.0.0",
            }
        )
    )
    (source / "__init__.py").write_text('"""Spook freshly linked."""\n')
    (source / "config_flow.py").write_text(
        dedent(
            f"""\
            \"\"\"Config flow for a freshly linked sub integration.\"\"\"

            from homeassistant.config_entries import ConfigFlow


            class FreshlyLinkedConfigFlow(ConfigFlow, domain="{_FRESH_SUB_INTEGRATION}"):
                \"\"\"Show one form.\"\"\"

                async def async_step_user(self, user_input=None):
                    \"\"\"Show the form.\"\"\"
                    return self.async_show_form(step_id="user")
            """
        )
    )

    custom_components_dir = Path(hass.config.config_dir) / "custom_components"
    custom_components_dir.mkdir(exist_ok=True)
    monkeypatch.setattr(
        custom_components,
        "__path__",
        [*custom_components.__path__, str(custom_components_dir)],
    )
    link = custom_components_dir / _FRESH_SUB_INTEGRATION

    def link_fresh_sub_integration() -> None:
        """Link it in, the way Spook does on a fresh install."""
        link.symlink_to(source, target_is_directory=True)

    yield link_fresh_sub_integration

    link.unlink(missing_ok=True)
    sys.modules.pop(f"custom_components.{_FRESH_SUB_INTEGRATION}", None)
    sys.modules.pop(f"custom_components.{_FRESH_SUB_INTEGRATION}.config_flow", None)


async def test_setup_entry_loads_freshly_linked_sub_integration(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    fresh_sub_integration: Callable[[], None],
) -> None:
    """Test a sub integration linked during setup loads without a restart.

    The loader scans custom_components once and keeps that list. A sub
    integration linked in after the scan is unknown to it, which is why Spook
    used to ask for a restart. Spook now has the loader scan again.
    """

    def link_and_report_a_change(_hass: HomeAssistant) -> set[str]:
        """Link the fresh sub integration, and report it."""
        fresh_sub_integration()
        return {_FRESH_SUB_INTEGRATION}

    async def async_forward_no_platforms(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
    ) -> None:
        """Forward no ectoplasm setup."""

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "async_forward_setup_entry", async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoopSpookServiceManager)
    monkeypatch.setattr(spook, "SpookRepairManager", _NoopSpookRepairManager)
    monkeypatch.setattr(spook, "link_sub_integrations", link_and_report_a_change)

    # The scan has happened, as it has on any running Home Assistant.
    assert _FRESH_SUB_INTEGRATION not in await async_get_custom_components(hass)

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    integration = await async_get_integration(hass, _FRESH_SUB_INTEGRATION)
    assert integration.config_flow
    assert ir.async_get(hass).async_get_issue(DOMAIN, "restart_required") is None

    result = await hass.config_entries.flow.async_init(
        _FRESH_SUB_INTEGRATION,
        context={"source": SOURCE_USER},
    )
    assert result["type"] is FlowResultType.FORM

    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_freshly_linked_sub_integration_unknown_without_rescan(
    hass: HomeAssistant,
    fresh_sub_integration: Callable[[], None],
) -> None:
    """Test the loader misses a sub integration linked after its scan.

    This is the premise the rescan in setup rests on. Should the loader ever
    look again by itself, this fails, and the rescan can go.
    """
    await async_get_custom_components(hass)
    fresh_sub_integration()

    with pytest.raises(IntegrationNotFound):
        await async_get_integration(hass, _FRESH_SUB_INTEGRATION)


def _patch_setup_for_restart_tests(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Strip setup down to the sub integration linking."""

    async def async_forward_no_platforms(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
    ) -> None:
        """Forward no ectoplasm setup during restart tests."""

    async def async_forward_entry_setups_noop(
        _entry: ConfigEntry,
        _platforms: list[str],
    ) -> None:
        """Forward no platform setup during restart tests."""

    def setup_cache_invalidation_noop(_hass: HomeAssistant) -> Callable[[], None]:
        """Skip entity ID cache invalidation listeners during restart tests."""
        return lambda: None

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "async_forward_setup_entry", async_forward_no_platforms)
    monkeypatch.setattr(
        hass.config_entries,
        "async_forward_entry_setups",
        async_forward_entry_setups_noop,
    )
    monkeypatch.setattr(spook, "SpookServiceManager", _NoopSpookServiceManager)
    monkeypatch.setattr(spook, "SpookRepairManager", _NoopSpookRepairManager)
    monkeypatch.setattr(spook, "link_sub_integrations", _link_spook_inverse)
    monkeypatch.setattr(
        spook,
        "async_setup_all_entity_ids_cache_invalidation",
        setup_cache_invalidation_noop,
    )


@pytest.mark.parametrize(
    "state",
    [CoreState.not_running, CoreState.starting, CoreState.running],
)
async def test_setup_entry_restarts_for_helpers_left_without_their_link(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    state: CoreState,
) -> None:
    """Test a helper whose sub integration link went missing gets a restart.

    Home Assistant found nothing to set the helper up with when it started,
    and does not try again. Linking and rescanning is too late for it.
    """
    _patch_setup_for_restart_tests(hass, monkeypatch)
    original_async_stop = hass.async_stop
    async_stop = AsyncMock()
    monkeypatch.setattr(hass, "async_stop", async_stop)
    monkeypatch.setattr(hass, "state", state)

    MockConfigEntry(domain="spook_inverse", data={}).add_to_hass(hass)
    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)

    result = await spook.async_setup_entry(hass, entry)

    assert result is (state == CoreState.running)

    if state == CoreState.not_running:
        async_stop.assert_not_called()
        hass.bus.async_fire(EVENT_HOMEASSISTANT_START)

    await hass.async_block_till_done()

    if state == CoreState.running:
        async_stop.assert_not_called()
        issue = ir.async_get(hass).async_get_issue(DOMAIN, "restart_required")
        assert issue is not None
        assert issue.severity is ir.IssueSeverity.WARNING
        assert issue.translation_key == "restart_required"
        # Set up in a home that runs, it waits for the home to settle. That
        # wait would outlive the test.
        hass.data[DATA_DEVICE_AVAILABILITY].async_stop()
        hass.data[DATA_XRAY_UNREACHABLE].async_stop()
        await original_async_stop()
        return

    async_stop.assert_awaited_once_with(RESTART_EXIT_CODE)
    assert ir.async_get(hass).async_get_issue(DOMAIN, "restart_required") is None
    monkeypatch.setattr(hass, "state", CoreState.running)
    await original_async_stop()


@pytest.mark.parametrize(
    ("entry_state", "disabled_by"),
    [
        (ConfigEntryState.LOADED, None),
        (ConfigEntryState.SETUP_RETRY, None),
        (ConfigEntryState.SETUP_ERROR, None),
        (ConfigEntryState.NOT_LOADED, ConfigEntryDisabler.USER),
    ],
)
async def test_setup_entry_does_not_restart_for_helpers_not_waiting(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    entry_state: ConfigEntryState,
    disabled_by: ConfigEntryDisabler | None,
) -> None:
    """Test a helper that is not left waiting is no reason to restart.

    A loaded one runs on code already in memory, the link is only back for
    the next start. One that failed or retries had its code found and run, a
    restart changes nothing for it. A disabled one is not meant to be set up
    at all.
    """
    _patch_setup_for_restart_tests(hass, monkeypatch)
    original_async_stop = hass.async_stop
    async_stop = AsyncMock()
    monkeypatch.setattr(hass, "async_stop", async_stop)
    monkeypatch.setattr(hass, "state", CoreState.starting)

    helper = MockConfigEntry(
        domain="spook_inverse",
        data={},
        state=entry_state,
        disabled_by=disabled_by,
    )
    helper.add_to_hass(hass)
    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)

    assert await spook.async_setup_entry(hass, entry) is True
    await hass.async_block_till_done()

    async_stop.assert_not_called()
    assert ir.async_get(hass).async_get_issue(DOMAIN, "restart_required") is None

    # The helper only pretends to be loaded. Left that way, the hass fixture
    # unloads it after the stop below, and importing its code for that fails
    # on a stopped Home Assistant. Whether it gets that far depends on the
    # tests that ran before in the same process. Spook's happiness follows
    # every entry state, and Spook is never unloaded here, so it is stopped
    # first: what the change would schedule would outlive the test. The same
    # for what follows which devices dropped off, and since when they are
    # not reachable.
    hass.data[DATA_HAPPINESS].async_stop()
    hass.data[DATA_DEVICE_AVAILABILITY].async_stop()
    hass.data[DATA_XRAY_UNREACHABLE].async_stop()
    helper.mock_state(hass, ConfigEntryState.NOT_LOADED)

    monkeypatch.setattr(hass, "state", CoreState.running)
    await original_async_stop()


async def test_repairs_are_set_up_when_loaded_after_start(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test repairs still start when the entry loads after Home Assistant did.

    Reloading the config entry, or setting Spook up for the first time on a
    running instance, re-runs async_setup_entry long after
    EVENT_HOMEASSISTANT_STARTED has fired. Waiting for that event alone leaves
    every repair check dead until a core restart, with nothing in the log.
    """

    async def async_forward_no_platforms(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
    ) -> None:
        """Forward no ectoplasm setup."""

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", _link_sub_integrations_noop)
    monkeypatch.setattr(spook, "async_forward_setup_entry", async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoopSpookServiceManager)
    monkeypatch.setattr(spook, "SpookRepairManager", _RecordingSpookRepairManager)
    monkeypatch.setattr(_RecordingSpookRepairManager, "setups", 0)
    monkeypatch.setattr(_RecordingSpookRepairManager, "spread", [])

    hass.set_state(CoreState.running)

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    assert _RecordingSpookRepairManager.setups == 1

    # A running house is a quiet one: no reason to make anything wait.
    assert _RecordingSpookRepairManager.spread == [False]


async def test_repairs_are_set_up_once_when_loaded_before_start(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the normal boot path still sets repairs up exactly once."""

    async def async_forward_no_platforms(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
    ) -> None:
        """Forward no ectoplasm setup."""

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", _link_sub_integrations_noop)
    monkeypatch.setattr(spook, "async_forward_setup_entry", async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoopSpookServiceManager)
    monkeypatch.setattr(spook, "SpookRepairManager", _RecordingSpookRepairManager)
    monkeypatch.setattr(_RecordingSpookRepairManager, "setups", 0)
    monkeypatch.setattr(_RecordingSpookRepairManager, "spread", [])

    hass.set_state(CoreState.not_running)

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    # Nothing yet, repairs deliberately wait for a settled instance.
    assert _RecordingSpookRepairManager.setups == 0

    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)
    await hass.async_block_till_done()

    assert _RecordingSpookRepairManager.setups == 1

    # Only just started, so the first looks take turns. #1898.
    assert _RecordingSpookRepairManager.spread == [True]


async def test_repairs_still_starting_when_spook_unloads_are_torn_down(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test repairs set up after Spook already went are torn down at once.

    Repairs start once Home Assistant has, and starting them takes a moment.
    Disabling or reloading Spook in that moment used to finish first, and the
    repairs carried on starting afterwards with nothing left to stop them:
    inspecting a disabled Spook, or running twice next to the reloaded one.
    """

    async def async_forward_no_platforms(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
    ) -> None:
        """Forward no ectoplasm setup during the lifecycle smoke test."""

    starting = asyncio.Event()
    carry_on = asyncio.Event()
    torn_down: list[bool] = []

    class _SlowSpookRepairManager(_NoopSpookRepairManager):
        """Repair manager that takes its time to start."""

        async def async_setup(
            self,
            *,
            spread_first_inspections: bool = False,  # noqa: ARG002
        ) -> None:
            starting.set()
            await carry_on.wait()

        async def async_on_unload(self) -> None:
            torn_down.append(True)

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", _link_sub_integrations_noop)
    monkeypatch.setattr(spook, "async_forward_setup_entry", async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoopSpookServiceManager)
    monkeypatch.setattr(spook, "SpookRepairManager", _SlowSpookRepairManager)
    monkeypatch.setattr(hass, "state", CoreState.starting)

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)
    await starting.wait()

    assert await hass.config_entries.async_unload(entry.entry_id)
    carry_on.set()
    await hass.async_block_till_done()

    assert torn_down == [True]


@pytest.fixture(name="spook_without_the_rest")
def fixture_spook_without_the_rest(monkeypatch: pytest.MonkeyPatch) -> None:
    """Set Spook up with its stores, and without platforms, actions or repairs."""

    async def async_forward_no_platforms(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
    ) -> None:
        """Forward no ectoplasm setup."""

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", _link_sub_integrations_noop)
    monkeypatch.setattr(spook, "unlink_sub_integrations", lambda _hass: None)
    monkeypatch.setattr(spook, "async_forward_setup_entry", async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoopSpookServiceManager)
    monkeypatch.setattr(spook, "SpookRepairManager", _NoopSpookRepairManager)


async def _rename_and_ignore(
    hass: HomeAssistant, entity_registry: er.EntityRegistry, name: str
) -> None:
    """Rename an entity and ignore a finding, so both stores have a save waiting."""
    entity_id = entity_registry.async_get_or_create(
        "light", "hue", name, suggested_object_id=name
    ).entity_id
    entity_registry.async_update_entity(entity_id, new_entity_id=f"{entity_id}_new")
    async_get_dismissals(hass).async_dismiss("mock_repair", "script.x", {entity_id})
    await hass.async_block_till_done()


@pytest.mark.usefixtures("spook_without_the_rest")
async def test_spook_writes_down_renames_and_ignores(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    hass_storage: dict[str, Any],
) -> None:
    """Test the config entry is what sets the rename log and the dismissals up."""
    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    await _rename_and_ignore(hass, entity_registry, "a")
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()

    assert set(hass_storage[RENAMES_KEY]["data"]) == {"light.a"}
    assert hass_storage[DISMISSALS_KEY]["data"] == {
        "mock_repair": {"script.x": ["light.a"]}
    }


@pytest.mark.usefixtures("spook_without_the_rest")
async def test_removing_spook_removes_what_it_wrote_down(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    hass_storage: dict[str, Any],
) -> None:
    """Test removing Spook takes its renames and dismissals with it.

    For good: a save still waiting, or the final write on the way down, does
    not put them back. Spook added again in the same run starts from nothing.
    """
    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    # On disk, and another save on its way.
    await _rename_and_ignore(hass, entity_registry, "a")
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=1))
    await hass.async_block_till_done()
    assert RENAMES_KEY in hass_storage
    assert DISMISSALS_KEY in hass_storage
    await _rename_and_ignore(hass, entity_registry, "b")

    # An issue of Spook that somebody ignored, and one that is not Spook's.
    for domain in (DOMAIN, "light"):
        ir.async_create_issue(
            hass,
            domain,
            "mock_repair_ignored",
            is_fixable=False,
            severity=ir.IssueSeverity.WARNING,
            translation_key="mock_repair",
        )
        ir.async_ignore_issue(hass, domain, "mock_repair_ignored", ignore=True)

    await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()

    assert RENAMES_KEY not in hass_storage
    assert DISMISSALS_KEY not in hass_storage
    assert DATA_ENTITY_RENAMES not in hass.data
    assert DATA_DISMISSALS not in hass.data

    # Its issues are gone with it, and the ignore each one held. Left in the
    # registry, Spook added again would find the ignore and keep it.
    issue_registry = ir.async_get(hass)
    assert not [domain for domain, _ in issue_registry.issues if domain == DOMAIN]
    assert issue_registry.async_get_issue("light", "mock_repair_ignored")

    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=1))
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()

    assert RENAMES_KEY not in hass_storage
    assert DISMISSALS_KEY not in hass_storage

    # Added again, from nothing, and writing to a store of its own.
    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    assert async_get_entity_renames(hass).async_renamed_to("light.a") is None
    assert async_get_dismissals(hass).async_dismissed("mock_repair", "script.x") == (
        set()
    )

    await _rename_and_ignore(hass, entity_registry, "c")
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()

    assert set(hass_storage[RENAMES_KEY]["data"]) == {"light.c"}
    assert hass_storage[DISMISSALS_KEY]["data"] == {
        "mock_repair": {"script.x": ["light.c"]}
    }


@pytest.mark.usefixtures("spook_without_the_rest")
async def test_removing_spook_that_never_loaded_removes_what_it_wrote_down(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Test the files go too when Spook was not set up in this run.

    Like Spook disabled before the restart, and removed after. Held
    automations stay: that is somebody's snooze, not Spook's memory.
    """
    for key, data in (
        (RENAMES_KEY, {"light.a": {"entity_id": "light.b"}}),
        (DISMISSALS_KEY, {"mock_repair": {"script.x": ["light.a"]}}),
        ("spook.kept_statistics", {"statistic_ids": ["sensor.ghost"]}),
        (TIMED_STATES_KEY, {"automation.a": {"until": "2026-12-01", "state": "off"}}),
        (LASTS_KEY, {"integration_retrying": {"01J000": "2026-11-29T10:00:00+00:00"}}),
        (
            XRAY_UNREACHABLE_KEY,
            {"devices": {"01J000": {"at": "2026-11-29T10:00:00+00:00", "exact": True}}},
        ),
    ):
        hass_storage[key] = {"version": 1, "key": key, "data": data}

    entry = MockConfigEntry(
        domain=DOMAIN,
        title="Your homie",
        data={},
        disabled_by=ConfigEntryDisabler.USER,
    )
    entry.add_to_hass(hass)

    await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()

    assert RENAMES_KEY not in hass_storage
    assert DISMISSALS_KEY not in hass_storage
    assert "spook.kept_statistics" not in hass_storage
    assert LASTS_KEY not in hass_storage
    assert XRAY_UNREACHABLE_KEY not in hass_storage
    assert TIMED_STATES_KEY in hass_storage


@pytest.mark.usefixtures("spook_without_the_rest")
@pytest.mark.parametrize(
    "stored",
    [
        ["automation.a"],
        {"automation.a": "2026-12-01T00:00:00+00:00"},
        {"automation.a": {"until": "2026-02-30T00:00:00+00:00", "state": "off"}},
        {"automation.a": {"until": "2099-12-01T00:00:00", "state": "off"}},
        {5: {"until": "2026-12-01T00:00:00+00:00", "state": "off"}},
    ],
)
async def test_damaged_timed_states_do_not_stop_spook_setting_up(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    stored: Any,
) -> None:
    """Test a damaged file of held automations leaves the rest of Spook alone.

    It is read at setup, so anything in it that raised took all of Spook down.
    """
    # Held off and still there, so a record gets as far as its time.
    hass.states.async_set("automation.a", "off")
    hass_storage[TIMED_STATES_KEY] = {
        "version": 1,
        "key": TIMED_STATES_KEY,
        "data": stored,
    }
    hass.set_state(CoreState.running)

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    assert entry.state is ConfigEntryState.LOADED
    assert DATA_TIMED_STATES in hass.data


@pytest.mark.usefixtures("spook_without_the_rest")
async def test_a_reload_starts_missed_runs_once_the_actions_are_there(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a missed run can call Spook's actions, also on a reload of Spook.

    A reminder that schedules its next one calls `script.run_in`. Started
    before Spook set its actions up again, that call fails, and the reminder
    is gone for good.
    """
    monkeypatch.setattr(spook, "SpookServiceManager", _ScriptActionsServiceManager)
    hass.set_state(CoreState.running)
    # Dependencies are skipped here, and a script keeps its trace there.
    for component in ("homeassistant", "trace"):
        assert await async_setup_component(hass, component, {})
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "reminder": {
                    "sequence": [
                        {"event": "spook_test_reminded"},
                        {
                            "action": "script.run_in",
                            "target": {"entity_id": "script.reminder"},
                            "data": {"duration": "01:00:00"},
                        },
                    ]
                }
            }
        },
    )
    reminded = async_capture_events(hass, "spook_test_reminded")

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    # Missed while Spook was not loaded, the way a reload finds it.
    now = dt_util.utcnow()
    hass_storage[SCHEDULED_RUNS_KEY] = {
        "version": 1,
        "key": SCHEDULED_RUNS_KEY,
        "data": {
            "script.reminder": {
                "at": (now - timedelta(minutes=5)).isoformat(),
                "variables": {},
                "user_id": None,
                "skip_if_missed": False,
            }
        },
    }

    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()

    assert len(reminded) == 1
    next_run = async_get_scheduled_runs(hass).async_runs()["script.reminder"]
    assert next_run.at > now

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
