"""Tests for `spook/issues/owners`: what each of Spook's issues is about.

What a panel reads to offer "keep this out" on a repair: the kind and ID
the issue was filed under, ready to pass on to `spook/exclusions/add`.
"""

from __future__ import annotations

import asyncio
from datetime import timedelta
from typing import TYPE_CHECKING, Any, ClassVar

import pytest
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.core import CoreState
from homeassistant.helpers import issue_registry as ir
from homeassistant.setup import async_setup_component

from custom_components import spook
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.spook.rules import ERR_NOT_SET_UP
from custom_components.spook.issues.exclusions import async_get_issue_owners
from custom_components.spook.repairs import AbstractSpookRepair

from ..issues.exclusion_helpers import (
    NoServices,
    ask,
    async_exclude,
    async_forward_no_platforms,
    async_include,
    async_let_the_repairs_look,
    async_set_up_spook,
    chosen_repair_manager,
    stand_in_module,
)

if TYPE_CHECKING:
    from types import ModuleType

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

_UI_TEMPLATE = "01KHAUNTEDENTRY"
_YAML_TEMPLATE = "sensor.haunted"
_PATIENT_ISSUE = "mock_patient_sensor.patient"


class _TemplateLikeRepair(AbstractSpookRepair):
    """Report a template from the UI and one from YAML, each under its kind."""

    domain = "mock"
    repair = "mock_templates"
    automatically_clean_up_issues = True
    inspect_events = {"mock_wake_up"}
    excluded_by_label = "config_entry"
    excluded_as_well = frozenset({"entity"})

    #: What it finds, by the ID it files the issue under.
    reports: ClassVar[set[str]] = {_UI_TEMPLATE, _YAML_TEMPLATE}

    async def async_inspect(self) -> None:
        """Report what it finds, each under the kind it is."""
        for owner in sorted(self.reports):
            self.async_create_issue(
                issue_id=owner,
                excluded_as="entity" if owner == _YAML_TEMPLATE else "config_entry",
                references=["light.ghost"],
            )


class _OneForEverythingRepair(AbstractSpookRepair):
    """File one issue under its own name, for all it finds."""

    domain = "mock"
    repair = "mock_everything"
    automatically_clean_up_issues = True

    async def async_inspect(self) -> None:
        """Report everything in one issue."""
        self.async_create_issue(issue_id="mock_everything")


class _PatientRepair(AbstractSpookRepair):
    """Wait a while after setting up before the first look, like templates do."""

    domain = "mock"
    repair = "mock_patient"
    automatically_clean_up_issues = True
    excluded_by_label = "entity"
    first_inspection_delay = timedelta(minutes=10)

    async def async_inspect(self) -> None:
        """Report one entity."""
        self.async_create_issue(issue_id="sensor.patient")


def _chosen_repair_modules() -> list[ModuleType]:
    """Return the stand-in repair modules."""
    return [
        stand_in_module(_TemplateLikeRepair),  # type: ignore[list-item]
        stand_in_module(_OneForEverythingRepair),  # type: ignore[list-item]
        stand_in_module(_PatientRepair),  # type: ignore[list-item]
    ]


_ChosenRepairManager = chosen_repair_manager(_chosen_repair_modules)


@pytest.fixture(autouse=True)
def _fresh_reports(monkeypatch: pytest.MonkeyPatch) -> None:
    """Start every test with both templates broken."""
    monkeypatch.setattr(_TemplateLikeRepair, "reports", {_UI_TEMPLATE, _YAML_TEMPLATE})


