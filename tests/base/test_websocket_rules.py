"""Tests for the websocket commands about Spook's rules.

What a panel reads to show the rules, switch them, and follow both what is
switched and what each rule found.
"""
# pylint: disable=protected-access,wrong-import-order

from __future__ import annotations

import asyncio
from collections import Counter
from dataclasses import replace
from datetime import timedelta
import json
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import ANY

import pytest
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.components import websocket_api
from homeassistant.core import CoreState
from homeassistant.helpers import issue_registry as ir
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components import spook
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.spook.rules import (
    ERR_NOT_RUNNING,
    ERR_NOT_SET_UP,
    ERR_UNKNOWN_RULE,
)
from custom_components.spook.ectoplasms.spook.websocket.rules_subscribe import (
    DATA_RULE_SUBSCRIPTIONS,
)
from custom_components.spook.repairs import (
    SIGNAL_RULE_STATUS_CHANGED,
    AbstractSpookRepair,
    CouldNotLook,
    SpookRepairManager,
)
from custom_components.spook.base.settings import (
    EXCLUSION_KINDS,
    STORAGE_KEY,
    async_get_settings,
)
from custom_components.spook.base.websocket import ERR_NOT_LOADED
from tests.documentation_helpers import REFERRAL
from tests.dispatcher_helpers import listen

if TYPE_CHECKING:
    from types import ModuleType

    from datetime import datetime

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

_WAKE_UP = "mock_wake_up"


class _HauntedRepair(AbstractSpookRepair):
    """Report the one broken script there is, every time it looks."""

    domain = "mock"
    repair = "mock_haunted"
    automatically_clean_up_issues = True
    inspect_events = {_WAKE_UP}

    #: What the script is called, in the text of the issue.
    name = "Haunted"

    #: Looks only once this is set, when there is one.
    may_look: asyncio.Event | None = None

    #: Ends every look with this, when there is one.
    ends_with: Exception | None = None

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the repair."""
        super().__init__(hass)
        self.looks = 0

    async def async_inspect(self) -> None:
        """Report what is found, once it may."""
        self.looks += 1
        if self.may_look is not None:
            await self.may_look.wait()
        if self.ends_with is not None:
            raise self.ends_with

        self.async_create_issue(
            issue_id="script.haunted",
            references=["light.a"],
            translation_placeholders={"name": self.name},
        )


class _QuietRepair(AbstractSpookRepair):
    """A repair that finds nothing."""

    domain = "mock"
    repair = "mock_quiet"

    #: Says every look had nothing to look at, when set.
    finds_nothing_to_look_at = False

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the repair."""
        super().__init__(hass)
        self.looks = 0

    async def async_inspect(self) -> None:
        """Find nothing."""
        self.looks += 1
        if self.finds_nothing_to_look_at:
            self.async_found_nothing_to_look_at()


class _BrokenRepair(AbstractSpookRepair):
    """A repair that fails to set up."""

    domain = "mock"
    repair = "mock_broken"

    async def async_activate(self) -> None:
        """Fail to set up."""
        raise RuntimeError

    async def async_inspect(self) -> None:
        """Never get here."""


class _PatientRepair(AbstractSpookRepair):
    """A repair that waits a while after a start before it looks at all."""

    domain = "mock"
    repair = "mock_patient"
    first_inspection_delay = timedelta(minutes=10)

    async def async_inspect(self) -> None:
        """Find nothing."""


def _module(repair_class: type[AbstractSpookRepair]) -> SimpleNamespace:
    """Return a stand-in repair module for the repair manager."""
    return SimpleNamespace(
        __name__=f"mock.{repair_class.repair}", SpookRepair=repair_class
    )


class _StandInRepairManager(SpookRepairManager):
    """Repair manager setting up the stand-in repairs, and none of Spook's own."""

    async def _async_load_repair_modules(self) -> list[ModuleType]:
        """Return the stand-in repair modules."""
        return [_module(_HauntedRepair), _module(_QuietRepair)]  # type: ignore[list-item]


class _OneBrokenRepairManager(SpookRepairManager):
    """Repair manager with a repair that fails to set up, and one that runs."""

    async def _async_load_repair_modules(self) -> list[ModuleType]:
        """Return the stand-in repair modules."""
        return [_module(_BrokenRepair), _module(_QuietRepair)]  # type: ignore[list-item]


class _PatientRepairManager(SpookRepairManager):
    """Repair manager with a repair that waits before its first look."""

    async def _async_load_repair_modules(self) -> list[ModuleType]:
        """Return the stand-in repair modules."""
        return [_module(_PatientRepair)]  # type: ignore[list-item]


class _NoServices:
    """Service manager that sets up no actions."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the service manager."""
        self.hass = hass

    async def async_setup(self) -> None:
        """Set up no services."""

    def async_on_unload(self) -> None:
        """Unload no services."""


async def _async_forward_no_platforms(
    _hass: HomeAssistant, _entry: ConfigEntry
) -> None:
    """Forward no ectoplasm setup."""


async def _async_set_up_spook(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    repair_manager: type[SpookRepairManager] = _StandInRepairManager,
) -> MockConfigEntry:
    """Set up Spook as a config entry, with these repairs and nothing else."""
    # With dependencies skipped, the websocket API would find no web server.
    assert await async_setup_component(hass, "http", {})

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", lambda _hass: set())
    monkeypatch.setattr(spook, "async_forward_setup_entry", _async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoServices)
    monkeypatch.setattr(spook, "SpookRepairManager", repair_manager)

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await _let_the_repairs_look(hass, freezer)

    return entry


