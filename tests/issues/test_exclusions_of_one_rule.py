"""Tests for floors, and the things one rule each is about, on Spook's list.

None of them carries a label, so the list is the only way in, by the ID the
issue is filed under: a floor's ID, a blueprint as `domain:path`, a
pipeline's ID, a label's ID, a notify service by its name, a resource as
`type|target`, a folder in `www` by its name. A floor reaches its areas
too, and what is in them, like an area on the list does.
"""
# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order

from __future__ import annotations

from datetime import timedelta
from importlib import import_module
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest

from homeassistant.components import blueprint
from homeassistant.components.blueprint import Blueprint
from homeassistant.components.blueprint.schemas import BLUEPRINT_SCHEMA
from homeassistant.components.group.notify import GroupNotifyPlatform
from homeassistant.components.notify.legacy import NOTIFY_SERVICES
from homeassistant.helpers import (
    area_registry as ar,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)
from homeassistant.setup import async_setup_component

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.assist_pipeline.repairs import (
    unknown_engines,
)
from custom_components.spook.ectoplasms.homeassistant.repairs import (
    empty_floors,
    unused_blueprints,
    unused_labels,
)
from custom_components.spook.ectoplasms.lovelace.repairs import (
    duplicate_resources,
    public_www_files,
)
from custom_components.spook.ectoplasms.notify.repairs import unknown_group_members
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
    from pytest_homeassistant.common import MockConfigEntry
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

    from custom_components.spook.issues.exclusions import ExcludedKind

pytestmark = pytest.mark.usefixtures("skip_dependency_setup")

_AUTOMATION = "automation.haunted"
_AUTOMATION_RULE = "automation_unknown_entity_references"
_AUTOMATION_ISSUE = f"{_AUTOMATION_RULE}_{_AUTOMATION}"
_AREA_RULE = "empty_areas"

# Comfortably past the grace period of a new area, floor or label.
_AGED = timedelta(days=2)

# The kinds one rule each is about, and a floor. A stand-in about each tells
# which of them a change wakes.
_KINDS: tuple[ExcludedKind, ...] = (
    "floor",
    "blueprint",
    "assist_pipeline",
    "label",
    "notify_service",
    "dashboard_resource",
    "www_folder",
)


def _stand_in_rule(kind: str) -> str:
    """Return the rule ID of the stand-in about this kind."""
    return f"mock_about_{kind}"


def _stand_in(kind: ExcludedKind) -> SimpleNamespace:
    """Return a stand-in repair module about this kind, that finds nothing."""

    class _StandIn(AbstractSpookRepair):
        """Look at nothing, about one kind: what a list change of it wakes."""

        domain = "mock"
        repair = _stand_in_rule(kind)
        excluded_by_label = kind

        async def async_inspect(self) -> None:
            """Find nothing."""

    return stand_in_module(_StandIn)


def _chosen_repair_modules() -> list[ModuleType]:
    """Return a real repair about areas and one about entities, and stand-ins.

    A stand-in for each kind here. The real repairs of those kinds each need
    a house of their own, so each test looks with one directly.
    """
    repairs = "custom_components.spook.ectoplasms"
    return [
        import_module(f"{repairs}.automation.repairs.unknown_entity_references"),
        import_module(f"{repairs}.homeassistant.repairs.empty_areas"),
        *(_stand_in(kind) for kind in _KINDS),  # type: ignore[list-item]
    ]


_ChosenRepairManager = chosen_repair_manager(_chosen_repair_modules)


