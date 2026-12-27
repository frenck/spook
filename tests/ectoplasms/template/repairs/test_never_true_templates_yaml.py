"""Tests for templates that can never pass in template entities from YAML."""

# The cleanup round is what clears an issue, and there is no public way to it.
# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

import asyncio
import logging
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest
from pytest_homeassistant.common import async_mock_service

from custom_components.spook.ectoplasms.template import repairs
from custom_components.spook.ectoplasms.template.configuration import (
    EVENT_TEMPLATE_RELOADED,
)
from custom_components.spook.ectoplasms.template.repairs.never_true_templates import (
    SpookRepair,
)
from tests.documentation_helpers import REFERRAL
from tests.ectoplasms.template.repairs.helpers import (
    PICK_BLUEPRINT_START,
    async_setup_yaml,
)
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

PREFIX = "template_never_true_templates"

# Quotes around a template: they are text, so they end up in what it renders,
# and nothing with quotes around it is ever true.
QUOTED = "\"{{ is_state('light.kitchen', 'on') }}\""
FOUND = f"- `{QUOTED}`"
RIGHT = "{{ is_state('light.kitchen', 'on') }}"
TRIGGER = {"trigger": "event", "event_type": "spook"}
COUNTED = {"action": "test.counted"}


def _issue(issue_registry: ir.IssueRegistry, entity_id: str) -> ir.IssueEntry | None:
    """Return the issue about a template entity, if there is one."""
    return async_issue_about(issue_registry, f"{PREFIX}_{entity_id}")


def _templates(issue_registry: ir.IssueRegistry, entity_id: str) -> str:
    """Return the templates the issue about a template entity lists."""
    issue = _issue(issue_registry, entity_id)
    assert issue
    assert issue.translation_placeholders
    return issue.translation_placeholders["templates"]


def _logged(caplog: pytest.LogCaptureFixture) -> list[str]:
    """Return what was logged, but for the warning about custom integrations."""
    return [
        record.getMessage()
        for record in caplog.records
        if record.name != "homeassistant.loader"
    ]


def _sensor(name: str, **section: Any) -> dict[str, Any]:
    """Return a trigger based section with one sensor saying it updated."""
    return {"triggers": [TRIGGER], **section, "sensor": {"name": name, "state": "1"}}


# What core does with a template that can never pass: nothing, and quietly.
# Should any of these ever start to fail, core tells people itself, and this
# repair needs another look.


