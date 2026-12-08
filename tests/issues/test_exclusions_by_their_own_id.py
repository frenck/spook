"""Tests for dashboards and config entries on Spook's own exclusion list.

Neither can carry a label, so the list is the only way in, by the ID the
issue is filed under: a dashboard's URL path, a config entry's ID. A
template is filed under its config entry from the UI and under its entity
from YAML, so the kind goes with each issue.
"""
# pylint: disable=wrong-import-order

from __future__ import annotations

from importlib import import_module
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.template.repairs.unknown_attribute_references import (
    SpookRepair as TemplateAttributesRepair,
)
from custom_components.spook.ectoplasms.template.repairs.unknown_service_references import (
    SpookRepair as TemplateActionsRepair,
)
from custom_components.spook.repairs import AbstractSpookRepair
from tests.issues.exclusion_helpers import (
    ask,
    async_exclude,
    async_include,
    async_let_the_repairs_look,
    async_set_up_spook,
    chosen_repair_manager,
    last_look,
    rules_woken,
    stand_in_module,
)
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from datetime import datetime
    from types import ModuleType

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

pytestmark = pytest.mark.usefixtures("skip_dependency_setup")

_GHOST_HOUSE = "ghost-house"
_DEFAULT_DASHBOARD = "lovelace"
_DASHBOARD_RULE = "lovelace_unknown_entity_references"
_MIN_MAX_RULE = "min_max_unknown_sources"
_TEMPLATE_RULE = "template_unknown_entity_references"
_ENTITY_RULE = "mock_about_entities"

# The ID Spook gives the min/max helper, and the template helper from the UI.
_MIN_MAX_ENTRY_ID = "01JGHOSTMINMAXXXXXXXXXXXXX"
_TEMPLATE_ENTRY_ID = "01JGHOSTTEMPLATEXXXXXXXXXX"

# A template entity from YAML.
_YAML_TEMPLATE = "sensor.haunted"


class _EntityRepair(AbstractSpookRepair):
    """Look at nothing, about entities: what a list change of entities wakes."""

    domain = "mock"
    repair = _ENTITY_RULE
    excluded_by_label = "entity"

    async def async_inspect(self) -> None:
        """Find nothing."""


def _chosen_repair_modules() -> list[ModuleType]:
    """Return one real repair module of each kind, and a stand-in."""
    repairs = "custom_components.spook.ectoplasms"
    return [
        import_module(f"{repairs}.lovelace.repairs.unknown_entity_references"),
        import_module(f"{repairs}.homeassistant.repairs.min_max_unknown_sources"),
        import_module(f"{repairs}.template.repairs.unknown_entity_references"),
        stand_in_module(_EntityRepair),  # type: ignore[list-item]
    ]


_ChosenRepairManager = chosen_repair_manager(_chosen_repair_modules)


def _stored_dashboard(dashboard_id: str) -> dict[str, Any]:
    """Return a stored dashboard with a card for a light that is not there."""
    return {
        "version": 1,
        "key": f"lovelace.{dashboard_id}",
        "data": {
            "config": {
                "views": [
                    {
                        "path": "hall",
                        "cards": [{"type": "entity", "entity": "light.ghost"}],
                    }
                ]
            }
        },
    }


def _dashboard_entry(dashboard_id: str, url_path: str) -> dict[str, Any]:
    """Return the entry Home Assistant keeps of a dashboard in storage."""
    return {
        "id": dashboard_id,
        "url_path": url_path,
        "title": url_path.capitalize(),
        "mode": "storage",
        "show_in_sidebar": True,
        "require_admin": False,
    }


