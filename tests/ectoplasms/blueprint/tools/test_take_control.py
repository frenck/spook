"""Tests for the spook__take_control tool."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.automation import automations_with_blueprint
from homeassistant.components.script import scripts_with_blueprint
from homeassistant.helpers import entity_registry as er

from .conftest import IMPORTED_PATH, MOTION_LIGHT_PATH, call, editor_file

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
