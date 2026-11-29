"""Tests for Spook's exclusions: its own list, and its label.

On the list, or carrying the label: an automation, its device or its area,
and Spook stops reporting on it. Taken off, the findings come back as they
were.
"""
# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order

from __future__ import annotations

from datetime import timedelta
from importlib import import_module
import threading
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.core import CoreState
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    issue_registry as ir,
    label_registry as lr,
)
from homeassistant.setup import async_setup_component

from custom_components import spook
from custom_components.spook import diagnostics, exclusions
from custom_components.spook.const import DOMAIN
from custom_components.spook.entity_renames import async_setup_entity_renames
from custom_components.spook.ectoplasms.alert.repairs.unknown_entity_references import (
    SpookRepair as AlertEntitiesRepair,
)
from custom_components.spook.ectoplasms.homeassistant.repairs.unused_labels import (
    SpookRepair as UnusedLabelsRepair,
)
from custom_components.spook.ectoplasms.spook.rules import ERR_NOT_SET_UP
from custom_components.spook.exclusions import LABEL_ICON, async_get_exclusions
from custom_components.spook.repairs import (
    AbstractSpookRepair,
    CouldNotLook,
    LastLook,
    LookOutcome,
    SpookRepairManager,
)
from custom_components.spook.settings import (
    STORAGE_KEY,
    async_get_settings,
    async_setup_settings,
)
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from collections.abc import Callable
    from types import ModuleType

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("skip_dependency_setup")

_AUTOMATION = "automation.haunted"
_AUTOMATION_RULE = "automation_unknown_entity_references"
_AUTOMATION_ISSUE = f"{_AUTOMATION_RULE}_{_AUTOMATION}"
_WAKE_UP = "mock_wake_up"
_ENGLISH_NAME = "Excluded from Spook"
_NOTHING_LISTED: dict[str, list[str]] = {
    "entities": [],
    "devices": [],
    "areas": [],
    "dashboards": [],
    "config_entries": [],
}

# Issues one look files, to tell a cost per look from a cost per issue.
_MANY = 20

# Comfortably past the grace period of the empty areas repair.
_AGED = timedelta(days=2)


class _CountingRepair(AbstractSpookRepair):
    """Count its looks, and report what it is told to, under entity IDs."""

    domain = "mock"
    repair = "mock_counting_entities"
    automatically_clean_up_issues = True
    inspect_events = {_WAKE_UP}
    excluded_by_label = "entity"

    #: The entity IDs every look reports one issue for.
    reports: tuple[str, ...] = ()

    looks = 0

    async def async_inspect(self) -> None:
        """Count the look, and report."""
        type(self).looks += 1
        for entity_id in self.reports:
            self.async_create_issue(issue_id=entity_id, references=["light.ghost"])


class _CountingAreaRepair(AbstractSpookRepair):
    """Count its looks, about areas."""

    domain = "mock"
    repair = "mock_counting_areas"
    excluded_by_label = "area"

    looks = 0

    async def async_inspect(self) -> None:
        """Count the look."""
        type(self).looks += 1


class _UnlabelledRepair(AbstractSpookRepair):
    """Report the haunted automation, and know nothing of the label."""

    domain = "mock"
    repair = "mock_unlabelled"
    automatically_clean_up_issues = True
    inspect_events = {_WAKE_UP}

    looks = 0

    async def async_inspect(self) -> None:
        """Count the look, and report the automation."""
        type(self).looks += 1
        self.async_create_issue(issue_id=_AUTOMATION, references=["light.ghost"])


def _module(repair_class: type[AbstractSpookRepair]) -> SimpleNamespace:
    """Return a stand-in repair module for the repair manager."""
    return SimpleNamespace(
        __name__=f"mock.{repair_class.repair}", SpookRepair=repair_class
    )


class _ChosenRepairManager(SpookRepairManager):
    """Repair manager with two real repairs, and the stand-ins."""

    async def _async_load_repair_modules(self) -> list[ModuleType]:
        """Return the real repair modules and the stand-in ones."""
        return [
            import_module(
                "custom_components.spook.ectoplasms.automation.repairs."
                "unknown_entity_references"
            ),
            import_module(
                "custom_components.spook.ectoplasms.homeassistant.repairs.empty_areas"
            ),
            _module(_CountingRepair),  # type: ignore[list-item]
            _module(_CountingAreaRepair),  # type: ignore[list-item]
            _module(_UnlabelledRepair),  # type: ignore[list-item]
        ]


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


@pytest.fixture(autouse=True)
def _fresh_counts(monkeypatch: pytest.MonkeyPatch) -> None:
    """Start every test with no looks counted and nothing to report."""
    for repair_class in (_CountingRepair, _CountingAreaRepair, _UnlabelledRepair):
        monkeypatch.setattr(repair_class, "looks", 0)
    monkeypatch.setattr(_CountingRepair, "reports", ())


