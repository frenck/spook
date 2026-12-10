"""Tests for the spook__rename_entities tool.

A small house: a kitchen on the ground floor with a sensor device in it,
a lamp without a device in the living room, and a thermostat sensor named
by hand. An automation made in the UI names the lamp, and one written by
hand in `configuration.yaml` does too, which Spook leaves alone.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.config import async_hass_config_yaml
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
)
from homeassistant.setup import async_setup_component
from homeassistant.util.yaml import dump, load_yaml

from custom_components.spook.ectoplasms.homeassistant.tools import rename_entities
from custom_components.spook.usage.entity_renaming import NAMING_GUIDE_WHY
from custom_components.spook.references.entity_renames import (
    async_get_entity_renames,
    async_setup_entity_renames,
)
from custom_components.spook.writing.guide import load_guide
import pytest
from tests.ectoplasms.homeassistant.tools.conftest import confirming

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__rename_entities"

_LAMP = "light.lamp"
_TEMPERATURE = "sensor.kitchen_sensor_temperature"
_HUMIDITY = "sensor.kitchen_sensor_humidity"
_THERMOSTAT = "sensor.thermostat"
_YAML_ONLY = "sensor.from_yaml"

_CONFIGURATION = """
automation: !include automations.yaml
automation by_hand:
  - id: by_hand
    alias: By hand
    triggers:
      - trigger: state
        entity_id: light.lamp
    actions: []
"""

_AUTOMATIONS = """
- id: "1700000000000"
  alias: Lamp with the door
  triggers:
    - trigger: state
      entity_id: binary_sensor.door
      to: "on"
  actions:
    - action: light.turn_on
      target:
        entity_id: light.lamp
"""


@pytest.fixture
def call(call: CallTool) -> CallTool:
    """Confirm the way a model does: with the token of the preview it was shown."""
    return confirming(call)


@pytest.fixture
def hass_config_dir(tmp_path: Path) -> str:
    """Give each test a configuration folder of its own, to write in."""
    for name, contents in {
        "configuration.yaml": _CONFIGURATION,
        "automations.yaml": _AUTOMATIONS,
    }.items():
        (tmp_path / name).write_text(contents, encoding="utf-8")
    return str(tmp_path)


@pytest.fixture(autouse=True)
async def house(hass: HomeAssistant) -> None:
    """Set up the house: floors, areas, a device with its entities, and more."""
    ground = fr.async_get(hass).async_create("Ground floor", level=0)
    kitchen = ar.async_get(hass).async_create("Kitchen", floor_id=ground.floor_id)
    living = ar.async_get(hass).async_create("Living room")

    entry = MockConfigEntry(domain="meter")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("meter", "kitchen")},
        name="Kitchen sensor",
    )
    dr.async_get(hass).async_update_device(device.id, area_id=kitchen.id)

    registry = er.async_get(hass)
    for unique_id, object_id, original_name in (
        ("temperature", "kitchen_sensor_temperature", "Temperature"),
        ("humidity", "kitchen_sensor_humidity", "Humidity"),
    ):
        registry.async_get_or_create(
            "sensor",
            "meter",
            unique_id,
            config_entry=entry,
            device_id=device.id,
            has_entity_name=True,
            original_name=original_name,
            suggested_object_id=object_id,
        )

    lamp = registry.async_get_or_create(
        "light", "meter", "lamp", original_name="Lamp", suggested_object_id="lamp"
    )
    registry.async_update_entity(lamp.entity_id, area_id=living.id)
    thermostat = registry.async_get_or_create(
        "sensor",
        "meter",
        "thermostat",
        original_name="Thermostat",
        suggested_object_id="thermostat",
    )
    registry.async_update_entity(thermostat.entity_id, name="Old thermostat name")

    hass.states.async_set(_YAML_ONLY, "1", {"friendly_name": "From YAML"})

    config = await async_hass_config_yaml(hass)
    assert await async_setup_component(hass, "automation", config)
    await hass.async_block_till_done()


def _entry(hass: HomeAssistant, entity_id: str) -> er.RegistryEntry:
    """Return the registry entry of an entity, which has to be there."""
    entry = er.async_get(hass).async_get(entity_id)
    assert entry is not None
    return entry


def _row(data: dict[str, Any], entity_id: str) -> dict[str, Any]:
    """Return the row of the plan for one entity."""
    return next(row for row in data["renames"] if row["entity_id"] == entity_id)


def _text(hass: HomeAssistant, name: str) -> str:
    """Return one of the files in the configuration folder, as written."""
    return Path(hass.config.path(name)).read_text(encoding="utf-8")


def _automations(hass: HomeAssistant) -> Any:
    """Return what the automation editor's file holds now."""
    return load_yaml(hass.config.path("automations.yaml"))


