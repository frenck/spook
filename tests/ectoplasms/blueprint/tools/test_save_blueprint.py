"""Tests for the spook__save_blueprint tool."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import json
from typing import TYPE_CHECKING

from homeassistant.util.yaml import parse_yaml

from .conftest import (
    IMPORTED,
    IMPORTED_FROM,
    IMPORTED_PATH,
    MOTION_LIGHT,
    MOTION_LIGHT_PATH,
    blueprint_file,
    call,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

_SAVE = "spook__save_blueprint"

_NEW = """\
blueprint:
  name: Door chime
  author: Frenck
  domain: automation
  input:
    door:
      name: Door
triggers:
  - trigger: state
    entity_id: !input door
    to: "on"
actions:
  - action: persistent_notification.create
    data:
      message: Ding dong
"""

# The same motion light, now waiting a minute less by default.
_MOTION_LIGHT_CHANGED = MOTION_LIGHT.replace("default: 120", "default: 60")


async def test_save_a_new_blueprint(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a new blueprint is written under its author, and Home Assistant has it."""
    result = await call(hass, _SAVE, hass_admin_user, yaml=_NEW)

    assert not result.error, result.data
    assert result.data["action"] == "created"
    assert result.data["domain"] == "automation"
    assert result.data["path"] == "frenck/door_chime.yaml"

    file = blueprint_file(hass, "automation", "frenck/door_chime.yaml")
    assert parse_yaml(file.read_text(encoding="utf-8")) == parse_yaml(_NEW)

    # Home Assistant reads it like any other blueprint.
    blueprints = hass.data["blueprint"]["automation"]
    blueprint = await blueprints.async_get_blueprint("frenck/door_chime.yaml")
    assert blueprint.name == "Door chime"


