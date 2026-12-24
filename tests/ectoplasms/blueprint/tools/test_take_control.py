"""Tests for the spook__take_control tool."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING

from pathlib import Path

from homeassistant.components.automation import automations_with_blueprint
from homeassistant.components.script import scripts_with_blueprint
from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.core import Context
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.util.yaml import dump

from custom_components.spook.writing.config_writing import async_reload, kind_of
from custom_components.spook.writing.last_writes import LastWrite, Writer, last_write
from custom_components.spook.writing.managed_editor import AUTOMATIONS

from .conftest import (
    IMPORTED_PATH,
    MOTION_LIGHT,
    MOTION_LIGHT_PATH,
    UNUSED_PATH,
    call,
    editor_file,
    write_blueprint,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

_TAKE_CONTROL = "spook__take_control"

_KITCHEN = "automation.kitchen_motion_light"

# The motion light blueprint, with the kitchen's inputs filled in, and the
# default wait time, which the kitchen never set.
_KITCHEN_FILLED_IN = {
    "alias": "Kitchen motion light",
    "description": "Lights the kitchen when someone walks in.",
    "triggers": [
        {"trigger": "state", "entity_id": "binary_sensor.kitchen", "to": "on"}
    ],
    "actions": [
        {"action": "light.turn_on", "target": {"entity_id": "light.kitchen"}},
        {"delay": {"seconds": 120}},
        {"action": "light.turn_off", "target": {"entity_id": "light.kitchen"}},
    ],
    "mode": "restart",
}


def _stored(hass: HomeAssistant, key: str) -> dict:
    """Return the automation stored under this ID in automations.yaml."""
    return next(
        item for item in editor_file(hass, "automations.yaml") if item["id"] == key
    )


def _write_automations(hass: HomeAssistant, automations: list[dict]) -> None:
    """Write automations.yaml, the way a person edits it by hand."""
    Path(hass.config.path("automations.yaml")).write_text(
        dump(automations), encoding="utf-8"
    )


def _break_configuration(hass: HomeAssistant) -> None:
    """Put a YAML error in configuration.yaml, the way a typo does."""
    file = Path(hass.config.path("configuration.yaml"))
    file.write_text(file.read_text(encoding="utf-8") + "oops: [\n", encoding="utf-8")


async def test_take_control_previews_the_filled_in_config(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the first call shows the config with the inputs, and saves nothing."""
    before = _stored(hass, "1700000000000")

    result = await call(hass, _TAKE_CONTROL, hass_admin_user, entity_id=_KITCHEN)

    assert not result.error, result.data
    assert result.data["action"] == "nothing_saved"
    assert result.data["blueprint"] == MOTION_LIGHT_PATH
    assert result.data["id"] == "1700000000000"
    assert result.data["config"] == _KITCHEN_FILLED_IN
    assert list(result.data["config"])[:2] == ["alias", "description"]
    assert result.data["confirm"]
    assert _stored(hass, "1700000000000") == before