async def _async_let_the_repairs_look(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Let one debounce pass, and the looks it brings end."""
    freezer.tick(timedelta(seconds=4))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


async def _async_set_up_spook(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> MockConfigEntry:
    """Set up a running Spook, with the chosen repairs and nothing else."""
    # With dependencies skipped, the websocket API would find no web server.
    assert await async_setup_component(hass, "http", {})

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", lambda _hass: set())
    monkeypatch.setattr(spook, "async_forward_setup_entry", _async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoServices)
    monkeypatch.setattr(spook, "SpookRepairManager", _ChosenRepairManager)

    hass.set_state(CoreState.running)
    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await _async_let_the_repairs_look(hass, freezer)

    return entry


async def _async_set_up_the_haunted_automation(hass: HomeAssistant) -> None:
    """Set up an automation that turns on a light that is not there."""
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "haunted",
                "alias": "Haunted",
                "triggers": [{"trigger": "event", "event_type": "boo"}],
                "actions": [
                    {"action": "light.turn_on", "target": {"entity_id": "light.ghost"}}
                ],
            }
        },
    )
    await hass.async_block_till_done()


async def _ask(
    client: MockHAClientWebSocket, message: dict[str, Any]
) -> dict[str, Any]:
    """Send one command the way the frontend does, and return the answer."""
    await client.send_json_auto_id(message)
    return await client.receive_json()


def _spook_label(hass: HomeAssistant) -> lr.LabelEntry:
    """Return the label Spook remembers."""
    label_id = async_get_settings(hass).exclusion_label_id
    assert label_id is not None
    label = lr.async_get(hass).async_get_label(label_id)
    assert label is not None
    return label


@pytest.fixture(name="spook_entry")
async def fixture_spook_entry(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> MockConfigEntry:
    """Set up the haunted automation, and a running Spook to report it."""
    _ = skip_dependency_setup
    await _async_set_up_the_haunted_automation(hass)
    return await _async_set_up_spook(hass, freezer, monkeypatch)


async def test_the_label_is_made_once_in_english(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_storage: dict[str, Any],
    label_registry: lr.LabelRegistry,
) -> None:
    """Test Spook makes its label at setup, remembers it, and not again on reload."""
    assert not list(label_registry.async_list_labels())

    entry = await _async_set_up_spook(hass, freezer, monkeypatch)

    (label,) = label_registry.async_list_labels()
    assert label.name == _ENGLISH_NAME
    assert label.icon == LABEL_ICON
    assert label.description == (
        "Spook leaves anything with this label out of its repairs. On a device "
        "or an area, that is everything in it too."
    )
    assert async_get_settings(hass).exclusion_label_id == label.label_id

    freezer.tick(timedelta(minutes=1))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert hass_storage[STORAGE_KEY]["data"]["exclusion_label_id"] == label.label_id

    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()

    assert list(label_registry.async_list_labels()) == [label]


async def test_the_label_is_named_in_the_language_of_the_house(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the name and description come from the language Home Assistant has."""
    prefix = f"component.{DOMAIN}.config_panel.exclusions.label"
    asked: list[tuple[str, str]] = []

    async def _async_get_translations(
        _hass: HomeAssistant, language: str, category: str, _integrations: Any
    ) -> dict[str, str]:
        asked.append((language, category))
        return {
            f"{prefix}.name": "Uitgesloten van Spook",
            f"{prefix}.description": "Spook laat dit met rust.",
        }

    monkeypatch.setattr(exclusions, "async_get_translations", _async_get_translations)
    hass.config.language = "nl"

    await _async_set_up_spook(hass, freezer, monkeypatch)

    assert asked == [("nl", "config_panel")]
    label = _spook_label(hass)
    assert label.name == "Uitgesloten van Spook"
    assert label.description == "Spook laat dit met rust."


async def test_a_label_by_that_name_is_taken_as_spooks(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    label_registry: lr.LabelRegistry,
) -> None:
    """Test a label already called that is adopted, as it is, not made twice.

    Most likely Spook's own, from before Spook was removed and added again.
    """
    existing = label_registry.async_create(_ENGLISH_NAME, color="red")

    await _async_set_up_spook(hass, freezer, monkeypatch)

    assert list(label_registry.async_list_labels()) == [existing]
    assert async_get_settings(hass).exclusion_label_id == existing.label_id


async def test_a_removed_label_is_not_made_again(
    hass: HomeAssistant,
    spook_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
    label_registry: lr.LabelRegistry,
) -> None:
    """Test Spook leaves its label gone, and then excludes nothing."""
    label_id = _spook_label(hass).label_id
    label_registry.async_delete(label_id)

    assert await hass.config_entries.async_reload(spook_entry.entry_id)
    await hass.async_block_till_done()

    assert not list(label_registry.async_list_labels())
    assert async_get_settings(hass).exclusion_label_id == label_id
    response = await _ask(await hass_ws_client(hass), {"type": "spook/exclusions/list"})
    assert response["result"] == {
        "label_id": None,
        "entities": [],
        "devices": [],
        "areas": [],
        "excluded": _NOTHING_LISTED,
    }


async def test_a_label_made_again_by_hand_is_taken(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    spook_entry: MockConfigEntry,
    label_registry: lr.LabelRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a deleted label made again under its name is Spook's again, live.

    Spook does not make it again itself. Somebody who does is the way back,
    without a reload: Home Assistant makes a label's ID from its name, so the
    new one has the ID Spook remembers.
    """
    _ = spook_entry
    label_registry.async_delete(_spook_label(hass).label_id)

    made_again = label_registry.async_create(_ENGLISH_NAME)
    assert async_get_settings(hass).exclusion_label_id == made_again.label_id

    er.async_get(hass).async_update_entity(_AUTOMATION, labels={made_again.label_id})
    await _async_let_the_repairs_look(hass, freezer)

    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE) is None


_ALERT_YAML_CONFIG = (
    "custom_components.spook.ectoplasms.alert.configuration."
    "async_integration_yaml_config"
)
_ALERTS = {
    "alert": {
        "haunted": {
            "name": "Haunted",
            "entity_id": "binary_sensor.door",
            "repeat": 30,
            "notifiers": [],
        }
    }
}
_ALERT_ISSUE = "alert_unknown_entity_references_alert.haunted"


async def test_the_alert_repairs_can_be_excluded() -> None:
    """Test both alert repairs file under the alert, which the list can hold."""
    repairs = "custom_components.spook.ectoplasms.alert.repairs"
    entities = import_module(f"{repairs}.unknown_entity_references").SpookRepair
    notifiers = import_module(f"{repairs}.unknown_notifiers").SpookRepair

    assert entities.excluded_by_label == "entity"
    assert notifiers.excluded_by_label == "entity"


async def test_an_alert_on_the_list_gets_no_issue(
    hass: HomeAssistant,
    spook_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the list keeps out an alert, which no label can ever reach.

    Home Assistant gives an alert no unique ID, so there is no registry
    entry to put a label on. The list goes by its entity ID.
    """
    assert spook_entry
    client = await hass_ws_client(hass)
    assert await async_setup_component(hass, "alert", _ALERTS)
    await hass.async_block_till_done()
    assert hass.states.get("alert.haunted") is not None, "the premise"
    assert er.async_get(hass).async_get("alert.haunted") is None, "the premise"
    repair = AlertEntitiesRepair(hass)

    await _ask(
        client,
        {"type": "spook/exclusions/add", "kind": "entity", "thing_id": "alert.haunted"},
    )
    with patch(_ALERT_YAML_CONFIG, return_value=_ALERTS):
        await repair.async_inspect()

    assert async_issue_about(issue_registry, _ALERT_ISSUE) is None

    # And the premise the other way around: off the list, it is reported.
    await _ask(
        client,
        {
            "type": "spook/exclusions/remove",
            "kind": "entity",
            "thing_id": "alert.haunted",
        },
    )
    with patch(_ALERT_YAML_CONFIG, return_value=_ALERTS):
        await repair.async_inspect()

    assert async_issue_about(issue_registry, _ALERT_ISSUE)


def _ghost_device(hass: HomeAssistant) -> dr.DeviceEntry:
    """Return a new device, with the automation on it."""
    config_entry = MockConfigEntry(domain="mock")
    config_entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=config_entry.entry_id, identifiers={("mock", "ghost")}
    )
    er.async_get(hass).async_update_entity(_AUTOMATION, device_id=device.id)
    return device


def _label_the_automation(hass: HomeAssistant, label_id: str) -> None:
    """Put the label on the automation itself."""
    er.async_get(hass).async_update_entity(_AUTOMATION, labels={label_id})


def _label_its_device(hass: HomeAssistant, label_id: str) -> None:
    """Put the label on the device the automation is on."""
    device = _ghost_device(hass)
    dr.async_get(hass).async_update_device(device.id, labels={label_id})


def _label_its_area(hass: HomeAssistant, label_id: str) -> None:
    """Put the label on the area the automation is in."""
    area = ar.async_get(hass).async_create("Attic", labels={label_id})
    er.async_get(hass).async_update_entity(_AUTOMATION, area_id=area.id)


def _label_the_area_of_its_device(hass: HomeAssistant, label_id: str) -> None:
    """Put the label on the area of its device, the automation having none."""
    area = ar.async_get(hass).async_create("Attic", labels={label_id})
    device = _ghost_device(hass)
    dr.async_get(hass).async_update_device(device.id, area_id=area.id)


def _label_the_parent_of_its_device(hass: HomeAssistant, label_id: str) -> None:
    """Put the label on a device, and the automation on a child device of it."""
    device_registry = dr.async_get(hass)
    config_entry = MockConfigEntry(domain="mock")
    config_entry.add_to_hass(hass)
    parent = device_registry.async_get_or_create(
        config_entry_id=config_entry.entry_id, identifiers={("mock", "parent")}
    )
    device_registry.async_update_device(parent.id, labels={label_id})
    child = device_registry.async_get_or_create_child(
        config_entry_id=config_entry.entry_id,
        identifiers={("mock", "child")},
        parent_device_id=parent.id,
    )
    er.async_get(hass).async_update_entity(_AUTOMATION, device_id=child.id)


def _make_its_device_a_child_of_a_labelled_device(
    hass: HomeAssistant, label_id: str
) -> None:
    """Turn the device of the automation into a child of a labelled device.

    Home Assistant converts a device into a child device in place, and says
    only that its parent changed: not its labels, not its area.
    """
    device_registry = dr.async_get(hass)
    config_entry = MockConfigEntry(domain="mock")
    config_entry.add_to_hass(hass)
    device = device_registry.async_get_or_create(
        config_entry_id=config_entry.entry_id, identifiers={("mock", "ghost")}
    )
    er.async_get(hass).async_update_entity(_AUTOMATION, device_id=device.id)
    parent = device_registry.async_get_or_create(
        config_entry_id=config_entry.entry_id, identifiers={("mock", "parent")}
    )
    device_registry.async_update_device(parent.id, labels={label_id})

    # Home Assistant converts only a device from an earlier setup of its
    # integration, the way Core's own tests start one.
    device_registry.async_config_entry_unloaded(config_entry.entry_id)
    device_registry.async_get_or_create_child(
        config_entry_id=config_entry.entry_id,
        identifiers={("mock", "ghost")},
        parent_device_id=parent.id,
    )


@pytest.mark.usefixtures("spook_entry")
@pytest.mark.parametrize(
    "put_on",
    [
        _label_the_automation,
        _label_its_device,
        _label_its_area,
        _label_the_area_of_its_device,
        _label_the_parent_of_its_device,
        _make_its_device_a_child_of_a_labelled_device,
    ],
    ids=[
        "itself",
        "its device",
        "its area",
        "the area of its device",
        "the parent of its device",
        "its device becoming a child",
    ],
)
async def test_an_automation_with_the_label_gets_no_issue(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    issue_registry: ir.IssueRegistry,
    put_on: Callable[[HomeAssistant, str], None],
) -> None:
    """Test the label on the automation, its device or area takes its issue down.

    Within one debounce: the label coming on has the repair look again.
    """
    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE), "the premise"

    put_on(hass, _spook_label(hass).label_id)
    await _async_let_the_repairs_look(hass, freezer)

    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE) is None