async def test_save_a_mapping_with_inputs(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a blueprint handed over as JSON gets its inputs as YAML tags."""
    result = await call(
        hass,
        _SAVE,
        hass_admin_user,
        path="spook/chime",
        blueprint={
            "blueprint": {
                "name": "Chime",
                "domain": "script",
                "input": {"message": {"name": "Message"}},
            },
            "sequence": [
                {
                    "action": "persistent_notification.create",
                    "data": {"message": "!input message"},
                }
            ],
        },
    )

    assert not result.error, result.data
    assert result.data["path"] == "spook/chime.yaml"
    written = blueprint_file(hass, "script", "spook/chime.yaml").read_text(
        encoding="utf-8"
    )
    assert "message: !input message" in written


async def test_saving_the_same_again_writes_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a blueprint the file holds already is not written again."""
    result = await call(hass, _SAVE, hass_admin_user, yaml=MOTION_LIGHT)

    assert not result.error, result.data
    assert result.data["action"] == "unchanged"
    assert result.data["path"] == MOTION_LIGHT_PATH
    assert (
        blueprint_file(hass, "automation", MOTION_LIGHT_PATH).read_text(
            encoding="utf-8"
        )
        == MOTION_LIGHT
    )


async def test_saving_over_one_is_refused_without_overwrite(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a blueprint that is there already stays, and its users are counted."""
    result = await call(hass, _SAVE, hass_admin_user, yaml=_MOTION_LIGHT_CHANGED)

    assert result.error
    assert MOTION_LIGHT_PATH in result.data["error"]
    assert "used by 2 automations" in result.data["error"]
    assert "overwrite" in result.data["error"]
    assert (
        blueprint_file(hass, "automation", MOTION_LIGHT_PATH).read_text(
            encoding="utf-8"
        )
        == MOTION_LIGHT
    )


async def test_overwrite_previews_then_saves_once_confirmed(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test saving over one lists what changes with it, and saves on the token."""
    file = blueprint_file(hass, "automation", MOTION_LIGHT_PATH)

    preview = await call(
        hass, _SAVE, hass_admin_user, yaml=_MOTION_LIGHT_CHANGED, overwrite=True
    )

    assert not preview.error, preview.data
    assert preview.data["action"] == "nothing_saved"
    assert [user["entity_id"] for user in preview.data["used_by"]] == [
        "automation.hand_written_motion_light",
        "automation.kitchen_motion_light",
    ]
    assert preview.data["used_by"][1]["name"] == "Kitchen motion light"
    assert "imported_from" not in preview.data
    assert file.read_text(encoding="utf-8") == MOTION_LIGHT

    # A token of another preview saves nothing.
    refused = await call(
        hass,
        _SAVE,
        hass_admin_user,
        yaml=_MOTION_LIGHT_CHANGED,
        overwrite=True,
        confirm="0123456789ab",
    )
    assert refused.error
    assert file.read_text(encoding="utf-8") == MOTION_LIGHT

    saved = await call(
        hass,
        _SAVE,
        hass_admin_user,
        yaml=_MOTION_LIGHT_CHANGED,
        overwrite=True,
        confirm=preview.data["confirm"],
    )

    assert not saved.error, saved.data
    assert saved.data["action"] == "changed"
    assert saved.data["before"] == MOTION_LIGHT
    assert "default: 60" in file.read_text(encoding="utf-8")

    # Home Assistant runs the new version for what is made from it.
    blueprints = hass.data["blueprint"]["automation"]
    blueprint = await blueprints.async_get_blueprint(MOTION_LIGHT_PATH)
    assert blueprint.inputs["wait_time"]["default"] == 60  # noqa: PLR2004


async def test_overwrite_answers_are_what_the_mcp_server_can_send(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the preview and the save over it go out as JSON without help.

    Home Assistant's MCP server dumps a tool's answer with a plain
    `json.dumps`, no encoder: anything else fails the whole call. Given as
    YAML and as a mapping with inputs, which become YAML tags on the way in.
    """
    as_mapping = {
        "blueprint": {
            "name": "Motion light",
            "author": "Frenck",
            "domain": "automation",
            "input": {
                "motion_entity": {"name": "Motion sensor"},
                "light_target": {"name": "Light"},
                "wait_time": {"name": "Wait time", "default": 30},
            },
        },
        "triggers": [
            {"trigger": "state", "entity_id": "!input motion_entity", "to": "on"}
        ],
        "actions": [
            {"action": "light.turn_on", "target": {"entity_id": "!input light_target"}}
        ],
    }

    for given in ({"yaml": _MOTION_LIGHT_CHANGED}, {"blueprint": as_mapping}):
        preview = await call(hass, _SAVE, hass_admin_user, overwrite=True, **given)
        assert preview.data["action"] == "nothing_saved", preview.data
        json.dumps(preview.data, ensure_ascii=False)

        saved = await call(
            hass,
            _SAVE,
            hass_admin_user,
            overwrite=True,
            confirm=preview.data["confirm"],
            **given,
        )
        assert saved.data["action"] == "changed", saved.data
        json.dumps(saved.data, ensure_ascii=False)


async def test_overwrite_refuses_a_token_once_the_file_changed(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a confirm only saves over the file the person saw."""
    preview = await call(
        hass, _SAVE, hass_admin_user, yaml=_MOTION_LIGHT_CHANGED, overwrite=True
    )
    file = blueprint_file(hass, "automation", MOTION_LIGHT_PATH)
    edited = MOTION_LIGHT.replace("mode: restart", "mode: queued")
    file.write_text(edited, encoding="utf-8")

    result = await call(
        hass,
        _SAVE,
        hass_admin_user,
        yaml=_MOTION_LIGHT_CHANGED,
        overwrite=True,
        confirm=preview.data["confirm"],
    )

    assert result.error
    assert file.read_text(encoding="utf-8") == edited


async def test_overwrite_of_an_imported_one_says_where_it_came_from(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the preview names the source of a blueprint imported from elsewhere."""
    result = await call(
        hass,
        _SAVE,
        hass_admin_user,
        yaml=IMPORTED.replace("Message", "What to say"),
        path=IMPORTED_PATH,
        overwrite=True,
    )

    assert not result.error, result.data
    assert result.data["imported_from"] == IMPORTED_FROM
    assert IMPORTED_FROM in result.data["next"]
    assert [user["entity_id"] for user in result.data["used_by"]] == [
        "script.notify_me"
    ]

    refused = await call(
        hass,
        _SAVE,
        hass_admin_user,
        yaml=IMPORTED.replace("Message", "What to say"),
        path=IMPORTED_PATH,
    )
    assert refused.error
    assert IMPORTED_FROM in refused.data["error"]


async def test_a_path_out_of_the_blueprint_folder_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test nothing is written outside the blueprint folder."""
    for path in (
        "../escaped.yaml",
        "frenck/../../escaped.yaml",
        "/tmp/escaped.yaml",  # noqa: S108
        "../../configuration.yaml",
    ):
        result = await call(hass, _SAVE, hass_admin_user, yaml=_NEW, path=path)

        assert result.error, path
        assert "not" in result.data["error"]
        assert "Nothing was saved" in result.data["error"]

    assert not blueprint_file(hass, "automation", "../escaped.yaml").exists()
    assert not blueprint_file(hass, "", "escaped.yaml").exists()


async def test_an_invalid_blueprint_is_refused_with_why(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test what the blueprint schema does not take is not saved, with its error."""
    without_name = _NEW.replace("  name: Door chime\n", "")
    result = await call(hass, _SAVE, hass_admin_user, yaml=without_name, path="x")

    assert result.error
    assert "does not take this blueprint" in result.data["error"]
    assert "name" in result.data["error"]
    assert not blueprint_file(hass, "automation", "x.yaml").exists()

    # An input used but never defined is the blueprint's own error too.
    undefined = _NEW.replace("entity_id: !input door", "entity_id: !input window")
    result = await call(hass, _SAVE, hass_admin_user, yaml=undefined, path="x")

    assert result.error
    assert "Missing input definition for window" in result.data["error"]
    assert not blueprint_file(hass, "automation", "x.yaml").exists()


async def test_saving_needs_a_signed_in_administrator(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test nothing is written for anyone else."""
    for user in (None, hass_read_only_user):
        result = await call(hass, _SAVE, user, yaml=_NEW)
        assert result.error

    assert not blueprint_file(hass, "automation", "frenck/door_chime.yaml").exists()


async def test_one_without_an_author_goes_in_spooks_folder(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a blueprint without an author and a path lands under spook/."""
    result = await call(
        hass, _SAVE, hass_admin_user, yaml=_NEW.replace("  author: Frenck\n", "")
    )

    assert not result.error, result.data
    assert result.data["path"] == "spook/door_chime.yaml"
    assert blueprint_file(hass, "automation", "spook/door_chime.yaml").exists()