@pytest.fixture(name="spook_entry")
async def fixture_spook_entry(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> MockConfigEntry:
    """Set up an automation for a light that is not there, and a running Spook."""
    _ = skip_dependency_setup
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

    return await async_set_up_spook(hass, freezer, monkeypatch, _ChosenRepairManager)


def _issue(
    issue_registry: ir.IssueRegistry, rule_id: str, owner: str
) -> ir.IssueEntry | None:
    """Return the issue of this rule about this one thing, if there is one."""
    return issue_registry.async_get_issue(DOMAIN, f"{rule_id}_{owner}")


@pytest.mark.usefixtures("spook_entry")
async def test_a_floor_on_the_list_is_not_reported_empty_until_it_is_off(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an empty floor on the list goes by its floor ID, and comes back."""
    # Asked for before the clock moves on: its token is younger than a day.
    client = await hass_ws_client(hass)
    floor = fr.async_get(hass).async_create("Attic")
    freezer.tick(_AGED)
    repair = empty_floors.SpookRepair(hass)
    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, "empty_floors", floor.floor_id), "the premise"

    await async_exclude(client, "floor", floor.floor_id)
    await repair._async_inspect_with_cleanup()

    assert _issue(issue_registry, "empty_floors", floor.floor_id) is None

    await async_include(client, "floor", floor.floor_id)
    await repair._async_inspect_with_cleanup()

    assert _issue(issue_registry, "empty_floors", floor.floor_id)


@pytest.mark.usefixtures("spook_entry")
async def test_a_floor_on_the_list_reaches_its_areas_and_what_is_in_them(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a floor takes down what its areas would, and nothing elsewhere.

    Upstairs holds an empty attic and the hall the automation is in. The
    cellar is on no floor, and stays reported empty.
    """
    client = await hass_ws_client(hass)
    upstairs = fr.async_get(hass).async_create("Upstairs")
    attic = ar.async_get(hass).async_create("Attic", floor_id=upstairs.floor_id)
    hall = ar.async_get(hass).async_create("Hall", floor_id=upstairs.floor_id)
    cellar = ar.async_get(hass).async_create("Cellar")
    er.async_get(hass).async_update_entity(_AUTOMATION, area_id=hall.id)
    freezer.tick(_AGED)
    await async_let_the_repairs_look(hass, freezer)
    # The premise: the attic and the cellar are empty, and the automation is
    # reported in the hall.
    assert _issue(issue_registry, _AREA_RULE, attic.id)
    assert _issue(issue_registry, _AREA_RULE, cellar.id)
    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE)

    await async_exclude(client, "floor", upstairs.floor_id)
    await async_let_the_repairs_look(hass, freezer)

    assert _issue(issue_registry, _AREA_RULE, attic.id) is None
    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE) is None
    assert _issue(issue_registry, _AREA_RULE, cellar.id)

    await async_include(client, "floor", upstairs.floor_id)
    await async_let_the_repairs_look(hass, freezer)

    assert _issue(issue_registry, _AREA_RULE, attic.id)
    assert async_issue_about(issue_registry, _AUTOMATION_ISSUE)


@pytest.mark.usefixtures("spook_entry")
async def test_an_area_moved_off_a_floor_on_the_list_is_reported_again(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the floor covers what is on it now, followed as areas move."""
    client = await hass_ws_client(hass)
    upstairs = fr.async_get(hass).async_create("Upstairs")
    attic = ar.async_get(hass).async_create("Attic", floor_id=upstairs.floor_id)
    freezer.tick(_AGED)
    await async_exclude(client, "floor", upstairs.floor_id)
    await async_let_the_repairs_look(hass, freezer)
    assert _issue(issue_registry, _AREA_RULE, attic.id) is None, "the premise"

    ar.async_get(hass).async_update(attic.id, floor_id=None)
    await async_let_the_repairs_look(hass, freezer)

    assert _issue(issue_registry, _AREA_RULE, attic.id)


@pytest.mark.usefixtures("spook_entry")
async def test_a_label_on_the_list_is_not_reported_unused_until_it_is_off(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a label on nothing on the list goes by its label ID, and comes back."""
    client = await hass_ws_client(hass)
    label = lr.async_get(hass).async_create("Cobweb")
    freezer.tick(_AGED)
    repair = unused_labels.SpookRepair(hass)
    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, "unused_labels", label.label_id), "the premise"

    await async_exclude(client, "label", label.label_id)
    await repair._async_inspect_with_cleanup()

    assert _issue(issue_registry, "unused_labels", label.label_id) is None

    await async_include(client, "label", label.label_id)
    await repair._async_inspect_with_cleanup()

    assert _issue(issue_registry, "unused_labels", label.label_id)


