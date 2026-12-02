"""Tests for unknown areas, floors and labels in template entities from YAML."""

# The cleanup round is what an issue keyed to its findings needs looking at,
# and there is no public way to it.
# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

import asyncio
import logging
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest

from homeassistant.helpers import (
    area_registry as ar,
    floor_registry as fr,
    label_registry as lr,
)
from homeassistant.setup import async_setup_component

from custom_components.spook import configuration_cache, reference_extraction
from custom_components.spook.ectoplasms.template import repairs
from custom_components.spook.ectoplasms.template.configuration import (
    EVENT_TEMPLATE_RELOADED,
)
from tests.ectoplasms.template.repairs.registry_kinds import (
    AREAS,
    FLOORS,
    KINDS,
    LABELS,
    Kind,
)
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from collections.abc import Callable
    from pathlib import Path

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir


TRIGGER = {"trigger": "event", "event_type": "spook"}


async def _setup(hass: HomeAssistant, *sections: dict[str, Any]) -> None:
    """Set up template entities the way `template:` in YAML does."""
    assert await async_setup_component(hass, "template", {"template": list(sections)})
    await hass.async_block_till_done()


def _issue(
    issue_registry: ir.IssueRegistry, kind: Kind, entity_id: str
) -> ir.IssueEntry | None:
    """Return the issue about a template entity, if there is one."""
    return async_issue_about(issue_registry, f"{kind.prefix}_{entity_id}")


def _listed(issue_registry: ir.IssueRegistry, kind: Kind, entity_id: str) -> str:
    """Return what the issue about a template entity lists."""
    issue = _issue(issue_registry, kind, entity_id)
    assert issue
    assert issue.translation_placeholders
    return issue.translation_placeholders[kind.kind]