async def _let_the_repairs_look(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Let the time pass a repair waits before it looks, and the look end."""
    freezer.tick(timedelta(seconds=5))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


async def _ask(
    client: MockHAClientWebSocket, message: dict[str, Any]
) -> dict[str, Any]:
    """Send one command the way the frontend does, and return the answer."""
    await client.send_json_auto_id(message)
    return await client.receive_json()


async def _ping(client: MockHAClientWebSocket) -> int:
    """Send a command, and return its ID, to tell what arrives before it."""
    message: dict[str, Any] = {"type": "spook/info"}
    await client.send_json_auto_id(message)
    return message["id"]


# pylint: disable-next=too-many-arguments
def _rule(  # noqa: PLR0913
    rule_id: str,
    *,
    enabled: bool = True,
    open_issues: int = 0,
    ignored_issues: int = 0,
    state: str = "set_up",
    looking: bool = False,
    last_look: Any = ANY,
) -> dict[str, Any]:
    """Return how a stand-in rule is described.

    How it last looked is left open unless asked: when that was depends on
    when the test let it look.
    """
    return {
        "rule_id": rule_id,
        "domain": "mock",
        "enabled": enabled,
        "open_issues": open_issues,
        "ignored_issues": ignored_issues,
        "documentation_url": None,
        "excludable": False,
        "excluded_by": [],
        "state": state,
        "looking": looking,
        "last_look": last_look,
    }


def _fine(finished: datetime) -> dict[str, Any]:
    """Return how a look that went fine is described."""
    return {
        "finished": finished.isoformat(),
        "outcome": "fine",
        "detail": None,
        "left_out": 0,
    }


@pytest.fixture(name="spook_entry")
async def fixture_spook_entry(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> MockConfigEntry:
    """Set up a running Spook, with the stand-in repairs."""
    _ = skip_dependency_setup
    hass.set_state(CoreState.running)
    return await _async_set_up_spook(hass, freezer, monkeypatch)


async def _subscribe(client: MockHAClientWebSocket) -> int:
    """Subscribe to the rules, and return the ID of the subscription."""
    message: dict[str, Any] = {"type": "spook/rules/subscribe"}
    await client.send_json_auto_id(message)
    response = await client.receive_json()
    assert response["success"]
    return message["id"]


@pytest.mark.usefixtures("skip_dependency_setup")
async def test_list_describes_every_real_rule(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test the list holds every rule of Spook's own, described by its repair."""
    # The Lovelace repairs need the Lovelace data container to activate.
    hass.data["lovelace"] = SimpleNamespace(dashboards={}, resources=None)
    hass.set_state(CoreState.running)
    entry = await _async_set_up_spook(hass, freezer, monkeypatch, SpookRepairManager)

    response = await _ask(await hass_ws_client(hass), {"type": "spook/rules/list"})

    assert response["success"]
    rules = {rule["rule_id"]: rule for rule in response["result"]["rules"]}
    assert list(rules) == sorted(entry.runtime_data.rules)
    assert len(rules) == len(entry.runtime_data.rules)
    assert rules["automation_unknown_entity_references"] == {
        "rule_id": "automation_unknown_entity_references",
        "domain": "automation",
        "enabled": True,
        "open_issues": 0,
        "ignored_issues": 0,
        "documentation_url": (
            f"https://spook.boo/automation{REFERRAL}#unknown-referenced-entities"
        ),
        "excludable": True,
        "excluded_by": ["entity", "device", "area", "floor"],
        "state": "set_up",
        "looking": False,
        "last_look": _fine(dt_util.utcnow()),
    }
    # The energy dashboard carries no label, so the label keeps nothing out.
    assert rules["energy_unknown_references"]["excludable"] is False
    assert rules["energy_unknown_references"]["excluded_by"] == []

    assert await hass.config_entries.async_unload(entry.entry_id)


def _not_excludable(rules: list[dict[str, Any]]) -> set[str]:
    """Return the IDs of the rules nothing can be excluded from."""
    return {rule["rule_id"] for rule in rules if not rule["excludable"]}


@pytest.mark.usefixtures("skip_dependency_setup")
async def test_every_real_rule_can_be_excluded_from_but_nine(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test exactly these nine rules have nothing to exclude.

    Six file one issue under their own name, for all they find. What is
    left to exclude there is a finding, and ignoring works per finding
    already. The unused custom integrations, and the entities of an
    integration Home Assistant cannot find, file one per integration, and
    the icon files Spook cannot use one per file, which is nothing Spook's
    list holds: ignoring one keeps that one out. A rule
    added later has to say what its issues are filed under, or join this
    list on purpose.
    """
    # The Lovelace repairs need the Lovelace data container to activate.
    hass.data["lovelace"] = SimpleNamespace(dashboards={}, resources=None)
    hass.set_state(CoreState.running)
    entry = await _async_set_up_spook(hass, freezer, monkeypatch, SpookRepairManager)

    response = await _ask(await hass_ws_client(hass), {"type": "spook/rules/list"})

    assert _not_excludable(response["result"]["rules"]) == {
        "energy_unknown_references",
        "energy_unknown_solar_forecasts",
        "lovelace_missing_resources",
        "orphaned_statistics",
        "spook_unusable_icon_files",
        "unknown_customized_entities",
        "unknown_icons",
        "unknown_integration_entities",
        "unused_custom_integrations",
    }

    assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.usefixtures("spook_entry")
async def test_list_counts_what_each_rule_found(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a rule counts its open issues and its ignored ones apart."""
    client = await hass_ws_client(hass)
    response = await _ask(client, {"type": "spook/rules/list"})
    assert response["result"] == {
        "rules": [_rule("mock_haunted", open_issues=1), _rule("mock_quiet")]
    }

    (issue_id,) = (
        issue_id
        for domain, issue_id in issue_registry.issues
        if domain == DOMAIN and issue_id.startswith("mock_haunted_")
    )
    ir.async_ignore_issue(hass, DOMAIN, issue_id, ignore=True)

    response = await _ask(client, {"type": "spook/rules/list"})
    assert response["result"] == {
        "rules": [_rule("mock_haunted", ignored_issues=1), _rule("mock_quiet")]
    }


@pytest.mark.usefixtures("spook_entry")
async def test_list_leaves_out_issues_that_are_not_up(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an issue that is not active, or of another rule, is not counted."""
    ir.async_create_issue(
        hass,
        DOMAIN,
        "mock_quiet_from_before",
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="mock_quiet",
    )
    # Not active is how an issue is left from before a restart, holding an
    # ignore until its repair looks again.
    key = (DOMAIN, "mock_quiet_from_before")
    issue_registry.issues[key] = replace(issue_registry.issues[key], active=False)
    ir.async_create_issue(
        hass,
        DOMAIN,
        "user_mock_quiet_made_by_somebody",
        is_fixable=True,
        severity=ir.IssueSeverity.WARNING,
        translation_key="user_issue",
    )

    response = await _ask(await hass_ws_client(hass), {"type": "spook/rules/list"})

    assert response["result"]["rules"][1] == _rule("mock_quiet")


@pytest.mark.usefixtures("skip_dependency_setup")
async def test_the_rules_are_not_there_before_home_assistant_started(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test every rules command says so while the repairs wait for the start."""
    hass.set_state(CoreState.starting)
    entry = await _async_set_up_spook(hass, freezer, monkeypatch)
    client = await hass_ws_client(hass)

    listed = await _ask(client, {"type": "spook/rules/list"})
    updated = await _ask(
        client, {"type": "spook/rules/update", "rules": {"mock_quiet": False}}
    )
    subscribed = await _ask(client, {"type": "spook/rules/subscribe"})
    inspected = await _ask(client, {"type": "spook/rules/inspect"})

    assert listed["error"]["code"] == ERR_NOT_SET_UP
    assert updated["error"]["code"] == ERR_NOT_SET_UP
    assert subscribed["error"]["code"] == ERR_NOT_SET_UP
    assert inspected["error"]["code"] == ERR_NOT_SET_UP
    assert async_get_settings(hass).is_enabled("mock_quiet")

    assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.usefixtures("skip_dependency_setup")
async def test_every_real_rule_says_what_keeps_things_out_of_it(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test each rule names the kinds on the list that reach it.

    What its issues are filed under and what that is in, so a panel can
    count how many rules a kind reaches. A rule that can be excluded from
    names at least one, and one that cannot names none.
    """
    # The Lovelace repairs need the Lovelace data container to activate.
    hass.data["lovelace"] = SimpleNamespace(dashboards={}, resources=None)
    hass.set_state(CoreState.running)
    entry = await _async_set_up_spook(hass, freezer, monkeypatch, SpookRepairManager)

    response = await _ask(await hass_ws_client(hass), {"type": "spook/rules/list"})

    rules = {rule["rule_id"]: rule for rule in response["result"]["rules"]}
    assert rules["automation_unknown_entity_references"]["excluded_by"] == [
        "entity",
        "device",
        "area",
        "floor",
    ]
    assert rules["empty_areas"]["excluded_by"] == ["area", "floor"]
    # An alert has no registry entry, so no device, area or floor reaches it.
    assert rules["alert_unknown_entity_references"]["excluded_by"] == ["entity"]
    assert rules["alert_unknown_notifiers"]["excluded_by"] == ["entity"]
    assert rules["empty_floors"]["excluded_by"] == ["floor"]
    assert rules["lovelace_unknown_entity_references"]["excluded_by"] == ["dashboard"]
    # A template from the UI is filed under its config entry, one from YAML
    # under its entity: either keeps it out.
    assert rules["template_unknown_entity_references"]["excluded_by"] == [
        "entity",
        "device",
        "area",
        "floor",
        "config_entry",
    ]
    assert {
        rule_id for rule_id, rule in rules.items() if not rule["excluded_by"]
    } == _not_excludable(list(rules.values()))
    # Nothing a rule names is a kind the list does not hold.
    assert {kind for rule in rules.values() for kind in rule["excluded_by"]} <= set(
        EXCLUSION_KINDS
    )
    # A dashboard on the list reaches the twelve rules that file per dashboard.
    assert {
        rule_id for rule_id, rule in rules.items() if "dashboard" in rule["excluded_by"]
    } == {
        f"lovelace_unknown_{reference}_references"
        for reference in (
            "area",
            "attribute",
            "device",
            "entity",
            "floor",
            "label",
            "service",
            "state",
            "theme",
            "user",
            "view",
        )
    } | {"lovelace_unknown_icons"}

    assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.usefixtures("spook_entry")
@pytest.mark.parametrize(
    "message",
    [
        {"type": "spook/rules/list"},
        {"type": "spook/rules/update", "rules": {"mock_quiet": False}},
        {"type": "spook/rules/subscribe"},
        {"type": "spook/rules/inspect"},
    ],
)
async def test_the_rules_are_for_administrators(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    message: dict[str, Any],
) -> None:
    """Test a user without admin rights gets Home Assistant's own refusal."""
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await _ask(client, message)

    assert response["error"]["code"] == websocket_api.ERR_UNAUTHORIZED
    assert async_get_settings(hass).is_enabled("mock_quiet")


@pytest.mark.usefixtures("spook_entry")
async def test_update_switches_a_rule_off_and_takes_it_down(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test switching off answers with the rule off, and its repair is gone."""
    entry = hass.config_entries.async_loaded_entries(DOMAIN)[0]

    response = await _ask(
        await hass_ws_client(hass),
        {"type": "spook/rules/update", "rules": {"mock_haunted": False}},
    )

    assert response["result"] == {
        "rules": [
            _rule("mock_haunted", enabled=False, state="switched_off", last_look=None)
        ]
    }
    assert [repair.repair for repair in entry.runtime_data.repairs] == ["mock_quiet"]
    assert not [
        issue_id
        for domain, issue_id in issue_registry.issues
        if domain == DOMAIN and issue_id.startswith("mock_haunted_")
    ]


@pytest.mark.usefixtures("skip_dependency_setup")
async def test_update_switches_a_rule_on(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
) -> None:
    """Test switching on answers with the rule on, and its repair looks."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {"mock_haunted": {"enabled": False}}},
    }
    hass.set_state(CoreState.running)
    entry = await _async_set_up_spook(hass, freezer, monkeypatch)
    client = await hass_ws_client(hass)

    response = await _ask(
        client, {"type": "spook/rules/update", "rules": {"mock_haunted": True}}
    )
    assert response["result"] == {"rules": [_rule("mock_haunted")]}

    await _let_the_repairs_look(hass, freezer)
    response = await _ask(client, {"type": "spook/rules/list"})
    assert response["result"]["rules"][0] == _rule("mock_haunted", open_issues=1)

    assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.usefixtures("spook_entry")
async def test_update_switches_several_at_once(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test several rules are switched together, and answered sorted."""
    response = await _ask(
        await hass_ws_client(hass),
        {
            "type": "spook/rules/update",
            "rules": {"mock_quiet": False, "mock_haunted": False},
        },
    )

    assert response["result"] == {
        "rules": [
            _rule("mock_haunted", enabled=False, state="switched_off", last_look=None),
            _rule("mock_quiet", enabled=False, state="switched_off", last_look=None),
        ]
    }


@pytest.mark.usefixtures("spook_entry")
async def test_update_with_an_unknown_rule_changes_nothing(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test one rule Spook does not have leaves every rule as it was."""
    response = await _ask(
        await hass_ws_client(hass),
        {
            "type": "spook/rules/update",
            "rules": {"mock_quiet": False, "mock_ghost": False, "mock_boo": True},
        },
    )

    assert response["error"]["code"] == ERR_UNKNOWN_RULE
    assert response["error"]["message"] == "Spook has no rule mock_boo, mock_ghost."
    assert async_get_settings(hass).is_enabled("mock_quiet")


@pytest.mark.usefixtures("spook_entry")
@pytest.mark.parametrize("rules", [{}, {"mock_quiet": "off"}, ["mock_quiet"]])
async def test_update_takes_a_switch_per_rule(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    rules: Any,
) -> None:
    """Test an update without a plain on or off for at least one rule is refused."""
    response = await _ask(
        await hass_ws_client(hass), {"type": "spook/rules/update", "rules": rules}
    )

    assert response["error"]["code"] == websocket_api.ERR_INVALID_FORMAT


@pytest.mark.usefixtures("spook_entry")
async def test_subscribe_starts_with_every_rule(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test the first event after the result describes every rule."""
    client = await hass_ws_client(hass)
    subscription = await _subscribe(client)

    event = await client.receive_json()

    assert event["id"] == subscription
    assert event["type"] == "event"
    assert event["event"] == {
        "rules": [_rule("mock_haunted", open_issues=1), _rule("mock_quiet")]
    }


@pytest.mark.usefixtures("spook_entry")
async def test_subscribe_sends_a_switched_rule(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test a rule switched off is sent, and only that one."""
    client = await hass_ws_client(hass)
    await _subscribe(client)
    await client.receive_json()

    async_get_settings(hass).async_set_rules_enabled({"mock_quiet": False})
    await hass.async_block_till_done()

    event = await client.receive_json()
    assert event["event"] == {
        "rules": [
            _rule("mock_quiet", enabled=False, state="switched_off", last_look=None)
        ]
    }


@pytest.mark.usefixtures("spook_entry")
async def test_subscribe_sends_a_change_in_the_counts(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an issue of a rule ignored sends that rule with its new counts."""
    client = await hass_ws_client(hass)
    await _subscribe(client)
    await client.receive_json()
    (issue_id,) = (
        issue_id
        for domain, issue_id in issue_registry.issues
        if domain == DOMAIN and issue_id.startswith("mock_haunted_")
    )

    ir.async_ignore_issue(hass, DOMAIN, issue_id, ignore=True)
    await hass.async_block_till_done()

    event = await client.receive_json()
    assert event["event"] == {"rules": [_rule("mock_haunted", ignored_issues=1)]}


@pytest.mark.usefixtures("spook_entry")
async def test_subscribe_sends_a_reworded_finding_as_the_look_alone(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a look that files the same finding again, reworded, sends the look.

    Rewording an issue is an update of the registry, like a script that was
    renamed, and changes nothing the panel shows. That the rule looked does,
    and that is the one event.
    """
    client = await hass_ws_client(hass)
    await _subscribe(client)
    await client.receive_json()
    monkeypatch.setattr(_HauntedRepair, "name", "Spooky")

    hass.bus.async_fire(_WAKE_UP)
    await _let_the_repairs_look(hass, freezer)
    ping = await _ping(client)

    event = await client.receive_json()
    assert event["event"] == {
        "rules": [
            _rule("mock_haunted", open_issues=1, last_look=_fine(dt_util.utcnow()))
        ]
    }

    # The premise: the issue was updated, under the same rule and counts.
    (issue,) = (
        issue
        for (domain, issue_id), issue in issue_registry.issues.items()
        if domain == DOMAIN and issue_id.startswith("mock_haunted_")
    )
    assert issue.translation_placeholders == {"name": "Spooky"}

    response = await client.receive_json()
    assert response["id"] == ping
    assert response["type"] == "result"


@pytest.mark.usefixtures("spook_entry")
async def test_unsubscribing_stops_the_events(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test a rule switched after unsubscribing sends nothing, and nothing stays."""
    entry = hass.config_entries.async_loaded_entries(DOMAIN)[0]
    client = await hass_ws_client(hass)
    subscription = await _subscribe(client)
    await client.receive_json()

    response = await _ask(
        client, {"type": "unsubscribe_events", "subscription": subscription}
    )
    assert response["success"]

    async_get_settings(hass).async_set_rules_enabled({"mock_quiet": False})
    await hass.async_block_till_done()
    ping = await _ping(client)

    response = await client.receive_json()
    assert response["id"] == ping
    assert hass.data[DATA_RULE_SUBSCRIPTIONS][entry.entry_id] == set()


async def test_spook_unloading_ends_the_subscription(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    spook_entry: MockConfigEntry,
) -> None:
    """Test an unload sends a last event saying so, and nothing after.

    The panel learns to wait for Spook, rather than show rules that are gone.
    """
    client = await hass_ws_client(hass)
    subscription = await _subscribe(client)
    await client.receive_json()

    assert await hass.config_entries.async_unload(spook_entry.entry_id)
    await hass.async_block_till_done()

    event = await client.receive_json()
    assert event["id"] == subscription
    assert event["event"] == {"not_loaded": True}

    # Nothing listens any more, and the subscription is gone with it.
    ir.async_create_issue(
        hass,
        DOMAIN,
        "mock_haunted_script.other",
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="mock_haunted",
    )
    response = await _ask(
        client, {"type": "unsubscribe_events", "subscription": subscription}
    )
    assert response["error"]["code"] == websocket_api.ERR_NOT_FOUND
    assert spook_entry.entry_id not in hass.data[DATA_RULE_SUBSCRIPTIONS]

    response = await _ask(client, {"type": "spook/rules/list"})
    assert response["error"]["code"] == ERR_NOT_LOADED


_TRANSLATIONS = json.loads(
    (
        Path(__file__).parents[2]
        / "custom_components"
        / DOMAIN
        / "translations"
        / "en.json"
    ).read_text()
)


async def _async_rule_ids_spook_can_load(hass: HomeAssistant) -> set[str]:
    """Return the ID of every rule in Spook's own repair modules."""
    manager = SpookRepairManager(hass)
    modules = await manager._async_load_repair_modules()  # noqa: SLF001
    return {module.SpookRepair.repair for module in modules}


async def test_every_rule_has_a_name_and_a_description(hass: HomeAssistant) -> None:
    """Test the panel has the strings of every rule, and of no other.

    The backend sends rule IDs and no text, so a rule without strings shows
    up in the panel as its ID, and a string for a rule that went is dead
    weight for 35 languages.
    """
    rule_ids = await _async_rule_ids_spook_can_load(hass)
    strings = _TRANSLATIONS["config_panel"]["rules"]

    assert set(strings) == rule_ids
    assert {
        rule_id: tuple(sorted(rule)) for rule_id, rule in strings.items()
    } == dict.fromkeys(rule_ids, ("description", "name"))


async def test_no_rule_is_the_start_of_another(hass: HomeAssistant) -> None:
    """Test an issue belongs to one rule only, told by the start of its ID.

    A repair files its issues under its own name and an underscore. A rule
    named like the start of another would count the other's issues too.
    """
    rule_ids = await _async_rule_ids_spook_can_load(hass)

    assert not {
        (rule_id, other)
        for rule_id in rule_ids
        for other in rule_ids
        if other.startswith(f"{rule_id}_")
    }


def _running(hass: HomeAssistant, repair_class: type[AbstractSpookRepair]) -> Any:
    """Return the one repair of this class that runs."""
    entry = hass.config_entries.async_loaded_entries(DOMAIN)[0]
    (repair,) = (
        repair
        for repair in entry.runtime_data.repairs
        if isinstance(repair, repair_class)
    )
    return repair


async def _let_tasks_run() -> None:
    """Give tasks their turns, without waiting for a look that waits."""
    for _ in range(10):
        await asyncio.sleep(0)


async def _come_due(freezer: FrozenDateTimeFactory, hass: HomeAssistant) -> None:
    """Let the time pass a repair waits before it looks, not the look end."""
    freezer.tick(timedelta(seconds=5))
    async_fire_time_changed(hass)
    await _let_tasks_run()


async def _rules(client: MockHAClientWebSocket) -> dict[str, dict[str, Any]]:
    """Return every rule, by its ID, the way the list describes it."""
    response = await _ask(client, {"type": "spook/rules/list"})
    return {rule["rule_id"]: rule for rule in response["result"]["rules"]}


@pytest.mark.usefixtures("skip_dependency_setup")
async def test_list_tells_a_rule_is_switched_off(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
) -> None:
    """Test a rule switched off is not set up, and never looked."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {"mock_haunted": {"enabled": False}}},
    }
    hass.set_state(CoreState.running)
    entry = await _async_set_up_spook(hass, freezer, monkeypatch)

    rules = await _rules(await hass_ws_client(hass))

    assert rules["mock_haunted"] == _rule(
        "mock_haunted", enabled=False, state="switched_off", last_look=None
    )

    assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.usefixtures("skip_dependency_setup")
async def test_list_tells_a_rule_failed_to_set_up(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test a rule whose repair failed to set up says so, and never looked."""
    hass.set_state(CoreState.running)
    entry = await _async_set_up_spook(
        hass, freezer, monkeypatch, _OneBrokenRepairManager
    )

    rules = await _rules(await hass_ws_client(hass))

    assert rules["mock_broken"] == _rule(
        "mock_broken", state="failed_to_set_up", last_look=None
    )
    assert rules["mock_quiet"] == _rule("mock_quiet", last_look=_fine(dt_util.utcnow()))

    assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.usefixtures("spook_entry")
async def test_list_tells_why_a_rule_could_not_look(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test a look that could not be done shows the reason, and keeps the issue."""
    monkeypatch.setattr(
        _HauntedRepair, "ends_with", CouldNotLook("The frontend has no icons")
    )

    hass.bus.async_fire(_WAKE_UP)
    await _let_the_repairs_look(hass, freezer)
    rules = await _rules(await hass_ws_client(hass))

    assert rules["mock_haunted"] == _rule(
        "mock_haunted",
        open_issues=1,
        last_look={
            "finished": dt_util.utcnow().isoformat(),
            "outcome": "could_not_look",
            "detail": "The frontend has no icons",
            "left_out": 0,
        },
    )


@pytest.mark.usefixtures("skip_dependency_setup")
async def test_list_tells_a_rule_found_nothing_to_look_at(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test a look that had nothing to inspect says so, with no detail."""
    monkeypatch.setattr(_QuietRepair, "finds_nothing_to_look_at", True)
    hass.set_state(CoreState.running)
    entry = await _async_set_up_spook(hass, freezer, monkeypatch)

    rules = await _rules(await hass_ws_client(hass))

    assert rules["mock_quiet"] == _rule(
        "mock_quiet",
        last_look={
            "finished": dt_util.utcnow().isoformat(),
            "outcome": "nothing_to_look_at",
            "detail": None,
            "left_out": 0,
        },
    )

    assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.usefixtures("spook_entry")
async def test_list_tells_a_failed_look_by_its_error_type_alone(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test a look that failed names its error, never what the error says.

    The message can name an entity, a path or a URL somebody chose.
    """
    monkeypatch.setattr(_HauntedRepair, "ends_with", KeyError("light.secret_room"))

    hass.bus.async_fire(_WAKE_UP)
    await _let_the_repairs_look(hass, freezer)
    response = await _ask(await hass_ws_client(hass), {"type": "spook/rules/list"})

    assert response["result"]["rules"][0] == _rule(
        "mock_haunted",
        open_issues=1,
        last_look={
            "finished": dt_util.utcnow().isoformat(),
            "outcome": "failed",
            "detail": "KeyError",
            "left_out": 0,
        },
    )
    assert "secret_room" not in json.dumps(response)


@pytest.mark.usefixtures("spook_entry")
async def test_list_tells_a_rule_is_looking_while_it_does(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test a rule is looking while its look runs, and is not once it is done."""
    client = await hass_ws_client(hass)
    looked_before = (await _rules(client))["mock_haunted"]["last_look"]
    may_look = asyncio.Event()
    monkeypatch.setattr(_HauntedRepair, "may_look", may_look)

    hass.bus.async_fire(_WAKE_UP)
    await _come_due(freezer, hass)
    rules = await _rules(client)

    assert rules["mock_haunted"] == _rule(
        "mock_haunted", open_issues=1, looking=True, last_look=looked_before
    )

    may_look.set()
    await hass.async_block_till_done()
    rules = await _rules(client)

    assert rules["mock_haunted"] == _rule(
        "mock_haunted", open_issues=1, last_look=_fine(dt_util.utcnow())
    )


@pytest.mark.usefixtures("spook_entry")
async def test_switching_off_during_a_look_ends_looking(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test a rule switched off during its look, or while it waits, looks no more.

    The look that runs carries on, changing nothing, and the one that waits
    for its turn is called off.
    """
    client = await hass_ws_client(hass)
    may_look = asyncio.Event()
    monkeypatch.setattr(_HauntedRepair, "may_look", may_look)
    haunted = _running(hass, _HauntedRepair)
    quiet = _running(hass, _QuietRepair)
    looks = (haunted.looks, quiet.looks)

    await _ask(client, {"type": "spook/rules/inspect", "rules": ["mock_haunted"]})
    await _come_due(freezer, hass)
    await _ask(client, {"type": "spook/rules/inspect", "rules": ["mock_quiet"]})
    await _come_due(freezer, hass)

    # The premise: one look runs, and the other waits for its turn.
    assert haunted.is_looking
    assert quiet.is_looking
    assert (haunted.looks, quiet.looks) == (looks[0] + 1, looks[1])

    response = await _ask(
        client,
        {
            "type": "spook/rules/update",
            "rules": {"mock_haunted": False, "mock_quiet": False},
        },
    )
    await _let_tasks_run()
    rules = await _rules(client)

    assert response["success"]
    assert rules == {
        "mock_haunted": _rule(
            "mock_haunted", enabled=False, state="switched_off", last_look=None
        ),
        "mock_quiet": _rule(
            "mock_quiet", enabled=False, state="switched_off", last_look=None
        ),
    }
    assert not haunted.is_looking
    assert (haunted.looks, quiet.looks) == (looks[0] + 1, looks[1])
    assert quiet._looks_under_way == 0  # noqa: SLF001

    may_look.set()
    await hass.async_block_till_done()


async def test_spook_unloading_ends_looking(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
    spook_entry: MockConfigEntry,
) -> None:
    """Test no repair of a Spook that went is looking, whatever it was doing."""
    client = await hass_ws_client(hass)
    may_look = asyncio.Event()
    monkeypatch.setattr(_HauntedRepair, "may_look", may_look)
    haunted = _running(hass, _HauntedRepair)
    quiet = _running(hass, _QuietRepair)

    await _ask(client, {"type": "spook/rules/inspect", "rules": ["mock_haunted"]})
    await _come_due(freezer, hass)
    await _ask(client, {"type": "spook/rules/inspect", "rules": ["mock_quiet"]})
    await _come_due(freezer, hass)
    assert haunted.is_looking
    assert quiet.is_looking

    assert await hass.config_entries.async_unload(spook_entry.entry_id)
    await _let_tasks_run()

    assert not haunted.is_looking
    assert not quiet.is_looking
    assert quiet._looks_under_way == 0  # noqa: SLF001

    may_look.set()
    await hass.async_block_till_done()


@pytest.mark.usefixtures("spook_entry")
async def test_subscribe_sends_the_start_and_the_end_of_a_look(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test a look is sent as it starts, and once more as it ends, and that is all."""
    client = await hass_ws_client(hass)
    await _subscribe(client)
    first = await client.receive_json()
    looked_before = first["event"]["rules"][0]["last_look"]
    may_look = asyncio.Event()
    monkeypatch.setattr(_HauntedRepair, "may_look", may_look)

    await _ask(client, {"type": "spook/rules/inspect", "rules": ["mock_haunted"]})
    await _come_due(freezer, hass)
    started = await client.receive_json()

    may_look.set()
    await hass.async_block_till_done()
    ended = await client.receive_json()
    ping = await _ping(client)
    after = await client.receive_json()

    assert started["event"] == {
        "rules": [
            _rule("mock_haunted", open_issues=1, looking=True, last_look=looked_before)
        ]
    }
    assert ended["event"] == {
        "rules": [
            _rule("mock_haunted", open_issues=1, last_look=_fine(dt_util.utcnow()))
        ]
    }
    assert after["id"] == ping


@pytest.mark.usefixtures("skip_dependency_setup")
async def test_subscribe_sends_nothing_for_a_look_let_go(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test a repair that waits for its first look lets an ask go, unseen.

    It starts a look and gives it up at once, the way it does with anything
    that asks before its time. Nothing the panel shows changed.
    """
    hass.set_state(CoreState.running)
    entry = await _async_set_up_spook(hass, freezer, monkeypatch, _PatientRepairManager)
    told: list[str] = []
    listen(hass, SIGNAL_RULE_STATUS_CHANGED, told.append)
    client = await hass_ws_client(hass)
    await _subscribe(client)
    await client.receive_json()

    response = await _ask(
        client, {"type": "spook/rules/inspect", "rules": ["mock_patient"]}
    )
    await _let_the_repairs_look(hass, freezer)
    ping = await _ping(client)
    after = await client.receive_json()

    # The premise: a look started, and ended, without looking.
    assert response["result"] == {"rules": ["mock_patient"]}
    assert told == ["mock_patient", "mock_patient"]
    assert _running(hass, _PatientRepair).last_look is None

    assert after["id"] == ping

    assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.usefixtures("spook_entry")
@pytest.mark.parametrize(
    ("fields", "expected"),
    [
        ({"rules": ["mock_quiet"]}, (["mock_quiet"], (0, 1))),
        (
            {"rules": ["mock_quiet", "mock_haunted"]},
            (["mock_haunted", "mock_quiet"], (1, 1)),
        ),
        ({"rules": ["mock_quiet", "mock_quiet"]}, (["mock_quiet"], (0, 1))),
        ({}, (["mock_haunted", "mock_quiet"], (1, 1))),
    ],
)
async def test_inspect_has_the_rules_look_again(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    fields: dict[str, Any],
    expected: tuple[list[str], tuple[int, int]],
) -> None:
    """Test the rules asked look once more, every rule that runs without any.

    Expected is the answer, and how many more looks each repair took.
    """
    asked, looked_again = expected
    haunted = _running(hass, _HauntedRepair)
    quiet = _running(hass, _QuietRepair)
    looks = (haunted.looks, quiet.looks)

    response = await _ask(
        await hass_ws_client(hass), {"type": "spook/rules/inspect", **fields}
    )
    await _let_the_repairs_look(hass, freezer)

    assert response["result"] == {"rules": asked}
    assert (haunted.looks - looks[0], quiet.looks - looks[1]) == looked_again


@pytest.mark.usefixtures("spook_entry")
async def test_inspect_with_an_unknown_rule_changes_nothing(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test one rule Spook does not have, and no rule looks."""
    quiet = _running(hass, _QuietRepair)

    response = await _ask(
        await hass_ws_client(hass),
        {"type": "spook/rules/inspect", "rules": ["mock_quiet", "mock_ghost"]},
    )
    await _let_the_repairs_look(hass, freezer)

    assert response["error"]["code"] == ERR_UNKNOWN_RULE
    assert response["error"]["message"] == "Spook has no rule mock_ghost."
    assert quiet.looks == 1


@pytest.mark.usefixtures("skip_dependency_setup")
async def test_inspect_with_a_rule_that_does_not_run_changes_nothing(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
) -> None:
    """Test one rule that is switched off, and no rule looks."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {"mock_haunted": {"enabled": False}}},
    }
    hass.set_state(CoreState.running)
    entry = await _async_set_up_spook(hass, freezer, monkeypatch)
    quiet = _running(hass, _QuietRepair)

    response = await _ask(
        await hass_ws_client(hass),
        {"type": "spook/rules/inspect", "rules": ["mock_quiet", "mock_haunted"]},
    )
    await _let_the_repairs_look(hass, freezer)

    assert response["error"]["code"] == ERR_NOT_RUNNING
    assert response["error"]["message"] == (
        "Spook does not run mock_haunted right now."
    )
    assert quiet.looks == 1

    assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.usefixtures("skip_dependency_setup")
async def test_inspect_a_rule_that_failed_to_set_up(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test a rule that failed to set up does not run, so it cannot look."""
    hass.set_state(CoreState.running)
    entry = await _async_set_up_spook(
        hass, freezer, monkeypatch, _OneBrokenRepairManager
    )

    response = await _ask(
        await hass_ws_client(hass),
        {"type": "spook/rules/inspect", "rules": ["mock_broken"]},
    )

    assert response["error"]["code"] == ERR_NOT_RUNNING

    assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.usefixtures("spook_entry")
@pytest.mark.parametrize("rules", [[], "mock_quiet", {"mock_quiet": True}])
async def test_inspect_takes_a_list_of_rules(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    rules: Any,
) -> None:
    """Test rules that are no list with a rule in it are refused."""
    response = await _ask(
        await hass_ws_client(hass), {"type": "spook/rules/inspect", "rules": rules}
    )

    assert response["error"]["code"] == websocket_api.ERR_INVALID_FORMAT


@pytest.mark.usefixtures("spook_entry")
async def test_inspect_during_a_look_looks_once_more_after_it(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test asking again while a look runs gives one look after it, never two.

    Never one alongside it either: the second look waits for the first.
    """
    client = await hass_ws_client(hass)
    may_look = asyncio.Event()
    monkeypatch.setattr(_HauntedRepair, "may_look", may_look)
    haunted = _running(hass, _HauntedRepair)
    inspect = {"type": "spook/rules/inspect", "rules": ["mock_haunted"]}
    looks = haunted.looks

    await _ask(client, inspect)
    await _come_due(freezer, hass)
    await _ask(client, inspect)
    await _ask(client, inspect)
    await _come_due(freezer, hass)

    # The premise: the look still runs, and nothing started next to it.
    assert haunted.is_looking
    assert haunted.looks == looks + 1

    may_look.set()
    await _let_the_repairs_look(hass, freezer)
    await _let_the_repairs_look(hass, freezer)

    assert haunted.looks == looks + 2
    assert not haunted.is_looking


@pytest.mark.usefixtures("spook_entry")
async def test_subscribe_sends_a_rule_once_switching_it_is_done(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test a rule is sent switched as it is asked, and taken down once it is.

    Rules are switched one at a time, so a switch can wait for the one
    before it. The settings say it is off before its repair went.
    """
    entry = hass.config_entries.async_loaded_entries(DOMAIN)[0]
    client = await hass_ws_client(hass)
    await _subscribe(client)
    await client.receive_json()

    async with entry.runtime_data._switching:  # noqa: SLF001
        async_get_settings(hass).async_set_rules_enabled({"mock_quiet": False})
        asked = await client.receive_json()
    await hass.async_block_till_done()
    done = await client.receive_json()

    assert asked["event"] == {"rules": [_rule("mock_quiet", enabled=False)]}
    assert done["event"] == {
        "rules": [
            _rule("mock_quiet", enabled=False, state="switched_off", last_look=None)
        ]
    }


@pytest.mark.usefixtures("skip_dependency_setup")
async def test_one_look_of_every_real_rule_and_what_it_sends(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test asking every rule of Spook's own for a look, and the events it sends.

    A look done before it hands the event loop back, as most are in a house
    with nothing in it, starts and ends in the same turn of it, and is sent
    once, done. One that takes longer, and hands the loop back halfway, is
    sent as it starts and as it ends. Whichever it was, every rule that
    looked ends sent done, and none is sent more than those two times. A
    rule that waits for its first look lets the ask go, and is not sent.

    How many events that is depends on how long each look took, so the
    number itself is not pinned: one, in a test house on a fast machine.
    """
    hass.data["lovelace"] = SimpleNamespace(dashboards={}, resources=None)
    hass.set_state(CoreState.running)
    entry = await _async_set_up_spook(hass, freezer, monkeypatch, SpookRepairManager)
    waiting = {
        repair.repair
        for repair in entry.runtime_data.repairs
        if repair.first_inspection_delay is not None
    }
    client = await hass_ws_client(hass)
    await _subscribe(client)
    await client.receive_json()

    response = await _ask(client, {"type": "spook/rules/inspect"})
    await _let_the_repairs_look(hass, freezer)
    ping = await _ping(client)
    events = []
    while (message := await client.receive_json())["id"] != ping:
        events.append(message["event"]["rules"])

    # The premise: every rule runs, and some wait for their first look.
    assert response["result"]["rules"] == sorted(entry.runtime_data.rules)
    assert waiting

    sent = Counter(rule["rule_id"] for event in events for rule in event)
    last_sent = {rule["rule_id"]: rule for event in events for rule in event}
    assert set(last_sent) == set(response["result"]["rules"]) - waiting
    assert {
        (rule["looking"], rule["last_look"]["finished"]) for rule in last_sent.values()
    } == {(False, dt_util.utcnow().isoformat())}
    assert set(sent.values()) <= {1, 2}

    assert await hass.config_entries.async_unload(entry.entry_id)
