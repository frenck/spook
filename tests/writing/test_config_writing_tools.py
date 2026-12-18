"""Tests for the tools that save and delete automations, scripts and scenes.

A configuration folder the way Home Assistant makes one: `configuration.yaml`
including the editor's three files, and one automation written by hand next
to them, in a package. Home Assistant loads it all, and reloads it from
there, so every save here is read back by Home Assistant itself.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from dataclasses import dataclass
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import probatio
from pytest_homeassistant.common import async_mock_service

from homeassistant.config import async_hass_config_yaml
from homeassistant.core import Context
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import (
    category_registry as cr,
    entity_registry as er,
    issue_registry as ir,
)
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component
from homeassistant.util.yaml import load_yaml

from custom_components.spook.writing import config_views
from custom_components.spook.writing import config_writing
from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN
from custom_components.spook.writing.lint_rules import RULES_BY_ID
import pytest
from tests.ectoplasms.homeassistant.tools.garden_hub import BrokenDashboard

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

_SAVE = "spook__save_config"
_DELETE = "spook__delete_config"

# How many of the linter's findings a save hands back in full.
_LINT_SHOWN = 10

_CONFIGURATION = """
homeassistant:
  packages:
    hallway: !include hallway.yaml
automation: !include automations.yaml
script: !include scripts.yaml
scene: !include scenes.yaml
"""

_HALLWAY = """
automation:
  - id: hallway_light
    alias: Hallway light
    triggers:
      - trigger: state
        entity_id: light.kitchen
    actions:
      - action: light.turn_on
        target:
          entity_id: light.kitchen
"""

_AUTOMATIONS = """
- id: "1700000000000"
  alias: Wake up
  triggers:
    - trigger: state
      entity_id: light.kitchen
      to: "on"
  actions:
    - action: script.morning
- id: "1700000000002"
  alias: Bedtime
  triggers:
    - trigger: state
      entity_id: light.kitchen
      to: "off"
  actions:
    - action: script.evening
"""

_SCRIPTS = """
morning:
  alias: Morning
  sequence:
    - action: light.turn_on
      target:
        entity_id: light.kitchen
evening:
  alias: Evening
  sequence:
    - action: light.turn_off
      target:
        entity_id: light.kitchen
"""

_SCENES = """
- id: "1700000000001"
  name: Evening
  entities:
    light.kitchen: "on"
- id: "1700000000003"
  name: Night
  entities:
    light.kitchen: "off"
"""

_NEW_AUTOMATION = {
    "alias": "Lights out",
    "description": "A draft of the tests.",
    "triggers": [{"trigger": "state", "entity_id": "light.kitchen", "to": "off"}],
    "actions": [{"action": "light.turn_off", "target": {"entity_id": "light.kitchen"}}],
}


@pytest.fixture
def hass_config_dir(tmp_path: Path) -> str:
    """Give each test a configuration folder of its own, to write in."""
    for name, contents in {
        "configuration.yaml": _CONFIGURATION,
        "hallway.yaml": _HALLWAY,
        "automations.yaml": _AUTOMATIONS,
        "scripts.yaml": _SCRIPTS,
        "scenes.yaml": _SCENES,
    }.items():
        (tmp_path / name).write_text(contents, encoding="utf-8")
    return str(tmp_path)


@pytest.fixture(autouse=True)
async def house(hass: HomeAssistant) -> None:
    """Load the configuration the way Home Assistant starts, and Spook's tools."""
    hass.states.async_set("light.kitchen", "off")
    for action in ("turn_on", "turn_off"):
        async_mock_service(hass, "light", action)
    config = await async_hass_config_yaml(hass)
    for domain in ("homeassistant", "automation", "script", "scene"):
        assert await async_setup_component(hass, domain, config)
    await hass.async_block_till_done()

    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


async def _call(
    hass: HomeAssistant, name: str, user: MockUser | None, **tool_args: Any
) -> ToolResult:
    """Call one of Spook's tools the way Home Assistant would."""
    offered = llm_tools.async_get_spook_tools(hass)
    tool = next(tool for tool in offered if tool.name == name)
    result = await tool.async_call(
        hass,
        ToolInput(tool_name=name, tool_args=tool_args),
        LLMContext(
            platform="test",
            context=None if user is None else Context(user_id=user.id),
            language="en",
            assistant="conversation",
            device_id=None,
        ),
    )
    await hass.async_block_till_done()
    return result


async def _delete(hass: HomeAssistant, user: MockUser, entity_id: str) -> ToolResult:
    """Delete the way a model does: list first, then confirm with its token."""
    listed = await _call(hass, _DELETE, user, entity_id=entity_id)
    if listed.error:
        return listed
    return await _call(
        hass, _DELETE, user, entity_id=entity_id, confirm=listed.data["confirm"]
    )


def _text(hass: HomeAssistant, name: str) -> str:
    """Return one of the files in the configuration folder, as written."""
    return Path(hass.config.path(name)).read_text(encoding="utf-8")


def _write(hass: HomeAssistant, name: str, contents: str) -> None:
    """Write one of the files in the configuration folder, the way a person does."""
    Path(hass.config.path(name)).write_text(contents, encoding="utf-8")


def _write_blueprint(hass: HomeAssistant, kind: str, contents: str) -> None:
    """Write a blueprint to the configuration folder, the way a person adds one."""
    blueprint = Path(hass.config.path("blueprints", kind, "frenck", "lamp.yaml"))
    blueprint.parent.mkdir(parents=True)
    blueprint.write_text(contents, encoding="utf-8")


def _stored(hass: HomeAssistant, name: str, key: str) -> Any:
    """Return the one stored under this key in one of the editor's files."""
    contents = _file(hass, name)
    if isinstance(contents, dict):
        return contents.get(key)
    return next((item for item in contents if item.get("id") == key), None)


def _file(hass: HomeAssistant, name: str) -> Any:
    """Return what one of the editor's files holds now."""
    return load_yaml(hass.config.path(name))


