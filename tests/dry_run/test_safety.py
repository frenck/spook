"""Tests that a dry run cannot act, by what it holds and by what it did.

Three kinds: the code of the dry run never names anything that acts; its
step kinds are Home Assistant's own, so a new kind cannot slip by; and a
dry run of every kind of step, in a house with real automations and
scripts, leaves no call, no event, no state, no trace behind.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import ast
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.trace.const import DATA_TRACE
from homeassistant.components.trace.util import async_get_trace, async_list_traces
from homeassistant.const import MATCH_ALL
from homeassistant.core import Event, ServiceCall, callback
from homeassistant.helpers import (
    config_validation as cv,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.helpers.script import DATA_SCRIPTS
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook import dry_run
from custom_components.spook.dry_run.steps import (
    NOT_WALKED_YET,
    WALKED,
    WALKED_FOR_THE_EDITOR,
)
import pytest

from .conftest import automation

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .conftest import Calls

_PACKAGE: Final = Path(dry_run.__file__).parent

# What acts, or starts something that does: a dry run has no use for any.
_FORBIDDEN_NAMES: Final = frozenset(
    {
        "Script",
        "_ScriptRun",
        "async_add_job",
        "async_call",
        "async_create_background_task",
        "async_create_task",
        "async_create_task_internal",
        "async_fire",
        "async_fire_internal",
        "async_initialize_triggers",
        "async_run",
        "async_run_hass_job",
        "async_set",
        "async_write_ha_state",
        "create_task",
        "device_action",
    }
)
_FORBIDDEN_PREFIXES: Final = ("async_track_",)

# Everything the dry run may import from. Home Assistant's parts that only
# validate, check, render and resolve, and Spook's that only read.
_ALLOWED_IMPORTS: Final = {
    "__future__",
    # Only to let the rest of Home Assistant have its turn between two steps.
    "asyncio",
    "collections",
    "collections.abc",
    "contextlib",
    "contextvars",
    "copy",
    "dataclasses",
    "datetime",
    "difflib",
    "functools",
    # To see what asks for the time.
    "inspect",
    "itertools",
    "json",
    "math",
    "re",
    "string",
    "typing",
    "jinja2",
    "probatio",
    "homeassistant.components.automation",
    "homeassistant.components.automation.config",
    "homeassistant.components.automation.const",
    "homeassistant.components.automation.helpers",
    "homeassistant.components.blueprint",
    "homeassistant.components.light",
    "homeassistant.components.light.const",
    "homeassistant.components.light.helper",
    "homeassistant.components.script",
    "homeassistant.components.script.config",
    "homeassistant.components.script.const",
    # Only to say what a script is: its type.
    "homeassistant.components.script.entity",
    "homeassistant.components.script.helpers",
    "homeassistant.components.select",
    "homeassistant.const",
    "homeassistant.core",
    "homeassistant.exceptions",
    "homeassistant.helpers",
    "homeassistant.helpers.condition",
    "homeassistant.helpers.condition.conditions",
    "homeassistant.helpers.entity",
    "homeassistant.helpers.entity_component",
    "homeassistant.helpers.entity_platform",
    "homeassistant.helpers.script_variables",
    "homeassistant.helpers.service",
    "homeassistant.helpers.target",
    "homeassistant.helpers.template",
    "homeassistant.helpers.trace",
    "homeassistant.helpers.validation_errors",
    "homeassistant.loader",
    "homeassistant.requirements",
    "homeassistant.util",
    "..templates.reading",
    "..runs.trace_errors",
}
# From these, only these names: the rest of them acts.
_ONLY_THESE: Final = {
    "homeassistant.helpers": {"config_validation", "entity_registry"},
    "homeassistant.util": {"dt", "slugify"},
    # What a blueprint fills in, read and not written.
    "homeassistant.components.automation.helpers": {"async_get_blueprints"},
    "homeassistant.components.blueprint": {
        "BlueprintException",
        "is_blueprint_instance_config",
    },
    "homeassistant.components.script.entity": {"BaseScriptEntity"},
    "homeassistant.components.script.helpers": {"async_get_blueprints"},
    # What an integration is called, and which ones have all they require.
    # Asking for one with its requirements installs those: never here.
    "homeassistant.loader": {
        "Integration",
        "IntegrationNotFound",
        "async_get_integration",
    },
    "homeassistant.requirements": {"DATA_REQUIREMENTS_MANAGER"},
    # Who made which entity, and what the entities of an integration are.
    "homeassistant.helpers.entity": {"entity_sources"},
    "homeassistant.helpers.entity_platform": {"async_get_platforms"},
    # Rendering a call, and reading what the actions say of their fields.
    "homeassistant.helpers.service": {
        "async_get_all_descriptions",
        "async_get_cached_service_description",
        "async_prepare_call_from_config",
    },
}


def _modules() -> list[Path]:
    """Return every module of the dry run."""
    return sorted(_PACKAGE.glob("*.py"))


@pytest.mark.parametrize("module", _modules(), ids=str)
def test_the_dry_run_names_nothing_that_acts(module: Path) -> None:
    """Test no module of the dry run imports, calls or reaches for what acts."""
    tree = ast.parse(module.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        names: list[str] = []
        if isinstance(node, ast.Attribute):
            names.append(node.attr)
        elif isinstance(node, ast.Name):
            names.append(node.id)
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            names.extend(alias.name.rpartition(".")[2] for alias in node.names)
        for name in names:
            assert name not in _FORBIDDEN_NAMES, f"{module.name} names {name}"
            assert not name.startswith(_FORBIDDEN_PREFIXES), (
                f"{module.name} names {name}"
            )


@pytest.mark.parametrize("module", _modules(), ids=str)
def test_the_dry_run_imports_from_a_closed_list(module: Path) -> None:
    """Test the dry run imports only from parts known not to act.

    Adding to the list is a decision: read what the module does first.
    """
    tree = ast.parse(module.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                assert alias.name in _ALLOWED_IMPORTS, (
                    f"{module.name} imports {alias.name}"
                )
        elif isinstance(node, ast.ImportFrom):
            source = "." * node.level + (node.module or "")
            if node.level == 1:
                # Its own modules: held to the same list themselves.
                continue
            assert source in _ALLOWED_IMPORTS, f"{module.name} imports from {source}"
            if (only := _ONLY_THESE.get(source)) is not None:
                imported = {alias.name for alias in node.names}
                assert imported <= only, f"{module.name} imports {imported - only}"


def test_every_step_kind_of_home_assistant_is_decided() -> None:
    """Test each step kind Home Assistant knows is walked, or stops the walk.

    A new kind in a release of Home Assistant fails this, rather than being
    walked as something it is not.
    """
    kinds = set(cv.ACTIONS_MAP.values())

    assert set(WALKED) | set(NOT_WALKED_YET) == kinds
    assert not set(WALKED) & set(NOT_WALKED_YET)
    # An agent is told the walk stops there, the editor what it does.
    assert set(WALKED_FOR_THE_EDITOR) <= set(NOT_WALKED_YET)


# Every step kind the walk stops at, and every call that would start
# another run, each as the last step after the kinds it walks.
_STOPPING_STEPS: Final = {
    "parallel": {"parallel": [{"action": "switch.turn_on"}]},
    "event": {"event": "spooky", "event_data": {"boo": True}},
    "scene": {"scene": "scene.evening"},
    "automation_trigger": {
        "action": "automation.trigger",
        "target": {"entity_id": "automation.chained"},
    },
    "scene_turn_on": {
        "action": "scene.turn_on",
        "target": {"entity_id": "scene.evening"},
    },
    # Made with the device the house registers, see `device_action`.
    "device": {},
}

# What every walked kind looks like, before the step the walk stops at.
_WALKED_STEPS: Final = [
    {"variables": {"level": "{{ 40 + 20 }}"}},
    {"condition": "state", "entity_id": "binary_sensor.door", "state": "on"},
    {
        "if": [{"condition": "state", "entity_id": "switch.coffee", "state": "off"}],
        "then": [
            {"action": "switch.turn_on", "target": {"entity_id": "switch.coffee"}}
        ],
    },
    {
        "choose": [
            {
                "conditions": [
                    {"condition": "template", "value_template": "{{ true }}"}
                ],
                "sequence": [
                    {
                        "action": "light.turn_on",
                        "target": {"entity_id": "light.hall"},
                        "data": {"brightness_pct": "{{ level }}"},
                    }
                ],
            }
        ]
    },
    {"sequence": [{"action": "notify.phone", "data": {"message": "Boo"}}]},
    {"action": "input_boolean.turn_on", "target": {"entity_id": "input_boolean.guest"}},
    {"set_conversation_response": "Done"},
    {"repeat": {"count": 2, "sequence": [{"action": "light.toggle"}]}},
    {"action": "script.wake_up"},
    {"action": "script.turn_on", "target": {"entity_id": "script.wake_up"}},
]


@pytest.fixture
def device_action(hass: HomeAssistant) -> dict[str, Any]:
    """Return a device action on a light with a device.

    It reaches the integration without the action registry in between.
    """
    entry = MockConfigEntry(domain="light")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("light", "hall")}
    )
    light = er.async_get(hass).async_get_or_create(
        "light", "light", "hall", device_id=device.id, suggested_object_id="hall"
    )
    return {
        "device_id": device.id,
        "domain": "light",
        "entity_id": light.id,
        "type": "turn_on",
    }


@pytest.fixture
async def haunted_house(hass: HomeAssistant, house: Calls) -> Calls:
    """Add what a step could start: a script, a scene, another automation."""
    assert await async_setup_component(
        hass,
        "script",
        {"script": {"wake_up": {"sequence": [{"action": "light.turn_on"}]}}},
    )
    assert await async_setup_component(
        hass,
        "scene",
        {"scene": [{"name": "Evening", "entities": {"switch.coffee": "on"}}]},
    )
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "chained",
                    "alias": "Chained",
                    "triggers": [{"trigger": "event", "event_type": "spooky"}],
                    "actions": [{"action": "light.turn_off"}],
                },
                {
                    "id": "watched",
                    "alias": "Watched",
                    **automation(*_WALKED_STEPS),
                },
            ]
        },
    )
    await hass.async_block_till_done()
    return house


def _snapshot(hass: HomeAssistant) -> dict[str, Any]:
    """Return everything a run would leave behind in the house."""
    return {
        "states": [state.as_dict() for state in hass.states.async_all()],
        "traces": {key: len(traces) for key, traces in hass.data[DATA_TRACE].items()},
        "scripts": len(hass.data.get(DATA_SCRIPTS, {})),
    }


@pytest.mark.parametrize("stopping", sorted(_STOPPING_STEPS))
async def test_a_dry_run_leaves_nothing_behind(
    hass: HomeAssistant,
    haunted_house: Calls,
    device_action: dict[str, Any],
    stopping: str,
) -> None:
    """Test a dry run of every kind of step calls, fires and changes nothing."""
    step = device_action if stopping == "device" else _STOPPING_STEPS[stopping]
    config = automation(*_WALKED_STEPS, step)

    events: list[Event] = []

    @callback
    def _heard(event: Event) -> None:
        events.append(event)

    hass.bus.async_listen(MATCH_ALL, _heard)
    before = _snapshot(hass)

    answer = await dry_run.async_dry_run(hass, "automation", config)
    # And one that runs in the house, which must not count as having run.
    await dry_run.async_dry_run(
        hass, "automation", automation(*_WALKED_STEPS), entity_id="automation.watched"
    )
    await hass.async_block_till_done()

    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == f"action/{len(_WALKED_STEPS)}"
    assert not any(haunted_house.values())
    assert not events
    assert _snapshot(hass) == before


@pytest.mark.usefixtures("house")
async def test_a_dry_run_inside_a_run_leaves_its_trace_alone(
    hass: HomeAssistant,
) -> None:
    """Test a dry run asked from inside a real run writes nothing in its trace.

    An assistant can be asked from a script, whose trace is running while
    the dry run renders. A template that notes an error notes it on the
    step of whatever trace runs at the time, so the dry run renders on its
    own. The draft reads a variable nobody set, in a step and in a call.
    """
    draft = automation(
        {"variables": {"level": "{{ nobody_set_this }}"}},
        {"action": "notify.phone", "data": {"message": "{{ nor_this }}"}},
    )
    answers: list[dict[str, Any]] = []

    async def _dry_run(_call: ServiceCall) -> None:
        answers.append(await dry_run.async_dry_run(hass, "automation", draft))

    hass.services.async_register("assistant", "dry_run", _dry_run)
    assert await async_setup_component(
        hass,
        "script",
        {"script": {"ask": {"sequence": [{"action": "assistant.dry_run"}]}}},
    )
    await hass.services.async_call("script", "ask", blocking=True)
    await hass.async_block_till_done()

    assert answers[0]["ends"] == "finished"
    (listed,) = await async_list_traces(hass, "script", "script.ask")
    steps = (await async_get_trace(hass, "script.ask", listed["run_id"]))["trace"]
    assert set(steps) == {"sequence/0"}
    assert all("template_errors" not in step for step in steps["sequence/0"])
