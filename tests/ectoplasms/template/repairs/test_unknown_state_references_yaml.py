"""Tests for unknown state references in template entities from YAML."""

# The cleanup round is what an issue keyed to its findings needs looking at,
# and there is no public way to it.
# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from datetime import timedelta
import logging
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest
from pytest_homeassistant.common import async_fire_time_changed
from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.climate import ClimateEntity
from homeassistant.components.light import LightEntity
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.ectoplasms.template.repairs import (
    unknown_state_references,
)
from custom_components.spook.ectoplasms.template.repairs.unknown_state_references import (
    SpookRepair,
)
from tests.entity_objects import give_entity_objects
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from collections.abc import Iterable
    from pathlib import Path

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

    from custom_components.spook.repairs import UnknownName

PREFIX = "template_unknown_state_references"

# A difference in case alone is reported for a light without asking the
# recorder, which keeps these tests about reading the configuration.
WRONG = "{{ is_state('light.kitchen', 'On') }}"
FOUND = "- `On` for `light.kitchen` (did you mean `on`?)"
TRIGGER = {"trigger": "event", "event_type": "spook"}
STATE_TRIGGER = {"trigger": "state", "entity_id": "light.kitchen", "to": "On"}
STATE_CONDITION = {"condition": "state", "entity_id": "light.kitchen", "state": "On"}


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts.

    The recorder fixtures insist on going first, and the shared fixture that
    enables custom integrations starts Home Assistant.
    """
    _ = recorder_db_url, enable_custom_integrations


def _kitchen(hass: HomeAssistant) -> None:
    """Have a light core holds, so its states are a fixed set."""
    give_entity_objects(hass, "light.kitchen", kind=LightEntity)
    hass.states.async_set("light.kitchen", "off")


async def _setup(hass: HomeAssistant, *sections: dict[str, Any]) -> None:
    """Set up template entities the way `template:` in YAML does."""
    assert await async_setup_component(hass, "template", {"template": list(sections)})
    await hass.async_block_till_done()


def _issue(issue_registry: ir.IssueRegistry, entity_id: str) -> ir.IssueEntry | None:
    """Return the issue about a template entity, if there is one."""
    return async_issue_about(issue_registry, f"{PREFIX}_{entity_id}")


def _states(issue_registry: ir.IssueRegistry, entity_id: str) -> str:
    """Return the states the issue about a template entity lists."""
    issue = _issue(issue_registry, entity_id)
    assert issue
    assert issue.translation_placeholders
    return issue.translation_placeholders["states"]


def _logged(caplog: pytest.LogCaptureFixture) -> list[str]:
    """Return what was logged, but for the warning about custom integrations."""
    return [
        record.getMessage()
        for record in caplog.records
        if record.name != "homeassistant.loader"
    ]


# What core does with a state its entity is never in: nothing, and quietly.
# Should any of these ever start to fail, core tells people itself, and this
# repair needs another look.


async def test_premise_a_template_with_a_wrong_state_is_never_true(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test core renders a wrong state as false, and says nothing."""
    hass.states.async_set("light.kitchen", "on")
    with caplog.at_level(logging.WARNING):
        await _setup(hass, {"binary_sensor": {"name": "Haunted", "state": WRONG}})
        hass.states.async_set("light.kitchen", "off")
        await hass.async_block_till_done()
        hass.states.async_set("light.kitchen", "on")
        await hass.async_block_till_done()

    state = hass.states.get("binary_sensor.haunted")
    assert state
    assert state.state == "off"
    assert not _logged(caplog)