async def _async_set_up_the_haunted_house(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Set up two haunted dashboards, a min/max helper and two templates.

    The default dashboard and one more, each with a card for a light that
    is not there. A min/max helper and a template helper from the UI, each
    reading a sensor that is not there, and a template entity from YAML
    that does the same.
    """
    hass_storage["lovelace_dashboards"] = {
        "version": 1,
        "minor_version": 1,
        "key": "lovelace_dashboards",
        "data": {
            "items": [
                _dashboard_entry("lovelace", _DEFAULT_DASHBOARD),
                _dashboard_entry("ghost_house", _GHOST_HOUSE),
            ]
        },
    }
    hass_storage["lovelace.lovelace"] = _stored_dashboard("lovelace")
    hass_storage["lovelace.ghost_house"] = _stored_dashboard("ghost_house")
    assert await async_setup_component(hass, "lovelace", {})

    assert await async_setup_component(
        hass,
        "template",
        {
            "template": [
                {
                    "sensor": {
                        "name": "Haunted",
                        "state": "{{ states('sensor.ghost') }}",
                    }
                }
            ]
        },
    )
    await hass.async_block_till_done()

    MockConfigEntry(
        domain="min_max",
        entry_id=_MIN_MAX_ENTRY_ID,
        title="Combined",
        options={"entity_ids": ["sensor.ghost"], "type": "max"},
    ).add_to_hass(hass)
    MockConfigEntry(
        domain="template",
        entry_id=_TEMPLATE_ENTRY_ID,
        title="Ghostly sensor",
        options={
            "name": "Ghostly sensor",
            "template_type": "sensor",
            "state": "{{ states('sensor.ghost') }}",
        },
    ).add_to_hass(hass)


@pytest.fixture(name="spook_entry")
async def fixture_spook_entry(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    hass_storage: dict[str, Any],
    skip_dependency_setup: None,
) -> MockConfigEntry:
    """Set up the haunted house, and a running Spook to report it."""
    _ = skip_dependency_setup
    await _async_set_up_the_haunted_house(hass, hass_storage)

    return await async_set_up_spook(hass, freezer, monkeypatch, _ChosenRepairManager)


@pytest.mark.usefixtures("spook_entry")
@pytest.mark.parametrize(
    "dashboards",
    [
        pytest.param((_GHOST_HOUSE, _DEFAULT_DASHBOARD), id="a dashboard"),
        pytest.param((_DEFAULT_DASHBOARD, _GHOST_HOUSE), id="the default dashboard"),
    ],
)
async def test_a_dashboard_on_the_list_gets_no_issue_until_it_is_off(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
    dashboards: tuple[str, str],
) -> None:
    """Test a dashboard on the list goes in one debounce, and comes back off it.

    By its URL path, `lovelace` for the default one. The other dashboard
    names the same light, and stays reported.
    """
    excluded, still_reported = dashboards
    client = await hass_ws_client(hass)
    issue = f"{_DASHBOARD_RULE}_{excluded}"
    other = f"{_DASHBOARD_RULE}_{still_reported}"
    # The premise: both dashboards are reported, and nothing was left out.
    assert async_issue_about(issue_registry, issue)
    assert async_issue_about(issue_registry, other)
    assert last_look(hass, _DASHBOARD_RULE).left_out == 0

    await async_exclude(client, "dashboard", excluded)
    await async_let_the_repairs_look(hass, freezer)

    assert async_issue_about(issue_registry, issue) is None
    assert async_issue_about(issue_registry, other)
    assert last_look(hass, _DASHBOARD_RULE).left_out == 1

    await async_include(client, "dashboard", excluded)
    await async_let_the_repairs_look(hass, freezer)

    assert async_issue_about(issue_registry, issue)


@pytest.mark.usefixtures("spook_entry")
async def test_a_config_entry_on_the_list_gets_no_issue_until_it_is_off(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a min/max helper on the list goes by its config entry ID."""
    client = await hass_ws_client(hass)
    issue = f"{_MIN_MAX_RULE}_{_MIN_MAX_ENTRY_ID}"
    assert async_issue_about(issue_registry, issue), "the premise"

    await async_exclude(client, "config_entry", _MIN_MAX_ENTRY_ID)
    await async_let_the_repairs_look(hass, freezer)

    assert async_issue_about(issue_registry, issue) is None

    await async_include(client, "config_entry", _MIN_MAX_ENTRY_ID)
    await async_let_the_repairs_look(hass, freezer)

    assert async_issue_about(issue_registry, issue)


@pytest.mark.usefixtures("spook_entry")
async def test_a_template_from_the_ui_goes_by_its_config_entry(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a template helper is excluded by its config entry ID, as that only.

    The same ID listed as an entity is no entity of the helper: the issue
    goes by the kind it is filed under, not by the ID alone.
    """
    client = await hass_ws_client(hass)
    issue = f"{_TEMPLATE_RULE}_{_TEMPLATE_ENTRY_ID}"
    assert async_issue_about(issue_registry, issue), "the premise"

    await async_exclude(client, "entity", _TEMPLATE_ENTRY_ID)
    await async_let_the_repairs_look(hass, freezer)

    assert async_issue_about(issue_registry, issue)

    await async_exclude(client, "config_entry", _TEMPLATE_ENTRY_ID)
    await async_let_the_repairs_look(hass, freezer)

    assert async_issue_about(issue_registry, issue) is None
    # The template from YAML names the same sensor, and is no config entry.
    assert async_issue_about(issue_registry, f"{_TEMPLATE_RULE}_{_YAML_TEMPLATE}")


@pytest.mark.usefixtures("spook_entry")
async def test_a_template_from_yaml_goes_by_its_entity(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a template entity from YAML is excluded by its entity ID, as that only."""
    client = await hass_ws_client(hass)
    issue = f"{_TEMPLATE_RULE}_{_YAML_TEMPLATE}"
    assert async_issue_about(issue_registry, issue), "the premise"

    await async_exclude(client, "config_entry", _YAML_TEMPLATE)
    await async_let_the_repairs_look(hass, freezer)

    assert async_issue_about(issue_registry, issue)

    await async_exclude(client, "entity", _YAML_TEMPLATE)
    await async_let_the_repairs_look(hass, freezer)

    assert async_issue_about(issue_registry, issue) is None
    # The template helper names the same sensor, and is no entity.
    assert async_issue_about(issue_registry, f"{_TEMPLATE_RULE}_{_TEMPLATE_ENTRY_ID}")


def _last_looks(hass: HomeAssistant) -> dict[str, datetime]:
    """Return when each of the running repairs last looked, by rule."""
    rules = (_DASHBOARD_RULE, _MIN_MAX_RULE, _TEMPLATE_RULE, _ENTITY_RULE)
    return {rule_id: last_look(hass, rule_id).finished for rule_id in rules}


@pytest.mark.usefixtures("spook_entry")
@pytest.mark.parametrize(
    ("kind", "woken"),
    [
        pytest.param("dashboard", {_DASHBOARD_RULE}, id="dashboard"),
        pytest.param(
            "config_entry", {_MIN_MAX_RULE, _TEMPLATE_RULE}, id="config entry"
        ),
        pytest.param("entity", {_TEMPLATE_RULE, _ENTITY_RULE}, id="entity"),
    ],
)
async def test_a_list_change_wakes_only_the_repairs_of_its_kind(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    kind: str,
    woken: set[str],
) -> None:
    """Test a change of one kind has only the repairs filing under it look.

    The templates file under a config entry or an entity, so either wakes
    them. Nothing has the ID, so it changes no finding, only the list.
    """
    client = await hass_ws_client(hass)
    # Connecting loads what the websocket API needs, and a component loaded
    # is something most repairs look again for. That look first.
    await async_let_the_repairs_look(hass, freezer)
    before = _last_looks(hass)

    await async_exclude(client, kind, "not_there_yet")
    await async_let_the_repairs_look(hass, freezer)

    assert rules_woken(before, _last_looks(hass)) == woken


async def test_every_template_repair_files_under_both_kinds() -> None:
    """Test the template repairs not tested here wake for the same kinds.

    The one about entities is tested above; the other two say the same.
    """
    assert (
        TemplateAttributesRepair.excluded_by_label,
        TemplateAttributesRepair.excluded_as_well,
        TemplateActionsRepair.excluded_by_label,
        TemplateActionsRepair.excluded_as_well,
    ) == ("config_entry", {"entity"}, "config_entry", {"entity"})


@pytest.mark.usefixtures("spook_entry")
async def test_the_answer_holds_dashboards_and_config_entries(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test the list answers with both, sorted, next to what it had already.

    Neither can carry the label, so they are in `excluded` only.
    """
    client = await hass_ws_client(hass)
    await async_exclude(client, "dashboard", _GHOST_HOUSE)
    await async_exclude(client, "dashboard", _DEFAULT_DASHBOARD)
    await async_exclude(client, "config_entry", _TEMPLATE_ENTRY_ID)
    await async_exclude(client, "config_entry", _MIN_MAX_ENTRY_ID)

    listed = await ask(client, {"type": "spook/exclusions/list"})

    assert listed["result"]["excluded"] == {
        "entities": [],
        "devices": [],
        "areas": [],
        "floors": [],
        "dashboards": [_GHOST_HOUSE, _DEFAULT_DASHBOARD],
        "config_entries": [_MIN_MAX_ENTRY_ID, _TEMPLATE_ENTRY_ID],
        "blueprints": [],
        "assist_pipelines": [],
        "labels": [],
        "notify_services": [],
        "dashboard_resources": [],
        "www_folders": [],
    }
    assert (
        listed["result"]["entities"],
        listed["result"]["devices"],
        listed["result"]["areas"],
    ) == ([], [], [])
