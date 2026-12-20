"""Tests for the automation unknown template variables repair."""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import async_fire_time_changed
import pytest

from homeassistant.exceptions import TemplateError
from homeassistant.helpers.template import Template
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.writing import draft_checking
from custom_components.spook.ectoplasms.automation.repairs.unknown_template_variables import (
    SpookRepair,
)
from custom_components.spook.templates.unknown_functions import (
    TEMPLATE_ENVIRONMENT,
    template_globals,
)
from custom_components.spook.templates.unknown_variables import (
    unknown_template_variables,
)
from tests.documentation_helpers import REFERRAL
from tests.repair_helpers import async_issue_about

from tests.ectoplasms.automation.repairs.haunted import (
    EVENT,
    async_reload,
    automation,
    event,
)

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

ISSUE = "automation_unknown_template_variables_automation.haunted"

# `'off'` was meant.
FORGOTTEN_QUOTES = "{{ states('light.hall') != off }}"
FINE = "{{ states('light.hall') != 'off' }}"


async def _found(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> set[str] | None:
    """Inspect, and return the names reported, or `None` without an issue."""
    await SpookRepair(hass).async_inspect()

    if (issue := async_issue_about(issue_registry, ISSUE)) is None:
        return None
    return {
        line.removeprefix("- `").removesuffix("`")
        for line in issue.translation_placeholders["variables"].splitlines()
    }


async def _set_up(hass: HomeAssistant, **config: Any) -> None:
    """Set up the haunted automation."""
    assert await async_setup_component(hass, "automation", automation(**config))
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "on"


# The premise, against Home Assistant itself.


@pytest.mark.parametrize(
    ("template", "rendered"),
    [
        # Rendered as nothing, and compared as that.
        (FORGOTTEN_QUOTES, True),
        ("{{ states('light.hall') == off }}", False),
        ("{{ state_attr('update.hall', installed_version) }}", None),
        ("{{ forgotten }}", ""),
    ],
)
async def test_home_assistant_renders_the_name_as_nothing(
    hass: HomeAssistant, template: str, rendered: Any
) -> None:
    """Test a name nothing gives a value renders as nothing, every time."""
    hass.states.async_set("light.hall", "off")
    for _ in range(3):
        assert Template(template, hass).async_render({"this": None}) == rendered


async def test_home_assistant_raises_a_step_deeper(hass: HomeAssistant) -> None:
    """Test a member of a name nothing gives a value raises."""
    with pytest.raises(TemplateError, match="'sensor' is undefined"):
        Template("{{ sensor.temperature }}", hass).async_render({})


# The repair.


async def test_a_name_nothing_gives_a_value_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test names read in a condition, a step, a wait and a choose are reported."""
    await _set_up(
        hass,
        conditions=["{{ state_attr('update.hall', installed_version) }}"],
        actions=[
            event(FORGOTTEN_QUOTES),
            event(FINE),
            {"wait_template": "{{ sensor.temperature > 20 }}"},
            {
                "choose": [
                    {
                        "conditions": "{{ is_state('light.hall', on) }}",
                        "sequence": [],
                    }
                ]
            },
        ],
    )

    assert await _found(hass, issue_registry) == {
        "installed_version",
        "off",
        "on",
        "sensor",
    }

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_key == "automation_unknown_template_variables"
    assert issue.translation_placeholders == {
        "automation": "Haunted",
        "edit": "/config/automation/edit/haunted",
        "entity_id": "automation.haunted",
        "variables": "- `installed_version`\n- `off`\n- `on`\n- `sensor`",
    }
    assert issue.learn_more_url == (
        f"https://spook.boo/automation{REFERRAL}#unknown-template-variables"
    )


@pytest.mark.parametrize(
    "template",
    [
        "{{ x if x is defined else 0 }}",
        "{% if x is defined %}{{ x }}{% endif %}",
        "{{ x | default(0) }}",
        "{{ x | d(0) }}",
    ],
)
async def test_a_guarded_name_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, template: str
) -> None:
    """Test a name the template asks about first, or gives a default, is fine."""
    await _set_up(hass, actions=[event(template)])

    assert await _found(hass, issue_registry) is None


async def test_what_the_automation_gives_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a variable set anywhere in the automation, and a response, are fine.

    Set at the top, by a step, inside `choose`, `if`, `repeat` and
    `parallel`, and only for the triggers. A variable set further on is
    fine before it too: which run gets where is not read.
    """
    await _set_up(
        hass,
        trigger_variables={"for_the_triggers": 1},
        variables={"on_top": 1},
        actions=[
            event(
                "{{ on_top }}{{ by_a_step }}{{ in_choose }}{{ in_if }}"
                "{{ in_repeat }}{{ in_parallel }}{{ answer }}{{ for_the_triggers }}"
            ),
            {"variables": {"by_a_step": 1}},
            {
                "choose": [
                    {
                        "conditions": [],
                        "sequence": [{"variables": {"in_choose": 1}}],
                    }
                ]
            },
            {"if": [], "then": [{"variables": {"in_if": 1}}]},
            {
                "repeat": {
                    "for_each": [1, 2],
                    "sequence": [
                        {"variables": {"in_repeat": 1}},
                        event("{{ repeat.item }}{{ repeat.index }}"),
                    ],
                }
            },
            {"parallel": [{"variables": {"in_parallel": 1}}]},
            {"action": "a.b", "response_variable": "answer"},
        ],
    )

    assert await _found(hass, issue_registry) is None


async def test_what_home_assistant_and_the_template_give_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test what every run is handed, what the template sets and Jinja's constants are fine."""
    await _set_up(
        hass,
        actions=[
            event("{{ trigger.id }}{{ this.entity_id }}{{ context.id }}"),
            {"wait_template": "{{ true }}"},
            event("{{ wait.completed }}"),
            event("{% set x = 1 %}{% for y in [x] %}{{ y }}{% endfor %}"),
            event("{% set ns = namespace(n=0) %}{{ ns.n }}"),
            event("{% macro m(a) %}{{ a }}{% endmacro %}{{ m(1) }}"),
            event("{% with z = 1 %}{{ z }}{% endwith %}"),
            event("{{ true }}{{ false }}{{ none }}{{ True }}{{ False }}{{ None }}"),
        ],
    )

    assert await _found(hass, issue_registry) is None


async def test_template_globals_are_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test every name of Home Assistant's template environment is fine, read as a value."""
    names = sorted(template_globals(hass))
    assert {"as_timestamp", "is_state", "now", "states"} <= set(names)

    actions = [event(f"{{{{ {name} }}}}") for name in names]
    assert (
        unknown_template_variables(hass, {"triggers": [EVENT], "actions": actions})
        == set()
    )

    await _set_up(hass, actions=actions)
    assert await _found(hass, issue_registry) is None


async def test_a_global_added_by_an_integration_clears_the_issue(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the issue goes once an integration loads that adds the name."""
    await _set_up(hass, actions=[event("{{ spooky }}")])
    assert await _found(hass, issue_registry) == {"spooky"}

    repair = SpookRepair(hass)
    await repair.async_activate()
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
    await hass.async_block_till_done()
    assert async_issue_about(issue_registry, ISSUE)

    hass.data[TEMPLATE_ENVIRONMENT].globals["spooky"] = "boo"
    hass.bus.async_fire("component_loaded", {"component": "spooky"})
    await hass.async_block_till_done()
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
    await hass.async_block_till_done()

    assert async_issue_about(issue_registry, ISSUE) is None
    await repair.async_deactivate()


async def test_trigger_templates_are_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the templates of the triggers are not read.

    They render with what the triggers see, not with what a run is given.
    The `trigger_variables` render limited, and are left out too.
    """
    await _set_up(
        hass,
        trigger_variables={"a": "{{ forgotten }}"},
        triggers=[
            {"trigger": "template", "value_template": FORGOTTEN_QUOTES},
            {**EVENT, "variables": {"b": "{{ forgotten }}"}},
            {
                "trigger": "state",
                "entity_id": "light.hall",
                "for": "{{ forgotten }}",
            },
        ],
    )

    assert await _found(hass, issue_registry) is None


async def test_a_wait_for_trigger_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the triggers a step waits for are not read.

    An MQTT trigger hands its template `value` and `value_json`, a numeric
    state trigger `state`.
    """
    await _set_up(
        hass,
        actions=[
            {
                "wait_for_trigger": [
                    {"trigger": "template", "value_template": FORGOTTEN_QUOTES},
                    {
                        "trigger": "numeric_state",
                        "entity_id": "sensor.hall",
                        "value_template": "{{ state.state }}",
                        "above": 1,
                    },
                ]
            },
            {"wait_template": "{{ wait.trigger is none }}"},
        ],
    )

    assert await _found(hass, issue_registry) is None


async def test_the_state_a_numeric_state_condition_is_handed_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test `state` in the template of a numeric state condition is fine."""
    await _set_up(
        hass,
        conditions=[
            {
                "condition": "numeric_state",
                "entity_id": "sensor.hall",
                "value_template": "{{ state.attributes.temperature }}",
                "above": 20,
            }
        ],
    )

    assert await _found(hass, issue_registry) is None


async def test_a_disabled_step_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a step that never runs is not reported."""
    await _set_up(hass, actions=[{**event(FORGOTTEN_QUOTES), "enabled": False}])

    assert await _found(hass, issue_registry) is None


# Run by a caller with a value of its own, like `automation.trigger` with
# `variables`, behind a condition asking for it. Issue #3297.
GUARDED = "{{ desk_action is defined }}"
DESK_ACTIONS = [
    {
        "choose": [
            {
                "conditions": [
                    {
                        "condition": "template",
                        "value_template": '{{ desk_action == "on" }}',
                    }
                ],
                "sequence": [event("On")],
            },
            {
                "conditions": [
                    {
                        "condition": "template",
                        "value_template": '{{ desk_action == "off" }}',
                    }
                ],
                "sequence": [event("Off")],
            },
        ]
    }
]


@pytest.mark.parametrize("triggers", [{"triggers": []}, {"triggers": None}, {}])
def test_an_automation_without_triggers_is_left_alone(
    hass: HomeAssistant, triggers: dict[str, Any]
) -> None:
    """Test an automation only a caller runs is not read: the caller gives the values."""
    config = {**triggers, "actions": [event(FORGOTTEN_QUOTES)]}

    assert unknown_template_variables(hass, config) == set()
    assert unknown_template_variables(hass, {**config, "trigger": [EVENT]}) == {"off"}


async def test_an_automation_without_triggers_is_not_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the automation of issue #3297, as written, is not reported."""
    await _set_up(
        hass,
        triggers=[],
        conditions=[{"condition": "template", "value_template": GUARDED}],
        actions=DESK_ACTIONS,
    )

    assert await _found(hass, issue_registry) is None


@pytest.mark.parametrize(
    "guard",
    [
        GUARDED,
        {"condition": "template", "value_template": GUARDED},
        {"condition": "template", "value_template": GUARDED, "enabled": True},
        {"condition": "template", "value_template": GUARDED, "enabled": "on"},
        {"condition": "template", "value_template": GUARDED, "enabled": 1},
        f" {GUARDED}\n",
        "{{ desk_action is not undefined }}",
        "{{ not desk_action is undefined }}",
        "{{ is_state('light.hall', 'on') and desk_action is defined }}",
    ],
)
async def test_a_name_a_condition_of_the_automation_asks_for_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, guard: Any
) -> None:
    """Test a name the automation only goes on with is fine in every step after.

    A condition of the automation that only holds with a value for the name
    stops every run without one, so every condition after it and every
    action has it.
    """
    await _set_up(
        hass,
        conditions=[
            "{{ true }}",
            guard,
            "{{ desk_action != 'off' }}",
        ],
        actions=DESK_ACTIONS,
    )

    assert await _found(hass, issue_registry) is None


def test_a_guard_nested_too_deep_is_no_guard(hass: HomeAssistant) -> None:
    """Test a guard too deep to read is not one, and reading it does not fail."""
    deep = " and ".join(["desk_action is defined"] * 3000)
    config = {
        "triggers": [EVENT],
        "conditions": [f" {{{{ {deep} }}}}"],
        "actions": DESK_ACTIONS,
    }

    assert unknown_template_variables(hass, config) == {"desk_action"}


@pytest.mark.parametrize(
    ("config", "reported"),
    [
        # Held even without a value.
        ({"conditions": ["{{ desk_action is undefined }}"]}, {"desk_action"}),
        ({"conditions": ["{{ desk_action | default('on') }}"]}, {"desk_action"}),
        ({"conditions": ["{{ desk_action is none }}"]}, {"desk_action"}),
        # Holds when either does.
        (
            {"conditions": [{"condition": "or", "conditions": [GUARDED, "{{ 1 }}"]}]},
            {"desk_action"},
        ),
        ({"conditions": ["{{ desk_action is defined or true }}"]}, {"desk_action"}),
        # Text around it: whatever renders, it is not one value held true.
        ({"conditions": [f"x {GUARDED}"]}, {"desk_action"}),
        # Maybe not checked at all.
        (
            {
                "conditions": [
                    {
                        "condition": "template",
                        "value_template": GUARDED,
                        "enabled": "{{ is_state('light.hall', 'on') }}",
                    }
                ]
            },
            {"desk_action"},
        ),
        # Only for the branch it is in.
        (
            {
                "actions": [
                    {"choose": [{"conditions": [GUARDED], "sequence": []}]},
                    *DESK_ACTIONS,
                ]
            },
            {"desk_action"},
        ),
        # Rendered before the condition is checked.
        (
            {
                "variables": {"desk": "{{ desk_action }}"},
                "conditions": [GUARDED],
            },
            {"desk_action"},
        ),
        (
            {"conditions": ["{{ desk_action == 'on' }}", GUARDED]},
            {"desk_action"},
        ),
        # Reported in the condition itself.
        ({"conditions": ["{{ desk_action }}"]}, {"desk_action"}),
        (
            {
                "conditions": [
                    "{{ desk_action.startswith('o') and desk_action is string }}"
                ]
            },
            {"desk_action"},
        ),
        # Asks for another name.
        ({"conditions": ["{{ desk is defined }}"]}, {"desk_action"}),
    ],
)
def test_a_name_asked_for_elsewhere_is_reported(
    hass: HomeAssistant, config: dict[str, Any], reported: set[str]
) -> None:
    """Test a guard that does not stop every run without the name changes nothing."""
    config = {"triggers": [EVENT], "actions": DESK_ACTIONS, **config}

    assert unknown_template_variables(hass, config) == reported


async def test_a_reload_with_the_template_fixed_clears_the_issue(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the issue goes once the fixed automation is reloaded."""
    await _set_up(hass, actions=[event(FORGOTTEN_QUOTES)])
    assert await _found(hass, issue_registry) == {"off"}

    repair = SpookRepair(hass)
    await repair.async_activate()

    await async_reload(hass, actions=[event(FINE)])

    assert async_issue_about(issue_registry, ISSUE) is None
    await repair.async_deactivate()


async def test_an_automation_that_failed_to_load_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a broken automation is not reported: Home Assistant says so itself."""
    assert await async_setup_component(
        hass,
        "automation",
        automation(
            triggers=[{"trigger": "no_such_platform"}],
            actions=[event(FORGOTTEN_QUOTES)],
        ),
    )
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "unavailable"

    assert await _found(hass, issue_registry) is None


BLUEPRINT = """
blueprint:
  name: Hall light
  domain: automation
  input:
    value:
      selector:
        template:
triggers:
  - trigger: event
    event_type: haunt
actions:
  - event: spooked
    event_data:
      value: !input value
  - event: spooked
    event_data:
      value: "{{ states('light.hall') != off }}"
"""


async def test_an_automation_on_a_blueprint_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, tmp_path: Path
) -> None:
    """Test an automation made from a blueprint is not read at all.

    Its templates and its variables are the blueprint's.
    """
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
                        "input": {"value": "{{ forgotten }}"},
                    },
                }
            ]
        },
    )
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "on"

    assert await _found(hass, issue_registry) is None


