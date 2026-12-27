"""Tests for the spook__replace_reference tool.

A house that names `sensor.old_temperature` everywhere Home Assistant
writes: an automation made in the UI (in a target, a trigger and a
template), a script, a scene, a stored dashboard, a helper made in the UI,
and an area taking it as its temperature sensor. And once by hand, in
`configuration.yaml`, which Spook leaves alone. The new sensor is there.

Home Assistant loads it all from the files and reads it back after the
swap, so a change is what Home Assistant itself holds afterwards.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry, async_mock_service

from homeassistant.config import async_hass_config_yaml
from homeassistant.core import Context
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.setup import async_setup_component
from homeassistant.util.yaml import dump, load_yaml

from custom_components.spook.dashboards.editor import DASHBOARDS
from custom_components.spook.usage import reference_fixing
from custom_components.spook.usage import reference_replacing
from custom_components.spook.usage.reference_replacing import Swap
from custom_components.spook.writing.last_writes import LastWrite, Writer, last_write
from custom_components.spook.writing.managed_editor import (
    AUTOMATIONS,
    SCENES,
    SCRIPTS,
)
import pytest
from tests.ectoplasms.homeassistant.tools.conftest import confirming
from tests.repair_helpers import async_delete_entity

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

    from custom_components.spook.dashboards.editor import DashboardEditor
    from custom_components.spook.writing.managed_editor import ManagedEditor
    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__replace_reference"
_OLD = "sensor.old_temperature"
_NEW = "sensor.temperature"

# The automation names the old sensor three times: in its trigger, its
# condition and the target of an action. The dashboard in three cards.
_SWAPS = 3
_LIMIT = 2

_CONFIGURATION = """
automation: !include automations.yaml
automation by_hand:
  - id: by_hand
    alias: By hand
    triggers:
      - trigger: state
        entity_id: sensor.old_temperature
    actions: []
script: !include scripts.yaml
scene: !include scenes.yaml
lovelace:
  dashboards:
    dashboard-yaml:
      mode: yaml
      filename: dashboard_yaml.yaml
      title: From YAML
      show_in_sidebar: true
      require_admin: false
"""

_DASHBOARD_YAML = """
views:
  - cards:
      - type: tile
        entity: sensor.old_temperature
"""

_AUTOMATIONS = """
- id: "1700000000000"
  alias: Too warm
  triggers:
    - trigger: numeric_state
      entity_id: sensor.old_temperature
      above: 25
  conditions:
    - condition: numeric_state
      entity_id: sensor.old_temperature
      above: 20
  actions:
    - action: homeassistant.update_entity
      target:
        entity_id: sensor.old_temperature
    - action: notify.notify
      data:
        message: It is too warm
- id: "1700000000001"
  alias: Put together
  triggers:
    - trigger: state
      entity_id: sensor.old_temperature
  conditions:
    - condition: template
      value_template: "{{ states('sensor.old_' ~ 'temperature') | float > 25 }}"
  actions: []
"""

_SCRIPTS = """
read_out:
  alias: Read out
  sequence:
    - action: homeassistant.update_entity
      target:
        entity_id:
          - sensor.old_temperature
          - sensor.temperature
"""

_SCENES = """
- id: "1700000000002"
  name: Evening
  entities:
    sensor.old_temperature: "20"
"""

_DASHBOARD = {
    "views": [
        {
            "title": "Home",
            "cards": [
                {"type": "tile", "entity": _OLD},
                {"type": "entities", "entities": [_OLD, {"entity": _OLD}]},
            ],
        }
    ]
}


def _stored(key: str, data: dict[str, Any]) -> dict[str, Any]:
    """Return a file in `.storage`, the way Home Assistant writes one."""
    return {"version": 1, "minor_version": 1, "key": key, "data": data}


@pytest.fixture
def call(call: CallTool) -> CallTool:
    """Confirm the way a model does: with the token of the list it was shown."""
    return confirming(call)


@pytest.fixture
def hass_config_dir(tmp_path: Path) -> str:
    """Give each test a configuration folder of its own, to write in."""
    for name, contents in {
        "configuration.yaml": _CONFIGURATION,
        "automations.yaml": _AUTOMATIONS,
        "scripts.yaml": _SCRIPTS,
        "scenes.yaml": _SCENES,
        "dashboard_yaml.yaml": _DASHBOARD_YAML,
    }.items():
        (tmp_path / name).write_text(contents, encoding="utf-8")
    return str(tmp_path)


@pytest.fixture(autouse=True)
async def house(hass: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    """Load the house the way Home Assistant starts."""
    registry = er.async_get(hass)
    for unique_id, object_id in (("old", "old_temperature"), ("new", "temperature")):
        registry.async_get_or_create(
            "sensor", "meter", unique_id, suggested_object_id=object_id
        )
        hass.states.async_set(
            f"sensor.{object_id}",
            "21",
            {"device_class": "temperature", "unit_of_measurement": "°C"},
        )
    async_mock_service(hass, "notify", "notify")
    async_mock_service(hass, "homeassistant", "update_entity")

    hass_storage["lovelace_dashboards"] = _stored(
        "lovelace_dashboards",
        {
            "items": [
                {
                    "id": "climate",
                    "url_path": "dashboard-climate",
                    "title": "Climate",
                    "mode": "storage",
                    "show_in_sidebar": True,
                    "require_admin": False,
                },
                {
                    "id": "drawn",
                    "url_path": "dashboard-drawn",
                    "title": "Drawn",
                    "mode": "storage",
                    "show_in_sidebar": True,
                    "require_admin": False,
                },
            ]
        },
    )
    hass_storage["lovelace.climate"] = _stored(
        "lovelace.climate", {"config": _DASHBOARD}
    )
    hass_storage["lovelace.drawn"] = _stored(
        "lovelace.drawn",
        {"config": {"strategy": {"type": "custom:spook-test", "entity": _OLD}}},
    )

    config = await async_hass_config_yaml(hass)
    for domain in ("automation", "script", "scene", "lovelace"):
        assert await async_setup_component(hass, domain, config)

    MockConfigEntry(
        domain="derivative",
        title="Temperature change",
        options={
            "name": "Change of sensor.old_temperature",
            "round": 1.0,
            "source": _OLD,
            "time_window": {"seconds": 0.0},
            "unit_time": "min",
        },
    ).add_to_hass(hass)

    ar.async_get(hass).async_create("Kitchen", temperature_entity_id=_OLD)
    await hass.async_block_till_done()


def _text(hass: HomeAssistant, name: str) -> str:
    """Return one of the files in the configuration folder, as written."""
    return Path(hass.config.path(name)).read_text(encoding="utf-8")


def _write(hass: HomeAssistant, name: str, contents: str) -> None:
    """Write one of the files in the configuration folder, the way a person does."""
    Path(hass.config.path(name)).write_text(contents, encoding="utf-8")


def _file(hass: HomeAssistant, name: str) -> Any:
    """Return what one of the editor's files holds now."""
    return load_yaml(hass.config.path(name))


