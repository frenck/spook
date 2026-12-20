"""Tests for unknown devices in template entities from YAML."""

# The cleanup round is what an issue keyed to its findings needs looking at,
# and there is no public way to it. The rounds a repair keeps account of are
# its own too.
# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from datetime import timedelta
import logging
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed
import pytest

from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.core import CoreState
from homeassistant.helpers import device_registry as dr
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.template.configuration import (
    EVENT_TEMPLATE_RELOADED,
)
from custom_components.spook.ectoplasms.template.repairs.unknown_device_references import (
    SpookRepair,
)
from tests.documentation_helpers import REFERRAL
from tests.device_registry_helpers import OLD_DEVICE_ID, split_device
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from collections.abc import Callable
    from pathlib import Path

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir


GONE = "0123456789abcdef0123456789abcdef"
TRIGGER = {"trigger": "event", "event_type": "spook"}


def _lookup(device_id: str = GONE) -> str:
    """Return a template that looks a device up."""
    return f"{{{{ device_entities('{device_id}') | count }}}}"


def _device_trigger(device_id: str) -> dict[str, Any]:
    """Return a device trigger on a light of this device."""
    return {
        "trigger": "device",
        "device_id": device_id,
        "domain": "light",
        "entity_id": "light.kitchen",
        "type": "turned_on",
    }


def _device_condition(device_id: str) -> dict[str, Any]:
    """Return a device condition on a light of this device."""
    return {
        "condition": "device",
        "device_id": device_id,
        "domain": "light",
        "entity_id": "light.kitchen",
        "type": "is_on",
    }


def _device_action(device_id: str) -> dict[str, Any]:
    """Return a device action turning on a light of this device."""
    return {
        "device_id": device_id,
        "domain": "light",
        "entity_id": "light.kitchen",
        "type": "turn_on",
    }


def _light_device(hass: HomeAssistant) -> str:
    """Add a device the way an integration does, and return its ID."""
    entry = MockConfigEntry(domain="light", title="Lights")
    entry.add_to_hass(hass)
    return (
        dr.async_get(hass)
        .async_get_or_create(
            config_entry_id=entry.entry_id, identifiers={("light", "kitchen")}
        )
        .id
    )


async def _setup(hass: HomeAssistant, *sections: dict[str, Any]) -> None:
    """Set up template entities the way `template:` in YAML does."""
    assert await async_setup_component(hass, "template", {"template": list(sections)})
    await hass.async_block_till_done()


async def _reload(hass: HomeAssistant, *sections: dict[str, Any]) -> None:
    """Reload template entities, with this as the YAML they read."""
    with patch(
        "homeassistant.config.load_yaml_config_file",
        return_value={"template": list(sections)},
    ):
        await hass.services.async_call("template", "reload", blocking=True)
        await hass.async_block_till_done()


def _issue(issue_registry: ir.IssueRegistry, entity_id: str) -> ir.IssueEntry | None:
    """Return the issue about a template entity, if there is one."""
    return async_issue_about(issue_registry, f"{SpookRepair.repair}_{entity_id}")


def _listed(issue_registry: ir.IssueRegistry, entity_id: str) -> str:
    """Return what the issue about a template entity lists."""
    issue = _issue(issue_registry, entity_id)
    assert issue
    assert issue.translation_placeholders
    return issue.translation_placeholders["devices"]


def _errors(caplog: pytest.LogCaptureFixture) -> list[str]:
    """Return the errors Home Assistant logged."""
    return [
        record.getMessage()
        for record in caplog.records
        if record.levelno >= logging.ERROR
    ]