async def test_premise_a_trigger_on_a_wrong_state_never_fires(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test core loads a trigger on a wrong state, and it never fires."""
    hass.states.async_set("light.kitchen", "off")
    with caplog.at_level(logging.WARNING):
        await _setup(
            hass,
            {
                "triggers": [STATE_TRIGGER],
                "sensor": {"name": "Haunted", "state": "fired"},
            },
        )
        hass.states.async_set("light.kitchen", "on")
        await hass.async_block_till_done()

    state = hass.states.get("sensor.haunted")
    assert state
    assert state.state == "unknown"
    assert not _logged(caplog)


async def test_premise_a_condition_on_a_wrong_state_never_passes(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test core loads a condition on a wrong state, and it never passes."""
    hass.states.async_set("cover.garage", "open")
    with caplog.at_level(logging.WARNING):
        await _setup(
            hass,
            {
                "triggers": [TRIGGER],
                "conditions": [
                    {
                        "condition": "state",
                        "entity_id": "cover.garage",
                        "state": "opened",
                    }
                ],
                "sensor": {"name": "Haunted", "state": "passed"},
            },
        )
        hass.bus.async_fire("spook")
        await hass.async_block_till_done()

    state = hass.states.get("sensor.haunted")
    assert state
    assert state.state == "unknown"
    assert not _logged(caplog)

    # The same section with a state the cover is in does pass, so it is the
    # state that keeps it out.
    with patch(
        "homeassistant.config.load_yaml_config_file",
        return_value={
            "template": [
                {
                    "triggers": [TRIGGER],
                    "conditions": [
                        {
                            "condition": "state",
                            "entity_id": "cover.garage",
                            "state": "open",
                        }
                    ],
                    "sensor": {"name": "Haunted", "state": "passed"},
                }
            ]
        },
    ):
        await hass.services.async_call("template", "reload", blocking=True)
        await hass.async_block_till_done()
    hass.bus.async_fire("spook")
    await hass.async_block_till_done()

    state = hass.states.get("sensor.haunted")
    assert state
    assert state.state == "passed"


# What is reported.


async def test_state_based_entity_is_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a state based template entity holding a light to a wrong state."""
    _kitchen(hass)
    await _setup(hass, {"binary_sensor": {"name": "Haunted", "state": WRONG}})

    await SpookRepair(hass).async_inspect()

    issue = _issue(issue_registry, "binary_sensor.haunted")
    assert issue
    assert issue.translation_key == f"{PREFIX}_yaml"
    assert issue.issue_domain == "template"
    assert (
        issue.learn_more_url == "https://spook.boo/template#unknown-referenced-states"
    )
    assert issue.translation_placeholders == {
        "states": FOUND,
        "name": "Haunted",
        "entity_id": "binary_sensor.haunted",
    }


@pytest.mark.parametrize(
    "config",
    [
        pytest.param({"state": WRONG}, id="state"),
        pytest.param({"state": "1", "availability": WRONG}, id="availability"),
        pytest.param({"state": "1", "attributes": {"glow": WRONG}}, id="attributes"),
        pytest.param({"state": "1", "icon": WRONG}, id="icon"),
        pytest.param({"state": "1", "picture": WRONG}, id="picture"),
        pytest.param(
            {"state": "{{ glow }}", "variables": {"glow": WRONG}}, id="variables"
        ),
        pytest.param(
            {"state": "{{ states('light.kitchen') == 'On' }}"}, id="comparison"
        ),
    ],
)
async def test_every_template_field_is_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    config: dict[str, Any],
) -> None:
    """Test each template of a template entity is read."""
    _kitchen(hass)
    await _setup(hass, {"sensor": {"name": "Haunted", **config}})

    await SpookRepair(hass).async_inspect()

    assert _states(issue_registry, "sensor.haunted") == FOUND


async def test_actions_of_a_switch_are_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a condition step in the `turn_on` of a template switch is read."""
    _kitchen(hass)
    await _setup(
        hass,
        {
            "switch": {
                "name": "Haunted switch",
                "state": "{{ true }}",
                "turn_on": [STATE_CONDITION],
                "turn_off": [],
            }
        },
    )

    await SpookRepair(hass).async_inspect()

    assert _states(issue_registry, "switch.haunted_switch") == FOUND


@pytest.mark.parametrize(
    ("section", "own"),
    [
        pytest.param({"triggers": [STATE_TRIGGER]}, {}, id="state trigger"),
        pytest.param(
            {"triggers": [TRIGGER], "conditions": [STATE_CONDITION]},
            {},
            id="state condition",
        ),
        pytest.param(
            {
                "triggers": [TRIGGER],
                "conditions": [{"condition": "template", "value_template": WRONG}],
            },
            {},
            id="template condition",
        ),
        pytest.param(
            {"triggers": [TRIGGER], "actions": [STATE_CONDITION]},
            {},
            id="action",
        ),
        pytest.param(
            {"triggers": [TRIGGER], "variables": {"glow": WRONG}},
            {},
            id="variables",
        ),
        pytest.param({"triggers": [TRIGGER]}, {"state": WRONG}, id="state"),
    ],
)
async def test_trigger_based_entity_is_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    section: dict[str, Any],
    own: dict[str, Any],
) -> None:
    """Test a trigger based entity is read with what its section shares."""
    _kitchen(hass)
    await _setup(hass, {**section, "sensor": {"name": "Haunted", "state": "1", **own}})

    await SpookRepair(hass).async_inspect()

    assert _states(issue_registry, "sensor.haunted") == FOUND