def _by_place(data: dict[str, Any]) -> dict[tuple[str, str], dict[str, Any]]:
    """Return the places, by kind and ID."""
    return {(place["kind"], place["id"]): place for place in data["places"]}


async def _dashboard(hass: HomeAssistant) -> dict[str, Any]:
    """Return what Home Assistant holds for the dashboard now."""
    config: dict[str, Any] = (
        await hass.data["lovelace"]
        .dashboards["dashboard-climate"]
        .async_load(force=False)
    )
    return config


def _derivative(hass: HomeAssistant) -> MockConfigEntry:
    """Return the derivative helper."""
    return hass.config_entries.async_entries("derivative")[0]


async def test_refused_without_an_administrator(
    call: CallTool, paulus: User, hass: HomeAssistant
) -> None:
    """Test a user who is not an administrator changes nothing."""
    before = _text(hass, "automations.yaml")

    result = await call(_NAME, paulus, old=_OLD, new=_NEW, confirm=True)

    assert result.error
    assert "administrators" in result.data["error"]
    assert _text(hass, "automations.yaml") == before


async def test_refused_without_a_user(call: CallTool) -> None:
    """Test a request without a user changes nothing."""
    result = await call(_NAME, None, old=_OLD, new=_NEW)

    assert result.error
    assert "no user" in result.data["error"]


async def test_the_dry_run_changes_nothing(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test without confirm every place is listed, and none is changed."""
    automations = _text(hass, "automations.yaml")

    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW)

    assert not result.error
    data = result.data
    assert data["action"] == "nothing_changed"
    assert "next" in data
    places = _by_place(data)
    for place in (
        ("automation", "automation.too_warm"),
        ("script", "script.read_out"),
        ("scene", "scene.evening"),
        ("dashboard", "dashboard-climate"),
        ("helper", _derivative(hass).entry_id),
        ("area_registry", "kitchen"),
    ):
        assert places[place]["status"] == "would_change", place

    assert _text(hass, "automations.yaml") == automations
    assert _derivative(hass).options["source"] == _OLD
    assert ar.async_get(hass).async_get_area("kitchen").temperature_entity_id == _OLD
    assert (await _dashboard(hass))["views"][0]["cards"][0]["entity"] == _OLD


@pytest.mark.parametrize(
    ("editor", "item"),
    [
        (AUTOMATIONS, "automation.too_warm"),
        (SCRIPTS, "script.read_out"),
        (SCENES, "scene.evening"),
        (DASHBOARDS, "dashboard-climate"),
    ],
)
async def test_vs_code_can_tell_an_agent_did_this(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    editor: ManagedEditor | DashboardEditor,
    item: str,
) -> None:
    """Test each place that is changed is known to be changed by an agent."""
    before = await editor.async_open(hass, item)

    await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)
    await hass.async_block_till_done()

    after = await editor.async_open(hass, item)
    assert after.revision != before.revision
    assert last_write(hass, after.revision) == LastWrite(
        Writer.AGENT, (before.revision,)
    )


async def test_confirm_swaps_every_kind_of_place(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test confirming swaps the old ID in each kind of place, and says so."""
    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)
    await hass.async_block_till_done()

    assert not result.error
    data = result.data
    assert data["action"] == "replaced"
    places = _by_place(data)

    automation = places["automation", "automation.too_warm"]
    assert automation["status"] == "changed"
    assert automation["count"] == _SWAPS
    assert automation["loaded"]
    too_warm = next(
        item
        for item in _file(hass, "automations.yaml")
        if item["id"] == "1700000000000"
    )
    assert too_warm["triggers"][0]["entity_id"] == _NEW
    assert too_warm["conditions"][0]["entity_id"] == _NEW
    assert too_warm["actions"][0]["target"] == {"entity_id": _NEW}
    assert _OLD not in str(too_warm)
    # What it runs is untouched: an action is never an entity.
    assert too_warm["actions"][1]["action"] == "notify.notify"

    # The script listed the new one already, so the old one just goes.
    assert places["script", "script.read_out"]["status"] == "changed"
    assert _file(hass, "scripts.yaml")["read_out"]["sequence"][0]["target"][
        "entity_id"
    ] == [_NEW]

    # A scene keeps its entities by their entity ID, as keys.
    assert places["scene", "scene.evening"]["status"] == "changed"
    assert _file(hass, "scenes.yaml")[0]["entities"] == {_NEW: "20"}

    assert places["dashboard", "dashboard-climate"]["count"] == _SWAPS
    cards = (await _dashboard(hass))["views"][0]["cards"]
    assert cards[0]["entity"] == _NEW
    assert cards[1]["entities"] == [_NEW, {"entity": _NEW}]

    # The helper's source, but not its name: that is what it is called.
    assert places["helper", _derivative(hass).entry_id]["status"] == "changed"
    options = _derivative(hass).options
    assert options["source"] == _NEW
    assert options["name"] == "Change of sensor.old_temperature"

    assert places["area_registry", "kitchen"]["status"] == "changed"
    assert ar.async_get(hass).async_get_area("kitchen").temperature_entity_id == _NEW

    # Never the entity ID itself.
    assert er.async_get(hass).async_get(_OLD) is not None