@pytest.mark.usefixtures("spook_entry")
async def test_a_renamed_label_still_excludes(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
    label_registry: lr.LabelRegistry,
) -> None:
    """Test Spook goes by the ID of its label, not by its name."""
    label_id = _spook_label(hass).label_id
    label_registry.async_update(label_id, name="Leave it, Spook")

    entity_registry.async_update_entity(_AUTOMATION, labels={label_id})
    await _async_let_the_repairs_look(hass, freezer)

    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE) is None


@pytest.mark.usefixtures("spook_entry")
async def test_taking_the_label_off_brings_the_finding_back_still_ignored(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the label hides nothing for good, and loses no ignore."""
    issue = async_issue_about(issue_registry, _AUTOMATION_ISSUE)
    assert issue is not None
    ir.async_ignore_issue(hass, DOMAIN, issue.issue_id, ignore=True)
    label_id = _spook_label(hass).label_id

    entity_registry.async_update_entity(_AUTOMATION, labels={label_id})
    await _async_let_the_repairs_look(hass, freezer)
    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE) is None

    entity_registry.async_update_entity(_AUTOMATION, labels=set())
    await _async_let_the_repairs_look(hass, freezer)

    back = async_issue_about(issue_registry, _AUTOMATION_ISSUE)
    assert back is not None
    assert back.dismissed_version is not None


async def test_an_area_with_the_label_gets_no_issue(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an area repair leaves an area carrying the label alone."""
    area = area_registry.async_create("Ghost Room")
    freezer.tick(_AGED)
    await _async_set_up_spook(hass, freezer, monkeypatch)
    issue_id = f"empty_areas_{area.id}"
    assert issue_registry.async_get_issue(DOMAIN, issue_id), "the premise"

    area_registry.async_update(area.id, labels={_spook_label(hass).label_id})
    await _async_let_the_repairs_look(hass, freezer)

    assert issue_registry.async_get_issue(DOMAIN, issue_id) is None


async def test_an_ignore_only_on_the_issue_survives_the_label(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an ignore Spook never wrote down is kept when the label hides it.

    An issue ignored before Spook wrote ignores down, about an area that
    already carries the label when Spook starts. The first look takes the
    issue down, and the ignore has to be written down before it goes.
    """
    label = lr.async_get(hass).async_create(_ENGLISH_NAME)
    area = area_registry.async_create("Ghost Room", labels={label.label_id})
    issue_id = f"empty_areas_{area.id}"
    ir.async_create_issue(
        hass,
        DOMAIN,
        issue_id,
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="empty_areas",
    )
    ir.async_ignore_issue(hass, DOMAIN, issue_id, ignore=True)
    freezer.tick(_AGED)

    await _async_set_up_spook(hass, freezer, monkeypatch)
    assert issue_registry.async_get_issue(DOMAIN, issue_id) is None, "the premise"

    area_registry.async_update(area.id, labels=set())
    await _async_let_the_repairs_look(hass, freezer)

    back = issue_registry.async_get_issue(DOMAIN, issue_id)
    assert back is not None
    assert back.dismissed_version is not None


@pytest.mark.usefixtures("spook_entry")
async def test_a_repair_about_something_else_is_not_excluded(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a repair without `excluded_by_label` reports a labelled owner anyway."""
    issue_id = f"mock_unlabelled_{_AUTOMATION}"
    entity_registry.async_update_entity(
        _AUTOMATION, labels={_spook_label(hass).label_id}
    )
    await _async_let_the_repairs_look(hass, freezer)
    # The premise: the label does keep the automation out of a repair about it.
    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE) is None
    looks = _UnlabelledRepair.looks

    hass.bus.async_fire(_WAKE_UP)
    await _async_let_the_repairs_look(hass, freezer)

    assert _UnlabelledRepair.looks == looks + 1
    assert async_issue_about(issue_registry, issue_id)


@pytest.mark.usefixtures("spook_entry")
async def test_a_label_change_wakes_only_the_repairs_it_touches(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test the label on an automation wakes the repairs about entities alone."""
    looks = (
        _CountingRepair.looks,
        _CountingAreaRepair.looks,
        _UnlabelledRepair.looks,
    )
    # The premise: each of them looked once already, so each can look.
    assert looks == (1, 1, 1)

    entity_registry.async_update_entity(
        _AUTOMATION, labels={_spook_label(hass).label_id}
    )
    await _async_let_the_repairs_look(hass, freezer)

    assert (
        _CountingRepair.looks,
        _CountingAreaRepair.looks,
        _UnlabelledRepair.looks,
    ) == (2, 1, 1)


@pytest.mark.usefixtures("spook_entry")
async def test_what_is_excluded_is_not_worked_out_per_issue(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a look reads what was worked out, and a change works it out once."""
    resolve = exclusions._async_resolve
    resolved = 0

    def _async_resolve(hass: HomeAssistant) -> Any:
        nonlocal resolved
        resolved += 1
        return resolve(hass)

    monkeypatch.setattr(exclusions, "_async_resolve", _async_resolve)
    monkeypatch.setattr(
        _CountingRepair,
        "reports",
        tuple(f"script.ghost_{index}" for index in range(_MANY)),
    )

    hass.bus.async_fire(_WAKE_UP)
    await _async_let_the_repairs_look(hass, freezer)

    # The premise: the look filed all twenty, each asking whether it may.
    assert (
        len(
            [
                issue_id
                for domain, issue_id in issue_registry.issues
                if domain == DOMAIN and issue_id.startswith("mock_counting_entities_")
            ]
        )
        == _MANY
    )
    assert resolved == 0

    entity_registry.async_update_entity(
        _AUTOMATION, labels={_spook_label(hass).label_id}
    )
    assert resolved == 1


def _last_look(hass: HomeAssistant, rule_id: str) -> LastLook:
    """Return how the running repair of this rule last looked."""
    (entry,) = hass.config_entries.async_entries(DOMAIN)
    manager = entry.runtime_data
    assert isinstance(manager, SpookRepairManager)
    repair = next(repair for repair in manager.repairs if repair.repair == rule_id)
    assert repair.last_look is not None
    return repair.last_look


@pytest.mark.usefixtures("spook_entry")
async def test_an_automation_with_the_label_is_counted_as_left_out(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a look that filed nothing because of the label says so.

    Without the count, a rule whose every finding is excluded reads as a
    clean pass.
    """
    # The premise: the automation is reported, and nothing was left out.
    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE)
    assert _last_look(hass, _AUTOMATION_RULE).left_out == 0

    entity_registry.async_update_entity(
        _AUTOMATION, labels={_spook_label(hass).label_id}
    )
    await _async_let_the_repairs_look(hass, freezer)

    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE) is None
    look = _last_look(hass, _AUTOMATION_RULE)
    assert look.outcome is LookOutcome.FINE
    assert look.left_out == 1


@pytest.mark.usefixtures("spook_entry")
async def test_the_count_belongs_to_one_look(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the look after the label came off counts nothing left out."""
    entity_registry.async_update_entity(
        _AUTOMATION, labels={_spook_label(hass).label_id}
    )
    await _async_let_the_repairs_look(hass, freezer)
    # The premise: the look with the label on counted the automation.
    assert _last_look(hass, _AUTOMATION_RULE).left_out == 1

    entity_registry.async_update_entity(_AUTOMATION, labels=set())
    await _async_let_the_repairs_look(hass, freezer)

    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE)
    assert _last_look(hass, _AUTOMATION_RULE).left_out == 0


@pytest.mark.usefixtures("spook_entry")
async def test_an_owner_left_out_twice_counts_once(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the count is of owners, not of the issues they would have filed."""

    async def _async_inspect_twice(self: _CountingRepair) -> None:
        self.async_create_issue(issue_id=_AUTOMATION, references=["light.ghost"])
        self.async_create_issue(issue_id=_AUTOMATION, references=["light.phantom"])

    monkeypatch.setattr(_CountingRepair, "async_inspect", _async_inspect_twice)
    hass.bus.async_fire(_WAKE_UP)
    await _async_let_the_repairs_look(hass, freezer)
    # The premise: one owner, two issues of its own.
    assert (
        len(
            [
                issue_id
                for domain, issue_id in issue_registry.issues
                if domain == DOMAIN
                and issue_id.startswith(f"mock_counting_entities_{_AUTOMATION}_")
            ]
        )
        == 2  # noqa: PLR2004
    )

    entity_registry.async_update_entity(
        _AUTOMATION, labels={_spook_label(hass).label_id}
    )
    await _async_let_the_repairs_look(hass, freezer)

    assert _last_look(hass, _CountingRepair.repair).left_out == 1


@pytest.mark.usefixtures("spook_entry")
@pytest.mark.parametrize(
    "stop",
    [
        (RuntimeError("boo"), LookOutcome.FAILED),
        (CouldNotLook("the ghosts are out"), LookOutcome.COULD_NOT_LOOK),
    ],
    ids=["failed", "could not look"],
)
async def test_a_look_that_stops_keeps_what_it_left_out(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    stop: tuple[Exception, LookOutcome],
) -> None:
    """Test a look that stops after leaving something out still says so.

    And the next look that runs to the end, with nothing to leave out,
    counts from nothing again.
    """
    stopped_by, outcome = stop
    er.async_get(hass).async_update_entity(
        _AUTOMATION, labels={_spook_label(hass).label_id}
    )

    async def _async_leave_out_and_stop(self: _CountingRepair) -> None:
        self.async_create_issue(issue_id=_AUTOMATION, references=["light.ghost"])
        raise stopped_by

    looking_to_the_end = _CountingRepair.async_inspect
    monkeypatch.setattr(_CountingRepair, "async_inspect", _async_leave_out_and_stop)
    hass.bus.async_fire(_WAKE_UP)
    await _async_let_the_repairs_look(hass, freezer)

    stopped = _last_look(hass, _CountingRepair.repair)
    assert stopped.outcome is outcome
    assert stopped.left_out == 1

    monkeypatch.setattr(_CountingRepair, "async_inspect", looking_to_the_end)
    hass.bus.async_fire(_WAKE_UP)
    await _async_let_the_repairs_look(hass, freezer)

    finished = _last_look(hass, _CountingRepair.repair)
    assert finished.outcome is LookOutcome.FINE
    assert finished.left_out == 0


@pytest.mark.usefixtures("spook_entry")
async def test_a_repair_about_something_else_leaves_nothing_out(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a repair the label does not reach counts nothing left out."""
    entity_registry.async_update_entity(
        _AUTOMATION, labels={_spook_label(hass).label_id}
    )
    hass.bus.async_fire(_WAKE_UP)
    await _async_let_the_repairs_look(hass, freezer)
    # The premise: the labelled automation is reported by this repair.
    assert async_issue_about(issue_registry, f"mock_unlabelled_{_AUTOMATION}")

    assert _last_look(hass, _UnlabelledRepair.repair).left_out == 0


@pytest.mark.usefixtures("spook_entry")
async def test_the_rules_tell_what_was_left_out(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test `spook/rules/list` tells the count with the last look."""
    entity_registry.async_update_entity(
        _AUTOMATION, labels={_spook_label(hass).label_id}
    )
    await _async_let_the_repairs_look(hass, freezer)

    response = await _ask(await hass_ws_client(hass), {"type": "spook/rules/list"})

    assert response["success"]
    rules = {rule["rule_id"]: rule for rule in response["result"]["rules"]}
    assert rules[_AUTOMATION_RULE]["last_look"]["left_out"] == 1
    assert rules[_UnlabelledRepair.repair]["last_look"]["left_out"] == 0


async def test_the_diagnostics_tell_what_was_left_out(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    entity_registry: er.EntityRegistry,
    spook_entry: MockConfigEntry,
) -> None:
    """Test the diagnostics download tells the count with the last look."""
    entity_registry.async_update_entity(
        _AUTOMATION, labels={_spook_label(hass).label_id}
    )
    await _async_let_the_repairs_look(hass, freezer)

    result = await diagnostics.async_get_config_entry_diagnostics(hass, spook_entry)

    looks = result["repair_setup"]["last_looks"]
    assert looks[f"automation.{_AUTOMATION_RULE}"]["left_out"] == 1


async def test_the_unused_labels_repair_leaves_spooks_label_alone(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    issue_registry: ir.IssueRegistry,
    label_registry: lr.LabelRegistry,
) -> None:
    """Test a label on nothing is fine when it is Spook's: nothing is excluded."""
    await _async_set_up_spook(hass, freezer, monkeypatch)
    spook_label = _spook_label(hass)
    other = label_registry.async_create("Haunted")
    freezer.tick(_AGED)

    await UnusedLabelsRepair(hass).async_inspect()

    # The premise: an aged label on nothing is reported.
    assert issue_registry.async_get_issue(DOMAIN, f"unused_labels_{other.label_id}")
    assert (
        issue_registry.async_get_issue(DOMAIN, f"unused_labels_{spook_label.label_id}")
        is None
    )


@pytest.mark.usefixtures("spook_entry")
async def test_list_tells_what_carries_the_label(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    area_registry: ar.AreaRegistry,
    device_registry: dr.DeviceRegistry,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test the list holds what carries the label itself, sorted, and no more."""
    label_id = _spook_label(hass).label_id
    device = _ghost_device(hass)
    device_registry.async_update_device(device.id, labels={label_id})
    attic = area_registry.async_create("Attic", labels={label_id})
    cellar = area_registry.async_create("Cellar", labels={label_id})
    entity_registry.async_update_entity(_AUTOMATION, labels={label_id})
    # In a labelled area, so excluded, but it does not carry the label itself.
    light = entity_registry.async_get_or_create("light", "mock", "ghost")
    entity_registry.async_update_entity(light.entity_id, area_id=attic.id)

    response = await _ask(await hass_ws_client(hass), {"type": "spook/exclusions/list"})

    assert response["success"]
    assert response["result"] == {
        "label_id": label_id,
        "entities": [_AUTOMATION],
        "devices": [device.id],
        "areas": sorted([attic.id, cellar.id]),
        "excluded": _NOTHING_LISTED,
    }


@pytest.mark.usefixtures("spook_entry")
async def test_list_is_for_administrators(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """Test somebody without admin rights is refused."""
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await _ask(client, {"type": "spook/exclusions/list"})

    assert response["error"]["code"] == "unauthorized"


async def test_list_waits_for_the_rules(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test the list answers not set up until Home Assistant started."""
    assert await async_setup_component(hass, "http", {})
    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", lambda _hass: set())
    monkeypatch.setattr(spook, "async_forward_setup_entry", _async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoServices)
    monkeypatch.setattr(spook, "SpookRepairManager", _ChosenRepairManager)
    hass.set_state(CoreState.starting)
    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)

    response = await _ask(await hass_ws_client(hass), {"type": "spook/exclusions/list"})

    assert response["error"]["code"] == ERR_NOT_SET_UP
    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_label_is_told_to_everybody(
    hass: HomeAssistant,
    spook_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """Test a user without admin rights learns which label is Spook's.

    A dashboard card leaves out what carries it, and a dashboard is for
    everybody in the house.
    """
    assert spook_entry
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await _ask(client, {"type": "spook/exclusions/label"})

    assert response["success"]
    assert response["result"] == {"label_id": _spook_label(hass).label_id}


async def test_label_follows_a_rename(
    hass: HomeAssistant,
    spook_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
    label_registry: lr.LabelRegistry,
) -> None:
    """Test a renamed label is still Spook's: it goes by ID, not by name."""
    assert spook_entry
    label = _spook_label(hass)
    label_registry.async_update(label.label_id, name="Not for Spook's eyes")

    response = await _ask(
        await hass_ws_client(hass), {"type": "spook/exclusions/label"}
    )

    assert response["result"] == {"label_id": label.label_id}


async def test_label_removed_is_none(
    hass: HomeAssistant,
    spook_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
    label_registry: lr.LabelRegistry,
) -> None:
    """Test a removed label answers `None`, so nothing is left out."""
    assert spook_entry
    label_registry.async_delete(_spook_label(hass).label_id)

    response = await _ask(
        await hass_ws_client(hass), {"type": "spook/exclusions/label"}
    )

    assert response["result"] == {"label_id": None}


async def test_label_is_known_before_home_assistant_started(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test the label is told while Home Assistant starts, unlike the list.

    Spook makes its label while it sets up, so there is nothing to wait for,
    and a card does not have to stay away for the whole start.
    """
    assert await async_setup_component(hass, "http", {})
    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", lambda _hass: set())
    monkeypatch.setattr(spook, "async_forward_setup_entry", _async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoServices)
    monkeypatch.setattr(spook, "SpookRepairManager", _ChosenRepairManager)
    hass.set_state(CoreState.starting)
    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)

    response = await _ask(
        await hass_ws_client(hass), {"type": "spook/exclusions/label"}
    )

    assert response["success"]
    assert response["result"] == {"label_id": _spook_label(hass).label_id}
    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_label_not_loaded(
    hass: HomeAssistant,
    spook_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test a Spook that is not loaded says so, and a card asks again later."""
    client = await hass_ws_client(hass)
    assert await hass.config_entries.async_unload(spook_entry.entry_id)
    await hass.async_block_till_done()

    response = await _ask(client, {"type": "spook/exclusions/label"})

    assert response["error"]["code"] == "not_loaded"


_DUTCH_NAME = "Uitgesloten van Spook"
_DUTCH_ID = "uitgesloten_van_spook"


def _speak_dutch(hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch) -> None:
    """Have the house speak Dutch, with Spook's label named in it."""
    prefix = f"component.{DOMAIN}.config_panel.exclusions.label"

    async def _async_get_translations(*_: Any) -> dict[str, str]:
        return {
            f"{prefix}.name": _DUTCH_NAME,
            f"{prefix}.description": "Spook laat dit met rust.",
        }

    monkeypatch.setattr(exclusions, "async_get_translations", _async_get_translations)
    hass.config.language = "nl"


async def _async_make_it_again_in_dutch(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    client: MockHAClientWebSocket,
) -> dict[str, Any]:
    """Remove Spook's English label, and ask for it back in a Dutch house."""
    lr.async_get(hass).async_delete(_spook_label(hass).label_id)
    _speak_dutch(hass, monkeypatch)
    return await _ask(client, {"type": "spook/exclusions/make_label"})


@pytest.mark.usefixtures("spook_entry")
async def test_make_label_leaves_a_label_that_is_there(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    label_registry: lr.LabelRegistry,
) -> None:
    """Test a label that is there is answered, and nothing is made."""
    label = _spook_label(hass)

    response = await _ask(
        await hass_ws_client(hass), {"type": "spook/exclusions/make_label"}
    )

    assert response["success"]
    assert response["result"] == {"label_id": label.label_id}
    assert list(label_registry.async_list_labels()) == [label]


@pytest.mark.usefixtures("spook_entry")
async def test_make_label_makes_a_removed_label_again(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    label_registry: lr.LabelRegistry,
) -> None:
    """Test a removed label is made again as setup made it, under its old ID.

    Home Assistant makes the ID from the name, and the old one is free.
    """
    removed = _spook_label(hass)
    label_registry.async_delete(removed.label_id)
    assert label_registry.async_get_label(removed.label_id) is None, "the premise"

    response = await _ask(
        await hass_ws_client(hass), {"type": "spook/exclusions/make_label"}
    )

    assert response["result"] == {"label_id": removed.label_id}
    made = _spook_label(hass)
    assert made.label_id == removed.label_id
    assert made.name == _ENGLISH_NAME
    assert made.icon == LABEL_ICON
    assert made.description == removed.description


@pytest.mark.usefixtures("spook_entry")
async def test_make_label_in_another_language_gets_another_id(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test a label made again in Dutch gets a Dutch ID, and Spook goes by it."""
    response = await _async_make_it_again_in_dutch(
        hass, monkeypatch, await hass_ws_client(hass)
    )

    assert response["result"] == {"label_id": _DUTCH_ID}
    assert async_get_settings(hass).exclusion_label_id == _DUTCH_ID
    made = _spook_label(hass)
    assert made.name == _DUTCH_NAME
    assert made.description == "Spook laat dit met rust."


@pytest.mark.usefixtures("spook_entry")
async def test_make_label_whose_id_is_taken_gets_another(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
    label_registry: lr.LabelRegistry,
) -> None:
    """Test a label whose ID another label has gets the next free one."""
    label_registry.async_delete(_spook_label(hass).label_id)
    _speak_dutch(hass, monkeypatch)
    # Another name, so it is not taken as Spook's, with the same ID.
    other = label_registry.async_create("Uitgesloten-van Spook")
    assert other.label_id == _DUTCH_ID, "the premise"

    response = await _ask(
        await hass_ws_client(hass), {"type": "spook/exclusions/make_label"}
    )

    assert response["result"] == {"label_id": f"{_DUTCH_ID}_2"}
    assert async_get_settings(hass).exclusion_label_id == f"{_DUTCH_ID}_2"


@pytest.mark.usefixtures("spook_entry")
async def test_make_label_takes_a_label_by_that_name(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a label by that name is adopted as it is, and excludes right away.

    Nobody announces an adopted label: Home Assistant made it long before.
    What it carries is left out anyway, within one debounce.
    """
    label_registry = lr.async_get(hass)
    label_registry.async_delete(_spook_label(hass).label_id)
    _speak_dutch(hass, monkeypatch)
    existing = label_registry.async_create(_DUTCH_NAME, color="red")
    _label_the_automation(hass, existing.label_id)
    await _async_let_the_repairs_look(hass, freezer)
    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE), "the premise"

    response = await _ask(
        await hass_ws_client(hass), {"type": "spook/exclusions/make_label"}
    )
    await _async_let_the_repairs_look(hass, freezer)

    assert response["result"] == {"label_id": existing.label_id}
    assert list(label_registry.async_list_labels()) == [existing]
    assert async_get_settings(hass).exclusion_label_id == existing.label_id
    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE) is None


@pytest.mark.usefixtures("spook_entry")
async def test_a_label_made_again_excludes_without_a_reload(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the label made again under a new ID keeps an automation out."""
    response = await _async_make_it_again_in_dutch(
        hass, monkeypatch, await hass_ws_client(hass)
    )
    await _async_let_the_repairs_look(hass, freezer)
    # The premise: nothing carries it yet, so the automation is reported.
    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE)

    _label_the_automation(hass, response["result"]["label_id"])
    await _async_let_the_repairs_look(hass, freezer)

    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE) is None


@pytest.mark.usefixtures("spook_entry")
async def test_list_follows_a_label_made_again(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test `spook/exclusions/list` answers the new label, carried by nothing."""
    client = await hass_ws_client(hass)
    await _async_make_it_again_in_dutch(hass, monkeypatch, client)

    response = await _ask(client, {"type": "spook/exclusions/list"})

    assert response["result"] == {
        "label_id": _DUTCH_ID,
        "entities": [],
        "devices": [],
        "areas": [],
        "excluded": _NOTHING_LISTED,
    }


@pytest.mark.usefixtures("spook_entry")
async def test_label_follows_a_label_made_again(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test `spook/exclusions/label` answers the new label."""
    client = await hass_ws_client(hass)
    await _async_make_it_again_in_dutch(hass, monkeypatch, client)

    response = await _ask(client, {"type": "spook/exclusions/label"})

    assert response["result"] == {"label_id": _DUTCH_ID}


@pytest.mark.usefixtures("spook_entry")
async def test_make_label_without_a_name_makes_none(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
    label_registry: lr.LabelRegistry,
) -> None:
    """Test a label Spook has no name for is an error of its own, not a label."""

    async def _async_get_no_translations(*_: Any) -> dict[str, str]:
        return {}

    label_registry.async_delete(_spook_label(hass).label_id)
    monkeypatch.setattr(
        exclusions, "async_get_translations", _async_get_no_translations
    )

    response = await _ask(
        await hass_ws_client(hass), {"type": "spook/exclusions/make_label"}
    )

    assert response["error"]["code"] == "no_label_name"
    assert not list(label_registry.async_list_labels())


@pytest.mark.usefixtures("spook_entry")
async def test_make_label_is_for_administrators(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    label_registry: lr.LabelRegistry,
) -> None:
    """Test somebody without admin rights is refused, and nothing is made."""
    label_registry.async_delete(_spook_label(hass).label_id)
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await _ask(client, {"type": "spook/exclusions/make_label"})

    assert response["error"]["code"] == "unauthorized"
    assert not list(label_registry.async_list_labels())


async def test_make_label_waits_for_the_rules(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test making the label answers not set up until Home Assistant started."""
    assert await async_setup_component(hass, "http", {})
    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", lambda _hass: set())
    monkeypatch.setattr(spook, "async_forward_setup_entry", _async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoServices)
    monkeypatch.setattr(spook, "SpookRepairManager", _ChosenRepairManager)
    hass.set_state(CoreState.starting)
    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)

    response = await _ask(
        await hass_ws_client(hass), {"type": "spook/exclusions/make_label"}
    )

    assert response["error"]["code"] == ERR_NOT_SET_UP
    assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.usefixtures("spook_entry")
async def test_a_label_taken_over_is_no_longer_reported_unused(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an unused label Spook takes over goes off the tidying list at once.

    Home Assistant says nothing when Spook takes a label over, so the unused
    labels repair would leave it reported until its daily look.
    """
    # Asked for before the clock moves on: its token is younger than a day.
    client = await hass_ws_client(hass)
    label_registry = lr.async_get(hass)
    label_registry.async_delete(_spook_label(hass).label_id)
    spectre = label_registry.async_create("Spectre")
    label_registry.async_update(spectre.label_id, name=_ENGLISH_NAME)
    freezer.tick(_AGED)

    # Its looks are run here rather than waited for: the debouncer's timers
    # run on the loop's own clock, and on a busy machine they fire whenever.
    unused_labels = UnusedLabelsRepair(hass)
    await unused_labels.async_activate()
    look = unused_labels.inspect_debouncer.function
    assert look is not None
    await look()
    issue_id = f"unused_labels_{spectre.label_id}"
    assert issue_registry.async_get_issue(DOMAIN, issue_id), "the premise"

    # Where it was asked from, too: the debouncer is only safe on the loop.
    asked: list[bool] = []
    monkeypatch.setattr(
        unused_labels.inspect_debouncer,
        "async_schedule_call",
        lambda: asked.append(threading.get_ident() == hass.loop_thread_id),
    )
    response = await _ask(client, {"type": "spook/exclusions/make_label"})
    assert response["result"] == {"label_id": spectre.label_id}

    # Asked for a look, on the loop, which nothing else would have done.
    assert asked == [True]
    await look()
    assert issue_registry.async_get_issue(DOMAIN, issue_id) is None

    await unused_labels.async_deactivate()


async def _async_exclude(
    client: MockHAClientWebSocket, kind: str, thing_id: str
) -> dict[str, Any]:
    """Put one on Spook's own list, the way the panel does."""
    return await _ask(
        client, {"type": "spook/exclusions/add", "kind": kind, "thing_id": thing_id}
    )


async def _async_include(
    client: MockHAClientWebSocket, kind: str, thing_id: str
) -> dict[str, Any]:
    """Take one off Spook's own list, the way the panel does."""
    return await _ask(
        client,
        {"type": "spook/exclusions/remove", "kind": kind, "thing_id": thing_id},
    )


@pytest.mark.usefixtures("spook_entry")
async def test_an_automation_on_the_list_gets_no_issue_until_it_is_off(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the list takes the issue down, and off it, it is back still ignored."""
    client = await hass_ws_client(hass)
    issue = async_issue_about(issue_registry, _AUTOMATION_ISSUE)
    assert issue is not None, "the premise"
    ir.async_ignore_issue(hass, DOMAIN, issue.issue_id, ignore=True)

    await _async_exclude(client, "entity", _AUTOMATION)
    await _async_let_the_repairs_look(hass, freezer)
    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE) is None

    await _async_include(client, "entity", _AUTOMATION)
    await _async_let_the_repairs_look(hass, freezer)

    back = async_issue_about(issue_registry, _AUTOMATION_ISSUE)
    assert back is not None
    assert back.dismissed_version is not None


def _its_device(hass: HomeAssistant) -> tuple[str, str]:
    """Put the automation on a device, and return that device to list."""
    return "device", _ghost_device(hass).id


def _the_parent_of_its_device(hass: HomeAssistant) -> tuple[str, str]:
    """Put the automation on a child device, and return its parent to list."""
    device_registry = dr.async_get(hass)
    config_entry = MockConfigEntry(domain="mock")
    config_entry.add_to_hass(hass)
    parent = device_registry.async_get_or_create(
        config_entry_id=config_entry.entry_id, identifiers={("mock", "parent")}
    )
    child = device_registry.async_get_or_create_child(
        config_entry_id=config_entry.entry_id,
        identifiers={("mock", "child")},
        parent_device_id=parent.id,
    )
    er.async_get(hass).async_update_entity(_AUTOMATION, device_id=child.id)
    return "device", parent.id


def _its_area(hass: HomeAssistant) -> tuple[str, str]:
    """Put the automation in an area, and return that area to list."""
    area = ar.async_get(hass).async_create("Attic")
    er.async_get(hass).async_update_entity(_AUTOMATION, area_id=area.id)
    return "area", area.id


def _the_area_of_its_device(hass: HomeAssistant) -> tuple[str, str]:
    """Put the device of the automation in an area, and return that area."""
    area = ar.async_get(hass).async_create("Attic")
    device = _ghost_device(hass)
    dr.async_get(hass).async_update_device(device.id, area_id=area.id)
    return "area", area.id


@pytest.mark.usefixtures("spook_entry")
@pytest.mark.parametrize(
    "put_in",
    [_its_device, _the_parent_of_its_device, _its_area, _the_area_of_its_device],
    ids=[
        "its device",
        "the parent of its device",
        "its area",
        "the area of its device",
    ],
)
async def test_a_device_or_area_on_the_list_covers_the_automation(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
    put_in: Callable[[HomeAssistant], tuple[str, str]],
) -> None:
    """Test a device or area on the list reaches what is in it, like the label."""
    client = await hass_ws_client(hass)
    kind, thing_id = put_in(hass)
    await _async_let_the_repairs_look(hass, freezer)
    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE), "the premise"

    await _async_exclude(client, kind, thing_id)
    await _async_let_the_repairs_look(hass, freezer)

    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE) is None


async def test_an_area_on_the_list_gets_no_issue(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an area repair leaves an area on the list alone."""
    area = ar.async_get(hass).async_create("Ghost Room")
    # Asked for before the clock moves on: its token is younger than a day.
    assert await async_setup_component(hass, "http", {})
    client = await hass_ws_client(hass)
    freezer.tick(_AGED)
    await _async_set_up_spook(hass, freezer, monkeypatch)
    issue_id = f"empty_areas_{area.id}"
    assert issue_registry.async_get_issue(DOMAIN, issue_id), "the premise"

    await _async_exclude(client, "area", area.id)
    await _async_let_the_repairs_look(hass, freezer)

    assert issue_registry.async_get_issue(DOMAIN, issue_id) is None


@pytest.mark.usefixtures("spook_entry")
async def test_a_deleted_label_leaves_the_list_alone(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
    label_registry: lr.LabelRegistry,
) -> None:
    """Test the list does not lean on the label: removing it excludes as before."""
    client = await hass_ws_client(hass)
    await _async_exclude(client, "entity", _AUTOMATION)
    await _async_let_the_repairs_look(hass, freezer)
    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE) is None, "the premise"

    label_registry.async_delete(_spook_label(hass).label_id)
    await _async_let_the_repairs_look(hass, freezer)

    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE) is None
    response = await _ask(client, {"type": "spook/exclusions/list"})
    assert response["result"] == {
        "label_id": None,
        "entities": [],
        "devices": [],
        "areas": [],
        "excluded": {**_NOTHING_LISTED, "entities": [_AUTOMATION]},
    }


@pytest.mark.usefixtures("spook_entry")
async def test_off_the_list_the_label_still_excludes(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test both ways in count apart: one gone, the other still keeps it out."""
    client = await hass_ws_client(hass)
    _label_the_automation(hass, _spook_label(hass).label_id)
    await _async_exclude(client, "entity", _AUTOMATION)
    await _async_let_the_repairs_look(hass, freezer)
    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE) is None, "the premise"

    await _async_include(client, "entity", _AUTOMATION)
    await _async_let_the_repairs_look(hass, freezer)

    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE) is None


@pytest.mark.usefixtures("spook_entry")
async def test_off_the_label_the_list_still_excludes(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the label coming off leaves what the list keeps out, out."""
    client = await hass_ws_client(hass)
    _label_the_automation(hass, _spook_label(hass).label_id)
    await _async_exclude(client, "entity", _AUTOMATION)
    await _async_let_the_repairs_look(hass, freezer)
    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE) is None, "the premise"

    entity_registry.async_update_entity(_AUTOMATION, labels=set())
    await _async_let_the_repairs_look(hass, freezer)

    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE) is None


@pytest.mark.usefixtures("spook_entry")
async def test_a_rename_moves_the_exclusion_along(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
    entity_registry: er.EntityRegistry,
) -> None:
    """Test an excluded entity stays excluded under its new ID, on disk too."""
    client = await hass_ws_client(hass)
    await _async_exclude(client, "entity", _AUTOMATION)
    settings = async_get_settings(hass)
    assert settings.excluded("entity") == {_AUTOMATION}, "the premise"

    entity_registry.async_update_entity(_AUTOMATION, new_entity_id="automation.spooky")
    freezer.tick(timedelta(minutes=1))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert settings.excluded("entity") == {"automation.spooky"}
    assert async_get_exclusions(hass).is_excluded("entity", "automation.spooky")
    assert not async_get_exclusions(hass).is_excluded("entity", _AUTOMATION)
    assert hass_storage[STORAGE_KEY]["data"]["exclusions"] == {
        "entity": ["automation.spooky"]
    }


async def test_a_rename_while_not_followed_is_caught_up_on(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_storage: dict[str, Any],
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a rename the list did not see is caught up on from the rename log.

    The moment Spook sets up, made by hand: the list is loaded and the
    rename log follows renames, but the exclusions do not follow them yet.
    """
    await _async_set_up_the_haunted_automation(hass)
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {}, "exclusions": {"entity": [_AUTOMATION]}},
    }
    await async_setup_settings(hass)
    stop_following_renames = await async_setup_entity_renames(hass)

    entity_registry.async_update_entity(_AUTOMATION, new_entity_id="automation.spooky")
    await hass.async_block_till_done()
    assert async_get_settings(hass).excluded("entity") == {_AUTOMATION}, "the premise"

    await _async_set_up_spook(hass, freezer, monkeypatch)

    assert async_get_settings(hass).excluded("entity") == {"automation.spooky"}
    assert async_get_exclusions(hass).is_excluded("entity", "automation.spooky")
    stop_following_renames()


async def test_an_old_id_put_on_the_list_after_its_rename_stays(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    spook_entry: MockConfigEntry,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test an old ID somebody put on the list on purpose is not moved along.

    The rename happened while it was followed. The old ID went on the list
    after, for whatever takes that name next, and a reload keeps it there.
    """
    client = await hass_ws_client(hass)
    entity_registry.async_update_entity(_AUTOMATION, new_entity_id="automation.spooky")
    await hass.async_block_till_done()
    await _async_exclude(client, "entity", _AUTOMATION)

    freezer.tick(timedelta(minutes=1))
    assert await hass.config_entries.async_reload(spook_entry.entry_id)
    await hass.async_block_till_done()

    assert async_get_settings(hass).excluded("entity") == {_AUTOMATION}


@pytest.mark.usefixtures("spook_entry")
async def test_a_list_change_wakes_only_the_repairs_it_touches(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    area_registry: ar.AreaRegistry,
) -> None:
    """Test an area on the list wakes the repairs about areas alone.

    An empty area: nothing in it to reach the repairs about entities.
    """
    client = await hass_ws_client(hass)
    area = area_registry.async_create("Attic")
    looks = (
        _CountingRepair.looks,
        _CountingAreaRepair.looks,
        _UnlabelledRepair.looks,
    )
    # The premise: each of them looked once already, so each can look.
    assert looks == (1, 1, 1)

    await _async_exclude(client, "area", area.id)
    await _async_let_the_repairs_look(hass, freezer)

    assert (
        _CountingRepair.looks,
        _CountingAreaRepair.looks,
        _UnlabelledRepair.looks,
    ) == (1, 2, 1)


@pytest.mark.usefixtures("spook_entry")
async def test_add_and_remove_answer_like_the_list(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test both answer what is excluded now, IDs nothing has included."""
    client = await hass_ws_client(hass)
    label_id = _spook_label(hass).label_id
    _label_the_automation(hass, label_id)

    added = await _async_exclude(client, "device", "not_there_yet")
    removed = await _async_include(client, "device", "not_there_yet")

    assert added["result"] == {
        "label_id": label_id,
        "entities": [_AUTOMATION],
        "devices": [],
        "areas": [],
        "excluded": {**_NOTHING_LISTED, "devices": ["not_there_yet"]},
    }
    assert removed["result"] == {
        "label_id": label_id,
        "entities": [_AUTOMATION],
        "devices": [],
        "areas": [],
        "excluded": _NOTHING_LISTED,
    }
    listed = await _ask(client, {"type": "spook/exclusions/list"})
    assert listed["result"] == removed["result"]


@pytest.mark.usefixtures("spook_entry")
@pytest.mark.parametrize("command", ["spook/exclusions/add", "spook/exclusions/remove"])
async def test_a_kind_spook_does_not_know_is_refused(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    command: str,
) -> None:
    """Test a kind outside the list fails the schema, and changes nothing."""
    response = await _ask(
        await hass_ws_client(hass),
        {"type": command, "kind": "poltergeist", "thing_id": "boo"},
    )

    assert response["error"]["code"] == "invalid_format"
    assert async_get_settings(hass).excluded("entity") == frozenset()


@pytest.mark.usefixtures("spook_entry")
@pytest.mark.parametrize("command", ["spook/exclusions/add", "spook/exclusions/remove"])
async def test_changing_the_list_is_for_administrators(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    command: str,
) -> None:
    """Test somebody without admin rights is refused, and nothing changes."""
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await _ask(
        client, {"type": command, "kind": "entity", "thing_id": _AUTOMATION}
    )

    assert response["error"]["code"] == "unauthorized"
    assert async_get_settings(hass).excluded("entity") == frozenset()


@pytest.mark.parametrize("command", ["spook/exclusions/add", "spook/exclusions/remove"])
async def test_changing_the_list_waits_for_the_rules(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
    command: str,
) -> None:
    """Test changing the list answers not set up until Home Assistant started."""
    assert await async_setup_component(hass, "http", {})
    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", lambda _hass: set())
    monkeypatch.setattr(spook, "async_forward_setup_entry", _async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoServices)
    monkeypatch.setattr(spook, "SpookRepairManager", _ChosenRepairManager)
    hass.set_state(CoreState.starting)
    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)

    response = await _ask(
        await hass_ws_client(hass),
        {"type": command, "kind": "entity", "thing_id": _AUTOMATION},
    )

    assert response["error"]["code"] == ERR_NOT_SET_UP
    assert async_get_settings(hass).excluded("entity") == frozenset()
    assert await hass.config_entries.async_unload(entry.entry_id)