async def test_home_assistant_says_nothing_about_lookups_and_targets(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test the premise: lookups and targets of a missing device go unnoticed.

    A template looking up a device that is not there renders as if it had
    nothing. An action targeting one runs, and the warning it logs does not
    say which template entity asked.
    """
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"kitchen": {}}}
    )
    await _setup(
        hass,
        {
            "sensor": {
                "name": "Haunted",
                "state": f"{_lookup()} {{{{ device_attr('{GONE}', 'name') }}}}",
            }
        },
        {
            "triggers": [TRIGGER],
            "actions": [
                {"action": "input_boolean.turn_on", "target": {"device_id": GONE}}
            ],
            "sensor": {"name": "Haunted trigger", "state": "ran"},
        },
    )

    state = hass.states.get("sensor.haunted")
    assert state
    assert state.state == "0 None"

    with caplog.at_level(logging.WARNING):
        hass.bus.async_fire("spook")
        await hass.async_block_till_done()

    state = hass.states.get("sensor.haunted_trigger")
    assert state
    assert state.state == "ran"
    warnings = [
        record.getMessage()
        for record in caplog.records
        if record.name == "homeassistant.helpers.service"
        and "are missing or not currently available" in record.getMessage()
    ]
    assert warnings
    assert GONE in warnings[0]
    assert "sensor.haunted_trigger" not in warnings[0]


@pytest.mark.parametrize(
    "section",
    [
        pytest.param({"triggers": [_device_trigger(GONE)]}, id="device trigger"),
        pytest.param(
            {"triggers": [TRIGGER], "conditions": [_device_condition(GONE)]},
            id="device condition",
        ),
    ],
)
async def test_device_trigger_or_condition_refuses_all_of_them(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
    section: dict[str, Any],
) -> None:
    """Test the premise: Home Assistant does not load its template entities.

    A device trigger or condition naming a device that is not there makes
    the whole `template:` configuration invalid. The other template
    entities in it do not load either. Home Assistant 2027.1 leaves out
    only the section it is in (home-assistant/core#196208).
    """
    loaded = await async_setup_component(
        hass,
        "template",
        {
            "template": [
                {**section, "sensor": {"name": "Haunted", "state": "1"}},
                {"sensor": {"name": "Innocent", "state": "1"}},
            ]
        },
    )
    await hass.async_block_till_done()

    assert hass.states.get("sensor.haunted") is None
    assert (hass.states.get("sensor.innocent") is not None) is loaded
    assert any(
        "Invalid config for 'template'" in error and f"Unknown device '{GONE}'" in error
        for error in _errors(caplog)
    )


async def test_device_action_refuses_its_entity(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test the premise: Home Assistant leaves out that one template entity.

    A device action naming a device that is not there, in the actions of a
    section or of a template switch, fails to set up. The rest loads.
    """
    await _setup(
        hass,
        {
            "triggers": [TRIGGER],
            "actions": [_device_action(GONE)],
            "sensor": {"name": "Haunted", "state": "1"},
        },
        {
            "switch": {
                "name": "Haunted switch",
                "turn_on": [_device_action(GONE)],
                "turn_off": [],
            }
        },
        {"sensor": {"name": "Innocent", "state": "1"}},
    )

    assert hass.states.get("sensor.haunted") is None
    assert hass.states.get("switch.haunted_switch") is None
    assert hass.states.get("sensor.innocent")
    errors = _errors(caplog)
    assert any(
        "The 'actions' for template section failed to setup" in error
        and f"Unknown device '{GONE}'" in error
        for error in errors
    )
    assert any(
        "The 'turn_on' actions for Haunted switch failed to setup" in error
        for error in errors
    )


def _device_steps(device_id: str) -> tuple[dict[str, Any], ...]:
    """Return a section with a device trigger and condition, and a switch."""
    return (
        {
            "triggers": [_device_trigger(device_id)],
            "conditions": [_device_condition(device_id)],
            "sensor": {"name": "Haunted", "state": "1"},
        },
        {
            "switch": {
                "name": "Haunted switch",
                "turn_on": [_device_action(device_id)],
                "turn_off": [],
            }
        },
        {"sensor": {"name": "Innocent", "state": "1"}},
    )


async def test_device_removed_while_running_is_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a device trigger, condition and action outliving their device.

    Loaded while the device was there, they keep working. Reporting them
    now is the warning before the next reload or restart refuses them.
    """
    device_id = _light_device(hass)
    await _setup(hass, *_device_steps(device_id))

    repair = SpookRepair(hass)
    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, "sensor.haunted") is None
    assert _issue(issue_registry, "switch.haunted_switch") is None

    dr.async_get(hass).async_remove_device(device_id)
    await hass.async_block_till_done()
    assert hass.states.get("sensor.haunted")
    assert hass.states.get("switch.haunted_switch")

    await repair._async_inspect_with_cleanup()

    assert _listed(issue_registry, "sensor.haunted") == f"- `{device_id}`"
    assert _listed(issue_registry, "switch.haunted_switch") == f"- `{device_id}`"
    assert _issue(issue_registry, "sensor.innocent") is None


async def test_next_reload_after_removal_is_refused(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test the reload after the device went is refused, as the issue says.

    The device trigger makes the whole configuration invalid, so the reload
    does nothing: the change to the innocent template entity never takes.
    Home Assistant 2027.1 leaves out only the haunted section
    (home-assistant/core#196208): the change takes, the haunted one goes.
    """
    device_id = _light_device(hass)
    await _setup(hass, *_device_steps(device_id))
    dr.async_get(hass).async_remove_device(device_id)
    await hass.async_block_till_done()

    haunted, switch, _ = _device_steps(device_id)
    await _reload(hass, haunted, switch, {"sensor": {"name": "Innocent", "state": "2"}})

    state = hass.states.get("sensor.innocent")
    assert state
    if state.state == "2":
        assert hass.states.get("sensor.haunted") is None
    else:
        assert state.state == "1"
    assert any(
        "Invalid config for 'template'" in error
        and f"Unknown device '{device_id}'" in error
        for error in _errors(caplog)
    )


async def test_next_reload_after_removal_drops_device_actions(
    hass: HomeAssistant,
) -> None:
    """Test the reload after the device went leaves out its device actions.

    Without a device trigger or condition, the reload goes ahead, without
    the template entities that have a device action.
    """
    device_id = _light_device(hass)
    _, switch, innocent = _device_steps(device_id)
    await _setup(hass, switch, innocent)
    assert hass.states.get("switch.haunted_switch")

    dr.async_get(hass).async_remove_device(device_id)
    await hass.async_block_till_done()
    await _reload(hass, switch, innocent)

    assert hass.states.get("switch.haunted_switch") is None
    assert hass.states.get("sensor.innocent")


async def test_state_based_entity_is_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a state based template entity looking up a device that is not there."""
    await _setup(hass, {"sensor": {"name": "Haunted", "state": _lookup()}})

    await SpookRepair(hass).async_inspect()

    issue = _issue(issue_registry, "sensor.haunted")
    assert issue
    assert issue.translation_key == f"{SpookRepair.repair}_yaml"
    assert issue.issue_domain == "template"
    assert (
        issue.learn_more_url
        == f"https://spook.boo/template{REFERRAL}#unknown-referenced-devices"
    )
    assert issue.translation_placeholders == {
        "devices": f"- `{GONE}`",
        "name": "Haunted",
        "entity_id": "sensor.haunted",
    }


@pytest.mark.parametrize(
    ("platform", "config"),
    [
        pytest.param("sensor", {"state": _lookup()}, id="state"),
        pytest.param(
            "sensor",
            {"state": f"{{{{ device_attr('{GONE}', 'name') }}}}"},
            id="device_attr",
        ),
        pytest.param(
            "sensor", {"state": "1", "availability": _lookup()}, id="availability"
        ),
        pytest.param(
            "sensor",
            {"state": "1", "attributes": {"spirit": _lookup()}},
            id="attribute value",
        ),
        pytest.param("sensor", {"state": "1", "icon": _lookup()}, id="icon"),
        pytest.param("sensor", {"state": "1", "picture": _lookup()}, id="picture"),
        pytest.param(
            "sensor",
            {"state": "{{ spirit }}", "variables": {"spirit": _lookup()}},
            id="variables",
        ),
        pytest.param(
            "switch",
            {
                "turn_on": [{"action": "light.turn_on", "target": {"device_id": GONE}}],
                "turn_off": [],
            },
            id="target of turn_on",
        ),
        pytest.param(
            "switch",
            {"turn_on": [{"wait_template": _lookup()}], "turn_off": []},
            id="template in turn_on",
        ),
    ],
)
async def test_every_template_field_is_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    platform: str,
    config: dict[str, Any],
) -> None:
    """Test each template and action of a template entity is read."""
    await _setup(hass, {platform: {"name": "Haunted", **config}})

    await SpookRepair(hass).async_inspect()

    assert _listed(issue_registry, f"{platform}.haunted") == f"- `{GONE}`"


@pytest.mark.parametrize(
    "section",
    [
        pytest.param(
            {"triggers": [{"trigger": "template", "value_template": _lookup()}]},
            id="triggers",
        ),
        pytest.param(
            {
                "triggers": [TRIGGER],
                "conditions": [{"condition": "template", "value_template": _lookup()}],
            },
            id="conditions",
        ),
        pytest.param(
            {
                "triggers": [TRIGGER],
                "actions": [{"action": "light.turn_on", "target": {"device_id": GONE}}],
            },
            id="target of actions",
        ),
        pytest.param(
            {"triggers": [TRIGGER], "actions": [{"wait_template": _lookup()}]},
            id="template in actions",
        ),
    ],
)
async def test_trigger_based_section_is_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    section: dict[str, Any],
) -> None:
    """Test the triggers, conditions and actions of its section are read."""
    await _setup(hass, {**section, "sensor": {"name": "Haunted", "state": "1"}})

    await SpookRepair(hass).async_inspect()

    assert _listed(issue_registry, "sensor.haunted") == f"- `{GONE}`"


async def test_known_and_split_devices_are_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    device_registry: dr.DeviceRegistry,
) -> None:
    """Test a device that exists, or that Home Assistant split, is left alone.

    The ID a split device had still works.
    """
    device_id = _light_device(hass)
    split_device(hass, device_registry)
    await _setup(
        hass,
        {
            "triggers": [_device_trigger(device_id)],
            "conditions": [_device_condition(device_id)],
            "actions": [
                _device_action(device_id),
                {"action": "light.turn_on", "target": {"device_id": OLD_DEVICE_ID}},
            ],
            "sensor": {"name": "Known", "state": _lookup(device_id)},
        },
        {"sensor": {"name": "Split", "state": _lookup(OLD_DEVICE_ID)}},
    )

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, "sensor.known") is None
    assert _issue(issue_registry, "sensor.split") is None


async def test_event_data_device_id_is_not_a_device(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the `device_id` an event trigger filters its events on is left alone.

    It is whatever the integration firing the event puts there.
    """
    await _setup(
        hass,
        {
            "triggers": [
                {
                    "trigger": "event",
                    "event_type": "zha_event",
                    "event_data": {"device_id": GONE},
                }
            ],
            "sensor": {"name": "Listening", "state": "1"},
        },
    )

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, "sensor.listening") is None


async def test_attribute_named_device_id_is_not_one(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an attribute called `device_id` is something the entity shows."""
    await _setup(
        hass,
        {"sensor": {"name": "Fine", "state": "1", "attributes": {"device_id": GONE}}},
    )

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, "sensor.fine") is None


async def test_disabled_steps_are_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test what only a disabled step names is left out."""
    await _setup(
        hass,
        {
            "triggers": [
                TRIGGER,
                {"trigger": "template", "value_template": _lookup(), "enabled": False},
            ],
            "actions": [
                {
                    "action": "light.turn_on",
                    "target": {"device_id": GONE},
                    "enabled": False,
                },
                {"wait_template": _lookup(), "enabled": False},
            ],
            "sensor": {"name": "Parked", "state": "1"},
        },
        {
            "switch": {
                "name": "Parked switch",
                "turn_on": [
                    {
                        "action": "light.turn_on",
                        "target": {"device_id": GONE},
                        "enabled": False,
                    }
                ],
                "turn_off": [],
            }
        },
    )

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, "sensor.parked") is None
    assert _issue(issue_registry, "switch.parked_switch") is None


# A blueprint picking one of two ways with a template in `enabled`, driven
# by an input. The way not picked never runs.
BLUEPRINT = f"""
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
  - enabled: "{{{{ way == 'second' }}}}"
    action: light.turn_on
    target:
      device_id: {GONE}
sensor:
  state: "{{{{ way }}}}"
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
    hass.config.config_dir = str(tmp_path)
    blueprint = tmp_path / "blueprints" / "template" / "frenck" / "pick.yaml"
    blueprint.parent.mkdir(parents=True)
    blueprint.write_text(BLUEPRINT, encoding="utf-8")

    await _setup(
        hass,
        {"use_blueprint": {"path": "frenck/pick.yaml"}, "name": "Picked"},
        {
            "triggers": [TRIGGER],
            "actions": [
                {
                    "enabled": "{{ false }}",
                    "action": "light.turn_on",
                    "target": {"device_id": GONE},
                }
            ],
            "sensor": {"name": "By hand", "state": "1"},
        },
    )
    assert hass.states.get("sensor.picked")

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, "sensor.picked") is None
    assert _listed(issue_registry, "sensor.by_hand") == f"- `{GONE}`"


async def test_issue_goes_once_fixed(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test fixing a template entity and reloading clears its issue."""
    await _setup(hass, {"sensor": {"name": "Haunted", "state": _lookup()}})

    repair = SpookRepair(hass)
    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, "sensor.haunted")

    await _reload(hass, {"sensor": {"name": "Haunted", "state": "1"}})

    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, "sensor.haunted") is None