@pytest.fixture(name="spook_entry")
async def fixture_spook_entry(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> MockConfigEntry:
    """Set up a running Spook, with the stand-in repairs."""
    _ = skip_dependency_setup
    return await async_set_up_spook(hass, freezer, monkeypatch, _ChosenRepairManager)


async def _owners(client: MockHAClientWebSocket) -> dict[str, Any]:
    """Return what the command answers, by issue ID."""
    response = await ask(client, {"type": "spook/issues/owners"})
    assert response["success"]
    return response["result"]["owners"]


def _issue_of(issue_registry: ir.IssueRegistry, owner: str) -> str:
    """Return the ID Home Assistant knows the issue about this owner by."""
    issue_ids = [
        issue_id
        for domain, issue_id in issue_registry.issues
        if domain == DOMAIN and issue_id.startswith(f"mock_templates_{owner}_")
    ]
    assert len(issue_ids) == 1
    return issue_ids[0]


@pytest.mark.usefixtures("spook_entry")
async def test_each_issue_says_what_it_is_about(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test every issue is told by its own kind, and one for everything is not.

    Per issue, not per rule: the template from the UI is a config entry,
    the one from YAML an entity, in the same rule.
    """
    owners = await _owners(await hass_ws_client(hass))

    assert owners == {
        _issue_of(issue_registry, _UI_TEMPLATE): {
            "kind": "config_entry",
            "thing_id": _UI_TEMPLATE,
        },
        _issue_of(issue_registry, _YAML_TEMPLATE): {
            "kind": "entity",
            "thing_id": _YAML_TEMPLATE,
        },
    }
    assert issue_registry.async_get_issue(DOMAIN, "mock_everything_mock_everything")


@pytest.mark.usefixtures("spook_entry")
async def test_each_owner_holds_what_its_issue_found(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the owner keeps the references the issue was filed for.

    The happiness by thing reads them from here, so it never parses the
    text of an issue. Not part of the answer above: that one is only what
    keeps the thing out.
    """
    owner = async_get_issue_owners(hass)[_issue_of(issue_registry, _YAML_TEMPLATE)]

    assert owner.findings == ("light.ghost",)


@pytest.mark.usefixtures("spook_entry")
async def test_an_issue_about_the_thing_itself_holds_no_findings(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an issue filed without references keeps no findings.

    The thing is the finding. Keeping its ID as one would make it look like
    a reference to something of the same name.
    """
    freezer.tick(timedelta(minutes=10))
    async_fire_time_changed(hass)
    await async_let_the_repairs_look(hass, freezer)
    assert issue_registry.async_get_issue(DOMAIN, _PATIENT_ISSUE), "the premise"

    assert not async_get_issue_owners(hass)[_PATIENT_ISSUE].findings


@pytest.mark.usefixtures("spook_entry")
async def test_what_it_says_keeps_that_one_out(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the answer passed on to the list takes that issue down, and only it.

    Off the list again, the issue is back, and so is what it is about.
    """
    client = await hass_ws_client(hass)
    yaml_issue = _issue_of(issue_registry, _YAML_TEMPLATE)
    owner = (await _owners(client))[yaml_issue]

    await async_exclude(client, owner["kind"], owner["thing_id"])
    await async_let_the_repairs_look(hass, freezer)

    assert issue_registry.async_get_issue(DOMAIN, yaml_issue) is None
    assert yaml_issue not in await _owners(client)
    assert _issue_of(issue_registry, _UI_TEMPLATE) in await _owners(client)

    await async_include(client, owner["kind"], owner["thing_id"])
    await async_let_the_repairs_look(hass, freezer)

    assert issue_registry.async_get_issue(DOMAIN, yaml_issue) is not None
    assert (await _owners(client))[yaml_issue] == owner


@pytest.mark.usefixtures("spook_entry")
async def test_an_issue_that_went_is_not_told(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a fixed template takes its owner along with its issue."""
    client = await hass_ws_client(hass)
    ui_issue = _issue_of(issue_registry, _UI_TEMPLATE)
    _TemplateLikeRepair.reports = {_YAML_TEMPLATE}

    hass.bus.async_fire("mock_wake_up")
    await async_let_the_repairs_look(hass, freezer)

    assert issue_registry.async_get_issue(DOMAIN, ui_issue) is None
    assert list(await _owners(client)) == [_issue_of(issue_registry, _YAML_TEMPLATE)]


@pytest.mark.usefixtures("spook_entry")
async def test_an_issue_is_told_while_a_look_is_under_way(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test an issue still up halfway through a look keeps its owner.

    A look starts over on what the repair counts as filed, and fills it as
    it goes. The issues of the round before are up all that time.
    """
    client = await hass_ws_client(hass)
    before = await _owners(client)
    may_finish = asyncio.Event()
    inspect = _TemplateLikeRepair.async_inspect

    async def _async_inspect_slowly(self: _TemplateLikeRepair) -> None:
        """Wait halfway, before filing anything."""
        await may_finish.wait()
        await inspect(self)

    monkeypatch.setattr(_TemplateLikeRepair, "async_inspect", _async_inspect_slowly)
    hass.bus.async_fire("mock_wake_up")
    freezer.tick(timedelta(seconds=4))
    async_fire_time_changed(hass)
    await asyncio.sleep(0)

    assert await _owners(client) == before

    may_finish.set()
    await hass.async_block_till_done()
    assert await _owners(client) == before


async def test_a_reload_keeps_the_owners_of_what_is_still_up(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
    spook_entry: MockConfigEntry,
) -> None:
    """Test a reload of Spook leaves the issues up, and they keep their owner.

    Even for a rule that waits minutes before its first look again.
    """
    client = await hass_ws_client(hass)
    freezer.tick(timedelta(minutes=10))
    async_fire_time_changed(hass)
    await async_let_the_repairs_look(hass, freezer)
    assert issue_registry.async_get_issue(DOMAIN, _PATIENT_ISSUE), "the premise"
    before = await _owners(client)
    assert before[_PATIENT_ISSUE] == {"kind": "entity", "thing_id": "sensor.patient"}

    assert await hass.config_entries.async_reload(spook_entry.entry_id)
    await async_let_the_repairs_look(hass, freezer)

    assert issue_registry.async_get_issue(DOMAIN, _PATIENT_ISSUE), "still up"
    assert await _owners(client) == before


@pytest.mark.usefixtures("spook_entry")
async def test_a_rule_switched_off_takes_its_owners_along(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test switching a rule off forgets its owners, and back on brings them.

    Its issues are taken down past the repair, so nothing else forgets them.
    """
    client = await hass_ws_client(hass)
    ui_issue = _issue_of(issue_registry, _UI_TEMPLATE)
    owner = (await _owners(client))[ui_issue]

    await ask(
        client, {"type": "spook/rules/update", "rules": {"mock_templates": False}}
    )
    await hass.async_block_till_done()

    assert not any(
        issue_id.startswith("mock_templates_")
        for issue_id in async_get_issue_owners(hass)
    )

    await ask(client, {"type": "spook/rules/update", "rules": {"mock_templates": True}})
    await async_let_the_repairs_look(hass, freezer)

    assert (await _owners(client))[ui_issue] == owner


@pytest.mark.usefixtures("spook_entry")
async def test_an_issue_spook_did_not_file_this_run_is_not_told(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test an issue nobody said the owner of is left out, not guessed at.

    Like one from before a restart, which Home Assistant keeps out of sight
    until a look files it again.
    """
    ir.async_create_issue(
        hass,
        DOMAIN,
        "mock_templates_sensor.from_before",
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="mock_templates",
    )

    owners = await _owners(await hass_ws_client(hass))

    assert "mock_templates_sensor.from_before" not in owners


@pytest.mark.usefixtures("spook_entry")
async def test_the_owners_are_for_administrators(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """Test a user without admin rights gets Home Assistant's own refusal."""
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await ask(client, {"type": "spook/issues/owners"})

    assert response["error"]["code"] == "unauthorized"


@pytest.mark.usefixtures("skip_dependency_setup")
async def test_the_owners_wait_for_the_rules(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test the command answers not set up until Home Assistant started."""
    assert await async_setup_component(hass, "http", {})
    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", lambda _hass: set())
    monkeypatch.setattr(spook, "async_forward_setup_entry", async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", NoServices)
    monkeypatch.setattr(spook, "SpookRepairManager", _ChosenRepairManager)
    hass.set_state(CoreState.starting)
    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)

    response = await ask(await hass_ws_client(hass), {"type": "spook/issues/owners"})

    assert response["error"]["code"] == ERR_NOT_SET_UP
    assert await hass.config_entries.async_unload(entry.entry_id)