async def test_save_a_new_automation(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a new automation is written, reloaded and running."""
    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        config={**_NEW_AUTOMATION, "id": "picked_by_the_model"},
    )

    assert not result.error, result.data
    assert result.data["action"] == "created"
    assert result.data["loaded"] is True
    assert result.data["entity_id"] == "automation.lights_out"
    assert result.data["state"] == "on"
    assert "automations.yaml" in result.data["note"]

    # The ID is Spook's to pick, like the editor picks it.
    key = result.data["id"]
    assert key != "picked_by_the_model"
    saved = _file(hass, "automations.yaml")
    assert [item["id"] for item in saved] == ["1700000000000", "1700000000002", key]
    assert saved[2]["alias"] == "Lights out"


async def test_change_an_automation_keeps_its_id_and_entity_id(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a change replaces the configuration, and nothing is renamed."""
    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        entity_id="automation.wake_up",
        config={**_NEW_AUTOMATION, "alias": "Wake up gently", "id": "other"},
    )

    assert not result.error, result.data
    assert result.data["action"] == "changed"
    assert result.data["id"] == "1700000000000"
    assert result.data["entity_id"] == "automation.wake_up"
    assert result.data["loaded"] is True

    saved = _file(hass, "automations.yaml")
    assert [item["id"] for item in saved] == ["1700000000000", "1700000000002"]
    assert saved[0]["alias"] == "Wake up gently"
    assert hass.states.get("automation.wake_up").name == "Wake up gently"


async def test_saving_what_is_there_saves_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a save of the same configuration leaves the file alone."""
    before = _text(hass, "scripts.yaml")

    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="script",
        entity_id="script.morning",
        config=_file(hass, "scripts.yaml")["morning"],
    )

    assert result.data["action"] == "unchanged"
    assert _text(hass, "scripts.yaml") == before

    # Nothing changed, so there is no why to write down.
    assert "next" not in result.data


async def test_a_new_script_takes_its_id_from_its_alias(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a new script is stored by its alias, the way the editor does."""
    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="script",
        config={"alias": "Good night", "sequence": [{"delay": 1}]},
    )

    assert not result.error, result.data
    assert result.data["id"] == "good_night"
    assert result.data["entity_id"] == "script.good_night"
    assert "good_night" in _file(hass, "scripts.yaml")


async def test_a_new_script_by_a_taken_alias_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a new script never overwrites one with the same ID."""
    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="script",
        config={"alias": "Morning", "sequence": [{"delay": 1}]},
    )

    assert result.error
    assert "already" in result.data["error"]
    assert _file(hass, "scripts.yaml")["morning"]["sequence"][0]["action"] == (
        "light.turn_on"
    )


async def test_a_scene_is_saved(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test a scene is changed in scenes.yaml, and loaded."""
    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="scene",
        entity_id="scene.evening",
        config={"name": "Evening", "entities": {"light.kitchen": "off"}},
    )

    assert not result.error, result.data
    assert result.data["loaded"] is True
    assert _file(hass, "scenes.yaml")[0]["entities"] == {"light.kitchen": "off"}


async def test_what_home_assistant_does_not_take_is_not_saved(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test Home Assistant's own validation runs before anything is written."""
    before = _text(hass, "automations.yaml")

    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        config={
            "alias": "Broken",
            "description": "A draft of the tests.",
            "triggers": [{"trigger": "nope"}],
            "actions": [],
        },
    )

    assert result.error
    assert "does not take" in result.data["error"]
    assert _text(hass, "automations.yaml") == before


async def test_what_is_refused_for_what_a_rule_is_about_says_where_to_read(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a refusal the linter can explain names the topic of its rule."""
    before = _text(hass, "automations.yaml")

    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        config={
            "alias": "Never",
            "description": "A draft of the tests.",
            "triggers": [
                {
                    "trigger": "numeric_state",
                    "entity_id": "sensor.outside",
                    "above": 30,
                    "below": 10,
                }
            ],
            "actions": [],
        },
    )

    assert result.error
    assert "does not take" in result.data["error"]
    assert result.data["error"].endswith(
        "Read spook__best_practices for how to write this today: "
        f"topic {RULES_BY_ID['numeric_state_never'].topic} for numeric_state_never."
    )
    assert _text(hass, "automations.yaml") == before


async def test_what_is_refused_for_another_reason_sends_nowhere(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a refusal no rule is about stays what Home Assistant said."""
    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        config={
            "alias": "Broken",
            "description": "A draft of the tests.",
            "triggers": [{"trigger": "nope"}],
            "actions": [],
        },
    )

    assert result.error
    assert result.data["error"].endswith("Nothing was saved.")
    assert "spook__best_practices" not in result.data["error"]


async def test_what_is_refused_and_no_trigger_at_all_is_still_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a refusal comes back as one, however odd what was handed in."""
    before = _text(hass, "automations.yaml")

    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        config={
            "alias": "Odd",
            "description": "A draft of the tests.",
            "triggers": [
                {"trigger": ["state"]},
                {"trigger": "time_pattern", "minutes": "/5"},
            ],
            "actions": [{"action": "light.toggle"}],
        },
    )

    assert result.error
    assert "does not take" in result.data["error"]
    assert _text(hass, "automations.yaml") == before


async def test_what_is_refused_stays_refused_when_the_linter_fails(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test the refusal comes back without advice when the linter trips.

    The advice is extra. A draft Home Assistant refused can hold anything,
    and a rule that cannot read it must not turn the refusal into a crash.
    """
    before = _text(hass, "automations.yaml")

    def _trips(*_: Any) -> None:
        message = "A rule that cannot read this"
        raise TypeError(message)

    monkeypatch.setattr(
        "custom_components.spook.ectoplasms.homeassistant.tools.save_config.lint",
        _trips,
    )

    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        config={
            "alias": "Broken",
            "description": "A draft of the tests.",
            "triggers": [{"trigger": "nope"}],
            "actions": [],
        },
    )

    assert result.error
    assert "does not take" in result.data["error"]
    assert result.data["error"].endswith("Nothing was saved.")
    assert "could not lint the automation" in caplog.text
    assert _text(hass, "automations.yaml") == before