def test_events_that_make_it_look() -> None:
    """Test loading, reloading and the device registry start a look."""
    assert {
        EVENT_COMPONENT_LOADED,
        EVENT_TEMPLATE_RELOADED,
        dr.EVENT_DEVICE_REGISTRY_UPDATED,
    } <= SpookRepair.inspect_events


class _CountingRepair(SpookRepair):
    """The repair, counting its rounds."""

    rounds = 0

    async def async_inspect(self) -> None:
        """Count the round."""
        self.rounds += 1
        await super().async_inspect()


async def _settle(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
    """Let the inspection debouncer run whatever it has waiting."""
    await hass.async_block_till_done()
    freezer.tick(timedelta(seconds=5))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


def _other_device(hass: HomeAssistant, name: str) -> str:
    """Add a device no template names, and return its ID."""
    entry = MockConfigEntry(domain="test", title=name)
    entry.add_to_hass(hass)
    return (
        dr.async_get(hass)
        .async_get_or_create(
            config_entry_id=entry.entry_id, identifiers={("test", name)}
        )
        .id
    )


@pytest.mark.parametrize(
    "where",
    [
        pytest.param(lambda device_id: {"triggers": [_device_trigger(device_id)]}),
        pytest.param(
            lambda device_id: {
                "triggers": [TRIGGER],
                "actions": [_device_action(device_id)],
            }
        ),
    ],
    ids=["device trigger", "device action"],
)
async def test_only_named_devices_make_it_look(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    issue_registry: ir.IssueRegistry,
    where: Callable[[str], dict[str, Any]],
) -> None:
    """Test a device registry event costs a round only for a device in use.

    Devices come and go by the thousand with some integrations. One no
    template names changes nothing a round reports. The device a template
    names going away does.
    """
    device_id = _light_device(hass)
    await _setup(
        hass, {**where(device_id), "sensor": {"name": "Haunted", "state": "1"}}
    )

    repair = _CountingRepair(hass)
    await repair.async_activate()
    await _settle(hass, freezer)
    assert repair.rounds == 1

    unrelated = _other_device(hass, "unrelated")
    await _settle(hass, freezer)
    dr.async_get(hass).async_remove_device(unrelated)
    await _settle(hass, freezer)
    assert repair.rounds == 1

    dr.async_get(hass).async_remove_device(device_id)
    await _settle(hass, freezer)
    assert repair.rounds == 2  # noqa: PLR2004
    assert _listed(issue_registry, "sensor.haunted") == f"- `{device_id}`"

    await repair.async_deactivate()


async def test_rounds_before_the_start_are_no_account(
    hass: HomeAssistant,
) -> None:
    """Test a round before Home Assistant has started keeps no account.

    Template entities from YAML are set up a moment after the template
    integration, so such a round may not have seen them all. Every device
    registry event is worth a look until a round that did.
    """
    repair = SpookRepair(hass)

    hass.set_state(CoreState.starting)
    await repair.async_inspect()
    assert repair._referenced_device_ids is None

    hass.set_state(CoreState.running)
    await repair.async_inspect()
    assert repair._referenced_device_ids == set()