async def test_premise_a_quoted_template_trigger_never_fires(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test core loads a template trigger in quotes, and it never fires."""
    hass.states.async_set("light.kitchen", "off")
    with caplog.at_level(logging.WARNING):
        await async_setup_yaml(
            hass,
            {
                "triggers": [{"trigger": "template", "value_template": QUOTED}],
                "sensor": {"name": "Haunted", "state": "fired"},
            },
            {
                "triggers": [{"trigger": "template", "value_template": RIGHT}],
                "sensor": {"name": "Fine", "state": "fired"},
            },
        )
        hass.states.async_set("light.kitchen", "on")
        await hass.async_block_till_done()

    haunted = hass.states.get("sensor.haunted")
    assert haunted
    assert haunted.state == "unknown"
    # The same trigger without the quotes fires on that very change.
    fine = hass.states.get("sensor.fine")
    assert fine
    assert fine.state == "fired"
    assert not _logged(caplog)


async def test_premise_a_condition_rendering_on_never_passes(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test core loads a template condition rendering `on`, and it never passes."""
    hass.states.async_set("light.kitchen", "on")
    with caplog.at_level(logging.WARNING):
        await async_setup_yaml(
            hass,
            {
                "triggers": [TRIGGER],
                "conditions": [
                    {
                        "condition": "template",
                        "value_template": (
                            "{{ 'on' if is_state('light.kitchen', 'on') else 'off' }}"
                        ),
                    }
                ],
                "sensor": {"name": "Haunted", "state": "passed"},
            },
            {
                "triggers": [TRIGGER],
                "conditions": [{"condition": "template", "value_template": RIGHT}],
                "sensor": {"name": "Fine", "state": "passed"},
            },
        )
        hass.bus.async_fire("spook")
        await hass.async_block_till_done()

    haunted = hass.states.get("sensor.haunted")
    assert haunted
    assert haunted.state == "unknown"
    fine = hass.states.get("sensor.fine")
    assert fine
    assert fine.state == "passed"
    assert not _logged(caplog)


async def test_premise_a_condition_step_in_turn_on_stops_it(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test a switch's `turn_on` never gets past a condition that never passes."""
    hass.states.async_set("light.kitchen", "on")
    counted = async_mock_service(hass, "test", "counted")
    with caplog.at_level(logging.WARNING):
        await async_setup_yaml(
            hass,
            {
                "switch": [
                    {
                        "name": "Haunted",
                        "turn_on": [
                            {"condition": "template", "value_template": QUOTED},
                            COUNTED,
                        ],
                        "turn_off": [],
                    },
                    {
                        "name": "Fine",
                        "turn_on": [
                            {"condition": "template", "value_template": RIGHT},
                            COUNTED,
                        ],
                        "turn_off": [],
                    },
                ]
            },
        )
        await hass.services.async_call(
            "switch",
            "turn_on",
            {"entity_id": ["switch.haunted", "switch.fine"]},
            blocking=True,
        )
        await hass.async_block_till_done()

    # Once, for the switch without the quotes.
    assert len(counted) == 1
    assert not _logged(caplog)


# What is reported.


async def test_template_entity_is_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a template entity with a trigger that can never fire."""
    await async_setup_yaml(
        hass,
        {
            "triggers": [{"trigger": "template", "value_template": QUOTED}],
            "sensor": {"name": "Haunted", "state": "1"},
        },
    )

    await SpookRepair(hass).async_inspect()

    issue = _issue(issue_registry, "sensor.haunted")
    assert issue
    assert issue.translation_key == f"{PREFIX}_yaml"
    assert issue.issue_domain == "template"
    assert (
        issue.learn_more_url
        == f"https://spook.boo/template{REFERRAL}#templates-that-can-never-pass"
    )
    assert issue.translation_placeholders == {
        "templates": FOUND,
        "name": "Haunted",
        "entity_id": "sensor.haunted",
    }


@pytest.mark.parametrize(
    "section",
    [
        pytest.param(
            {"triggers": [{"trigger": "template", "value_template": QUOTED}]},
            id="template trigger",
        ),
        pytest.param(
            {"conditions": [{"condition": "template", "value_template": QUOTED}]},
            id="template condition",
        ),
        pytest.param({"conditions": [QUOTED]}, id="shorthand condition"),
        pytest.param(
            {"conditions": [{"condition": "or", "conditions": [RIGHT, QUOTED]}]},
            id="or",
        ),
        pytest.param(
            {"conditions": [{"and": [{"not": [QUOTED]}]}]},
            id="and with not",
        ),
        pytest.param(
            {"actions": [{"condition": "template", "value_template": QUOTED}]},
            id="condition step",
        ),
        pytest.param({"actions": [{"condition": QUOTED}]}, id="shorthand step"),
        pytest.param(
            {"actions": [{"if": [QUOTED], "then": [COUNTED]}]},
            id="if",
        ),
        pytest.param(
            {
                "actions": [
                    {"choose": [{"conditions": [QUOTED], "sequence": [COUNTED]}]}
                ]
            },
            id="choose",
        ),
        pytest.param(
            {"actions": [{"repeat": {"while": [QUOTED], "sequence": [COUNTED]}}]},
            id="repeat while",
        ),
        pytest.param(
            {"actions": [{"repeat": {"until": [QUOTED], "sequence": [COUNTED]}}]},
            id="repeat until",
        ),
        pytest.param({"actions": [{"wait_template": QUOTED}]}, id="wait template"),
        pytest.param(
            {
                "actions": [
                    {
                        "wait_for_trigger": [
                            {"trigger": "template", "value_template": QUOTED}
                        ]
                    }
                ]
            },
            id="wait for trigger",
        ),
    ],
)
async def test_where_a_section_has_templates_is_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    section: dict[str, Any],
) -> None:
    """Test every place a trigger based section has a template that must pass."""
    await async_setup_yaml(hass, {**_sensor("Haunted"), **section})

    await SpookRepair(hass).async_inspect()

    assert _templates(issue_registry, "sensor.haunted") == FOUND


async def test_state_trigger_with_a_template_is_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a template where a state trigger takes text, with its key in front."""
    to = "{{ states('input_select.mode') }}"
    await async_setup_yaml(
        hass,
        {
            "triggers": [{"trigger": "state", "entity_id": "light.kitchen", "to": to}],
            "sensor": {"name": "Haunted", "state": "1"},
        },
    )

    await SpookRepair(hass).async_inspect()

    assert _templates(issue_registry, "sensor.haunted") == f"- `to: {to}`"


async def test_conditions_of_the_entity_itself_are_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the conditions a trigger based entity has of its own are read."""
    await async_setup_yaml(
        hass,
        {
            "triggers": [TRIGGER],
            "sensor": {"name": "Haunted", "state": "1", "conditions": [QUOTED]},
        },
    )

    await SpookRepair(hass).async_inspect()

    assert _templates(issue_registry, "sensor.haunted") == FOUND


@pytest.mark.parametrize(
    ("platform", "own"),
    [
        pytest.param(
            "switch",
            {"turn_on": [{"condition": QUOTED}, COUNTED], "turn_off": []},
            id="switch turn_on",
        ),
        pytest.param(
            "button",
            {"press": [{"wait_template": QUOTED}, COUNTED]},
            id="button press",
        ),
    ],
)
async def test_actions_of_the_entity_itself_are_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    platform: str,
    own: dict[str, Any],
) -> None:
    """Test the actions of a template entity's own, like a switch's, are read."""
    await async_setup_yaml(hass, {platform: {"name": "Haunted", **own}})

    await SpookRepair(hass).async_inspect()

    assert _templates(issue_registry, f"{platform}.haunted") == FOUND


async def test_templates_that_can_pass_are_fine(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test templates that can render what they need are not reported."""
    await async_setup_yaml(
        hass,
        {
            "triggers": [{"trigger": "template", "value_template": RIGHT}],
            "conditions": [RIGHT],
            "actions": [{"wait_template": RIGHT}],
            "sensor": {"name": "Fine", "state": "1"},
        },
        {
            "switch": {
                "name": "Fine",
                "turn_on": [{"condition": RIGHT}, COUNTED],
                "turn_off": [],
            }
        },
    )

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, "sensor.fine") is None
    assert _issue(issue_registry, "switch.fine") is None


async def test_until_saying_false_is_left_alone(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a loop told to go on until something inside it stops the run.

    That is what a `repeat` `until` saying false in so many words is for,
    as in an automation.
    """
    await async_setup_yaml(
        hass,
        _sensor(
            "Looping",
            actions=[{"repeat": {"until": ["{{ false }}"], "sequence": [COUNTED]}}],
        ),
    )

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, "sensor.looping") is None


@pytest.mark.parametrize(
    "own",
    [
        pytest.param({"state": QUOTED}, id="state"),
        pytest.param({"state": "1", "availability": QUOTED}, id="availability"),
        pytest.param({"state": "1", "icon": QUOTED}, id="icon"),
        pytest.param({"state": "1", "picture": QUOTED}, id="picture"),
        pytest.param({"state": "1", "attributes": {"glow": QUOTED}}, id="attribute"),
        pytest.param(
            {
                "state": "1",
                "attributes": {"condition": "template", "value_template": QUOTED},
            },
            id="attributes named like a condition",
        ),
    ],
)
async def test_what_renders_a_value_is_not_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    own: dict[str, Any],
) -> None:
    """Test the entity's own templates are left alone, even rendering text.

    They work out a value: nothing there has to pass. The names of its
    attributes are the user's own, so `condition` there is no condition.
    """
    await async_setup_yaml(
        hass,
        {"sensor": {"name": "Shows", **own}},
        {"triggers": [TRIGGER], "sensor": {"name": "Shows too", **own}},
    )

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, "sensor.shows") is None
    assert _issue(issue_registry, "sensor.shows_too") is None


@pytest.mark.parametrize(
    "section",
    [
        pytest.param(
            {
                "triggers": [
                    {"trigger": "template", "value_template": QUOTED, "enabled": False},
                    TRIGGER,
                ]
            },
            id="trigger",
        ),
        pytest.param(
            {
                "triggers": [TRIGGER],
                "conditions": [
                    {
                        "condition": "template",
                        "value_template": QUOTED,
                        "enabled": False,
                    }
                ],
            },
            id="condition",
        ),
        pytest.param(
            {
                "triggers": [TRIGGER],
                "actions": [{"wait_template": QUOTED, "enabled": False}],
            },
            id="step",
        ),
    ],
)
async def test_disabled_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    section: dict[str, Any],
) -> None:
    """Test a disabled trigger, condition or step is left out: it never renders."""
    await async_setup_yaml(
        hass,
        {**section, "sensor": {"name": "Parked", "state": "1"}},
        {
            "switch": {
                "name": "Parked",
                "turn_on": [{"condition": QUOTED, "enabled": False}, COUNTED],
                "turn_off": [],
            }
        },
    )

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, "sensor.parked") is None
    assert _issue(issue_registry, "switch.parked") is None


# The pick blueprint, with a step that can never pass in the way not picked.
BLUEPRINT = (
    PICK_BLUEPRINT_START
    + """\
  - enabled: "{{ way == 'second' }}"
    wait_template: >-
      "{{ is_state('light.kitchen', 'on') }}"
sensor:
  state: "{{ way }}"
"""
)


async def test_blueprint_switched_off_steps_are_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    tmp_path: Path,
) -> None:
    """Test a step a blueprint switches off with a template is left out.

    Whoever uses the blueprint cannot edit it. Written down by hand, the
    same is still read.
    """
    hass.config.config_dir = str(tmp_path)
    blueprint = tmp_path / "blueprints" / "template" / "frenck" / "pick.yaml"
    blueprint.parent.mkdir(parents=True)
    blueprint.write_text(BLUEPRINT, encoding="utf-8")

    await async_setup_yaml(
        hass,
        {"use_blueprint": {"path": "frenck/pick.yaml"}, "name": "Picked"},
        _sensor(
            "By hand", actions=[{"wait_template": QUOTED, "enabled": "{{ false }}"}]
        ),
    )
    assert hass.states.get("sensor.picked")

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, "sensor.picked") is None
    assert _templates(issue_registry, "sensor.by_hand") == FOUND


# When it goes away.


def _reload_with(*sections: dict[str, Any]) -> Any:
    """Return what makes a template reload read this configuration."""
    return patch(
        "homeassistant.config.load_yaml_config_file",
        return_value={"template": list(sections)},
    )


async def test_fixed_and_reloaded_is_cleared(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issue goes once the entity is fixed and reloaded."""
    await async_setup_yaml(hass, _sensor("Haunted", conditions=[QUOTED]))
    repair = SpookRepair(hass)
    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, "sensor.haunted")

    with _reload_with(_sensor("Haunted", conditions=[RIGHT])):
        await hass.services.async_call("template", "reload", blocking=True)
        await hass.async_block_till_done()

    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, "sensor.haunted") is None


async def test_reloaded_while_waiting_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test an entity reloaded while the event loop had its turn is skipped.

    What it had before is a configuration it no longer has. Reloading starts
    another round, which looks at the new one.
    """
    haunted = _sensor("Haunted", conditions=[QUOTED])
    await async_setup_yaml(hass, haunted)

    async def _reloading(_: float) -> None:
        with _reload_with(haunted):
            await hass.services.async_call("template", "reload", blocking=True)
            await hass.async_block_till_done()

    monkeypatch.setattr(repairs, "asyncio", SimpleNamespace(sleep=_reloading))

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, "sensor.haunted") is None

    # Read again, the new configuration is looked at as usual.
    monkeypatch.setattr(repairs, "asyncio", asyncio)
    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, "sensor.haunted")


async def test_template_reloaded_event_makes_it_look(hass: HomeAssistant) -> None:
    """Test the event a template reload ends with starts a look."""
    repair = SpookRepair(hass)
    await repair.async_activate()
    await hass.async_block_till_done()

    with patch.object(repair.inspect_debouncer, "async_call") as call:
        hass.bus.async_fire(EVENT_TEMPLATE_RELOADED)
        await hass.async_block_till_done()

    assert call.called
    await repair.async_deactivate()