def _write_automations(hass: HomeAssistant, automations: list[dict]) -> None:
    """Write the automation editor's file, the way a person edits it."""
    Path(hass.config.path("automations.yaml")).write_text(
        dump(automations), encoding="utf-8"
    )


async def _async_add_automations(hass: HomeAssistant, *automations: dict) -> None:
    """Add automations made in the UI, and load them."""
    _write_automations(hass, [*_automations(hass), *automations])
    await hass.services.async_call("automation", "reload", blocking=True)


async def test_refused_without_an_administrator(
    hass: HomeAssistant, call: CallTool, paulus: User
) -> None:
    """Test a user who is not an administrator renames nothing."""
    result = await call(
        _NAME, paulus, renames=[{"entity_id": _LAMP, "name": "Reading lamp"}]
    )

    assert result.error
    assert "administrators" in result.data["error"]
    assert _entry(hass, _LAMP).name is None


async def test_a_plain_name_is_set(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an entity without a device gets the name asked for, after the preview."""
    renames = [{"entity_id": _LAMP, "name": "Reading lamp"}]

    preview = await call(_NAME, hass_admin_user, renames=renames)

    assert preview.data["action"] == "nothing_changed"
    row = _row(preview.data, _LAMP)
    assert row["shown_now"] == "Lamp"
    assert row["shown"] == "Reading lamp"
    assert "references" not in row
    assert _entry(hass, _LAMP).name is None

    result = await call(
        _NAME, hass_admin_user, renames=renames, confirm=preview.data["confirm"]
    )

    assert result.data["action"] == "renamed"
    assert result.data["renamed"] == [
        {"entity_id": _LAMP, "status": "renamed", "shown": "Reading lamp"}
    ]
    assert _entry(hass, _LAMP).name == "Reading lamp"
    # The entity ID is the person's: a name never moves it.
    assert er.async_get(hass).async_get(_LAMP) is not None


async def test_the_device_name_in_front_is_not_stored(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a full name starting with the device name stores only the rest."""
    result = await call(
        _NAME,
        hass_admin_user,
        renames=[{"entity_id": _TEMPERATURE, "name": "Kitchen sensor Temp"}],
        confirm=True,
    )

    assert result.data["action"] == "renamed"
    assert _entry(hass, _TEMPERATURE).name == "Temp"
    assert result.data["renamed"][0]["shown"] == "Kitchen sensor Temp"


async def test_a_name_without_the_device_name_says_what_is_shown(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a name not starting with the device name gets it in front, and says so."""
    result = await call(
        _NAME,
        hass_admin_user,
        renames=[{"entity_id": _TEMPERATURE, "name": "Warmth"}],
    )

    row = _row(result.data, _TEMPERATURE)
    assert row["name"] == "Warmth"
    assert row["shown"] == "Kitchen sensor Warmth"
    assert "device name" in row["notes"][0]


async def test_the_integrations_name_clears_the_name_set(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test asking for the name the integration gives clears it, never copies it."""
    result = await call(
        _NAME,
        hass_admin_user,
        renames=[{"entity_id": _THERMOSTAT, "name": "Thermostat"}],
        confirm=True,
    )

    assert result.data["action"] == "renamed"
    assert _entry(hass, _THERMOSTAT).name is None


async def test_null_goes_back_to_the_integrations_name(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test null as the name clears the name set on the entity."""
    preview = await call(
        _NAME, hass_admin_user, renames=[{"entity_id": _THERMOSTAT, "name": None}]
    )

    row = _row(preview.data, _THERMOSTAT)
    assert row["name"] is None
    assert row["shown"] == "Thermostat"


async def test_only_the_own_part_asked_for_is_no_change(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the entity's own name as the integration gives it changes nothing."""
    result = await call(
        _NAME,
        hass_admin_user,
        renames=[{"entity_id": _HUMIDITY, "name": "Humidity"}],
    )

    assert result.data["action"] == "nothing_to_change"
    assert result.data["unchanged"]["entity_ids"] == [_HUMIDITY]


async def test_a_rule_names_the_entities_of_an_area(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a rule fills its placeholders for every entity of the area."""
    rule = {
        "entities": {"area": "kitchen", "domain": "sensor"},
        "name_format": "{device}: {what} ({floor}, {area}, {domain})",
    }

    result = await call(_NAME, hass_admin_user, rule=rule, confirm=True)

    assert result.data["action"] == "renamed"
    assert _entry(hass, _TEMPERATURE).name == (
        "Temperature (Ground floor, Kitchen, sensor)"
    )
    assert _entry(hass, _HUMIDITY).name == "Humidity (Ground floor, Kitchen, sensor)"
    # Not in the kitchen, so not touched.
    assert _entry(hass, _LAMP).name is None

    again = await call(_NAME, hass_admin_user, rule=rule)

    assert again.data["action"] == "nothing_to_change"
    assert again.data["unchanged"]["entity_ids"] == [_HUMIDITY, _TEMPERATURE]
    assert "Nothing was changed" in again.data["note"]


async def test_a_rule_finds_a_device_by_its_name(
    call: CallTool, hass_admin_user: MockUser, caplog: pytest.LogCaptureFixture
) -> None:
    """Test a rule naming a device by its name finds it, without a warning.

    Not an ID: every device is looked at for its name, the way Home
    Assistant asks for now. No deprecation of its registry is reported.
    """
    result = await call(
        _NAME,
        hass_admin_user,
        rule={"entities": {"device": "kitchen sensor"}, "name_format": "{area} {what}"},
    )

    assert {row["entity_id"] for row in result.data["renames"]} == {
        _TEMPERATURE,
        _HUMIDITY,
    }
    assert "Detected that custom integration" not in caplog.text


async def test_a_rule_skips_what_has_no_area(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an entity without the area its format uses is skipped, with why."""
    result = await call(
        _NAME,
        hass_admin_user,
        rule={"entities": {"domain": "sensor"}, "name_format": "{area} {what}"},
    )

    skipped = {row["entity_id"]: row["why"] for row in result.data["skipped"]}
    assert skipped == {_THERMOSTAT: "It has no area."}
    assert {row["entity_id"] for row in result.data["renames"]} == {
        _TEMPERATURE,
        _HUMIDITY,
    }


async def test_a_rule_with_an_unknown_placeholder_is_refused(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a placeholder that is not one is refused, with the ones there are."""
    result = await call(
        _NAME,
        hass_admin_user,
        rule={"entities": {"domain": "light"}, "name_format": "{room} {what}"},
    )

    assert result.error
    assert "room" in result.data["error"]
    assert "{area}" not in result.data["error"]
    assert "area" in result.data["error"]


async def test_a_rule_with_the_area_warns_with_the_guides_reason(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a rule putting the area in the name warns, and still renames."""
    rule = {"entities": {"area": "kitchen"}, "name_format": "{area} {what}"}

    preview = await call(_NAME, hass_admin_user, rule=rule)

    assert preview.data["action"] == "nothing_changed"
    assert "confirm" in preview.data
    warning = next(
        warning for warning in preview.data["warnings"] if "the area" in warning
    )
    assert _TEMPERATURE in warning
    assert _HUMIDITY in warning
    assert NAMING_GUIDE_WHY in warning
    assert "area (Kitchen)" in _row(preview.data, _TEMPERATURE)["notes"][-1]

    result = await call(
        _NAME, hass_admin_user, rule=rule, confirm=preview.data["confirm"]
    )

    assert result.data["action"] == "renamed"
    assert _entry(hass, _TEMPERATURE).name == "Kitchen Temperature"


async def test_a_name_with_the_area_of_an_entity_without_a_device_warns(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the area of the entity itself counts, in any case."""
    result = await call(
        _NAME,
        hass_admin_user,
        renames=[{"entity_id": _LAMP, "name": "living room lamp"}],
    )

    assert "area (Living room)" in _row(result.data, _LAMP)["notes"][0]
    assert any("the area" in warning for warning in result.data["warnings"])


async def test_a_name_with_the_device_name_further_on_warns(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a device name that is not in front, so stays in the name, warns."""
    result = await call(
        _NAME,
        hass_admin_user,
        renames=[{"entity_id": _TEMPERATURE, "name": "Warmth of Kitchen sensor"}],
    )

    notes = _row(result.data, _TEMPERATURE)["notes"]
    assert any("device name (Kitchen sensor)" in note for note in notes)
    assert any("the device name" in warning for warning in result.data["warnings"])


async def test_a_name_without_area_or_device_gets_no_warning(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a word that only starts like the area is no warning, nor is the device in front."""
    result = await call(
        _NAME,
        hass_admin_user,
        renames=[
            {"entity_id": _TEMPERATURE, "name": "Kitchen sensor Kitchenette warmth"},
            {"entity_id": _LAMP, "name": "Reading lamp"},
        ],
    )

    assert "warnings" not in result.data
    assert "notes" not in _row(result.data, _LAMP)


def test_the_warning_quotes_the_naming_guide() -> None:
    """Test the reason the warning gives is the naming guide's, word for word."""
    topic = load_guide().topics["naming"]

    assert any(line.get("why") == NAMING_GUIDE_WHY for line in topic.lines)


async def test_entity_ids_too_derives_unique_ids(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test entity_ids_too gives each the ID its name makes, never one twice."""
    result = await call(
        _NAME,
        hass_admin_user,
        rule={
            "entities": {"entity_id": "sensor.kitchen_*"},
            "name_format": "{device} Climate",
        },
        entity_ids_too=True,
    )

    assert result.data["action"] == "nothing_changed"
    assert {row["new_entity_id"] for row in result.data["renames"]} == {
        "sensor.kitchen_sensor_climate",
        "sensor.kitchen_sensor_climate_2",
    }
    assert any("same name" in warning for warning in result.data["warnings"])

    confirmed = await call(
        _NAME,
        hass_admin_user,
        rule={
            "entities": {"entity_id": "sensor.kitchen_*"},
            "name_format": "{device} Climate",
        },
        entity_ids_too=True,
        confirm=result.data["confirm"],
    )

    assert confirmed.data["action"] == "renamed"
    assert er.async_get(hass).async_get("sensor.kitchen_sensor_climate") is not None
    assert er.async_get(hass).async_get("sensor.kitchen_sensor_climate_2") is not None
    assert er.async_get(hass).async_get(_TEMPERATURE) is None


async def test_the_preview_lists_what_follows_and_what_breaks(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an entity ID change lists the UI places to update, and YAML that breaks."""
    automations = _automations(hass)

    result = await call(
        _NAME,
        hass_admin_user,
        renames=[{"entity_id": _LAMP, "new_entity_id": "light.reading_lamp"}],
    )

    references = _row(result.data, _LAMP)["references"]
    assert [place["id"] for place in references["spook_updates"]] == [
        "automation.lamp_with_the_door"
    ]
    by_hand = references["breaks"][0]
    assert by_hand["id"] == "automation.by_hand"
    assert "configuration.yaml" in by_hand["where"]
    assert "entity_registry" in {row["kind"] for row in references["follows"]}
    assert result.data["not_looked_at"]
    assert _automations(hass) == automations


async def test_confirm_renames_and_updates_the_ui_automation(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the confirm renames the entity ID, and swaps it where Spook may."""
    await async_setup_entity_renames(hass)
    before = _text(hass, "configuration.yaml")
    renames = [
        {
            "entity_id": _LAMP,
            "name": "Reading lamp",
            "new_entity_id": "light.reading_lamp",
        }
    ]

    result = await call(_NAME, hass_admin_user, renames=renames, confirm=True)
    await hass.async_block_till_done()

    assert result.data["action"] == "renamed"
    assert result.data["renamed"] == [
        {
            "entity_id": "light.reading_lamp",
            "old_entity_id": _LAMP,
            "status": "renamed",
            "shown": "Reading lamp",
        }
    ]
    assert er.async_get(hass).async_get(_LAMP) is None
    assert _entry(hass, "light.reading_lamp").name == "Reading lamp"

    places = result.data["references"][0]["places"]
    assert {(place["id"], place["status"]) for place in places} >= {
        ("automation.lamp_with_the_door", "changed"),
        ("automation.by_hand", "left_alone"),
    }
    assert _automations(hass)[0]["actions"][0]["target"] == {
        "entity_id": "light.reading_lamp"
    }
    # Hand-written YAML is never touched.
    assert _text(hass, "configuration.yaml") == before
    # The rename log picks it up from the registry, as any rename.
    rename = async_get_entity_renames(hass).async_renamed_to(_LAMP)
    assert rename is not None
    assert rename.entity_id == "light.reading_lamp"

    again = await call(
        _NAME,
        hass_admin_user,
        renames=[{"entity_id": "light.reading_lamp", "name": "Reading lamp"}],
    )
    assert again.data["action"] == "nothing_to_change"


@pytest.mark.parametrize(
    ("new_entity_id", "says"),
    [
        (_HUMIDITY, "taken"),
        ("switch.lamp", "another domain"),
        ("light.Lamp Two", "not an entity ID"),
    ],
)
async def test_a_new_entity_id_that_cannot_be_had_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    new_entity_id: str,
    says: str,
) -> None:
    """Test an entity ID that is taken, in another domain or not valid is refused."""
    entity_id = _TEMPERATURE if new_entity_id == _HUMIDITY else _LAMP

    result = await call(
        _NAME,
        hass_admin_user,
        renames=[{"entity_id": entity_id, "new_entity_id": new_entity_id}],
        confirm=True,
    )

    assert result.error
    assert says in result.data["error"]
    assert er.async_get(hass).async_get(entity_id) is not None


async def test_two_entities_to_one_entity_id_is_refused(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test two entities asked to become the same entity ID is refused."""
    result = await call(
        _NAME,
        hass_admin_user,
        renames=[
            {"entity_id": _TEMPERATURE, "new_entity_id": "sensor.climate"},
            {"entity_id": _HUMIDITY, "new_entity_id": "sensor.climate"},
        ],
    )

    assert result.error
    assert "Two entities" in result.data["error"]


async def test_an_unknown_entity_is_refused(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an entity that is not there is refused."""
    result = await call(
        _NAME, hass_admin_user, renames=[{"entity_id": "light.gone", "name": "Gone"}]
    )

    assert result.error
    assert "There is no entity light.gone" in result.data["error"]


async def test_an_entity_without_a_unique_id_is_refused(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an entity only in the state machine cannot be renamed, and says why."""
    result = await call(
        _NAME, hass_admin_user, renames=[{"entity_id": _YAML_ONLY, "name": "Other"}]
    )

    assert result.error
    assert "no unique ID" in result.data["error"]


async def test_a_change_after_the_preview_refuses_the_confirm(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a confirm is refused when an entity changed since the preview."""
    renames = [{"entity_id": _LAMP, "name": "Reading lamp"}]
    preview = await call(_NAME, hass_admin_user, renames=renames)

    er.async_get(hass).async_update_entity(_LAMP, name="Somebody else's name")
    result = await call(
        _NAME, hass_admin_user, renames=renames, confirm=preview.data["confirm"]
    )

    assert result.error
    assert "not what the preview" in result.data["error"]
    assert _entry(hass, _LAMP).name == "Somebody else's name"


async def test_more_than_one_call_takes_is_counted(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a plan above the limit plans the first ones, and counts the rest."""
    with patch.object(rename_entities, "_MAX_RENAMES", 1):
        result = await call(
            _NAME,
            hass_admin_user,
            rule={"entities": {"area": "Kitchen"}, "name_format": "{device} {what}!"},
        )

    assert len(result.data["renames"]) == 1
    assert result.data["left_for_next_call"] == 1
    assert "confirm" in result.data


async def test_a_list_and_a_rule_at_once_is_refused(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a list and a rule in one call is refused: one or the other."""
    result = await call(
        _NAME,
        hass_admin_user,
        renames=[{"entity_id": _LAMP, "name": "Reading lamp"}],
        rule={"entities": {"domain": "light"}, "name_format": "{area} {what}"},
    )

    assert result.error
    assert "one of the two" in result.data["error"]


async def test_a_list_cut_of_a_later_rename_gets_no_token(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a cut list gets no token, whichever rename it belongs to.

    The temperature sensor follows in two places, more than a limit of
    one lists, but has nothing to write. The lamp after it has two UI
    automations to update, and a preview showing one of them is no
    preview to confirm.
    """
    hass.states.async_set(_TEMPERATURE, "21", {"device_class": "temperature"})
    kitchen = ar.async_get(hass).async_get_area_by_name("Kitchen")
    assert kitchen is not None
    ar.async_get(hass).async_update(kitchen.id, temperature_entity_id=_TEMPERATURE)
    await _async_add_automations(
        hass,
        {
            "id": "1700000000001",
            "alias": "Lamp at night",
            "triggers": [{"trigger": "state", "entity_id": "binary_sensor.dark"}],
            "actions": [{"action": "light.turn_on", "target": {"entity_id": _LAMP}}],
        },
    )

    result = await call(
        _NAME,
        hass_admin_user,
        renames=[
            {"entity_id": _TEMPERATURE, "new_entity_id": "sensor.kitchen_temperature"},
            {"entity_id": _LAMP, "new_entity_id": "light.reading_lamp"},
        ],
        limit=1,
    )

    # More than the limit of one lists, for both.
    temperature = _row(result.data, _TEMPERATURE)["references"]["totals"]
    lamp = _row(result.data, _LAMP)["references"]["totals"]
    assert temperature["follows"] > 1
    assert temperature["spook_updates"] + temperature["breaks"] == 0
    assert lamp["spook_updates"] > 1
    assert "confirm" not in result.data
    assert "a list of 1 does not show" in result.data["next"]


async def test_a_script_run_as_an_action_keeps_its_entity_id_reference(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a place running the script still gets its entity ID swapped.

    Running the script as an action follows the rename, a condition on its
    entity ID does not. One automation doing both is not left out for it.
    """
    er.async_get(hass).async_get_or_create(
        "script", "script", "wake_up", suggested_object_id="wake_up"
    )
    await _async_add_automations(
        hass,
        {
            "id": "1700000000002",
            "alias": "Wake up",
            "triggers": [{"trigger": "state", "entity_id": "binary_sensor.alarm"}],
            "conditions": [
                {"condition": "state", "entity_id": "script.wake_up", "state": "off"}
            ],
            "actions": [{"action": "script.wake_up"}],
        },
    )
    renames = [{"entity_id": "script.wake_up", "new_entity_id": "script.good_morning"}]

    preview = await call(_NAME, hass_admin_user, renames=renames)

    references = _row(preview.data, "script.wake_up")["references"]
    assert [place["id"] for place in references["spook_updates"]] == [
        "automation.wake_up"
    ]

    await call(_NAME, hass_admin_user, renames=renames, confirm=True)

    [wake_up] = [item for item in _automations(hass) if item["alias"] == "Wake up"]
    assert wake_up["conditions"][0]["entity_id"] == "script.good_morning"
    # The action is named after the script's own ID, which stays.
    assert wake_up["actions"] == [{"action": "script.wake_up"}]


async def test_an_automation_renamed_along_still_gets_its_reference_swapped(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the automation naming a renamed light, renamed in the same batch.

    It was shown under its old entity ID, and is found under its new one
    once both are renamed.
    """
    renames = [
        {"entity_id": _LAMP, "new_entity_id": "light.reading_lamp"},
        {
            "entity_id": "automation.lamp_with_the_door",
            "new_entity_id": "automation.door_lamp",
        },
    ]

    result = await call(_NAME, hass_admin_user, renames=renames, confirm=True)

    assert result.data["action"] == "renamed"
    assert _automations(hass)[0]["actions"][0]["target"] == {
        "entity_id": "light.reading_lamp"
    }