async def test_states_the_entity_can_be_in_are_fine(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test template entities naming a state the light can be in are fine."""
    _kitchen(hass)
    right = "{{ is_state('light.kitchen', 'on') }}"
    await _setup(
        hass,
        {"binary_sensor": {"name": "Fine", "state": right}},
        {
            "triggers": [{**STATE_TRIGGER, "to": "on"}],
            "conditions": [{**STATE_CONDITION, "state": "on"}],
            "sensor": {"name": "Fine trigger", "state": right},
        },
    )

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, "binary_sensor.fine") is None
    assert _issue(issue_registry, "sensor.fine_trigger") is None


@pytest.mark.usefixtures("recorder_mock")
async def test_attribute_value_is_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a value an attribute never has is listed like an automation's."""
    give_entity_objects(hass, "climate.living_room", kind=ClimateEntity)
    hass.states.async_set("climate.living_room", "heat", {"hvac_action": "idle"})
    await async_wait_recording_done(hass)
    await _setup(
        hass,
        {
            "triggers": [
                {
                    "trigger": "state",
                    "entity_id": "climate.living_room",
                    "attribute": "hvac_action",
                    "to": "Heating",
                }
            ],
            "sensor": {"name": "Haunted", "state": "1"},
        },
    )

    await SpookRepair(hass).async_inspect()

    assert _states(issue_registry, "sensor.haunted") == (
        "- `hvac_action` of `climate.living_room`: `Heating` (did you mean `heating`?)"
    )


async def test_attributes_named_like_a_condition_are_not_one(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test attributes the entity is given are not read as a condition.

    Their names are the user's own: `condition`, `entity_id` and `state`
    next to each other are three things the entity shows.
    """
    _kitchen(hass)
    await _setup(
        hass,
        {
            "sensor": {
                "name": "Haunted",
                "state": "1",
                "attributes": {
                    "condition": "state",
                    "entity_id": "light.kitchen",
                    "state": "On",
                },
            }
        },
    )

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, "sensor.haunted") is None


@pytest.mark.parametrize(
    "section",
    [
        pytest.param(
            {
                "triggers": [{**STATE_TRIGGER, "enabled": False}, TRIGGER],
                "sensor": {"name": "Parked", "state": "1"},
            },
            id="trigger",
        ),
        pytest.param(
            {
                "triggers": [TRIGGER],
                "conditions": [{**STATE_CONDITION, "enabled": False}],
                "sensor": {"name": "Parked", "state": "1"},
            },
            id="condition",
        ),
        pytest.param(
            {
                "triggers": [TRIGGER],
                "actions": [{**STATE_CONDITION, "enabled": False}],
                "sensor": {"name": "Parked", "state": "1"},
            },
            id="step",
        ),
        pytest.param(
            {
                "triggers": [TRIGGER],
                "actions": [
                    {
                        "enabled": False,
                        "wait_template": WRONG,
                    }
                ],
                "sensor": {"name": "Parked", "state": "1"},
            },
            id="template in a step",
        ),
    ],
)
async def test_disabled_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    section: dict[str, Any],
) -> None:
    """Test what only a disabled trigger, condition or step names is left out."""
    _kitchen(hass)
    await _setup(hass, section)

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, "sensor.parked") is None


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
    condition: state
    entity_id: light.kitchen
    state: "On"
sensor:
  state: "{{ way }}"
"""


async def test_blueprint_switched_off_steps_are_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    tmp_path: Path,
) -> None:
    """Test a step a blueprint switches off with a template is left out.

    Whoever uses the blueprint cannot edit it. Written down by hand, the
    same is still read.
    """
    _kitchen(hass)
    hass.config.config_dir = str(tmp_path)
    blueprint = tmp_path / "blueprints" / "template" / "frenck" / "pick.yaml"
    blueprint.parent.mkdir(parents=True)
    blueprint.write_text(BLUEPRINT, encoding="utf-8")

    await _setup(
        hass,
        {"use_blueprint": {"path": "frenck/pick.yaml"}, "name": "Picked"},
        {
            "triggers": [TRIGGER],
            "actions": [{**STATE_CONDITION, "enabled": "{{ false }}"}],
            "sensor": {"name": "By hand", "state": "1"},
        },
    )
    assert hass.states.get("sensor.picked")

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, "sensor.picked") is None
    assert _states(issue_registry, "sensor.by_hand") == FOUND


