"""Tests for templates where a state trigger or condition takes a state.

Home Assistant never renders the `to`, `from`, `not_to` and `not_from` of a
state trigger, nor the `state` of a state condition. It compares the text
itself with the state, so a template in there never matches anything.
"""

# pylint: disable=wrong-import-order,duplicate-code  # Mirrors test_never_true_templates by design.
from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.setup import async_setup_component

from custom_components.spook.writing import draft_checking
from custom_components.spook.ectoplasms.automation.repairs.never_true_templates import (
    SpookRepair,
)
from custom_components.spook.templates.never_true import never_true_templates
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

ISSUE = "automation_never_true_templates_automation.haunted"

EVENT = {"trigger": "event", "event_type": "haunt"}

# What somebody means: the state another entity has right now.
WANTED = "{{ states('input_select.mode') }}"


def _state_trigger(**options: Any) -> dict[str, Any]:
    """Return a state trigger on the hall light."""
    return {"trigger": "state", "entity_id": "light.hall", **options}


def _state_condition(state: Any, **options: Any) -> dict[str, Any]:
    """Return a state condition on the hall light."""
    return {
        "condition": "state",
        "entity_id": "light.hall",
        "state": state,
        **options,
    }


def _spook_state_trigger(**options: Any) -> dict[str, Any]:
    """Return Spook's own state trigger on the hall light."""
    return {
        "trigger": "spook.state_changed",
        "target": {"entity_id": "light.hall"},
        "options": options,
    }


def _automation(
    *,
    triggers: list[Any] | None = None,
    conditions: list[Any] | None = None,
    actions: list[Any] | None = None,
) -> dict[str, Any]:
    """Return an automation configuration."""
    return {
        "triggers": triggers or [EVENT],
        "conditions": conditions or [],
        "actions": actions or [],
    }


async def _runs_after(
    hass: HomeAssistant, automation: dict[str, Any], *changes: tuple[str, Any]
) -> list[int]:
    """Set the automation up, make the changes, and count its runs after each.

    A change is an entity ID and a state, a state and its attributes, or
    `haunt` and `None` to fire the event the automation triggers on.
    """
    assert await async_setup_component(
        hass,
        "automation",
        {"automation": {**automation, "actions": [{"event": "fired"}]}},
    )
    await hass.async_block_till_done()

    fired: list[Any] = []
    hass.bus.async_listen("fired", fired.append)

    runs = []
    for entity_id, state in changes:
        if state is None:
            hass.bus.async_fire(entity_id)
        elif isinstance(state, tuple):
            hass.states.async_set(entity_id, *state)
        else:
            hass.states.async_set(entity_id, state)
        await hass.async_block_till_done()
        runs.append(len(fired))

    return runs


@pytest.mark.parametrize(
    ("key", "expected"),
    [("to", [0, 0, 0, 1, 1]), ("from", [0, 0, 0, 0, 1])],
)
async def test_home_assistant_never_renders_a_state_trigger_template(
    hass: HomeAssistant, key: str, expected: list[int]
) -> None:
    """Test what the check relies on, against Home Assistant itself.

    The light goes to what the template would render, and back, and the
    trigger never fires. It only fires for the template's own text.
    """
    hass.states.async_set("input_select.mode", "on")
    hass.states.async_set("light.hall", "off")

    assert (
        await _runs_after(
            hass,
            _automation(triggers=[_state_trigger(**{key: WANTED})]),
            ("light.hall", "on"),
            ("light.hall", "off"),
            ("light.hall", "on"),
            ("light.hall", WANTED),
            ("light.hall", "on"),
        )
        == expected
    )


async def test_home_assistant_never_renders_an_attribute_value_template(
    hass: HomeAssistant,
) -> None:
    """Test a template as an attribute's value is compared as text too."""
    hass.states.async_set("light.hall", "on", {"brightness": 10})

    assert await _runs_after(
        hass,
        _automation(triggers=[_state_trigger(attribute="brightness", to="{{ 255 }}")]),
        ("light.hall", ("on", {"brightness": 255})),
        ("light.hall", ("on", {"brightness": 10})),
        ("light.hall", ("on", {"brightness": "{{ 255 }}"})),
    ) == [0, 0, 1]


