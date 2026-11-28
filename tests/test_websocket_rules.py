"""Tests for the websocket commands about Spook's rules.

What a panel reads to show the rules, switch them, and follow both what is
switched and what each rule found.
"""
# pylint: disable=protected-access,wrong-import-order

from __future__ import annotations

from dataclasses import replace
from datetime import timedelta
import json
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.components import websocket_api
from homeassistant.core import CoreState
from homeassistant.helpers import issue_registry as ir
from homeassistant.setup import async_setup_component

from custom_components import spook
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.spook.rules import (
    ERR_NOT_SET_UP,
    ERR_UNKNOWN_RULE,
)
from custom_components.spook.ectoplasms.spook.websocket.rules_subscribe import (
    DATA_RULE_SUBSCRIPTIONS,
)
from custom_components.spook.repairs import AbstractSpookRepair, SpookRepairManager
from custom_components.spook.settings import STORAGE_KEY, async_get_settings
from custom_components.spook.websocket import ERR_NOT_LOADED

if TYPE_CHECKING:
    from types import ModuleType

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

    async def async_inspect(self) -> None:
        """Report what is found."""
        self.async_create_issue(
            issue_id="script.haunted",
            references=["light.a"],
            translation_placeholders={"name": self.name},
        )


class _QuietRepair(AbstractSpookRepair):
    """A repair that finds nothing."""

    domain = "mock"
    repair = "mock_quiet"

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


def _rule(
    rule_id: str,
    *,
    enabled: bool = True,
    open_issues: int = 0,
    ignored_issues: int = 0,
) -> dict[str, Any]:
    """Return how a stand-in rule is described."""
    return {
        "rule_id": rule_id,
        "domain": "mock",
        "enabled": enabled,
        "open_issues": open_issues,
        "ignored_issues": ignored_issues,
        "documentation_url": None,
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
            "https://spook.boo/automation#unknown-referenced-entities"
        ),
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

    assert listed["error"]["code"] == ERR_NOT_SET_UP
    assert updated["error"]["code"] == ERR_NOT_SET_UP
    assert subscribed["error"]["code"] == ERR_NOT_SET_UP
    assert async_get_settings(hass).is_enabled("mock_quiet")

    assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.usefixtures("spook_entry")
@pytest.mark.parametrize(
    "message",
    [
        {"type": "spook/rules/list"},
        {"type": "spook/rules/update", "rules": {"mock_quiet": False}},
        {"type": "spook/rules/subscribe"},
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

    assert response["result"] == {"rules": [_rule("mock_haunted", enabled=False)]}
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
            _rule("mock_haunted", enabled=False),
            _rule("mock_quiet", enabled=False),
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
    assert event["event"] == {"rules": [_rule("mock_quiet", enabled=False)]}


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
async def test_subscribe_sends_nothing_when_nothing_changed(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a look that files the same finding again, reworded, sends nothing.

    Rewording an issue is an update of the registry, like a script that was
    renamed, and changes nothing the panel shows.
    """
    client = await hass_ws_client(hass)
    await _subscribe(client)
    await client.receive_json()
    monkeypatch.setattr(_HauntedRepair, "name", "Spooky")

    hass.bus.async_fire(_WAKE_UP)
    await _let_the_repairs_look(hass, freezer)
    ping = await _ping(client)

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
        Path(__file__).parents[1]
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