# A blueprint whose entity has an attribute called `enabled`, holding a
# template. That is something the entity shows, not a switch on a step.
BLUEPRINT_ENABLED_ATTRIBUTE = """
blueprint:
  name: Shows enabled
  domain: template
sensor:
  state: "1"
  attributes:
    enabled: "{{ is_state('light.kitchen', 'On') }}"
"""


async def test_blueprint_attribute_called_enabled_is_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    tmp_path: Path,
) -> None:
    """Test an attribute called `enabled` on a blueprint entity is still read."""
    _kitchen(hass)
    hass.config.config_dir = str(tmp_path)
    blueprint = tmp_path / "blueprints" / "template" / "frenck" / "shows.yaml"
    blueprint.parent.mkdir(parents=True)
    blueprint.write_text(BLUEPRINT_ENABLED_ATTRIBUTE, encoding="utf-8")

    await _setup(
        hass, {"use_blueprint": {"path": "frenck/shows.yaml"}, "name": "Shows"}
    )
    assert hass.states.get("sensor.shows")

    await SpookRepair(hass).async_inspect()

    assert _states(issue_registry, "sensor.shows") == FOUND


async def test_one_issue_per_entity_with_only_its_own_findings(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test entities sharing a section are not blamed for each other."""
    _kitchen(hass)
    await _setup(
        hass,
        {
            "sensor": [
                {"name": "Haunted", "state": WRONG},
                {"name": "Fine", "state": "{{ is_state('light.kitchen', 'on') }}"},
            ]
        },
    )

    await SpookRepair(hass).async_inspect()

    assert _states(issue_registry, "sensor.haunted") == FOUND
    assert _issue(issue_registry, "sensor.fine") is None


async def test_the_same_state_compared_twice_is_one_finding(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a state named in a trigger and in a template is listed once."""
    _kitchen(hass)
    await _setup(
        hass,
        {
            "triggers": [STATE_TRIGGER],
            "sensor": {
                "name": "Haunted",
                "state": "{{ states('light.kitchen') == 'On' }}",
            },
        },
    )

    await SpookRepair(hass).async_inspect()

    assert _states(issue_registry, "sensor.haunted") == FOUND


# When it goes away.


def _reload_with(fixed: dict[str, Any]) -> Any:
    """Return what makes a template reload read this configuration."""
    return patch(
        "homeassistant.config.load_yaml_config_file",
        return_value={"template": [fixed]},
    )


async def test_fixed_and_reloaded_is_cleared(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issue goes once the entity is fixed and reloaded.

    Also what the repair remembers of an entity: a reload hands it a new
    configuration, which is read again rather than taken from the last round.
    """
    _kitchen(hass)
    await _setup(hass, {"sensor": {"name": "Haunted", "state": WRONG}})
    repair = SpookRepair(hass)
    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, "sensor.haunted")

    right = "{{ is_state('light.kitchen', 'on') }}"
    with _reload_with({"sensor": {"name": "Haunted", "state": right}}):
        await hass.services.async_call("template", "reload", blocking=True)
        await hass.async_block_till_done()

    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, "sensor.haunted") is None


async def test_reloaded_while_asking_is_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test an entity reloaded while the recorder was asked is not reported.

    What was found is about a configuration it no longer has. Reloading
    starts another round, which looks at the new one.
    """
    _kitchen(hass)
    await _setup(hass, {"sensor": {"name": "Haunted", "state": WRONG}})
    ask = unknown_state_references.async_unknown_states_and_values

    async def _asking(
        hass: HomeAssistant, pairs: Iterable[tuple[str, Any]], **kwargs: Any
    ) -> set[UnknownName]:
        found = await ask(hass, pairs, **kwargs)
        with _reload_with({"sensor": {"name": "Haunted", "state": WRONG}}):
            await hass.services.async_call("template", "reload", blocking=True)
            await hass.async_block_till_done()
        return found

    monkeypatch.setattr(
        unknown_state_references, "async_unknown_states_and_values", _asking
    )

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, "sensor.haunted") is None


@pytest.mark.usefixtures("recorder_mock")
async def test_an_option_added_later_gets_a_look_and_clears(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an input select getting the option reported missing gets a look.

    `set_options`, an edit in the UI or a reload give it new options and do
    nothing else: no registry hears it, no entity comes or goes. Once it can
    be in that state, the issue goes.
    """
    assert await async_setup_component(
        hass,
        "input_select",
        {"input_select": {"mode": {"options": ["home", "away"]}}},
    )
    await hass.async_block_till_done()
    await async_wait_recording_done(hass)
    await _setup(
        hass,
        {
            "triggers": [
                {"trigger": "state", "entity_id": "input_select.mode", "to": "Away"}
            ],
            "sensor": {"name": "Haunted", "state": "1"},
        },
    )
    repair = SpookRepair(hass)
    await repair.async_activate()
    # Past the first look, which waits for the recorder to settle.
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=10, seconds=1))
    await hass.async_block_till_done()
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=10, seconds=5))
    await hass.async_block_till_done()
    assert _states(issue_registry, "sensor.haunted") == (
        "- `Away` for `input_select.mode` (did you mean `away`?)"
    )

    # Selecting another option is no news: nothing awaited is new in it.
    looks: list[None] = []
    with patch.object(
        repair.inspect_debouncer,
        "async_schedule_call",
        lambda: looks.append(None),
    ):
        await hass.services.async_call(
            "input_select",
            "select_option",
            {"entity_id": "input_select.mode", "option": "away"},
            blocking=True,
        )
        await hass.async_block_till_done()
    assert not looks

    # Nothing else happens to it, so only the option showing up brings the
    # look that clears the issue.
    await hass.services.async_call(
        "input_select",
        "set_options",
        {"entity_id": "input_select.mode", "options": ["home", "away", "Away"]},
        blocking=True,
    )
    await hass.async_block_till_done()
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=11))
    await hass.async_block_till_done()
    assert _issue(issue_registry, "sensor.haunted") is None
    await repair.async_deactivate()
