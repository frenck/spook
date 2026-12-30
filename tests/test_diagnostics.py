"""Tests for what Spook puts in a diagnostics download."""
# ruff: noqa: SLF001
# pylint: disable=protected-access

from __future__ import annotations

from datetime import timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
import json

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.components.diagnostics import REDACTED, async_redact_data
from homeassistant.components.repairs import DOMAIN as REPAIRS_DOMAIN
from homeassistant.config_entries import ConfigEntryDisabler, ConfigEntryState
from homeassistant.helpers import issue_registry as ir
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook import diagnostics
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.repairs.services import create
from custom_components.spook.repairs import (
    AbstractSpookRepair,
    LastLook,
    LookOutcome,
    RepairModuleState,
    RepairSetupState,
    SpookRepairManager,
)

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    import pytest

    from homeassistant.core import HomeAssistant


def _create_issue(hass: HomeAssistant, domain: str, issue_id: str) -> None:
    """Raise an issue that names something, the way a real repair does."""
    ir.async_create_issue(
        hass,
        domain,
        issue_id,
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="automation_unknown_entity_references",
        translation_placeholders={"automation": "Grandma's bedroom lights"},
    )


async def test_diagnostics(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the download holds the links, the helpers and Spook's repairs."""
    monkeypatch.setattr(
        diagnostics,
        "sub_integration_links",
        lambda _hass: {"spook_inverse": False, "spook_calibration": True},
    )
    MockConfigEntry(
        domain="spook_inverse", state=ConfigEntryState.NOT_LOADED
    ).add_to_hass(hass)
    MockConfigEntry(
        domain="spook_inverse",
        disabled_by=ConfigEntryDisabler.USER,
    ).add_to_hass(hass)
    # Some repairs carry a path or URL somebody chose in their ID.
    _create_issue(hass, DOMAIN, "found_/local/grandma-lights-card.js")
    _create_issue(hass, DOMAIN, "ignored")
    ir.async_ignore_issue(hass, DOMAIN, "ignored", ignore=True)
    _create_issue(hass, "not_spook", "someone_elses")
    entry = MockConfigEntry(domain=DOMAIN)

    result = await diagnostics.async_get_config_entry_diagnostics(hass, entry)

    assert result["sub_integrations"] == {
        "spook_inverse": {
            "linked": False,
            "entries": [
                {"state": "not_loaded", "disabled_by": None},
                {"state": "not_loaded", "disabled_by": "user"},
            ],
        },
        "spook_calibration": {"linked": True, "entries": []},
    }
    assert sorted(
        (repair["active"], repair["ignored"]) for repair in result["repairs"]
    ) == [(True, False), (True, True)]
    assert all(
        repair["translation_key"] == "automation_unknown_entity_references"
        for repair in result["repairs"]
    )
    # People paste this into public issues, so names, paths and URLs stay out,
    # whether a repair carries them in its placeholders or in its ID.
    dumped = json.dumps(result)
    assert "Grandma" not in dumped
    assert "grandma" not in dumped


async def test_the_text_of_a_repair_somebody_made_is_redacted(
    hass: HomeAssistant,
) -> None:
    """Test Home Assistant is told to leave out what somebody wrote.

    It adds the repairs of Spook to the download by itself, a persistent one
    with its text.
    """
    assert await async_setup_component(hass, REPAIRS_DOMAIN, {})
    create.SpookService(hass).async_register()
    await hass.services.async_call(
        REPAIRS_DOMAIN,
        "create",
        {
            "issue_id": "mine",
            "title": "Call grandma",
            "description": "Her number is 555-0123",
            "persistent": True,
        },
        blocking=True,
    )

    issue = ir.async_get(hass).async_get_issue(DOMAIN, "user_mine")
    assert issue is not None
    assert issue.is_persistent

    exported = async_redact_data(issue.to_json(), diagnostics.ISSUE_KEYS_TO_REDACT)
    assert exported["translation_placeholders"] == {
        "title": REDACTED,
        "description": REDACTED,
    }


class _LookingRepair(AbstractSpookRepair):
    """A repair the test says how its last look went."""

    domain = "mock"

    def __init__(self, hass: HomeAssistant, repair: str) -> None:
        """Initialize the repair, under this name."""
        super().__init__(hass)
        self.repair = repair

    async def async_inspect(self) -> None:
        """Inspect nothing."""


async def test_how_the_repairs_did(hass: HomeAssistant) -> None:
    """Test the download says how setting up the repairs went, and each look.

    A failure is told by the type of its error alone: its message can name
    an entity or a path, and people paste this into public issues.
    """
    manager = SpookRepairManager(hass)
    entry = MockConfigEntry(domain=DOMAIN)
    entry.runtime_data = manager

    # Home Assistant is still starting, so nothing is set up yet.
    result = await diagnostics.async_get_config_entry_diagnostics(hass, entry)
    assert result["repair_setup"] == {
        "state": "waiting_for_home_assistant_to_start",
        "modules": {},
        "last_looks": {},
    }

    finished = dt_util.utcnow()
    looks = {
        "fine": LastLook(finished, LookOutcome.FINE, left_out=2),
        "failed": LastLook(finished, LookOutcome.FAILED, "KeyError"),
        "could_not_look": LastLook(
            finished, LookOutcome.COULD_NOT_LOOK, "The icons could not be read"
        ),
        "not_looked_yet": None,
    }
    for name, look in looks.items():
        repair = _LookingRepair(hass, name)
        repair.last_look = look
        manager._repairs.add(repair)
    manager.module_states.update(
        {
            "custom_components.spook.ectoplasms.mock.repairs.fine": (
                RepairModuleState.SET_UP
            ),
            "custom_components.spook.ectoplasms.mock.repairs.broken": (
                RepairModuleState.FAILED_TO_LOAD
            ),
            "custom_components.spook.ectoplasms.mock.repairs.haunted": (
                RepairModuleState.FAILED_TO_SET_UP
            ),
        }
    )
    # Setting up takes a moment, and one repair can hold it up. What is known
    # by then is told already, and not as still waiting for a start.
    manager.setup_state = RepairSetupState.SETTING_UP
    result = await diagnostics.async_get_config_entry_diagnostics(hass, entry)
    assert result["repair_setup"]["state"] == "setting_up"
    assert len(result["repair_setup"]["modules"]) == len(manager.module_states)
    assert len(result["repair_setup"]["last_looks"]) == len(looks)

    manager.setup_state = RepairSetupState.SET_UP

    result = await diagnostics.async_get_config_entry_diagnostics(hass, entry)

    assert result["repair_setup"] == {
        "state": "set_up",
        "modules": {
            "custom_components.spook.ectoplasms.mock.repairs.broken": "failed_to_load",
            "custom_components.spook.ectoplasms.mock.repairs.fine": "set_up",
            "custom_components.spook.ectoplasms.mock.repairs.haunted": (
                "failed_to_set_up"
            ),
        },
        "last_looks": {
            "mock.could_not_look": {
                "finished": finished.isoformat(),
                "outcome": "could_not_look",
                "left_out": 0,
                "reason": "The icons could not be read",
            },
            "mock.failed": {
                "finished": finished.isoformat(),
                "outcome": "failed",
                "left_out": 0,
                "error": "KeyError",
            },
            "mock.fine": {
                "finished": finished.isoformat(),
                "outcome": "fine",
                "left_out": 2,
            },
            "mock.not_looked_yet": None,
        },
    }


async def test_a_failure_is_told_by_its_type_alone(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the message of an error a look failed on stays out of the download.

    The look really fails, the way it does in the house, with a message that
    names something a person chose.
    """

    class _FailingRepair(_LookingRepair):
        async def async_inspect(self) -> None:
            msg = "light.grandmas_bedroom is not in /config/grandma.yaml"
            raise KeyError(msg)

    manager = SpookRepairManager(hass)
    repair = _FailingRepair(hass, "failing")
    await manager.async_activate(repair)
    freezer.tick(timedelta(seconds=5))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    manager.setup_state = RepairSetupState.SET_UP
    entry = MockConfigEntry(domain=DOMAIN)
    entry.runtime_data = manager

    result = await diagnostics.async_get_config_entry_diagnostics(hass, entry)

    assert result["repair_setup"]["last_looks"]["mock.failing"]["error"] == "KeyError"
    dumped = json.dumps(result)
    assert "grandma" not in dumped
    assert "light." not in dumped

    await manager.async_on_unload()


async def test_setting_up_the_repairs_says_how_far_it_is(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test the manager says it is setting up while it is, and set up after."""
    # The Lovelace repairs need the Lovelace data container to activate.
    hass.data["lovelace"] = SimpleNamespace(dashboards={}, resources=None)

    manager = SpookRepairManager(hass)
    assert manager.setup_state is (RepairSetupState.WAITING_FOR_HOME_ASSISTANT_TO_START)

    seen_while_setting_up: set[RepairSetupState] = set()
    set_up_one_module = SpookRepairManager._async_setup_repair_module

    async def _watching(self: SpookRepairManager, *args: Any, **kwargs: Any) -> None:
        seen_while_setting_up.add(self.setup_state)
        await set_up_one_module(self, *args, **kwargs)

    monkeypatch.setattr(SpookRepairManager, "_async_setup_repair_module", _watching)
    await manager.async_setup()

    assert seen_while_setting_up == {RepairSetupState.SETTING_UP}
    assert manager.setup_state is RepairSetupState.SET_UP

    await manager.async_on_unload()


async def test_without_the_repairs_there_is_nothing_to_tell(
    hass: HomeAssistant,
) -> None:
    """Test an entry that never set its repairs up says so, and nothing more."""
    result = await diagnostics.async_get_config_entry_diagnostics(
        hass, MockConfigEntry(domain=DOMAIN)
    )

    assert result["repair_setup"] == {
        "state": "not_set_up",
        "modules": {},
        "last_looks": {},
    }
