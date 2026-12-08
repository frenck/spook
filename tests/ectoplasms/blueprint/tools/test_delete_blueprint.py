"""Tests for the spook__delete_blueprint tool."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING

from homeassistant.util.yaml import dump

from custom_components.spook.writing.blueprint_writing import users

from .conftest import (
    IMPORTED_PATH,
    MOTION_LIGHT_PATH,
    UNUSED,
    UNUSED_PATH,
    blueprint_file,
    call,
    editor_file,
    write_blueprint,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

_DELETE = "spook__delete_blueprint"
_SAVE = "spook__save_blueprint"


async def test_delete_is_refused_while_in_use(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a blueprint something is made from stays, naming what uses it."""
    result = await call(
        hass, _DELETE, hass_admin_user, domain="automation", path=MOTION_LIGHT_PATH
    )

    assert result.error
    assert "automation.kitchen_motion_light" in result.data["error"]
    assert "automation.hand_written_motion_light" in result.data["error"]
    assert blueprint_file(hass, "automation", MOTION_LIGHT_PATH).exists()

    result = await call(
        hass, _DELETE, hass_admin_user, domain="script", path=IMPORTED_PATH
    )

    assert result.error
    assert "script.notify_me" in result.data["error"]
    assert blueprint_file(hass, "script", IMPORTED_PATH).exists()