async def test_a_ghost_is_not_saved_unless_asked(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test Spook's check stops a save naming what does not exist."""
    ghostly = {
        **_NEW_AUTOMATION,
        "actions": [
            {"action": "light.turn_off", "target": {"entity_id": "light.kitchn"}}
        ],
    }

    result = await _call(
        hass, _SAVE, hass_admin_user, kind="automation", config=ghostly
    )

    assert result.error
    assert result.data["found"]["entities"][0]["entity_id"] == "light.kitchn"
    assert len(_file(hass, "automations.yaml")) == 2  # noqa: PLR2004

    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        config=ghostly,
        save_anyway=True,
    )

    assert not result.error, result.data
    assert result.data["found"]["entities"][0]["entity_id"] == "light.kitchn"
    assert "Saved anyway" in result.data["note"]
    assert len(_file(hass, "automations.yaml")) == 3  # noqa: PLR2004


_LAMP_BLUEPRINTS = {
    "automation": """
blueprint:
  name: Lamp off
  domain: automation
  input:
    lamp:
      selector:
        entity:
triggers:
  - trigger: state
    entity_id: light.kitchen
    to: "off"
actions:
  - action: light.turn_off
    target:
      entity_id: !input lamp
""",
    "script": """
blueprint:
  name: Lamp off
  domain: script
  input:
    lamp:
      selector:
        entity:
sequence:
  - action: light.turn_off
    target:
      entity_id: !input lamp
""",
}


@pytest.mark.parametrize("kind", ["automation", "script"])
async def test_a_ghost_in_blueprint_inputs_is_not_saved_unless_asked(
    hass: HomeAssistant, hass_admin_user: MockUser, kind: str
) -> None:
    """Test the check reads one made from a blueprint filled in.

    As written, it holds only the blueprint and its inputs: no steps that
    name anything. What is written to the file stays just that.
    """
    _write_blueprint(hass, kind, _LAMP_BLUEPRINTS[kind])
    config = {
        "alias": "Lamp off",
        "use_blueprint": {
            "path": "frenck/lamp.yaml",
            "input": {"lamp": "light.kitchn"},
        },
    }

    result = await _call(hass, _SAVE, hass_admin_user, kind=kind, config=config)

    assert result.error, result.data
    assert result.data["found"]["entities"][0]["entity_id"] == "light.kitchn"

    result = await _call(
        hass, _SAVE, hass_admin_user, kind=kind, config=config, save_anyway=True
    )

    assert not result.error, result.data
    stored = (
        _stored(hass, "scripts.yaml", "lamp_off")
        if kind == "script"
        else _file(hass, "automations.yaml")[-1]
    )
    assert stored["use_blueprint"] == config["use_blueprint"]
    assert "actions" not in stored
    assert "sequence" not in stored

    # The ghost it has already is not held against a change that leaves it.
    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind=kind,
        entity_id=f"{kind}.lamp_off",
        config={**config, "description": "Turns the lamp off."},
    )

    assert not result.error, result.data


async def test_what_a_blueprint_switches_off_is_not_held_against_it(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a step a blueprint turns off with a template is left out.

    Like the repairs leave it out of one that is saved: whoever uses the
    blueprint cannot fix it anyway.
    """
    switched = (
        _LAMP_BLUEPRINTS["automation"]
        + """
  - action: ghost.boo
    enabled: "{{ false }}"
"""
    )
    _write_blueprint(hass, "automation", switched)

    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        config={
            "alias": "Lamp off",
            "use_blueprint": {
                "path": "frenck/lamp.yaml",
                "input": {"lamp": "light.kitchen"},
            },
        },
    )

    assert not result.error, result.data


async def test_hand_written_yaml_is_left_alone(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an automation in a package is refused, with the file and line."""
    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        entity_id="automation.hallway_light",
        config=_NEW_AUTOMATION,
    )

    assert result.error
    assert "hallway.yaml, line" in result.data["error"]
    assert len(_file(hass, "automations.yaml")) == 2  # noqa: PLR2004

    result = await _call(
        hass, _DELETE, hass_admin_user, entity_id="automation.hallway_light"
    )

    assert result.error
    assert "hallway.yaml" in result.data["error"]