async def test_take_control_once_confirmed_keeps_id_and_name(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the confirm saves plain config under the same ID, and it runs."""
    unique_id = er.async_get(hass).async_get(_KITCHEN).unique_id
    opened = await AUTOMATIONS.async_open(hass, _KITCHEN)
    preview = await call(hass, _TAKE_CONTROL, hass_admin_user, entity_id=_KITCHEN)

    refused = await call(
        hass, _TAKE_CONTROL, hass_admin_user, entity_id=_KITCHEN, confirm="0123"
    )
    assert refused.error
    assert "use_blueprint" in _stored(hass, "1700000000000")

    result = await call(
        hass,
        _TAKE_CONTROL,
        hass_admin_user,
        entity_id=_KITCHEN,
        confirm=preview.data["confirm"],
    )

    assert not result.error, result.data
    assert result.data["action"] == "taken_control"
    assert result.data["loaded"] is True
    assert result.data["before"]["use_blueprint"]["path"] == MOTION_LIGHT_PATH

    # VS Code can tell that an agent did this.
    now = await AUTOMATIONS.async_open(hass, _KITCHEN)
    assert last_write(hass, now.revision) == LastWrite(Writer.AGENT, (opened.revision,))

    stored = _stored(hass, "1700000000000")
    assert stored == {"id": "1700000000000", **_KITCHEN_FILLED_IN}
    assert "use_blueprint" not in stored

    # The same entity, no longer made from the blueprint.
    assert er.async_get(hass).async_get(_KITCHEN).unique_id == unique_id
    state = hass.states.get(_KITCHEN)
    assert state is not None
    assert state.name == "Kitchen motion light"
    assert state.state == "on"

    # Home Assistant no longer counts it as made from the blueprint, so it
    # does not hold a delete of the blueprint back.
    assert automations_with_blueprint(hass, MOTION_LIGHT_PATH) == [
        "automation.hand_written_motion_light"
    ]

    # Done once, there is no blueprint left to take control from.
    again = await call(hass, _TAKE_CONTROL, hass_admin_user, entity_id=_KITCHEN)
    assert again.error
    assert "not made from a blueprint" in again.data["error"]


async def test_take_control_reads_the_blueprint_file_again(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a blueprint changed after the preview does not slip in.

    Home Assistant keeps a blueprint it read until a reload. Read from
    there, the confirm would save what the file no longer holds.
    """
    preview = await call(hass, _TAKE_CONTROL, hass_admin_user, entity_id=_KITCHEN)
    write_blueprint(
        hass,
        "automation",
        MOTION_LIGHT_PATH,
        MOTION_LIGHT.replace("default: 120", "default: 300"),
    )

    result = await call(
        hass,
        _TAKE_CONTROL,
        hass_admin_user,
        entity_id=_KITCHEN,
        confirm=preview.data["confirm"],
    )
    assert result.error
    assert "use_blueprint" in _stored(hass, "1700000000000")

    again = await call(hass, _TAKE_CONTROL, hass_admin_user, entity_id=_KITCHEN)
    assert again.data["config"]["actions"][1] == {"delay": {"seconds": 300}}


async def test_take_control_leaves_it_off(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test one turned off stays off, not even on for a moment.

    Made anew, Home Assistant would set it up on, the way initial_state
    says, over the off the person left it in. Whatever triggers on it
    turning on would run.
    """
    automations = editor_file(hass, "automations.yaml")
    automations[0]["initial_state"] = True
    _write_automations(hass, automations)
    await hass.services.async_call("automation", "reload", blocking=True)
    await hass.services.async_call(
        "automation", "turn_off", {"entity_id": _KITCHEN}, blocking=True
    )
    assert hass.states.get(_KITCHEN).state == "off"
    states: list[str] = []
    async_track_state_change_event(
        hass, _KITCHEN, lambda event: states.append(event.data["new_state"].state)
    )

    preview = await call(hass, _TAKE_CONTROL, hass_admin_user, entity_id=_KITCHEN)
    result = await call(
        hass,
        _TAKE_CONTROL,
        hass_admin_user,
        entity_id=_KITCHEN,
        confirm=preview.data["confirm"],
    )

    assert not result.error, result.data
    assert _stored(hass, "1700000000000")["initial_state"] is True
    assert automations_with_blueprint(hass, MOTION_LIGHT_PATH) == [
        "automation.hand_written_motion_light"
    ]
    assert hass.states.get(_KITCHEN).state == "off"
    assert "on" not in states


async def test_take_control_keeps_it_running_when_the_reload_fails(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a reload Home Assistant turns down leaves the running one be.

    A YAML error anywhere in the configuration stops the reload before it
    reads the automations. The one that ran before still runs.
    """
    component = hass.data[DATA_INSTANCES][AUTOMATION_DOMAIN]
    running = component.get_entity(_KITCHEN)
    preview = await call(hass, _TAKE_CONTROL, hass_admin_user, entity_id=_KITCHEN)
    _break_configuration(hass)

    result = await call(
        hass,
        _TAKE_CONTROL,
        hass_admin_user,
        entity_id=_KITCHEN,
        confirm=preview.data["confirm"],
    )

    assert not result.error, result.data
    assert result.data["loaded"] is False
    assert "reload failed" in result.data["load_error"]
    assert component.get_entity(_KITCHEN) is running
    assert hass.states.get(_KITCHEN).state == "on"


async def test_take_control_undone_follows_the_blueprint_again(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test saving before back makes it one made from the blueprint again.

    What it runs is the same either way, so Home Assistant would keep the
    plain one running, and let the blueprint it needs be deleted.
    """
    preview = await call(hass, _TAKE_CONTROL, hass_admin_user, entity_id=_KITCHEN)
    taken = await call(
        hass,
        _TAKE_CONTROL,
        hass_admin_user,
        entity_id=_KITCHEN,
        confirm=preview.data["confirm"],
    )

    undone = await call(
        hass,
        "spook__save_config",
        hass_admin_user,
        kind="automation",
        entity_id=_KITCHEN,
        config=taken.data["before"],
    )

    assert not undone.error, undone.data
    assert "use_blueprint" in _stored(hass, "1700000000000")
    assert _KITCHEN in automations_with_blueprint(hass, MOTION_LIGHT_PATH)
    assert hass.states.get(_KITCHEN).state == "on"

    refused = await call(
        hass,
        "spook__delete_blueprint",
        hass_admin_user,
        domain="automation",
        path=MOTION_LIGHT_PATH,
    )
    assert refused.error
    assert _KITCHEN in refused.data["error"]


async def test_moved_to_another_blueprint_follows_that_one(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test one moved to another blueprint that fills in the same counts for it.

    What it runs is the same either way, so Home Assistant would keep it
    running as made from the first one, and let the new one be deleted.
    """
    moved = {
        key: value
        for key, value in _stored(hass, "1700000000000").items()
        if key != "id"
    }
    moved["use_blueprint"]["path"] = UNUSED_PATH

    result = await call(
        hass,
        "spook__save_config",
        hass_admin_user,
        kind="automation",
        entity_id=_KITCHEN,
        config=moved,
    )

    assert not result.error, result.data
    assert automations_with_blueprint(hass, UNUSED_PATH) == [_KITCHEN]
    assert _KITCHEN not in automations_with_blueprint(hass, MOTION_LIGHT_PATH)


async def test_a_reload_without_what_was_saved_keeps_it_running(
    hass: HomeAssistant,
) -> None:
    """Test a reload not told what was saved leaves the rebuild to Home Assistant.

    A reference fix reloads like that. It moves nothing to another
    blueprint, and one made from a blueprint taken away would stop what
    it was running for nothing.
    """
    component = hass.data[DATA_INSTANCES][AUTOMATION_DOMAIN]
    running = component.get_entity(_KITCHEN)

    await async_reload(hass, kind_of(AUTOMATION_DOMAIN), "1700000000000", Context())

    assert component.get_entity(_KITCHEN) is running


async def test_a_reload_after_a_newer_save_leaves_it_be(
    hass: HomeAssistant,
) -> None:
    """Test what was saved no longer in the file is not put on what runs.

    The editor's lock is let go before the reload, so a newer save can land
    and load meanwhile. What runs is that newer one, made from the
    blueprint here, and it keeps counting as made from it.
    """
    plain = {"alias": "Kitchen motion light", **_KITCHEN_FILLED_IN}

    await async_reload(
        hass, kind_of(AUTOMATION_DOMAIN), "1700000000000", Context(), saved=plain
    )

    assert _KITCHEN in automations_with_blueprint(hass, MOTION_LIGHT_PATH)


async def test_take_control_of_a_script(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a script made from a blueprint gets its sequence, under its own key."""
    preview = await call(
        hass, _TAKE_CONTROL, hass_admin_user, entity_id="script.notify_me"
    )
    assert not preview.error, preview.data
    assert preview.data["blueprint"] == IMPORTED_PATH

    result = await call(
        hass,
        _TAKE_CONTROL,
        hass_admin_user,
        entity_id="script.notify_me",
        confirm=preview.data["confirm"],
    )

    assert not result.error, result.data
    assert result.data["loaded"] is True
    assert scripts_with_blueprint(hass, IMPORTED_PATH) == []
    assert editor_file(hass, "scripts.yaml")["notify_me"] == {
        "alias": "Notify me",
        "sequence": [
            {
                "action": "persistent_notification.create",
                "data": {"message": "Boo"},
            }
        ],
    }


async def test_take_control_leaves_hand_written_yaml_alone(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test one written by hand is refused, with where it is."""
    result = await call(
        hass,
        _TAKE_CONTROL,
        hass_admin_user,
        entity_id="automation.hand_written_motion_light",
    )

    assert result.error
    assert "hallway.yaml, line" in result.data["error"]


async def test_take_control_of_plain_config_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test one not made from a blueprint is refused, and stays as it is."""
    before = _stored(hass, "1700000000001")

    result = await call(
        hass, _TAKE_CONTROL, hass_admin_user, entity_id="automation.plain_automation"
    )

    assert result.error
    assert "not made from a blueprint" in result.data["error"]
    assert _stored(hass, "1700000000001") == before

    result = await call(hass, _TAKE_CONTROL, hass_admin_user, entity_id="light.kitchen")
    assert result.error
    assert "not an automation or script" in result.data["error"]


async def test_take_control_needs_a_signed_in_administrator(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test nothing is saved for anyone else."""
    for user in (None, hass_read_only_user):
        result = await call(
            hass, _TAKE_CONTROL, user, entity_id=_KITCHEN, confirm="0123456789ab"
        )
        assert result.error

    assert "use_blueprint" in _stored(hass, "1700000000000")