async def test_hand_written_yaml_is_listed_and_left_alone(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an automation written by hand says where it is, and stays."""
    before = _text(hass, "configuration.yaml")

    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    place = _by_place(result.data)["automation", "automation.by_hand"]
    assert place["status"] == "left_alone"
    assert "configuration.yaml" in place["where"]
    assert _text(hass, "configuration.yaml") == before


async def test_a_template_that_builds_it_is_left_alone_whole(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test half a fix is no fix: a template putting the ID together stays.

    Its trigger could be swapped, but the template would go on reading the
    old sensor, so nothing in it is.
    """
    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    place = _by_place(result.data)["automation", "automation.put_together"]
    assert place["status"] == "left_alone"
    assert "template" in place["why"]
    put_together = next(
        item
        for item in _file(hass, "automations.yaml")
        if item["id"] == "1700000000001"
    )
    assert put_together["triggers"][0]["entity_id"] == _OLD


async def test_the_limit_cuts_the_list_but_not_the_totals(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test limit caps the places listed, while the totals count them all."""
    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, limit=_LIMIT)

    assert len(result.data["places"]) == _LIMIT
    assert sum(result.data["totals"].values()) > _LIMIT
    assert "list again with a limit" in result.data["next"]


async def test_a_cut_list_cannot_be_confirmed(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a list cut at the limit gets no token, so a confirm is refused."""
    automations = _text(hass, "automations.yaml")

    result = await call(
        _NAME, hass_admin_user, old=_OLD, new=_NEW, limit=_LIMIT, confirm=True
    )

    assert result.error
    assert "List again without confirm" in result.data["error"]
    assert _text(hass, "automations.yaml") == automations
    assert _derivative(hass).options["source"] == _OLD


async def test_a_place_added_after_the_list_refuses_the_confirm(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a confirm changes nothing when the places are not the ones shown.

    A helper reading the old one is made after the person saw the list. It
    is not in what they agreed to, so nothing is changed at all.
    """
    listed = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW)
    automations = _text(hass, "automations.yaml")
    later = MockConfigEntry(
        domain="min_max",
        title="Later",
        options={
            "name": "Later",
            "entity_ids": [_OLD, "sensor.outside"],
            "type": "max",
        },
    )
    later.add_to_hass(hass)

    result = await call(
        _NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=listed.data["confirm"]
    )

    assert result.error
    assert "Nothing was changed" in result.data["error"]
    assert _text(hass, "automations.yaml") == automations
    assert _derivative(hass).options["source"] == _OLD
    assert later.options["entity_ids"] == [_OLD, "sensor.outside"]


async def test_the_token_changes_exactly_the_places_shown(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a confirm changes the places the list said would change, no more."""
    listed = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW)
    shown = {
        (place["kind"], place["id"])
        for place in listed.data["places"]
        if place["status"] == "would_change"
    }

    result = await call(
        _NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=listed.data["confirm"]
    )

    changed = {
        (place["kind"], place["id"])
        for place in result.data["places"]
        if place["status"] == "changed"
    }
    assert shown
    assert changed == shown


async def test_a_place_found_besides_is_never_written(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the acting pass writes only the places it is handed.

    A place can turn up between the check of the token and the write. It is
    worked out, said, and left as it is.
    """
    replacing = reference_replacing.Replacing("entity", _OLD, _NEW)
    context = Context(user_id=hass_admin_user.id)
    only = frozenset({("helper", _derivative(hass).entry_id)})

    replacement = await reference_replacing.async_replace_reference(
        hass, replacing, act=True, context=context, only=only
    )

    statuses = {(place.kind, place.id): place.status for place in replacement.places}
    assert statuses.pop(("helper", _derivative(hass).entry_id)) == "changed"
    assert "changed" not in statuses.values()
    assert _file(hass, "automations.yaml")[0]["triggers"][0]["entity_id"] == _OLD
    assert ar.async_get(hass).async_get_area("kitchen").temperature_entity_id == _OLD


async def test_an_automation_without_an_id_is_left_without_one(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test writing one automation gives no other one an ID.

    The automation editor hands every automation without an ID one on a
    save. Nobody asked for that here.
    """
    by_hand = {"alias": "By hand", "triggers": [], "actions": []}
    _write(hass, "automations.yaml", dump([*_file(hass, "automations.yaml"), by_hand]))

    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    place = _by_place(result.data)["automation", "automation.too_warm"]
    assert place["status"] == "changed"
    written = _file(hass, "automations.yaml")
    assert written[0]["triggers"][0]["entity_id"] == _NEW
    assert written[-1] == by_hand


async def test_an_attribute_named_like_a_scene_mapping_is_no_member(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a key under the attributes of an entity in a scene is no member.

    A `metadata` mapping in the state of a light is that light's attribute,
    not the scene's own, whatever its keys look like.
    """
    scene = {
        "id": "1700000000002",
        "name": "Evening",
        "entities": {
            _OLD: "20",
            "light.hall": {"state": "on", "metadata": {_OLD: "channel A"}},
        },
    }
    _write(hass, "scenes.yaml", dump([scene]))
    await hass.services.async_call("scene", "reload", blocking=True)

    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    place = _by_place(result.data)["scene", "scene.evening"]
    assert place["status"] == "left_alone"
    assert "not a reference" in place["why"]
    assert _file(hass, "scenes.yaml") == [scene]


async def test_the_state_a_scene_restores_is_never_swapped_in(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a light group's members in a scene keep the scene whole.

    The scene captured the group with its attributes, the members among
    them. That is what the scene restores, not a reference of its own.
    Swapping in it would change what the scene does, unseen.
    """
    scene = {
        "id": "1700000000002",
        "name": "Evening",
        "entities": {
            _OLD: "20",
            "light.living": {"state": "on", "entity_id": [_OLD, "light.desk"]},
        },
    }
    _write(hass, "scenes.yaml", dump([scene]))
    await hass.services.async_call("scene", "reload", blocking=True)

    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    place = _by_place(result.data)["scene", "scene.evening"]
    assert place["status"] == "left_alone"
    assert "not a reference" in place["why"]
    assert _file(hass, "scenes.yaml") == [scene]


async def test_another_domain_is_refused(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a light is not swapped for a sensor: its actions would not work."""
    hass.states.async_set("light.kitchen", "on")

    result = await call(
        _NAME, hass_admin_user, old="sensor.old_temperature", new="light.kitchen"
    )

    assert result.error
    assert "different domains" in result.data["error"]


async def test_an_area_is_swapped_by_its_key_only(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test an area ID is only swapped where a setting holds an area.

    `kitchen` is a plain word: the same word in a message is not the area.
    What sits in the old area in the registries stays there, and says so.
    Finding it there reports no deprecation of the device registry.
    """
    area_registry = ar.async_get(hass)
    area_registry.async_create("Living room")
    entry = MockConfigEntry(domain="meter")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("meter", "1")}
    )
    dr.async_get(hass).async_update_device(device.id, area_id="kitchen")
    er.async_get(hass).async_update_entity(_NEW, area_id="kitchen")

    automations = _file(hass, "automations.yaml")
    automations.append(
        {
            "id": "1700000000003",
            "alias": "Kitchen lights",
            "triggers": [{"trigger": "state", "entity_id": _NEW}],
            "actions": [
                {
                    "action": "notify.notify",
                    "target": {"area_id": "kitchen"},
                    "data": {"message": "kitchen"},
                }
            ],
        }
    )
    _write(hass, "automations.yaml", dump(automations))
    await hass.services.async_call("automation", "reload", blocking=True)

    result = await call(
        _NAME, hass_admin_user, old="kitchen", new="living_room", confirm=True
    )

    assert not result.error
    places = _by_place(result.data)
    assert places["automation", "automation.kitchen_lights"]["count"] == 1
    kitchen_lights = next(
        item
        for item in _file(hass, "automations.yaml")
        if item["id"] == "1700000000003"
    )
    assert kitchen_lights["actions"][0]["target"] == {"area_id": "living_room"}
    assert kitchen_lights["actions"][0]["data"] == {"message": "kitchen"}

    # What sits in the old area is listed, never moved: that is a merge.
    for place in (("device_registry", device.id), ("entity_registry", _NEW)):
        assert places[place]["status"] == "left_alone", place
        assert "merge" in places[place]["why"]
    assert dr.async_get(hass).async_get(device.id).area_id == "kitchen"
    assert er.async_get(hass).async_get(_NEW).area_id == "kitchen"
    assert "Detected that custom integration" not in caplog.text


async def _add_automation(hass: HomeAssistant, config: dict[str, Any]) -> None:
    """Add an automation to the editor's file, the way the editor saves one."""
    automations = _file(hass, "automations.yaml")
    automations.append(config)
    _write(hass, "automations.yaml", dump(automations))
    await hass.services.async_call("automation", "reload", blocking=True)


def _automation(hass: HomeAssistant, automation_id: str) -> dict[str, Any]:
    """Return one automation, as the editor's file holds it now."""
    automation: dict[str, Any] = next(
        item for item in _file(hass, "automations.yaml") if item["id"] == automation_id
    )
    return automation


async def test_an_action_a_dashboard_performs_is_never_swapped(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a tap that runs a script keeps running the script by its action.

    A script renamed from `script.morning` to `script.morning_routine` is
    still run as the action `script.morning`: that is named after the key
    it is kept under. Only the card's entity follows.
    """
    hass.states.async_set("script.morning", "off")
    hass.states.async_set("script.morning_routine", "off")
    dashboard = hass.data["lovelace"].dashboards["dashboard-climate"]
    await dashboard.async_save(
        {
            "views": [
                {
                    "cards": [
                        {
                            "type": "button",
                            "entity": "script.morning",
                            "tap_action": {
                                "action": "perform-action",
                                "perform_action": "script.morning",
                            },
                        }
                    ]
                }
            ]
        }
    )

    result = await call(
        _NAME,
        hass_admin_user,
        old="script.morning",
        new="script.morning_routine",
        confirm=True,
    )

    assert _by_place(result.data)["dashboard", "dashboard-climate"]["status"] == (
        "changed"
    )
    card = (await _dashboard(hass))["views"][0]["cards"][0]
    assert card["entity"] == "script.morning_routine"
    assert card["tap_action"]["perform_action"] == "script.morning"


async def test_an_area_still_looked_up_by_its_name_is_left_alone(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test swapping the target is no fix while a template asks for the name."""
    ar.async_get(hass).async_create("Living room")
    await _add_automation(
        hass,
        {
            "id": "by_name",
            "alias": "By name",
            "triggers": [{"trigger": "state", "entity_id": _NEW}],
            "actions": [
                {
                    "action": "homeassistant.update_entity",
                    "target": {"area_id": "kitchen"},
                },
                {
                    "action": "homeassistant.update_entity",
                    "target": {"entity_id": "{{ area_entities('Kitchen') }}"},
                },
            ],
        },
    )

    result = await call(
        _NAME, hass_admin_user, old="kitchen", new="living_room", confirm=True
    )

    place = _by_place(result.data)["automation", "automation.by_name"]
    assert place["status"] == "left_alone"
    assert "still names kitchen" in place["why"]
    assert _automation(hass, "by_name")["actions"][0]["target"] == {
        "area_id": "kitchen"
    }


async def test_an_entity_in_a_list_written_as_text_is_left_alone(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test `entity_id: "a, b"` still names the old one, so nothing is swapped."""
    await _add_automation(
        hass,
        {
            "id": "as_text",
            "alias": "As text",
            "triggers": [{"trigger": "state", "entity_id": _OLD}],
            "actions": [
                {
                    "action": "homeassistant.update_entity",
                    "target": {"entity_id": f"{_OLD}, sensor.outside"},
                }
            ],
        },
    )

    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    place = _by_place(result.data)["automation", "automation.as_text"]
    assert place["status"] == "left_alone"
    assert _automation(hass, "as_text")["triggers"][0]["entity_id"] == _OLD


async def test_a_step_holding_the_deleted_registry_id_is_left_alone(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a step naming a deleted entity by its registry ID is no fix.

    Home Assistant keeps a record of the registry ID a deleted entity had.
    A step holding it still runs on the old entity once its entity ID is
    swapped everywhere else.
    """
    gone = async_delete_entity(hass, "sensor.gone")
    await _add_automation(
        hass,
        {
            "id": "registry_id",
            "alias": "Registry ID",
            "triggers": [{"trigger": "state", "entity_id": "sensor.gone"}],
            "actions": [
                {
                    "action": "homeassistant.update_entity",
                    "target": {"entity_id": gone.id},
                }
            ],
        },
    )

    result = await call(
        _NAME, hass_admin_user, old="sensor.gone", new=_NEW, confirm=True
    )

    place = _by_place(result.data)["automation", "automation.registry_id"]
    assert place["status"] == "left_alone"
    assert "registry ID" in place["why"]
    assert _automation(hass, "registry_id")["triggers"][0]["entity_id"] == (
        "sensor.gone"
    )


async def test_an_area_id_inside_an_entity_id_is_no_lookup(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test `light.kitchen` in a template does not hold up swapping area `kitchen`."""
    ar.async_get(hass).async_create("Living room")
    await _add_automation(
        hass,
        {
            "id": "lamp",
            "alias": "Lamp",
            "triggers": [{"trigger": "state", "entity_id": _NEW}],
            "conditions": [
                {
                    "condition": "template",
                    "value_template": "{{ is_state('light.kitchen', 'on') }}",
                }
            ],
            "actions": [
                {
                    "action": "homeassistant.update_entity",
                    "target": {"area_id": "kitchen"},
                }
            ],
        },
    )

    result = await call(
        _NAME, hass_admin_user, old="kitchen", new="living_room", confirm=True
    )

    assert _by_place(result.data)["automation", "automation.lamp"]["status"] == (
        "changed"
    )
    assert _automation(hass, "lamp")["actions"][0]["target"] == {
        "area_id": "living_room"
    }


async def test_an_edit_in_between_is_never_written_over(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a save in the editor while Spook works fails the place, and stays."""
    validate = reference_fixing.async_validate

    async def _edited_meanwhile(*args: Any, **kwargs: Any) -> Any:
        automations = _file(hass, "automations.yaml")
        automations[0]["alias"] = "Too warm, edited"
        _write(hass, "automations.yaml", dump(automations))
        return await validate(*args, **kwargs)

    with patch.object(reference_fixing, "async_validate", _edited_meanwhile):
        result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    place = _by_place(result.data)["automation", "automation.too_warm"]
    assert place["status"] == "failed"
    assert "changed while" in place["why"]
    too_warm = _automation(hass, "1700000000000")
    assert too_warm["alias"] == "Too warm, edited"
    assert too_warm["triggers"][0]["entity_id"] == _OLD


async def test_yaml_and_strategy_dashboards_are_left_alone(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a YAML dashboard and one drawn by a strategy say why, and stay."""
    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    places = _by_place(result.data)
    assert places["dashboard", "dashboard-yaml"]["status"] == "left_alone"
    assert "YAML" in places["dashboard", "dashboard-yaml"]["why"]
    assert places["dashboard", "dashboard-drawn"]["status"] == "left_alone"
    assert "strategy" in places["dashboard", "dashboard-drawn"]["why"]
    assert _OLD in _text(hass, "dashboard_yaml.yaml")
    drawn = (
        await hass.data["lovelace"]
        .dashboards["dashboard-drawn"]
        .async_load(force=False)
    )
    assert drawn["strategy"]["entity"] == _OLD


async def test_a_scene_holding_both_is_left_alone(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a scene setting both the old and the new one keeps both."""
    _write(
        hass,
        "scenes.yaml",
        dump(
            [
                {
                    "id": "1700000000002",
                    "name": "Evening",
                    "entities": {_OLD: "20", _NEW: "21"},
                }
            ]
        ),
    )
    await hass.services.async_call("scene", "reload", blocking=True)

    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    place = _by_place(result.data)["scene", "scene.evening"]
    assert place["status"] == "left_alone"
    assert "both" in place["why"]
    assert _file(hass, "scenes.yaml")[0]["entities"] == {_OLD: "20", _NEW: "21"}


async def test_a_helper_saved_meanwhile_is_never_written_over(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a helper saved in its options flow while Spook checks it stays.

    Spook's lock keeps Spook out, not the helper's own settings dialog.
    """
    still_names = reference_replacing.async_still_names

    async def _saved_meanwhile(*args: Any) -> bool:
        # Every place is read again: a save each time, so each is a change.
        entry = _derivative(hass)
        hass.config_entries.async_update_entry(
            entry, options={**entry.options, "round": entry.options["round"] + 1}
        )
        return await still_names(*args)

    with patch.object(reference_replacing, "async_still_names", _saved_meanwhile):
        result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    place = _by_place(result.data)["helper", _derivative(hass).entry_id]
    assert place["status"] == "failed"
    assert "changed while" in place["why"]
    assert _derivative(hass).options["round"] > 1
    assert _derivative(hass).options["source"] == _OLD


async def test_a_min_max_helper_is_never_left_with_one_member(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a min/max helper over the old and the new one is left alone.

    The swap would leave it with the new one only: one member, and nothing
    to take the lowest or highest of.
    """
    both = MockConfigEntry(
        domain="min_max",
        title="Warmest",
        options={"name": "Warmest", "entity_ids": [_OLD, _NEW], "type": "max"},
    )
    both.add_to_hass(hass)

    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    place = _by_place(result.data)["helper", both.entry_id]
    assert place["status"] == "left_alone"
    assert "at least 2" in place["why"]
    assert both.options["entity_ids"] == [_OLD, _NEW]


async def test_a_helper_keeping_the_deleted_registry_id_is_listed(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a helper keeping a deleted entity by its registry ID is found.

    Nothing resolves that ID any more, so the helper keeps it as written.
    It is listed, and left alone saying so, never missed.
    """
    gone = async_delete_entity(hass, "sensor.gone")
    by_id = MockConfigEntry(
        domain="min_max",
        title="Coldest",
        options={
            "name": "Coldest",
            "entity_ids": [gone.id, "sensor.outside"],
            "type": "min",
        },
    )
    by_id.add_to_hass(hass)

    result = await call(
        _NAME, hass_admin_user, old="sensor.gone", new=_NEW, confirm=True
    )

    place = _by_place(result.data)["helper", by_id.entry_id]
    assert place["status"] == "left_alone"
    assert "registry ID" in place["why"]
    assert by_id.options["entity_ids"] == [gone.id, "sensor.outside"]


async def test_a_name_of_the_template_own_is_never_swapped(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test `sensor.old_temperature` reading a namespace keeps the place whole.

    The template looks the sensor up, and reads a member of a namespace it
    called `sensor` too. Swapping both breaks the second, swapping one is
    half a fix.
    """
    template = (
        "{% set sensor = namespace(old_temperature=5) %}"
        "{{ states('sensor.old_temperature') }} {{ sensor.old_temperature }}"
    )
    await _add_automation(
        hass,
        {
            "id": "own_name",
            "alias": "Own name",
            "triggers": [{"trigger": "state", "entity_id": _OLD}],
            "actions": [{"action": "notify.notify", "data": {"message": template}}],
        },
    )

    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    place = _by_place(result.data)["automation", "automation.own_name"]
    assert place["status"] == "left_alone"
    assert "never changes a template" in place["why"]
    own_name = _automation(hass, "own_name")
    assert own_name["triggers"][0]["entity_id"] == _OLD
    assert own_name["actions"][0]["data"]["message"] == template


async def test_a_state_that_looks_like_the_id_keeps_the_place_whole(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the ID as a state to compare with is no reference to swap.

    A select can have entity IDs as its options. Swapping the state a
    condition compares with changes what the condition asks, and leaving
    it while the trigger is swapped is half a fix.
    """
    condition = {
        "condition": "state",
        "entity_id": "input_select.source",
        "state": _OLD,
    }
    await _add_automation(
        hass,
        {
            "id": "as_state",
            "alias": "As state",
            "triggers": [{"trigger": "state", "entity_id": _OLD}],
            "conditions": [condition],
            "actions": [],
        },
    )

    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    place = _by_place(result.data)["automation", "automation.as_state"]
    assert place["status"] == "left_alone"
    assert "not a reference" in place["why"]
    as_state = _automation(hass, "as_state")
    assert as_state["triggers"][0]["entity_id"] == _OLD
    assert as_state["conditions"] == [condition]


async def test_a_variable_named_states_is_no_lookup(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test `states.sensor.old_temperature` reading a variable of its own stays.

    The automation sets a variable called `states`, so the template reads
    that, not the state machine. Swapping it there breaks the template.
    """
    template = "{{ states.sensor.old_temperature.state }}"
    await _add_automation(
        hass,
        {
            "id": "own_states",
            "alias": "Own states",
            "variables": {"states": {"sensor": {"old_temperature": {"state": 5}}}},
            "triggers": [{"trigger": "state", "entity_id": _OLD}],
            "actions": [{"action": "notify.notify", "data": {"message": template}}],
        },
    )

    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    place = _by_place(result.data)["automation", "automation.own_states"]
    assert place["status"] == "left_alone"
    assert "never changes a template" in place["why"]
    own_states = _automation(hass, "own_states")
    assert own_states["triggers"][0]["entity_id"] == _OLD
    assert own_states["actions"][0]["data"]["message"] == template


@pytest.mark.parametrize(
    "template",
    [
        # Written out, not looked up: a message naming the sensor.
        "{{ 'sensor.old_temperature' }}",
        # A lookup, and a string that only looks like one.
        "{{ states.sensor.old_temperature.state ~ ' states.sensor.old_temperature' }}",
        "{{ states('sensor.old_temperature') | float > 25 }}",
    ],
)
async def test_a_template_naming_it_leaves_the_place_alone(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, template: str
) -> None:
    """Test a template naming the old ID is never changed, and holds the place.

    What looks like the ID in a template can be a lookup, or text that only
    looks like one. Spook does not guess: somebody looks, then changes it.
    """
    await _add_automation(
        hass,
        {
            "id": "templated",
            "alias": "Templated",
            "triggers": [{"trigger": "state", "entity_id": _OLD}],
            "actions": [{"action": "notify.notify", "data": {"message": template}}],
        },
    )

    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    place = _by_place(result.data)["automation", "automation.templated"]
    assert place["status"] == "left_alone"
    assert "spook__save_config" in place["why"]
    templated = _automation(hass, "templated")
    assert templated["triggers"][0]["entity_id"] == _OLD
    assert templated["actions"][0]["data"]["message"] == template


async def test_a_list_of_templates_keeps_its_length_and_its_place(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a list of templates loses nothing, and its place is left alone."""
    listed = ["{{ 'sensor.old_temperature' }}", "{{ 'sensor.temperature' }}"]
    await _add_automation(
        hass,
        {
            "id": "listed",
            "alias": "Listed",
            "triggers": [{"trigger": "state", "entity_id": _OLD}],
            "actions": [
                {
                    "action": "homeassistant.update_entity",
                    "target": {"entity_id": listed},
                }
            ],
        },
    )

    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    assert _by_place(result.data)["automation", "automation.listed"]["status"] == (
        "left_alone"
    )
    assert _automation(hass, "listed")["actions"][0]["target"]["entity_id"] == listed


def test_only_a_list_of_ids_loses_the_old_one() -> None:
    """Test a swap drops the old ID only from a list of IDs holding the new one.

    Any other list keeps every item where it is: one going would move the
    rest.
    """
    keys = frozenset({"entity_id"})

    ids = Swap("entity", _OLD, _NEW, reference_keys=keys).apply(
        {"entity_id": [_OLD, _NEW]}
    )
    assert ids == {"entity_id": [_NEW]}

    mixed = [_OLD, "{{ 'sensor.outside' }}", _NEW]
    kept = Swap("entity", _OLD, _NEW, reference_keys=keys).apply({"entity_id": mixed})
    assert len(kept["entity_id"]) == len(mixed)


async def test_a_min_max_helper_counts_entities_not_how_they_are_written(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a helper holding the new one by its registry ID counts it once.

    Swapped, `sensor.old_temperature` and the registry ID of
    `sensor.temperature` are one entity, written two ways.
    """
    new_id = er.async_get(hass).async_get(_NEW).id
    two_ways = MockConfigEntry(
        domain="min_max",
        title="Two ways",
        options={"name": "Two ways", "entity_ids": [_OLD, new_id], "type": "max"},
    )
    two_ways.add_to_hass(hass)
    three = MockConfigEntry(
        domain="min_max",
        title="Three",
        options={
            "name": "Three",
            "entity_ids": [_OLD, new_id, "sensor.outside"],
            "type": "max",
        },
    )
    three.add_to_hass(hass)

    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    places = _by_place(result.data)
    assert places["helper", two_ways.entry_id]["status"] == "left_alone"
    assert "at least 2" in places["helper", two_ways.entry_id]["why"]
    assert two_ways.options["entity_ids"] == [_OLD, new_id]

    # The old one goes: the new one is in it already, by its registry ID.
    assert places["helper", three.entry_id]["status"] == "changed"
    assert three.options["entity_ids"] == [new_id, "sensor.outside"]


async def test_a_group_hiding_its_members_hides_the_new_one(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the new member of a group that hides its members is hidden too.

    Through the group's own writer, the way its settings dialog does it.
    """
    hass.states.async_set("sensor.outside", "12")
    assert await async_setup_component(hass, "group", {})
    group = MockConfigEntry(
        domain="group",
        title="Temperatures",
        options={
            "group_type": "sensor",
            "name": "Temperatures",
            "entities": [_OLD, "sensor.outside"],
            "hide_members": True,
            "ignore_non_numeric": False,
            "type": "mean",
        },
    )
    group.add_to_hass(hass)
    assert await hass.config_entries.async_setup(group.entry_id)
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    assert _by_place(result.data)["group", "sensor.temperatures"]["status"] == (
        "changed"
    )
    assert group.options["entities"] == [_NEW, "sensor.outside"]
    assert (
        er.async_get(hass).async_get(_NEW).hidden_by
        is er.RegistryEntryHider.INTEGRATION
    )


async def test_an_area_in_the_data_an_event_matches_keeps_the_place(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an area ID in what an event trigger matches on is no target.

    The readers do not read the data of an event as references. Swapping it
    changes which events the automation hears, leaving it is half a fix.
    """
    ar.async_get(hass).async_create("Living room")
    await _add_automation(
        hass,
        {
            "id": "on_event",
            "alias": "On event",
            "triggers": [
                {
                    "trigger": "event",
                    "event_type": "room_entered",
                    "event_data": {"area_id": "kitchen"},
                }
            ],
            "actions": [
                {
                    "action": "homeassistant.update_entity",
                    "target": {"area_id": "kitchen"},
                }
            ],
        },
    )

    result = await call(
        _NAME, hass_admin_user, old="kitchen", new="living_room", confirm=True
    )

    place = _by_place(result.data)["automation", "automation.on_event"]
    assert place["status"] == "left_alone"
    assert "not a reference" in place["why"]
    on_event = _automation(hass, "on_event")
    assert on_event["triggers"][0]["event_data"] == {"area_id": "kitchen"}
    assert on_event["actions"][0]["target"] == {"area_id": "kitchen"}


async def test_an_area_caption_on_a_card_is_left_be(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test `area` is swapped on an area card, never as another card's caption."""
    ar.async_get(hass).async_create("Living room")
    dashboard = hass.data["lovelace"].dashboards["dashboard-climate"]
    caption = {
        "type": "custom:flex-horseshoe-card",
        "entities": [{"entity": _NEW, "area": "kitchen"}],
    }
    await dashboard.async_save(
        {"views": [{"cards": [{"type": "area", "area": "kitchen"}, caption]}]}
    )

    result = await call(
        _NAME, hass_admin_user, old="kitchen", new="living_room", confirm=True
    )

    assert _by_place(result.data)["dashboard", "dashboard-climate"]["status"] == (
        "changed"
    )
    cards = (await _dashboard(hass))["views"][0]["cards"]
    assert cards[0] == {"type": "area", "area": "living_room"}
    assert cards[1] == caption


async def test_a_card_with_a_type_that_is_a_list_is_read_past(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a card whose `type` is a list does not stop the swap.

    A custom card can hold anything under `type`. A list cannot be looked up
    in a set, and asking anyway took the whole tool down.
    """
    ar.async_get(hass).async_create("Living room")
    dashboard = hass.data["lovelace"].dashboards["dashboard-climate"]
    odd = {"type": ["custom:odd-card"], "area": "kitchen"}
    await dashboard.async_save(
        {"views": [{"cards": [{"type": "area", "area": "kitchen"}, odd]}]}
    )

    result = await call(
        _NAME, hass_admin_user, old="kitchen", new="living_room", confirm=True
    )

    assert not result.error
    assert _by_place(result.data)["dashboard", "dashboard-climate"]["status"] == (
        "changed"
    )
    cards = (await _dashboard(hass))["views"][0]["cards"]
    assert cards[0] == {"type": "area", "area": "living_room"}
    assert cards[1] == odd


async def test_a_card_in_the_options_of_a_filter_is_swapped(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test `options` in an auto-entities filter is read like any card.

    The filter picks entities, and is not read for references. Its `options`
    is card configuration handed to every match, and names entities for real.
    """
    dashboard = hass.data["lovelace"].dashboards["dashboard-climate"]
    await dashboard.async_save(
        {
            "views": [
                {
                    "cards": [
                        {
                            "type": "custom:auto-entities",
                            "card": {"type": "entities"},
                            "filter": {
                                "include": [
                                    {
                                        "domain": "sensor",
                                        "options": {"type": "entity", "entity": _OLD},
                                    }
                                ]
                            },
                        }
                    ]
                }
            ]
        }
    )

    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    assert _by_place(result.data)["dashboard", "dashboard-climate"]["status"] == (
        "changed"
    )
    card = (await _dashboard(hass))["views"][0]["cards"][0]
    assert card["filter"]["include"][0]["options"] == {
        "type": "entity",
        "entity": _NEW,
    }


async def test_a_helper_never_reads_itself(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the swap is refused where the new one is the place's own entity.

    A derivative reading its own output, or a group holding itself, feeds on
    what it puts out.
    """
    registry = er.async_get(hass)
    derivative = _derivative(hass)
    registry.async_get_or_create(
        "sensor",
        "derivative",
        derivative.entry_id,
        config_entry=derivative,
        suggested_object_id="temperature_change",
    )
    hass.states.async_set("sensor.temperature_change", "0")

    group = MockConfigEntry(
        domain="group",
        title="Temperatures",
        options={
            "group_type": "sensor",
            "name": "Temperatures",
            "entities": [_OLD, "sensor.outside"],
            "hide_members": False,
            "type": "mean",
        },
    )
    group.add_to_hass(hass)
    hass.states.async_set("sensor.outside", "12")
    # Sets up the group's entry with it.
    assert await async_setup_component(hass, "group", {})
    await hass.async_block_till_done()

    for new, place in (
        ("sensor.temperature_change", ("helper", "sensor.temperature_change")),
        ("sensor.temperatures", ("group", "sensor.temperatures")),
    ):
        # A dry run: acting would swap the other one in where it can.
        result = await call(_NAME, hass_admin_user, old=_OLD, new=new)

        found = _by_place(result.data)[place]
        assert found["status"] == "left_alone", place
        assert "own entity" in found["why"], place

    assert derivative.options["source"] == _OLD
    assert group.options["entities"] == [_OLD, "sensor.outside"]


async def test_a_key_is_only_renamed_in_a_scene(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a card keying something by the old ID keeps the dashboard whole.

    A scene keeps its entities as keys. A custom card keying its own settings
    by an entity ID is not read for references, so it is not renamed, and a
    dashboard renamed around it would be half a fix.
    """
    dashboard = hass.data["lovelace"].dashboards["dashboard-climate"]
    keyed = {"type": "custom:keyed-card", "entities": {_OLD: "Living room"}}
    config = {"views": [{"cards": [{"type": "tile", "entity": _OLD}, keyed]}]}
    await dashboard.async_save(config)

    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    place = _by_place(result.data)["dashboard", "dashboard-climate"]
    assert place["status"] == "left_alone"
    assert "not a reference" in place["why"]
    assert await _dashboard(hass) == config


async def test_a_helper_never_becomes_the_same_as_another(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a statistics helper the swap makes equal to another is left alone.

    Home Assistant refuses a statistics helper with the settings of another
    one in its own flows. One with a name of its own is still swapped.
    """
    settings = {
        "name": "Mean temperature",
        "state_characteristic": "mean",
        "sampling_size": 20,
        "keep_last_sample": False,
        "percentile": 50,
        "precision": 2,
    }
    on_the_new = MockConfigEntry(
        domain="statistics", options={**settings, "entity_id": _NEW}
    )
    on_the_new.add_to_hass(hass)
    on_the_old = MockConfigEntry(
        domain="statistics", options={**settings, "entity_id": _OLD}
    )
    on_the_old.add_to_hass(hass)
    own_name = MockConfigEntry(
        domain="statistics",
        options={**settings, "name": "Mean, old", "entity_id": _OLD},
    )
    own_name.add_to_hass(hass)

    result = await call(_NAME, hass_admin_user, old=_OLD, new=_NEW, confirm=True)

    places = _by_place(result.data)
    place = places["helper", on_the_old.entry_id]
    assert place["status"] == "left_alone"
    assert "the settings of another helper" in place["why"]
    assert on_the_old.options["entity_id"] == _OLD
    assert on_the_new.options["entity_id"] == _NEW

    assert places["helper", own_name.entry_id]["status"] == "changed"
    assert own_name.options["entity_id"] == _NEW