async def test_writes_need_a_signed_in_administrator(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test nothing is saved or deleted for anyone else."""
    for user in (None, hass_read_only_user):
        result = await _call(
            hass, _SAVE, user, kind="automation", config=_NEW_AUTOMATION
        )
        assert result.error

        result = await _call(
            hass, _DELETE, user, entity_id="automation.wake_up", confirm="0123456789ab"
        )
        assert result.error

    assert len(_file(hass, "automations.yaml")) == 2  # noqa: PLR2004


async def test_delete_shows_what_uses_it_first(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the first call deletes nothing, and names what uses the script."""
    result = await _call(hass, _DELETE, hass_admin_user, entity_id="script.morning")

    assert not result.error, result.data
    assert result.data["action"] == "nothing_deleted"
    assert result.data["used_by_total"] == 1
    assert result.data["used_by"][0]["id"] == "automation.wake_up"
    assert result.data["confirm"]
    assert "morning" in _file(hass, "scripts.yaml")
    assert hass.states.get("script.morning") is not None


async def test_delete_refuses_a_confirm_of_another_list(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a script changed since the list keeps its token from deleting it."""
    listed = await _call(hass, _DELETE, hass_admin_user, entity_id="script.morning")
    changed = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="script",
        entity_id="script.morning",
        config={"alias": "Morning", "sequence": [{"delay": 2}]},
    )
    assert not changed.error, changed.data

    result = await _call(
        hass,
        _DELETE,
        hass_admin_user,
        entity_id="script.morning",
        confirm=listed.data["confirm"],
    )

    assert result.error
    assert "Nothing was deleted" in result.data["error"]
    assert "morning" in _file(hass, "scripts.yaml")
    assert hass.states.get("script.morning") is not None


async def test_delete_refuses_a_save_while_it_looked(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a save that lands while it looks for usages is not deleted over."""
    listed = await _call(hass, _DELETE, hass_admin_user, entity_id="script.morning")
    found = config_writing.async_used_by

    async def _saved_meanwhile(*args: Any, **kwargs: Any) -> list[dict[str, str]]:
        used_by = await found(*args, **kwargs)
        _write(
            hass,
            "scripts.yaml",
            _text(hass, "scripts.yaml").replace("Morning", "Good morning"),
        )
        return used_by

    with patch(
        "custom_components.spook.ectoplasms.homeassistant.tools.delete_config.async_used_by",
        _saved_meanwhile,
    ):
        result = await _call(
            hass,
            _DELETE,
            hass_admin_user,
            entity_id="script.morning",
            confirm=listed.data["confirm"],
        )

    assert result.error
    assert "Nothing was deleted" in result.data["error"]
    assert "morning" in _file(hass, "scripts.yaml")


async def test_delete_takes_no_yes_without_the_list(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the old confirm set to true deletes nothing: only a token does."""
    with pytest.raises(probatio.Invalid):
        await _call(
            hass, _DELETE, hass_admin_user, entity_id="script.morning", confirm=True
        )

    assert "morning" in _file(hass, "scripts.yaml")
    assert hass.states.get("script.morning") is not None


async def test_delete_says_which_dashboards_it_could_not_read(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a dashboard that would not load is said, not skipped in silence."""
    hass.data["lovelace"] = SimpleNamespace(dashboards={"broken": BrokenDashboard()})

    result = await _call(hass, _DELETE, hass_admin_user, entity_id="script.morning")

    assert not result.error, result.data
    assert result.data["not_looked_at"] == ["Dashboards that would not load: broken."]


@dataclass(frozen=True, slots=True)
class _Delete:
    """One delete: what goes, from which file, and what stays next to it."""

    entity_id: str
    file: str
    deleted: str
    kept: str
    kept_entity_id: str


@pytest.mark.parametrize(
    "case",
    [
        _Delete(
            "automation.wake_up",
            "automations.yaml",
            "1700000000000",
            "1700000000002",
            "automation.bedtime",
        ),
        _Delete(
            "script.morning", "scripts.yaml", "morning", "evening", "script.evening"
        ),
        _Delete(
            "scene.evening",
            "scenes.yaml",
            "1700000000001",
            "1700000000003",
            "scene.night",
        ),
    ],
    ids=lambda case: case.file,
)
async def test_delete_once_confirmed(
    hass: HomeAssistant, hass_admin_user: MockUser, case: _Delete
) -> None:
    """Test a confirmed delete takes out that one, and its entity, only."""
    kept_before = _stored(hass, case.file, case.kept)

    result = await _delete(hass, hass_admin_user, case.entity_id)

    assert not result.error, result.data
    assert result.data["action"] == "deleted"
    assert case.file in result.data["note"]
    assert _stored(hass, case.file, case.deleted) is None
    assert _stored(hass, case.file, case.kept) == kept_before
    assert hass.states.get(case.entity_id) is None
    assert er.async_get(hass).async_get(case.entity_id) is None
    assert hass.states.get(case.kept_entity_id) is not None


async def test_a_stored_automation_that_does_not_validate_can_be_fixed(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a broken automation is not held against the save that fixes it."""
    _write(
        hass,
        "automations.yaml",
        _AUTOMATIONS
        + """- id: "1700000000004"
  alias: Broken
  triggers:
    - trigger: state
      entity_id: light.kitchen
  actions:
    - delay: not a delay
""",
    )
    await hass.services.async_call("automation", "reload", blocking=True)
    await hass.async_block_till_done()
    assert hass.states.get("automation.broken").state == "unavailable"

    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        entity_id="automation.broken",
        config={**_NEW_AUTOMATION, "alias": "Broken"},
    )

    assert not result.error, result.data
    assert result.data["action"] == "changed"
    assert result.data["loaded"] is True
    assert hass.states.get("automation.broken").state == "on"


async def test_a_scene_of_another_integration_is_left_alone(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a scene another integration provides is named as that one's."""
    er.async_get(hass).async_get_or_create(
        "scene", "hue", "living_room_relax", suggested_object_id="relax"
    )
    hass.states.async_set("scene.relax", "unknown")

    result = await _call(hass, _DELETE, hass_admin_user, entity_id="scene.relax")

    assert result.error
    assert "comes from the hue integration" in result.data["error"]


async def test_a_scene_without_an_id_is_not_called_hand_written(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a scene with no registry entry is said to be one of two things.

    Made by scene.create, or written by hand without an ID: Home Assistant
    does not say which, so neither does Spook.
    """
    await hass.services.async_call(
        "scene",
        "create",
        {"scene_id": "on_the_fly", "entities": {"light.kitchen": "on"}},
        blocking=True,
    )

    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="scene",
        entity_id="scene.on_the_fly",
        config={"name": "On the fly", "entities": {"light.kitchen": "off"}},
    )

    assert result.error
    assert "scene.create" in result.data["error"]
    assert "does not say which" in result.data["error"]


async def test_delete_of_something_unknown(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test there is nothing to delete for an entity that is not there."""
    result = await _call(hass, _DELETE, hass_admin_user, entity_id="automation.nope")
    assert result.error
    assert "There is no automation" in result.data["error"]

    result = await _call(hass, _DELETE, hass_admin_user, entity_id="light.kitchen")
    assert result.error
    assert "not an automation, script or scene" in result.data["error"]


async def test_a_save_that_does_not_load_says_so(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a save Home Assistant does not pick up is reported, not hidden.

    Like a scenes.yaml that configuration.yaml no longer includes.
    """
    _write(
        hass,
        "configuration.yaml",
        _CONFIGURATION.replace("scene: !include scenes.yaml\n", ""),
    )

    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="scene",
        config={"name": "Movie", "entities": {"light.kitchen": "off"}},
    )

    assert not result.error, result.data
    assert result.data["action"] == "created"
    assert result.data["loaded"] is False
    assert "scenes.yaml" in result.data["load_error"]
    assert "did not load" in result.data["note"]

    # Without an entity, there is nothing for a note to go on.
    assert "next" not in result.data


class _ToldLock(asyncio.Lock):
    """A lock that says when somebody asks for it while it is held."""

    def __init__(self) -> None:
        """Start with nobody waiting."""
        super().__init__()
        self.asked = asyncio.Event()

    async def acquire(self) -> bool:
        """Say that somebody asks, then wait for the lock like any other."""
        if self.locked():
            self.asked.set()
        return await super().acquire()


async def test_a_save_waits_for_the_editor_and_loses_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the final read and write share the editor's own lock.

    A save in the editor that holds the lock while Spook wants to write is
    waited for, and then seen: Spook refuses rather than write over it.
    """
    assert await async_setup_component(hass, "config", {})
    view = config_views.registered_view(hass, "automation")
    assert view is not None
    view.mutation_lock = lock = _ToldLock()

    async with lock:
        call = asyncio.create_task(
            _call(
                hass,
                _SAVE,
                hass_admin_user,
                kind="automation",
                entity_id="automation.wake_up",
                config={**_NEW_AUTOMATION, "alias": "Wake up"},
            )
        )
        # Spook asks for the lock the editor holds, and waits for it.
        async with asyncio.timeout(5):
            await lock.asked.wait()
        assert not call.done()

        # The editor saves a change of its own, under its lock.
        _write(
            hass,
            "automations.yaml",
            _AUTOMATIONS.replace("alias: Wake up", "alias: Wake up early"),
        )

    result = await call

    assert result.error
    assert "changed while Spook was checking" in result.data["error"]
    assert _stored(hass, "automations.yaml", "1700000000000")["alias"] == (
        "Wake up early"
    )


async def test_saving_what_is_stored_reloads_what_runs(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a retry after a failed reload loads what is stored.

    The first save is written, but the reload fails on a configuration.yaml
    that does not read. Saving the same again writes nothing, and reloads.
    """
    scene = {
        "name": "Evening",
        "entities": {"light.kitchen": "off", "light.hall": "on"},
    }
    hass.states.async_set("light.hall", "off")
    _write(hass, "configuration.yaml", _CONFIGURATION + "broken: [\n")

    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="scene",
        entity_id="scene.evening",
        config=scene,
    )

    assert result.data["action"] == "changed"
    assert result.data["loaded"] is False
    assert "reload failed" in result.data["load_error"]
    assert "light.hall" not in hass.states.get("scene.evening").attributes["entity_id"]

    _write(hass, "configuration.yaml", _CONFIGURATION)
    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="scene",
        entity_id="scene.evening",
        config=scene,
    )

    assert not result.error, result.data
    assert result.data["action"] == "unchanged"
    assert result.data["loaded"] is True
    assert "light.hall" in hass.states.get("scene.evening").attributes["entity_id"]


async def test_a_load_error_leaves_out_what_a_template_read(
    hass: HomeAssistant,
) -> None:
    """Test the error Home Assistant keeps of a broken one is cleaned too."""
    ir.async_create_issue(
        hass,
        "automation",
        "validation_failed_automation.leaky",
        is_fixable=False,
        severity=ir.IssueSeverity.ERROR,
        translation_key="validation_failed",
        translation_placeholders={
            "entity_id": "automation.leaky",
            "error": (
                "float got invalid input 'hunter2' when rendering template "
                "'{{ states(\"input_text.api_key\") | float }}' but no default "
                "was specified"
            ),
        },
    )

    error = config_writing.load_error(
        hass, config_writing.kind_of("automation"), "automation.leaky"
    )

    assert error is not None
    assert "hunter2" not in error
    assert "api_key" not in error


async def test_a_save_lints_what_it_saves_and_saves_it_anyway(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test what the linter finds comes back, the worst first, and is saved.

    How it is written informs, it never holds a save back: Home Assistant
    takes this, so it is saved as given.
    """
    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        config={
            **_NEW_AUTOMATION,
            "actions": [
                {"service": "light.turn_off", "target": {"entity_id": "light.kitchen"}},
                {"wait_template": "{{ true }}", "continue_on_timeout": False},
            ],
        },
    )

    assert not result.error, result.data
    assert result.data["action"] == "created"
    assert _stored(hass, "automations.yaml", result.data["id"]) is not None

    assert result.data["lint_counts"] == {"mistake": 1, "renamed": 1}
    assert [row["rule"] for row in result.data["lint"]] == [
        "wait_without_timeout",
        "service_renamed",
    ]
    assert set(result.data["rules"]) == {"wait_without_timeout", "service_renamed"}
    assert result.data["next"].startswith("Read spook__best_practices")
    assert "spook__check_draft" not in result.data["next"]
    assert result.data["next"].endswith(
        "with spook__add_note, so a later conversation knows."
    )
    assert "something to fix in how it is written" in result.data["note"]


async def test_a_save_with_only_advice_says_it_is_advice(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test advice is said to be advice, not something to fix."""
    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        config={
            **_NEW_AUTOMATION,
            "conditions": [
                {
                    "condition": "template",
                    "value_template": "{{ is_state('light.kitchen', 'on') }}",
                }
            ],
        },
    )

    assert not result.error, result.data
    assert result.data["lint_counts"] == {"advice": 1}
    assert "advice on how it is written" in result.data["note"]
    assert "something to fix" not in result.data["note"]


async def test_a_save_hands_back_the_worst_of_the_linter_and_counts_the_rest(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a save keeps to the token budget, and says where the rest is."""
    step = {"service": "light.turn_off", "target": {"entity_id": "light.kitchen"}}

    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        config={**_NEW_AUTOMATION, "actions": [dict(step) for _ in range(12)]},
    )

    assert not result.error, result.data
    assert result.data["lint_counts"] == {"renamed": 12}
    assert len(result.data["lint"]) == _LINT_SHOWN
    assert "This shows 10 of 12: spook__check_draft" in result.data["next"]


async def test_a_clean_save_has_nothing_to_lint(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a save the linter has nothing on says nothing about it."""
    result = await _call(
        hass, _SAVE, hass_admin_user, kind="automation", config=_NEW_AUTOMATION
    )

    assert not result.error, result.data
    assert not {"lint", "lint_counts", "rules", "lint_error"} & set(result.data)
    assert "linter" not in result.data["note"]

    # All that is next is the offer to write down why.
    assert result.data["next"] == (
        "If the person said why they wanted this, offer to write that down on "
        "automation.lights_out with spook__add_note, so a later conversation "
        "knows."
    )


async def test_a_save_is_saved_when_the_linter_trips(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test a linter that cannot read the draft costs the lint, not the save."""

    def _trips(*_: Any) -> None:
        message = "A rule that cannot read this"
        raise TypeError(message)

    monkeypatch.setattr(
        "custom_components.spook.ectoplasms.homeassistant.tools.save_config.lint",
        _trips,
    )

    result = await _call(
        hass, _SAVE, hass_admin_user, kind="automation", config=_NEW_AUTOMATION
    )

    assert not result.error, result.data
    assert result.data["action"] == "created"
    assert "was not linted" in result.data["lint_error"]
    assert "could not lint the automation" in caplog.text


async def test_a_new_one_had_nothing_before(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a save of a new one says there was nothing, and how to undo it."""
    result = await _call(
        hass, _SAVE, hass_admin_user, kind="automation", config=_NEW_AUTOMATION
    )

    assert not result.error, result.data
    assert result.data["before"] is None
    assert "spook__delete_config" in result.data["undo"]


async def test_a_change_hands_back_what_was_there_to_undo_it(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a change returns what it replaced, and saving that back undoes it."""
    stored_before = _stored(hass, "automations.yaml", "1700000000000")

    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        entity_id="automation.wake_up",
        config={**_NEW_AUTOMATION, "alias": "Wake up gently"},
    )

    assert not result.error, result.data
    assert result.data["before"] == {
        key: value for key, value in stored_before.items() if key != "id"
    }
    assert "save before back" in result.data["undo"]

    undone = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        entity_id="automation.wake_up",
        config=result.data["before"],
    )

    assert not undone.error, undone.data
    assert _stored(hass, "automations.yaml", "1700000000000") == stored_before


async def test_a_change_of_one_written_the_old_way_is_not_taken_for_a_race(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test checking what is stored leaves what is stored as it was.

    Home Assistant's validation rewrites an old `service` to `action` in
    place. Done to what was read from the file, that read no longer matched
    the file, and every change of one written the old way was refused as
    changed meanwhile.
    """
    _write(
        hass,
        "automations.yaml",
        _AUTOMATIONS.replace("- action: script.morning", "- service: script.morning"),
    )
    await hass.services.async_call("automation", "reload", blocking=True)

    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        entity_id="automation.wake_up",
        config={**_NEW_AUTOMATION, "alias": "Wake up"},
    )

    assert not result.error, result.data
    assert result.data["before"]["actions"] == [{"service": "script.morning"}]


async def test_a_change_of_a_big_one_says_it_left_out_what_was_there(
    hass: HomeAssistant, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test what was there is left out whole when it is too big, and said."""
    monkeypatch.setattr(config_writing, "_BEFORE_CHARACTERS", 10)

    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        entity_id="automation.wake_up",
        config=_NEW_AUTOMATION,
    )

    assert not result.error, result.data
    assert "before" not in result.data
    assert "undo" not in result.data
    assert "too big to hand back whole" in result.data["before_left_out"]


async def test_delete_hands_back_what_it_deleted(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a delete returns what it was, and saving that makes it again."""
    stored_before = _stored(hass, "scenes.yaml", "1700000000003")

    shown = await _call(hass, _DELETE, hass_admin_user, entity_id="scene.night")
    assert "before" not in shown.data

    result = await _delete(hass, hass_admin_user, "scene.night")

    assert not result.error, result.data
    assert result.data["before"] == {
        "name": "Night",
        "entities": {"light.kitchen": "off"},
    }
    assert "spook__save_config" in result.data["undo"]

    again = await _call(
        hass, _SAVE, hass_admin_user, kind="scene", config=result.data["before"]
    )

    assert not again.error, again.data
    assert _stored(hass, "scenes.yaml", again.data["id"]) == {
        "id": again.data["id"],
        **{key: value for key, value in stored_before.items() if key != "id"},
    }


def test_what_was_there_is_left_out_when_it_has_no_json() -> None:
    """Test what the tool result cannot encode is left out, and said.

    Measured leniently, bytes from `!!binary` passed, and the result then
    failed to encode after the write had already happened.
    """
    before = config_writing.as_it_was(
        {"id": "1", "alias": "Blob", "variables": {"blob": b"\x00\x01"}}
    )

    assert "before" not in before
    assert "cannot be handed back as JSON" in before["before_left_out"]


async def test_delete_of_a_script_without_an_alias_says_to_give_it_one(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the undo of a script without an alias says it needs one.

    A new script takes its ID from its alias, so saved back as it was, it
    is refused.
    """
    _write(hass, "scripts.yaml", _SCRIPTS + "nameless:\n  sequence:\n    - delay: 1\n")
    await hass.services.async_call("script", "reload", blocking=True)

    result = await _delete(hass, hass_admin_user, "script.nameless")

    assert not result.error, result.data
    assert result.data["before"] == {"sequence": [{"delay": 1}]}
    assert "add an alias" in result.data["undo"]

    again = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="script",
        config={**result.data["before"], "alias": "Nameless"},
    )

    assert not again.error, again.data
    assert again.data["id"] == "nameless"


async def test_delete_of_a_script_with_an_alias_says_nothing_of_one(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the undo of a script with an alias does not ask for one."""
    result = await _delete(hass, hass_admin_user, "script.evening")

    assert not result.error, result.data
    assert "alias" not in result.data["undo"]


async def test_saving_what_is_there_still_lints_it(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test handing in what the file holds is linted, with nothing to undo."""
    _write(
        hass,
        "scripts.yaml",
        _SCRIPTS.replace("- action: light.turn_on", "- service: light.turn_on"),
    )
    await hass.services.async_call("script", "reload", blocking=True)

    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="script",
        entity_id="script.morning",
        config=_file(hass, "scripts.yaml")["morning"],
    )

    assert not result.error, result.data
    assert result.data["action"] == "unchanged"
    assert result.data["lint_counts"] == {"renamed": 1}
    assert [row["rule"] for row in result.data["lint"]] == ["service_renamed"]
    assert "see lint" in result.data["note"]
    assert "before" not in result.data
    assert "undo" not in result.data


async def test_an_automation_gets_its_icon_and_category_on_its_entity(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an automation's icon and category go where Home Assistant keeps them.

    An automation has no icon in its configuration, so it goes on its entity,
    like its category.
    """
    safety = cr.async_get(hass).async_create(scope="automation", name="Safety")

    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        config=_NEW_AUTOMATION,
        icon="mdi:water-alert",
        category="safety",
    )

    assert not result.error, result.data
    assert result.data["icon"] == {
        "icon": "mdi:water-alert",
        "set_in": "entity registry",
        "was": None,
    }
    assert result.data["category"] == {
        "name": "Safety",
        "category_id": safety.category_id,
        "was": None,
    }

    entry = er.async_get(hass).async_get("automation.lights_out")
    assert entry.icon == "mdi:water-alert"
    assert entry.categories == {"automation": safety.category_id}
    assert "icon" not in _stored(hass, "automations.yaml", result.data["id"])


async def test_an_icon_in_an_automation_config_goes_on_its_entity(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an icon written in an automation's config is no reason to refuse it.

    Home Assistant does not take one there, so it is set on the entity.
    """
    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        entity_id="automation.wake_up",
        config={**_NEW_AUTOMATION, "alias": "Wake up", "icon": "mdi:alarm"},
    )

    assert not result.error, result.data
    assert result.data["icon"]["set_in"] == "entity registry"
    assert er.async_get(hass).async_get("automation.wake_up").icon == "mdi:alarm"
    assert "icon" not in _stored(hass, "automations.yaml", "1700000000000")


async def test_a_script_keeps_its_icon_in_its_config(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a script's icon is written in its configuration, where it has one."""
    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="script",
        entity_id="script.morning",
        config={"alias": "Morning", "sequence": []},
        icon="mdi:weather-sunny",
    )

    assert not result.error, result.data
    assert result.data["icon"] == {"icon": "mdi:weather-sunny", "set_in": "config"}
    assert _stored(hass, "scripts.yaml", "morning")["icon"] == "mdi:weather-sunny"
    assert er.async_get(hass).async_get("script.morning").icon is None


async def test_a_category_that_is_not_there_saves_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a category the page does not have is refused before anything is saved.

    A name that is not there is often a typo: it is not made.
    """
    cr.async_get(hass).async_create(scope="automation", name="Safety")
    before = _text(hass, "automations.yaml")

    result = await _call(
        hass,
        _SAVE,
        hass_admin_user,
        kind="automation",
        config=_NEW_AUTOMATION,
        category="Safty",
    )

    assert result.error
    assert "Its categories: Safety" in result.data["error"]
    assert _text(hass, "automations.yaml") == before


async def test_what_check_draft_calls_invalid_is_what_a_save_refuses(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a draft the check calls invalid is refused by the save, for the same reason.

    A battery trigger with its threshold written the wrong way: the check
    once called it clean, and the save refused it.
    """
    draft = {
        **_NEW_AUTOMATION,
        "triggers": [
            {
                "trigger": "battery.level_crossed_threshold",
                "target": {"entity_id": "sensor.remote_battery"},
                "options": {"threshold": {"type": "below", "value": 15}},
            }
        ],
    }

    checked = await _call(
        hass, "spook__check_draft", hass_admin_user, kind="automation", config=draft
    )
    saved = await _call(hass, _SAVE, hass_admin_user, kind="automation", config=draft)

    assert checked.data["clean"] is False
    assert saved.error
    assert saved.data["error"].startswith(checked.data["invalid"])


@pytest.fixture
async def hallway(hass: HomeAssistant) -> config_writing.AutomationDocument:
    """Open the hallway automation the Home Assistant editor owns."""
    _write(
        hass,
        "automations.yaml",
        _AUTOMATIONS
        + """
- id: "1700000000004"
  alias: Hallway motion
  triggers:
    - trigger: state
      entity_id: light.kitchen
      to: "on"
  actions:
    - action: light.turn_on
      target:
        entity_id: light.kitchen
      data:
        brightness_pct: 100
""",
    )
    await hass.services.async_call("automation", "reload", blocking=True)
    return await config_writing.async_open_automation(hass, "automation.hallway_motion")


async def test_edit_hallway(
    hass: HomeAssistant, hallway: config_writing.AutomationDocument
) -> None:
    """Only the requested brightness changes. A reload does not run the actions."""
    calls = async_mock_service(hass, "light", "turn_on")
    before = _file(hass, "automations.yaml")
    assert hallway.key == "1700000000004"
    assert "id" not in hallway.config
    assert hallway.config["actions"][0]["data"] == {"brightness_pct": 100}
    hallway.config["actions"][0]["data"] = {"brightness_pct": 10}
    result = await config_writing.async_save_automation(
        hass, hallway.key, hallway.revision, hallway.config, Context()
    )
    await hass.async_block_till_done()
    assert result.loaded
    assert result.revision != hallway.revision
    assert not calls
    before[-1]["actions"][0]["data"] = {"brightness_pct": 10}
    assert _file(hass, "automations.yaml") == before
    reopened = await config_writing.async_open_automation(
        hass, "automation.hallway_motion"
    )
    assert reopened.key == hallway.key
    assert reopened.revision == result.revision
    assert reopened.config == hallway.config


@pytest.mark.parametrize("during_validation", [False, True])
async def test_edit_conflict(
    hass: HomeAssistant,
    hallway: config_writing.AutomationDocument,
    *,
    during_validation: bool,
) -> None:
    """A second editor wins before the save request or during validation."""
    changed = _text(hass, "automations.yaml").replace(
        "brightness_pct: 100", "brightness_pct: 50"
    )
    validate = config_writing.async_validate

    async def concurrent_edit(*args: Any) -> str | None:
        invalid = await validate(*args)
        _write(hass, "automations.yaml", changed)
        return invalid

    if not during_validation:
        _write(hass, "automations.yaml", changed)
    hallway.config["alias"] = "My draft"
    with (
        patch.object(config_writing, "async_validate", concurrent_edit),
        patch.object(config_writing, "async_write") as write,
        patch.object(config_writing, "async_reload") as reload_config,
        pytest.raises(config_writing.ConfigConflictError),
    ):
        await config_writing.async_save_automation(
            hass, hallway.key, hallway.revision, hallway.config, Context()
        )
    write.assert_not_called()
    reload_config.assert_not_called()
    assert _text(hass, "automations.yaml") == changed
    assert hallway.config["alias"] == "My draft"


async def test_edit_preserves_sibling(
    hass: HomeAssistant, hallway: config_writing.AutomationDocument
) -> None:
    """A sibling or layout change does not invalidate this document."""
    _write(
        hass,
        "automations.yaml",
        _text(hass, "automations.yaml")
        .replace("Wake up", "Wake up early")
        .replace("Hallway motion", "'Hallway motion'"),
    )
    hallway.config["alias"] = "New name"
    result = await config_writing.async_save_automation(
        hass, hallway.key, hallway.revision, hallway.config, Context()
    )
    assert result.loaded
    assert (
        _stored(hass, "automations.yaml", "1700000000000")["alias"] == "Wake up early"
    )
    assert _stored(hass, "automations.yaml", hallway.key)["alias"] == "New name"


async def test_edit_refuses_package(hass: HomeAssistant) -> None:
    """The package has an automation ID but does not belong to the editor."""
    with pytest.raises(
        config_writing.AutomationNotEditableError, match=r"hallway.yaml"
    ):
        await config_writing.async_open_automation(hass, "automation.hallway_light")


@pytest.mark.parametrize("draft", [{"actions": [42]}, {"id": "different"}])
async def test_edit_invalid(
    hass: HomeAssistant,
    hallway: config_writing.AutomationDocument,
    draft: dict[str, Any],
) -> None:
    """Reject invalid configuration and identity changes before writing."""
    before = _text(hass, "automations.yaml")
    with pytest.raises(config_writing.InvalidAutomationError):
        await config_writing.async_save_automation(
            hass, hallway.key, hallway.revision, {**hallway.config, **draft}, Context()
        )
    assert _text(hass, "automations.yaml") == before


async def test_edit_reload_failed(
    hass: HomeAssistant, hallway: config_writing.AutomationDocument
) -> None:
    """After writing, a failed reload still returns the new revision."""
    hallway.config["alias"] = "New name"
    with patch.object(
        config_writing, "async_reload", side_effect=HomeAssistantError("Cannot load")
    ):
        result = await config_writing.async_save_automation(
            hass, hallway.key, hallway.revision, hallway.config, Context()
        )
    assert not result.loaded
    assert result.load_error == "Cannot load"
    reopened = await config_writing.async_open_automation(
        hass, "automation.hallway_motion"
    )
    assert reopened.revision == result.revision != hallway.revision
    assert reopened.config == hallway.config


async def test_edit_twice(
    hass: HomeAssistant, hallway: config_writing.AutomationDocument
) -> None:
    """The revision returned by a save works for the next save."""
    revision = hallway.revision
    for brightness in (10, 25):
        hallway.config["actions"][0]["data"] = {"brightness_pct": brightness}
        result = await config_writing.async_save_automation(
            hass, hallway.key, revision, hallway.config, Context()
        )
        assert result.loaded
        assert result.revision != revision
        revision = result.revision


async def test_edit_changed_during_reload(
    hass: HomeAssistant, hallway: config_writing.AutomationDocument
) -> None:
    """Do not claim a later editor's version as the draft's successful reload."""

    async def concurrent_edit(*_args: Any, **_kwargs: Any) -> None:
        _write(
            hass,
            "automations.yaml",
            _text(hass, "automations.yaml").replace("New name", "Their name"),
        )

    hallway.config["alias"] = "New name"
    with patch.object(config_writing, "async_reload", concurrent_edit):
        result = await config_writing.async_save_automation(
            hass, hallway.key, hallway.revision, hallway.config, Context()
        )
    assert not result.loaded
    assert result.load_error == "The automation changed during reload."
    with pytest.raises(config_writing.ConfigConflictError):
        await config_writing.async_save_automation(
            hass, hallway.key, result.revision, hallway.config, Context()
        )
    assert _stored(hass, "automations.yaml", hallway.key)["alias"] == "Their name"


@pytest.mark.parametrize("sibling", ["- alias: No ID", '- id: "1700000000004"'])
async def test_edit_ambiguous_file(
    hass: HomeAssistant, hallway: config_writing.AutomationDocument, sibling: str
) -> None:
    """A save must never silently repair another item or overwrite two items."""
    before = _text(hass, "automations.yaml") + sibling + "\n"
    _write(hass, "automations.yaml", before)
    with pytest.raises(config_writing.AutomationNotEditableError):
        await config_writing.async_save_automation(
            hass, hallway.key, hallway.revision, hallway.config, Context()
        )
    assert _text(hass, "automations.yaml") == before


async def test_edit_write_failure(
    hass: HomeAssistant, hallway: config_writing.AutomationDocument
) -> None:
    """A failed write leaves the file alone and never reloads."""
    before = _text(hass, "automations.yaml")
    with (
        patch.object(config_writing, "async_write", side_effect=OSError("disk full")),
        patch.object(config_writing, "async_reload") as reload_config,
        pytest.raises(config_writing.ConfigStorageError, match="disk full"),
    ):
        await config_writing.async_save_automation(
            hass, hallway.key, hallway.revision, hallway.config, Context()
        )
    reload_config.assert_not_called()
    assert _text(hass, "automations.yaml") == before