async def test_home_assistant_never_renders_a_state_condition_template(
    hass: HomeAssistant,
) -> None:
    """Test a state condition with a template never passes.

    The light is in the state the template would render, and the condition
    still fails. Only the template's own text passes it.
    """
    hass.states.async_set("input_select.mode", "on")
    hass.states.async_set("light.hall", "on")

    assert await _runs_after(
        hass,
        _automation(conditions=[_state_condition(WANTED)]),
        ("haunt", None),
        ("light.hall", WANTED),
        ("haunt", None),
    ) == [0, 0, 1]


@pytest.mark.parametrize(
    ("automation", "expected"),
    [
        pytest.param(
            _automation(triggers=[_state_trigger(to=WANTED)]),
            {f"to: {WANTED}"},
            id="to",
        ),
        pytest.param(
            _automation(triggers=[_state_trigger(**{"from": WANTED})]),
            {f"from: {WANTED}"},
            id="from",
        ),
        pytest.param(
            _automation(triggers=[_state_trigger(not_to=WANTED)]),
            {f"not_to: {WANTED}"},
            id="not_to",
        ),
        pytest.param(
            _automation(triggers=[_state_trigger(not_from=[WANTED, "off"])]),
            {f"not_from: {WANTED}"},
            id="not_from, in a list",
        ),
        pytest.param(
            _automation(
                triggers=[_state_trigger(attribute="brightness", to=[255, WANTED])]
            ),
            {f"to: {WANTED}"},
            id="attribute value",
        ),
        pytest.param(
            _automation(
                triggers=[
                    {"platform": "state", "entity_id": "light.hall", "to": WANTED}
                ]
            ),
            {f"to: {WANTED}"},
            id="old style platform",
        ),
        pytest.param(
            _automation(triggers=[{"triggers": [_state_trigger(to=WANTED)]}]),
            {f"to: {WANTED}"},
            id="group of triggers",
        ),
        pytest.param(
            _automation(triggers=[_state_trigger(to=f"on {WANTED}")]),
            {f"to: on {WANTED}"},
            id="text around the template",
        ),
        pytest.param(
            _automation(triggers=[_spook_state_trigger(to=[WANTED])]),
            {f"to: {WANTED}"},
            id="Spook's state trigger",
        ),
        pytest.param(
            _automation(
                triggers=[_spook_state_trigger(attribute="effect", not_from=[WANTED])]
            ),
            {f"not_from: {WANTED}"},
            id="Spook's state trigger, attribute",
        ),
        pytest.param(
            _automation(conditions=[_state_condition(WANTED)]),
            {f"state: {WANTED}"},
            id="condition",
        ),
        pytest.param(
            _automation(conditions=[_state_condition(["on", WANTED])]),
            {f"state: {WANTED}"},
            id="condition, in a list",
        ),
        pytest.param(
            _automation(conditions=[_state_condition(WANTED, attribute="effect")]),
            {f"state: {WANTED}"},
            id="condition, attribute",
        ),
        pytest.param(
            _automation(
                conditions=[
                    {"condition": "not", "conditions": [_state_condition(WANTED)]}
                ]
            ),
            {f"state: {WANTED}"},
            id="condition, nested",
        ),
        pytest.param(
            _automation(actions=[_state_condition(WANTED)]),
            {f"state: {WANTED}"},
            id="condition step",
        ),
        pytest.param(
            _automation(
                actions=[
                    {"if": [_state_condition(WANTED)], "then": []},
                    {
                        "choose": [
                            {
                                "conditions": [_state_condition("{{ 1 }}")],
                                "sequence": [],
                            }
                        ]
                    },
                    {
                        "repeat": {
                            "until": [_state_condition("{{ 2 }}")],
                            "sequence": [],
                        }
                    },
                ]
            ),
            {f"state: {WANTED}", "state: {{ 1 }}", "state: {{ 2 }}"},
            id="if, choose and until",
        ),
        pytest.param(
            _automation(actions=[{"wait_for_trigger": [_state_trigger(to=WANTED)]}]),
            {f"to: {WANTED}"},
            id="wait for trigger",
        ),
        pytest.param(
            _automation(
                triggers=[
                    _state_trigger(
                        to="{{ states('input_select.mode') }}\n",
                    )
                ]
            ),
            {f"to: {WANTED}"},
            id="on one line",
        ),
    ],
)
def test_templates_compared_as_text_are_reported(
    hass: HomeAssistant, automation: dict[str, Any], expected: set[str]
) -> None:
    """Test each place a state is taken as text, with its key in front."""
    assert never_true_templates(hass, "automation", automation) == expected