async def test_delete_is_refused_for_a_path_written_another_way(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test one that writes the path another way holds a delete back too.

    Home Assistant finds the same file for it, but compares the path as
    written, so it would let the blueprint go.
    """
    saved = await call(
        hass,
        "spook__save_config",
        hass_admin_user,
        kind="automation",
        config={
            "alias": "Attic light",
            "use_blueprint": {
                "path": f"./{UNUSED_PATH}",
                "input": {
                    "motion_entity": "binary_sensor.attic",
                    "light_target": "light.attic",
                },
            },
        },
        save_anyway=True,
    )
    assert not saved.error, saved.data
    assert hass.states.get("automation.attic_light").state == "on"

    result = await call(
        hass, _DELETE, hass_admin_user, domain="automation", path=UNUSED_PATH
    )

    assert result.error
    assert (
        f"automation.attic_light (written as ./{UNUSED_PATH})" in result.data["error"]
    )
    assert blueprint_file(hass, "automation", UNUSED_PATH).exists()

    overwrite = await call(
        hass,
        _SAVE,
        hass_admin_user,
        yaml=UNUSED.replace("default: 120", "default: 60"),
        path=UNUSED_PATH,
        overwrite=True,
    )
    assert overwrite.data["used_by"] == [
        {
            "entity_id": "automation.attic_light",
            "name": "Attic light",
            "written_as": f"./{UNUSED_PATH}",
        }
    ]


def _made_from(alias: str, path: str) -> dict:
    """Return an automation made from the blueprint at this path."""
    return {
        "id": alias.lower().replace(" ", "_"),
        "alias": alias,
        "use_blueprint": {
            "path": path,
            "input": {
                "motion_entity": "binary_sensor.attic",
                "light_target": "light.attic",
            },
        },
    }


def _add_automations(hass: HomeAssistant, *automations: dict) -> None:
    """Add automations to automations.yaml, the way a person edits it."""
    file = Path(hass.config.path("automations.yaml"))
    existing = editor_file(hass, "automations.yaml")
    file.write_text(dump([*existing, *automations]), encoding="utf-8")


async def test_users_are_found_by_the_file_home_assistant_opens(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a user is found by the file, and one outside the folder is none.

    The whole path of the file in the blueprint folder loads the same
    blueprint. One with .. in it Home Assistant does not load, but it still
    points at the file, and Home Assistant counts one that failed to load
    as a user. One outside the folder is never this blueprint.
    """
    outside = Path(hass.config.path("elsewhere", "unused.yaml"))
    write_blueprint(hass, "automation", f"../../elsewhere/{outside.name}", UNUSED)
    whole_path = str(blueprint_file(hass, "automation", UNUSED_PATH))

    _add_automations(
        hass,
        _made_from("Whole path", whole_path),
        _made_from("Up and back", f"frenck/../{UNUSED_PATH}"),
        _made_from("Outside", str(outside)),
    )
    await hass.services.async_call("automation", "reload", blocking=True)
    assert hass.states.get("automation.whole_path").state == "on"
    assert hass.states.get("automation.up_and_back").state == "unavailable"
    assert hass.states.get("automation.outside").state == "unavailable"

    assert users(hass, "automation", UNUSED_PATH) == [
        {
            "entity_id": "automation.up_and_back",
            "name": "Up and back",
            "written_as": f"frenck/../{UNUSED_PATH}",
        },
        {
            "entity_id": "automation.whole_path",
            "name": "Whole path",
            "written_as": whole_path,
        },
    ]

    result = await call(
        hass, _DELETE, hass_admin_user, domain="automation", path=UNUSED_PATH
    )
    assert result.error
    assert "automation.whole_path" in result.data["error"]
    assert "automation.up_and_back" in result.data["error"]
    assert "automation.outside" not in result.data["error"]


async def test_delete_previews_then_deletes_once_confirmed(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the first call deletes nothing, and the token deletes it."""
    file = blueprint_file(hass, "automation", UNUSED_PATH)

    preview = await call(
        hass, _DELETE, hass_admin_user, domain="automation", path=UNUSED_PATH
    )

    assert not preview.error, preview.data
    assert preview.data["action"] == "nothing_deleted"
    assert preview.data["name"] == "Unused light"
    assert preview.data["used_by"] == []
    assert file.exists()

    refused = await call(
        hass,
        _DELETE,
        hass_admin_user,
        domain="automation",
        path=UNUSED_PATH,
        confirm="0123456789ab",
    )
    assert refused.error
    assert file.exists()

    deleted = await call(
        hass,
        _DELETE,
        hass_admin_user,
        domain="automation",
        path=UNUSED_PATH,
        confirm=preview.data["confirm"],
    )

    assert not deleted.error, deleted.data
    assert deleted.data["action"] == "deleted"
    assert deleted.data["before"] == UNUSED
    assert not file.exists()

    # Saved back, it is there again: that is the undo.
    restored = await call(
        hass, _SAVE, hass_admin_user, yaml=deleted.data["before"], path=UNUSED_PATH
    )
    assert not restored.error, restored.data
    assert file.exists()


async def test_delete_refuses_a_token_once_the_file_changed(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a confirm only deletes the file the person saw."""
    preview = await call(
        hass, _DELETE, hass_admin_user, domain="automation", path=UNUSED_PATH
    )
    file = blueprint_file(hass, "automation", UNUSED_PATH)
    file.write_text(UNUSED.replace("mode: restart", "mode: queued"), encoding="utf-8")

    result = await call(
        hass,
        _DELETE,
        hass_admin_user,
        domain="automation",
        path=UNUSED_PATH,
        confirm=preview.data["confirm"],
    )

    assert result.error
    assert file.exists()


async def test_delete_of_what_is_not_there_or_outside(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a missing blueprint, or a path out of the folder, deletes nothing."""
    result = await call(
        hass, _DELETE, hass_admin_user, domain="automation", path="nobody/none.yaml"
    )
    assert result.error
    assert "no blueprint" in result.data["error"]

    result = await call(
        hass,
        _DELETE,
        hass_admin_user,
        domain="automation",
        path="../../configuration.yaml",
    )
    assert result.error
    assert "not a path in the blueprint folder" in result.data["error"]
    assert (
        blueprint_file(hass, "automation", "") / "../../configuration.yaml"
    ).exists()


async def test_delete_needs_a_signed_in_administrator(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test nothing is deleted for anyone else."""
    for user in (None, hass_read_only_user):
        result = await call(
            hass,
            _DELETE,
            user,
            domain="automation",
            path=UNUSED_PATH,
            confirm="0123456789ab",
        )
        assert result.error

    assert blueprint_file(hass, "automation", UNUSED_PATH).exists()