async def test_home_assistant_says_nothing_about_them(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test the premise: Home Assistant loads and runs them without a word.

    A template looking up an area, floor or label that is not there renders
    as if it were empty. An action targeting them runs, and the warning it
    logs does not say which template entity asked.
    """
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"kitchen": {}}}
    )
    await _setup(
        hass,
        {
            "sensor": {
                "name": "Haunted",
                "state": (
                    "{{ area_entities('gone') | count }}"
                    "{{ floor_areas('nofloor') | count }}"
                    "{{ label_entities('nolabel') | count }}"
                ),
            }
        },
        {
            "triggers": [TRIGGER],
            "actions": [
                {
                    "action": "input_boolean.turn_on",
                    "target": {
                        "area_id": "gone",
                        "floor_id": "nofloor",
                        "label_id": "nolabel",
                    },
                }
            ],
            "sensor": {"name": "Haunted trigger", "state": "ran"},
        },
    )

    state = hass.states.get("sensor.haunted")
    assert state
    assert state.state == "000"

    with caplog.at_level(logging.WARNING):
        hass.bus.async_fire("spook")
        await hass.async_block_till_done()

    state = hass.states.get("sensor.haunted_trigger")
    assert state
    assert state.state == "ran"
    warnings = [
        record
        for record in caplog.records
        if record.name == "homeassistant.helpers.service"
        and "are missing or not currently available" in record.getMessage()
    ]
    assert warnings
    message = warnings[0].getMessage()
    assert "gone" in message
    assert "nofloor" in message
    assert "nolabel" in message
    assert "sensor.haunted_trigger" not in message


@KINDS
async def test_state_based_entity_is_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    kind: Kind,
) -> None:
    """Test a state based template entity looking up one that is not there."""
    await _setup(hass, {"sensor": {"name": "Haunted", "state": kind.lookup()}})

    await kind.repair(hass).async_inspect()

    issue = _issue(issue_registry, kind, "sensor.haunted")
    assert issue
    assert issue.translation_key == f"{kind.prefix}_yaml"
    assert issue.issue_domain == "template"
    assert (
        issue.learn_more_url
        == f"https://spook.boo/template#unknown-referenced-{kind.kind}"
    )
    assert issue.translation_placeholders == {
        kind.kind: "- `gone`",
        "name": "Haunted",
        "entity_id": "sensor.haunted",
    }


@KINDS
@pytest.mark.parametrize(
    ("platform", "config"),
    [
        pytest.param("sensor", lambda kind: {"state": kind.lookup()}, id="state"),
        pytest.param(
            "sensor",
            lambda kind: {"state": "1", "availability": kind.lookup()},
            id="availability",
        ),
        pytest.param(
            "sensor",
            lambda kind: {"state": "1", "attributes": {"spirit": kind.lookup()}},
            id="attribute value",
        ),
        pytest.param(
            "sensor",
            lambda kind: {"state": "1", "icon": kind.lookup()},
            id="icon",
        ),
        pytest.param(
            "sensor",
            lambda kind: {"state": "1", "picture": kind.lookup()},
            id="picture",
        ),
        pytest.param(
            "sensor",
            lambda kind: {
                "state": "{{ spirit }}",
                "variables": {"spirit": kind.lookup()},
            },
            id="variables",
        ),
        pytest.param(
            "switch",
            lambda kind: {
                "turn_on": [
                    {
                        "action": "light.turn_on",
                        "target": {kind.target: "gone"},
                    }
                ],
                "turn_off": [],
            },
            id="target of turn_on",
        ),
        pytest.param(
            "switch",
            lambda kind: {
                "turn_on": [{"wait_template": kind.lookup()}],
                "turn_off": [],
            },
            id="template in turn_on",
        ),
    ],
)
async def test_every_template_field_is_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    kind: Kind,
    platform: str,
    config: Callable[[Kind], dict[str, Any]],
) -> None:
    """Test each template and action of a template entity is read."""
    await _setup(hass, {platform: {"name": "Haunted", **config(kind)}})

    await kind.repair(hass).async_inspect()

    assert _listed(issue_registry, kind, f"{platform}.haunted") == "- `gone`"


@KINDS
@pytest.mark.parametrize(
    "section",
    [
        pytest.param(
            lambda kind: {
                "triggers": [{"trigger": "template", "value_template": kind.lookup()}]
            },
            id="triggers",
        ),
        pytest.param(
            lambda kind: {
                "triggers": [TRIGGER],
                "conditions": [
                    {"condition": "template", "value_template": kind.lookup()}
                ],
            },
            id="conditions",
        ),
        pytest.param(
            lambda kind: {
                "triggers": [TRIGGER],
                "actions": [
                    {"action": "light.turn_on", "target": {kind.target: "gone"}}
                ],
            },
            id="target of actions",
        ),
        pytest.param(
            lambda kind: {
                "triggers": [TRIGGER],
                "actions": [{"wait_template": kind.lookup()}],
            },
            id="template in actions",
        ),
    ],
)
async def test_trigger_based_section_is_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    kind: Kind,
    section: Callable[[Kind], dict[str, Any]],
) -> None:
    """Test the triggers, conditions and actions of its section are read."""
    await _setup(hass, {**section(kind), "sensor": {"name": "Haunted", "state": "1"}})

    await kind.repair(hass).async_inspect()

    assert _listed(issue_registry, kind, "sensor.haunted") == "- `gone`"


@KINDS
async def test_known_ones_are_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    kind: Kind,
) -> None:
    """Test one that exists, by ID or by name, is not reported."""
    kind.create(hass, "Gone")
    await _setup(
        hass,
        {
            "sensor": {"name": "By ID", "state": kind.lookup()},
        },
        {
            "sensor": {
                "name": "By name",
                "state": kind.lookup("GONE"),
            },
        },
        {
            "triggers": [TRIGGER],
            "actions": [{"action": "light.turn_on", "target": {kind.target: "gone"}}],
            "sensor": {"name": "Targeted", "state": "1"},
        },
    )

    await kind.repair(hass).async_inspect()

    for entity_id in ("sensor.by_id", "sensor.by_name", "sensor.targeted"):
        assert _issue(issue_registry, kind, entity_id) is None


@KINDS
async def test_attribute_named_like_a_target_is_not_one(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    kind: Kind,
) -> None:
    """Test an attribute called `area_id` is something the entity shows.

    Its name is the user's own, and its value is no target.
    """
    await _setup(
        hass,
        {
            "sensor": {
                "name": "Fine",
                "state": "1",
                "attributes": {kind.target: "gone"},
            }
        },
    )

    await kind.repair(hass).async_inspect()

    assert _issue(issue_registry, kind, "sensor.fine") is None


@KINDS
async def test_disabled_steps_are_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    kind: Kind,
) -> None:
    """Test what only a disabled step names is left out, template or target."""
    await _setup(
        hass,
        {
            "triggers": [
                TRIGGER,
                {
                    "trigger": "template",
                    "value_template": kind.lookup(),
                    "enabled": False,
                },
            ],
            "actions": [
                {
                    "action": "light.turn_on",
                    "target": {kind.target: "gone"},
                    "enabled": False,
                },
                {"wait_template": kind.lookup(), "enabled": False},
            ],
            "sensor": {"name": "Parked", "state": "1"},
        },
        {
            "switch": {
                "name": "Parked switch",
                "turn_on": [
                    {
                        "action": "light.turn_on",
                        "target": {kind.target: "gone"},
                        "enabled": False,
                    }
                ],
                "turn_off": [],
            }
        },
    )

    await kind.repair(hass).async_inspect()

    assert _issue(issue_registry, kind, "sensor.parked") is None
    assert _issue(issue_registry, kind, "switch.parked_switch") is None


# A blueprint picking one of two ways with a template in `enabled`, driven
# by an input. The way not picked never runs.
BLUEPRINT = """
blueprint:
  name: Pick
  domain: template
  input:
    way:
      default: first
variables:
  way: !input way
triggers:
  - trigger: event
    event_type: spook_test
actions:
  - enabled: "{{ way == 'second' }}"
    action: light.turn_on
    target:
      TARGET: gone
  - enabled: "{{ way == 'first' }}"
    action: light.turn_on
    target:
      TARGET: also_gone
sensor:
  state: "{{ way }}"
"""


@KINDS
async def test_blueprint_switched_off_steps_are_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    kind: Kind,
    tmp_path: Path,
) -> None:
    """Test a step a blueprint switches off with a template is left out.

    Whoever uses the blueprint cannot edit it. Both are switched by a
    template, so both are left out, as for an automation from a blueprint.
    Written down by hand, the same is still read.
    """
    hass.config.config_dir = str(tmp_path)
    blueprint = tmp_path / "blueprints" / "template" / "frenck" / "pick.yaml"
    blueprint.parent.mkdir(parents=True)
    blueprint.write_text(BLUEPRINT.replace("TARGET", kind.target), encoding="utf-8")

    await _setup(
        hass,
        {"use_blueprint": {"path": "frenck/pick.yaml"}, "name": "Picked"},
        {
            "triggers": [TRIGGER],
            "actions": [
                {
                    "enabled": "{{ false }}",
                    "action": "light.turn_on",
                    "target": {kind.target: "gone"},
                }
            ],
            "sensor": {"name": "By hand", "state": "1"},
        },
    )
    assert hass.states.get("sensor.picked")

    await kind.repair(hass).async_inspect()

    assert _issue(issue_registry, kind, "sensor.picked") is None
    assert _listed(issue_registry, kind, "sensor.by_hand") == "- `gone`"


# A blueprint whose entity has an attribute called `enabled`, holding a
# template. That is something the entity shows, not a switch on a step.
BLUEPRINT_ENABLED_ATTRIBUTE = """
blueprint:
  name: Shows enabled
  domain: template
sensor:
  state: "1"
  attributes:
    enabled: "{{ LOOKUP }}"
"""


@KINDS
async def test_blueprint_attribute_called_enabled_is_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    kind: Kind,
    tmp_path: Path,
) -> None:
    """Test an attribute called `enabled` on a blueprint entity is still read.

    Attribute names are the user's own. One called `enabled` switches
    nothing off, so the lookup in its value is read like any other.
    """
    hass.config.config_dir = str(tmp_path)
    blueprint = tmp_path / "blueprints" / "template" / "frenck" / "shows.yaml"
    blueprint.parent.mkdir(parents=True)
    blueprint.write_text(
        BLUEPRINT_ENABLED_ATTRIBUTE.replace(
            "{{ LOOKUP }}", kind.lookup().replace('"', "'")
        ),
        encoding="utf-8",
    )

    await _setup(
        hass, {"use_blueprint": {"path": "frenck/shows.yaml"}, "name": "Shows"}
    )
    assert hass.states.get("sensor.shows")

    await kind.repair(hass).async_inspect()

    assert _listed(issue_registry, kind, "sensor.shows") == "- `gone`"


@KINDS
async def test_issue_goes_once_it_exists(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    kind: Kind,
) -> None:
    """Test the issue is cleared once what it names is there."""
    await _setup(hass, {"sensor": {"name": "Haunted", "state": kind.lookup()}})

    repair = kind.repair(hass)
    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, kind, "sensor.haunted")

    kind.create(hass, "gone")

    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, kind, "sensor.haunted") is None


@KINDS
async def test_reload_is_looked_at(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    kind: Kind,
) -> None:
    """Test fixing a template entity and reloading clears its issue."""
    await _setup(hass, {"sensor": {"name": "Haunted", "state": kind.lookup()}})

    repair = kind.repair(hass)
    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, kind, "sensor.haunted")

    fixed = {"template": [{"sensor": {"name": "Haunted", "state": "1"}}]}
    with patch("homeassistant.config.load_yaml_config_file", return_value=fixed):
        await hass.services.async_call("template", "reload", blocking=True)
        await hass.async_block_till_done()

    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, kind, "sensor.haunted") is None


@KINDS
async def test_reloaded_while_waiting_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    monkeypatch: pytest.MonkeyPatch,
    kind: Kind,
) -> None:
    """Test an entity reloaded while the event loop had its turn is skipped.

    What it had before is a configuration it no longer has. Reloading starts
    another round, which looks at the new one.
    """
    haunted = {"sensor": {"name": "Haunted", "state": kind.lookup()}}
    await _setup(hass, haunted)

    async def _reloading(_: float) -> None:
        with patch(
            "homeassistant.config.load_yaml_config_file",
            return_value={"template": [haunted]},
        ):
            await hass.services.async_call("template", "reload", blocking=True)
            await hass.async_block_till_done()

    monkeypatch.setattr(repairs, "asyncio", SimpleNamespace(sleep=_reloading))

    await kind.repair(hass).async_inspect()

    assert _issue(issue_registry, kind, "sensor.haunted") is None

    # Read again, the new configuration is looked at as usual.
    monkeypatch.setattr(repairs, "asyncio", asyncio)
    await kind.repair(hass).async_inspect()

    assert _issue(issue_registry, kind, "sensor.haunted")


@KINDS
@pytest.mark.parametrize(
    "event",
    [
        EVENT_TEMPLATE_RELOADED,
        ar.EVENT_AREA_REGISTRY_UPDATED,
        fr.EVENT_FLOOR_REGISTRY_UPDATED,
        lr.EVENT_LABEL_REGISTRY_UPDATED,
    ],
)
async def test_events_that_make_it_look(kind: Kind, event: str) -> None:
    """Test a reload, and a change to what it looks for, start a look.

    Floors are looked up through areas too, so an area changing counts for
    those as well.
    """
    looks = {
        EVENT_TEMPLATE_RELOADED: True,
        ar.EVENT_AREA_REGISTRY_UPDATED: kind in (AREAS, FLOORS),
        fr.EVENT_FLOOR_REGISTRY_UPDATED: kind is FLOORS,
        lr.EVENT_LABEL_REGISTRY_UPDATED: kind is LABELS,
    }[event]
    assert (event in kind.repair.inspect_events) is looks


@KINDS
async def test_template_reloaded_event_makes_it_look(
    hass: HomeAssistant,
    kind: Kind,
) -> None:
    """Test the event a template reload ends with starts a look."""
    repair = kind.repair(hass)
    await repair.async_activate()
    await hass.async_block_till_done()

    with patch.object(repair.inspect_debouncer, "async_call") as call:
        hass.bus.async_fire(EVENT_TEMPLATE_RELOADED)
        await hass.async_block_till_done()

    assert call.called
    await repair.async_deactivate()


async def test_yaml_configurations_are_read_without_remembering(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test what a template entity from YAML holds is not remembered.

    Its configuration is put together anew every round. Remembered, every
    round kept another set of readings no one asks for again, pushing out
    what the other repairs remembered.
    """
    await _setup(hass, {"sensor": {"name": "Haunted", "state": AREAS.lookup()}})
    remembering: list[bool] = []
    original = reference_extraction.async_raw_config_references

    def _reading(*args: Any, **kwargs: Any) -> set[str]:
        remembering.append(configuration_cache._REMEMBERING.get())
        return original(*args, **kwargs)

    monkeypatch.setattr(repairs, "async_raw_config_references", _reading)

    await AREAS.repair(hass).async_inspect()

    assert remembering
    assert not any(remembering)