async def test_a_draft_is_checked_for_unknown_template_variables(
    hass: HomeAssistant,
) -> None:
    """Test a draft automation is asked about its templates like a saved one."""
    hass.states.async_set("light.hall", "on")
    assert await draft_checking.async_check_draft(
        hass,
        "automation",
        {"triggers": [EVENT], "actions": [event(FORGOTTEN_QUOTES), event(FINE)]},
    ) == {"variables": ["off"]}


class _Written:  # pylint: disable=too-few-public-methods
    """An automation as written, without anything loaded from it."""

    def __init__(self, raw_config: dict[str, Any]) -> None:
        """Hold the configuration."""
        self.raw_config = raw_config


async def test_use_blueprint_as_written_is_left_alone(hass: HomeAssistant) -> None:
    """Test a configuration that says it uses a blueprint is not read.

    Like a draft, which has no blueprint loaded to point to.
    """
    repair = SpookRepair(hass)
    actions = [event(FORGOTTEN_QUOTES)]

    found = await repair._async_compute_unknown_references(  # noqa: SLF001
        _Written({"triggers": [EVENT], "actions": actions})
    )
    assert found == {"off"}

    found = await repair._async_compute_unknown_references(  # noqa: SLF001
        _Written(
            {
                "use_blueprint": {"path": "hall.yaml"},
                "triggers": [EVENT],
                "actions": actions,
            }
        )
    )
    assert found == set()