@pytest.mark.parametrize(
    "automation",
    [
        pytest.param(
            _automation(triggers=[_state_trigger(to="on", **{"for": "{{ 5 }}"})]),
            id="for is rendered",
        ),
        pytest.param(
            _automation(conditions=[_state_condition("on", **{"for": "{{ 5 }}"})]),
            id="for of a condition is rendered",
        ),
        pytest.param(
            _automation(triggers=[_state_trigger(to=["on", "off"], not_from="")]),
            id="plain states",
        ),
        pytest.param(
            _automation(
                triggers=[_state_trigger(attribute="brightness", to=[255, True])]
            ),
            id="attribute values that are not text",
        ),
        pytest.param(
            _automation(conditions=[_state_condition("input_select.mode")]),
            id="an input helper's state",
        ),
        pytest.param(
            _automation(triggers=[_state_trigger(to="{{ unclosed")]),
            id="only one delimiter",
        ),
        pytest.param(
            _automation(
                triggers=[{**_state_trigger(to=WANTED), "enabled": False}],
                conditions=[{**_state_condition(WANTED), "enabled": False}],
                actions=[
                    {"if": [{**_state_condition(WANTED), "enabled": False}], "then": []}
                ],
            ),
            id="disabled",
        ),
        pytest.param(
            _automation(
                actions=[
                    {
                        "action": "notify.notify",
                        "data": {"to": WANTED, "state": WANTED},
                    },
                    {"event": "haunt", "event_data": {"state": WANTED}},
                ]
            ),
            id="payloads",
        ),
        pytest.param(
            _automation(
                triggers=[
                    {
                        "trigger": "numeric_state",
                        "entity_id": "sensor.power",
                        "above": 10,
                        "to": WANTED,
                    }
                ]
            ),
            id="another kind of trigger",
        ),
    ],
)
def test_other_values_are_left_alone(
    hass: HomeAssistant, automation: dict[str, Any]
) -> None:
    """Test what is rendered, or no template, is not reported."""
    assert never_true_templates(hass, "automation", automation) == set()


async def test_the_repair_reports_a_template_compared_as_text(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the repair names the automation and the key with the template."""
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "haunted",
                    "alias": "Haunted",
                    **_automation(
                        triggers=[_state_trigger(to=WANTED)],
                        conditions=[_state_condition(WANTED)],
                    ),
                }
            ]
        },
    )
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "on"

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_key == "automation_never_true_templates"
    assert issue.translation_placeholders == {
        "automation": "Haunted",
        "edit": "/config/automation/edit/haunted",
        "entity_id": "automation.haunted",
        "templates": f"- `state: {WANTED}`\n- `to: {WANTED}`",
    }


BLUEPRINT = """
blueprint:
  name: Hall light
  domain: automation
  input:
    mode:
      selector:
        text:
triggers:
  - trigger: state
    entity_id: light.hall
    to: !input mode
  - trigger: state
    entity_id: light.hall
    from: "{{ states('input_select.mode') }}"
    # One way of several the blueprint picks from: whoever uses it cannot
    # edit this trigger, so it is not judged.
    enabled: "{{ true }}"
actions: []
"""


@pytest.mark.parametrize(
    ("mode", "expected"),
    [("on", None), (WANTED, f"- `to: {WANTED}`")],
)
async def test_an_automation_on_a_blueprint_is_read_with_its_inputs(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    tmp_path: Path,
    mode: str,
    expected: str | None,
) -> None:
    """Test a blueprint is read with its inputs, without what it switches off."""
    hass.config.config_dir = str(tmp_path)
    blueprint = tmp_path / "blueprints" / "automation" / "frenck" / "hall.yaml"
    blueprint.parent.mkdir(parents=True)
    blueprint.write_text(BLUEPRINT, encoding="utf-8")

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "haunted",
                    "alias": "Haunted",
                    "use_blueprint": {
                        "path": "frenck/hall.yaml",
                        "input": {"mode": mode},
                    },
                }
            ]
        },
    )
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "on"

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(issue_registry, ISSUE)
    found = None if issue is None else issue.translation_placeholders["templates"]
    assert found == expected


async def test_a_draft_is_checked_for_templates_compared_as_text(
    hass: HomeAssistant,
) -> None:
    """Test a draft automation is asked about these like a saved one."""
    hass.states.async_set("input_select.mode", "on")
    hass.states.async_set("light.hall", "on")
    assert await draft_checking.async_check_draft(
        hass,
        "automation",
        _automation(triggers=[_state_trigger(to=WANTED)]),
    ) == {"templates": [f"to: {WANTED}"]}