class _FakeDomainBlueprints:  # pylint: disable=too-few-public-methods
    """Just enough of core's DomainBlueprints to be looked at."""

    def __init__(self, blueprints: dict[str, Blueprint]) -> None:
        """Hold these blueprints, by their path."""
        self.blueprints = blueprints
        self.blueprint_folder = Path("/nonexistent")

    async def async_get_blueprints(self) -> dict[str, Blueprint]:
        """Return the blueprints."""
        return self.blueprints


@pytest.mark.usefixtures("spook_entry")
async def test_a_blueprint_on_the_list_is_not_reported_unused_until_it_is_off(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a blueprint nothing uses goes as `domain:path`, and comes back."""
    client = await hass_ws_client(hass)
    # Every blueprint file is old, so the grace period never hides it.
    monkeypatch.setattr(unused_blueprints, "_file_mtime", lambda _path: 0.0)
    motion_light = Blueprint(
        {"blueprint": {"name": "Motion light", "domain": "automation"}},
        expected_domain="automation",
        schema=BLUEPRINT_SCHEMA,
    )
    monkeypatch.setitem(
        hass.data,
        blueprint.DOMAIN,
        {"automation": _FakeDomainBlueprints({"spooky/motion.yaml": motion_light})},
    )
    owner = "automation:spooky/motion.yaml"
    repair = unused_blueprints.SpookRepair(hass)
    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, "unused_blueprints", owner), "the premise"

    await async_exclude(client, "blueprint", owner)
    await repair._async_inspect_with_cleanup()

    assert _issue(issue_registry, "unused_blueprints", owner) is None

    await async_include(client, "blueprint", owner)
    await repair._async_inspect_with_cleanup()

    assert _issue(issue_registry, "unused_blueprints", owner)


# pylint: disable-next=too-few-public-methods
class _FakePipelineStore:
    """The part of Assist's pipeline store the repair uses: its listeners."""

    def async_add_change_set_listener(self, _listener: Any) -> Any:
        """Remember no listener, and hand back how to forget it."""
        return lambda: None


async def _async_look_at_the_pipeline(repair: AbstractSpookRepair) -> None:
    """Look at one pipeline naming a speech engine that is gone.

    A stand-in with the fields the repair reads, as the repair's own tests
    use. Core's pipeline class needs libraries the tests do not have.
    """
    kitchen = SimpleNamespace(
        id="kitchen",
        name="Kitchen voice",
        conversation_engine="conversation.home_assistant",
        stt_engine="stt.gone",
        tts_engine=None,
        wake_word_entity=None,
    )
    with (
        patch.object(unknown_engines, "_async_get_pipelines", return_value=[kitchen]),
        patch.object(
            unknown_engines,
            "_async_get_pipeline_store",
            return_value=_FakePipelineStore(),
        ),
    ):
        await repair._async_inspect_with_cleanup()


@pytest.mark.usefixtures("spook_entry")
async def test_a_pipeline_on_the_list_is_not_reported_until_it_is_off(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a pipeline with an engine that is gone goes by its pipeline ID."""
    client = await hass_ws_client(hass)
    hass.config.components.add("assist_pipeline")
    repair = unknown_engines.SpookRepair(hass)
    await _async_look_at_the_pipeline(repair)
    issue = "unknown_engines_kitchen"
    assert async_issue_about(issue_registry, issue), "the premise"

    await async_exclude(client, "assist_pipeline", "kitchen")
    await _async_look_at_the_pipeline(repair)

    assert async_issue_about(issue_registry, issue) is None

    await async_include(client, "assist_pipeline", "kitchen")
    await _async_look_at_the_pipeline(repair)

    assert async_issue_about(issue_registry, issue)


@pytest.mark.usefixtures("spook_entry")
async def test_a_notify_group_on_the_list_is_not_reported_until_it_is_off(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a group sending to a phone that is gone goes by its service name.

    `notify.everyone` is on the list as `everyone`, the way the issue is
    filed.
    """
    client = await hass_ws_client(hass)
    everyone = GroupNotifyPlatform(hass, [{"action": "old_phone"}])
    everyone._service_name = "everyone"
    monkeypatch.setitem(hass.data, NOTIFY_SERVICES, {"group": [everyone]})
    repair = unknown_group_members.SpookRepair(hass)
    await repair._async_inspect_with_cleanup()
    issue = "notify_unknown_group_members_everyone"
    assert async_issue_about(issue_registry, issue), "the premise"

    await async_exclude(client, "notify_service", "everyone")
    await repair._async_inspect_with_cleanup()

    assert async_issue_about(issue_registry, issue) is None

    await async_include(client, "notify_service", "everyone")
    await repair._async_inspect_with_cleanup()

    assert async_issue_about(issue_registry, issue)


class _FakeResources:
    """Just enough of the storage-mode resource collection to be looked at."""

    def __init__(self, items: list[dict[str, str]]) -> None:
        """Hold these resources."""
        self.items = items

    def async_items(self) -> list[dict[str, str]]:
        """Return the resources."""
        return self.items

    async def async_get_info(self) -> dict[str, int]:
        """Pretend to load them, the way the real collection does."""
        return {"resources": len(self.items)}


@pytest.mark.usefixtures("spook_entry")
async def test_a_resource_on_the_list_is_not_reported_twice_until_it_is_off(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a resource listed twice goes as `type|target`, and comes back.

    The two copies differ in their cache buster, and share the key.
    """
    client = await hass_ws_client(hass)
    resources = _FakeResources(
        [
            {"id": "1", "type": "module", "url": "/local/card.js?v=1"},
            {"id": "2", "type": "module", "url": "/local/card.js?v=2"},
        ]
    )
    monkeypatch.setitem(hass.data, "lovelace", SimpleNamespace(resources=resources))
    owner = "module|/local/card.js"
    repair = duplicate_resources.SpookRepair(hass)
    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, "lovelace_duplicate_resources", owner), "the premise"

    await async_exclude(client, "dashboard_resource", owner)
    await repair._async_inspect_with_cleanup()

    assert _issue(issue_registry, "lovelace_duplicate_resources", owner) is None

    await async_include(client, "dashboard_resource", owner)
    await repair._async_inspect_with_cleanup()

    assert _issue(issue_registry, "lovelace_duplicate_resources", owner)


def _leave_a_snapshot_in(folder: Path) -> None:
    """Leave a file nobody links to in this folder."""
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "snapshot.jpg").write_text("here", encoding="utf-8")


@pytest.mark.usefixtures("spook_entry")
async def test_a_www_folder_on_the_list_is_not_reported_until_it_is_off(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    hass_ws_client: WebSocketGenerator,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test `www` itself goes on the list as `.`, and a folder in it apart.

    A snapshot straight in `www`, and one in `www/cameras`. Each is its own
    issue, and `.` is the first of them only.
    """
    client = await hass_ws_client(hass)
    monkeypatch.setattr(hass.config, "config_dir", str(tmp_path))
    await hass.async_add_executor_job(_leave_a_snapshot_in, tmp_path / "www")
    await hass.async_add_executor_job(
        _leave_a_snapshot_in, tmp_path / "www" / "cameras"
    )
    repair = public_www_files.SpookRepair(hass)
    # What it would get from Lovelace on activating: no dashboards here.
    repair._dashboards = {}
    await repair._async_inspect_with_cleanup()
    rule_id = "lovelace_public_www_files"
    # The premise: both are reported.
    assert _issue(issue_registry, rule_id, ".")
    assert _issue(issue_registry, rule_id, "cameras")

    await async_exclude(client, "www_folder", ".")
    await repair._async_inspect_with_cleanup()

    assert _issue(issue_registry, rule_id, ".") is None
    assert _issue(issue_registry, rule_id, "cameras")

    await async_include(client, "www_folder", ".")
    await repair._async_inspect_with_cleanup()

    assert _issue(issue_registry, rule_id, ".")


def _last_looks(hass: HomeAssistant) -> dict[str, datetime]:
    """Return when each of the running repairs last looked, by rule."""
    rules = (
        _AUTOMATION_RULE,
        _AREA_RULE,
        *(_stand_in_rule(kind) for kind in _KINDS),
    )
    return {rule_id: last_look(hass, rule_id).finished for rule_id in rules}


@pytest.mark.usefixtures("spook_entry")
@pytest.mark.parametrize("kind", _KINDS)
async def test_a_list_change_wakes_only_the_repairs_of_its_kind(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
    kind: str,
) -> None:
    """Test a change of one kind has only the repairs filing under it look.

    Nothing has the ID, so it changes no finding, only the list. A floor
    without areas reaches no area.
    """
    client = await hass_ws_client(hass)
    # Connecting loads what the websocket API needs, and a component loaded
    # is something most repairs look again for. That look first.
    await async_let_the_repairs_look(hass, freezer)
    before = _last_looks(hass)

    await async_exclude(client, kind, "not_there_yet")
    await async_let_the_repairs_look(hass, freezer)

    assert rules_woken(before, _last_looks(hass)) == {_stand_in_rule(kind)}


@pytest.mark.usefixtures("spook_entry")
async def test_a_floor_with_areas_wakes_the_repairs_about_them_too(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test a floor holding the hall the automation is in wakes all three."""
    client = await hass_ws_client(hass)
    upstairs = fr.async_get(hass).async_create("Upstairs")
    hall = ar.async_get(hass).async_create("Hall", floor_id=upstairs.floor_id)
    er.async_get(hass).async_update_entity(_AUTOMATION, area_id=hall.id)
    await async_let_the_repairs_look(hass, freezer)
    before = _last_looks(hass)

    await async_exclude(client, "floor", upstairs.floor_id)
    await async_let_the_repairs_look(hass, freezer)

    assert rules_woken(before, _last_looks(hass)) == {
        _stand_in_rule("floor"),
        _AREA_RULE,
        _AUTOMATION_RULE,
    }


async def test_every_repair_here_files_under_its_kind() -> None:
    """Test each of the seven rules says the kind its issues are filed under."""
    assert (
        empty_floors.SpookRepair.excluded_by_label,
        unused_blueprints.SpookRepair.excluded_by_label,
        unknown_engines.SpookRepair.excluded_by_label,
        unused_labels.SpookRepair.excluded_by_label,
        unknown_group_members.SpookRepair.excluded_by_label,
        duplicate_resources.SpookRepair.excluded_by_label,
        public_www_files.SpookRepair.excluded_by_label,
    ) == _KINDS


@pytest.mark.usefixtures("spook_entry")
async def test_the_answer_holds_floors_and_the_kinds_of_one_rule(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test the list answers with each of them, sorted, next to the rest.

    None of them carries the label. A floor is listed as the floor, not as
    the areas it reaches.
    """
    client = await hass_ws_client(hass)
    upstairs = fr.async_get(hass).async_create("Upstairs")
    ar.async_get(hass).async_create("Attic", floor_id=upstairs.floor_id)
    await async_exclude(client, "floor", upstairs.floor_id)
    await async_exclude(client, "blueprint", "script:wake_up.yaml")
    await async_exclude(client, "blueprint", "automation:spooky/motion.yaml")
    await async_exclude(client, "assist_pipeline", "kitchen")
    await async_exclude(client, "label", "haunted")
    await async_exclude(client, "notify_service", "everyone")
    await async_exclude(client, "dashboard_resource", "module|/local/card.js")
    await async_exclude(client, "www_folder", "cameras")
    await async_exclude(client, "www_folder", ".")

    listed = await ask(client, {"type": "spook/exclusions/list"})

    assert listed["result"]["excluded"] == {
        "entities": [],
        "devices": [],
        "areas": [],
        "floors": [upstairs.floor_id],
        "dashboards": [],
        "config_entries": [],
        "blueprints": ["automation:spooky/motion.yaml", "script:wake_up.yaml"],
        "assist_pipelines": ["kitchen"],
        "labels": ["haunted"],
        "notify_services": ["everyone"],
        "dashboard_resources": ["module|/local/card.js"],
        "www_folders": [".", "cameras"],
    }
    assert (
        listed["result"]["entities"],
        listed["result"]["devices"],
        listed["result"]["areas"],
    ) == ([], [], [])
