"""Tests for entities automations and scripts hand an action of another kind."""

# pylint: disable=wrong-import-order,protected-access
# ruff: noqa: SLF001
from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import setup_test_component_platform

from homeassistant.components.light import ColorMode, LightEntity
from homeassistant.components.number import NumberEntity
from homeassistant.const import EVENT_SERVICE_REGISTERED
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.service import async_set_service_schema
from homeassistant.setup import async_setup_component

from custom_components.spook.references.action_extraction import (
    async_get_entity_action_domains,
)
from custom_components.spook.writing.draft_checking import async_check_draft
from custom_components.spook.ectoplasms.automation.repairs.wrong_domain_targets import (
    SpookRepair as AutomationSpookRepair,
)
from custom_components.spook.ectoplasms.script.repairs.wrong_domain_targets import (
    SpookRepair as ScriptSpookRepair,
)
import pytest
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_REPAIRS = {"automation": AutomationSpookRepair, "script": ScriptSpookRepair}

# What Home Assistant logs for an entity an entity action does not have.
_MISSING = "missing or not currently available"


class _Number(NumberEntity):
    """A number that takes whatever it is set to."""

    _attr_should_poll = False

    def __init__(self) -> None:
        """Start at zero."""
        self._attr_name = "Offset"
        self._attr_unique_id = "offset"
        self._attr_native_value = 0

    async def async_set_native_value(self, value: float) -> None:
        """Take the value."""
        self._attr_native_value = value
        self.async_write_ha_state()


class _Light(LightEntity):
    """A light that does what it is told."""

    _attr_color_mode = ColorMode.ONOFF
    _attr_supported_color_modes = frozenset({ColorMode.ONOFF})
    _attr_should_poll = False

    def __init__(self) -> None:
        """Start off."""
        self._attr_name = "Kitchen"
        self._attr_unique_id = "kitchen"
        self._attr_is_on = False

    async def async_turn_on(self, **kwargs: Any) -> None:  # noqa: ARG002
        """Turn on."""
        self._attr_is_on = True
        self.async_write_ha_state()


@pytest.fixture(name="house")
async def _house(hass: HomeAssistant) -> None:
    """Set up real entity actions, and an entity of each kind they mix up.

    `number.offset` and `input_number.offset`, and `select` without entities
    next to `input_select.mode`. No lights: describing the light actions
    needs `hassil`, which the test environment does not have.
    """
    assert await async_setup_component(hass, "homeassistant", {})

    setup_test_component_platform(hass, "number", [_Number()])
    assert await async_setup_component(hass, "number", {"number": {"platform": "test"}})

    assert await async_setup_component(
        hass,
        "input_number",
        {"input_number": {"offset": {"min": 0, "max": 10, "initial": 0}}},
    )
    assert await async_setup_component(
        hass,
        "input_select",
        {"input_select": {"mode": {"options": ["home", "away"], "initial": "home"}}},
    )
    assert await async_setup_component(hass, "select", {})
    assert await async_setup_component(hass, "input_button", {})
    await hass.async_block_till_done()


@pytest.mark.usefixtures("house")
async def test_an_entity_action_does_nothing_with_another_kind(
    hass: HomeAssistant, caplog: pytest.LogCaptureFixture
) -> None:
    """The premise: no error, nothing changes, and only a warning in the log."""
    caplog.set_level(logging.WARNING)

    await hass.services.async_call(
        "input_number",
        "set_value",
        {"value": 5},
        target={"entity_id": "number.offset"},
        blocking=True,
    )
    await hass.services.async_call(
        "select",
        "select_option",
        {"option": "away"},
        target={"entity_id": "input_select.mode"},
        blocking=True,
    )

    assert hass.states.get("number.offset").state == "0"
    assert hass.states.get("input_select.mode").state == "home"
    assert "number.offset" in caplog.text
    assert "input_select.mode" in caplog.text
    assert _MISSING in caplog.text


@pytest.mark.usefixtures("house")
async def test_a_plain_service_template_is_called_like_action(
    hass: HomeAssistant, caplog: pytest.LogCaptureFixture
) -> None:
    """The premise for reading it: the old key with a plain name runs it.

    Its own kind takes the value, another kind does nothing and only logs
    the same warning as `action` does.
    """
    caplog.set_level(logging.WARNING)
    await _async_set_up(
        hass,
        "script",
        [
            {
                "service_template": "input_number.set_value",
                "target": {"entity_id": ["input_number.offset", "number.offset"]},
                "data": {"value": 5},
            }
        ],
    )

    await hass.services.async_call("script", "offset", blocking=True)

    assert hass.states.get("input_number.offset").state == "5.0"
    assert hass.states.get("number.offset").state == "0"
    assert "number.offset" in caplog.text
    assert _MISSING in caplog.text


async def test_an_old_style_group_hands_over_its_members(
    hass: HomeAssistant,
) -> None:
    """Why a group is never reported: the action acts on what is in it."""
    setup_test_component_platform(hass, "light", [_Light()])
    assert await async_setup_component(hass, "light", {"light": {"platform": "test"}})
    assert await async_setup_component(
        hass, "group", {"group": {"kitchen": {"entities": ["light.kitchen"]}}}
    )
    await hass.async_block_till_done()

    await hass.services.async_call(
        "light", "turn_on", target={"entity_id": "group.kitchen"}, blocking=True
    )

    assert hass.states.get("light.kitchen").state == "on"


@pytest.mark.usefixtures("house")
async def test_the_actions_say_what_they_act_on(hass: HomeAssistant) -> None:
    """Read from what the loaded actions say, never from a list of our own."""
    hass.services.async_register("haunted", "boo", lambda _call: None)

    actions = await async_get_entity_action_domains(hass)

    assert actions["input_number.set_value"] == {"input_number"}
    assert actions["select.select_option"] == {"select"}
    assert actions["input_button.press"] == {"input_button"}
    assert actions["number.set_value"] == {"number"}
    # No domain in its filter: it takes any entity.
    assert "homeassistant.turn_on" not in actions
    # No description at all.
    assert "haunted.boo" not in actions


def _set_value(target: Any = None, **step: Any) -> dict[str, Any]:
    """Return a step that sets an input number, aimed at ``target``."""
    config: dict[str, Any] = {
        "action": "input_number.set_value",
        "data": {"value": 5},
        **step,
    }
    if target is not None:
        config["target"] = target
    return config


async def _async_set_up(
    hass: HomeAssistant,
    domain: str,
    sequence: list[dict[str, Any]],
) -> None:
    """Set up a real automation or script running these steps."""
    if domain == "automation":
        config: dict[str, Any] = {
            "automation": {
                "id": "offset",
                "alias": "Offset",
                "triggers": [{"trigger": "event", "event_type": "go"}],
                "actions": sequence,
            }
        }
    else:
        config = {"script": {"offset": {"alias": "Offset", "sequence": sequence}}}

    assert await async_setup_component(hass, domain, config)
    await hass.async_block_till_done()


async def _wrong(
    hass: HomeAssistant, domain: str, sequence: list[dict[str, Any]]
) -> set[str]:
    """Set up a real automation or script, and ask the repair about it."""
    await _async_set_up(hass, domain, sequence)

    repair = _REPAIRS[domain](hass)
    await repair._async_setup_inspection()
    return await repair._async_compute_unknown_references(
        hass.data[domain].get_entity(f"{domain}.offset")
    )


@pytest.mark.usefixtures("house")
@pytest.mark.parametrize("domain", ["automation", "script"])
async def test_an_entity_of_another_kind_is_reported(
    hass: HomeAssistant, domain: str
) -> None:
    """The issue says which action it was handed to, and what that one takes."""
    await _async_set_up(hass, domain, [_set_value({"entity_id": "number.offset"})])

    repair = _REPAIRS[domain](hass)
    await repair.async_inspect()

    issue = async_issue_about(ir.async_get(hass), f"{repair.repair}_{domain}.offset")
    assert issue is not None
    assert issue.translation_key == repair.repair
    assert issue.translation_placeholders == {
        "targets": (
            "- `number.offset`, handed to `input_number.set_value`, "
            "which only acts on `input_number` entities"
        ),
        domain: "Offset",
        "edit": f"/config/{domain}/edit/offset",
        "entity_id": f"{domain}.offset",
    }


@pytest.mark.usefixtures("house")
@pytest.mark.parametrize("domain", ["automation", "script"])
@pytest.mark.parametrize(
    ("step", "found"),
    [
        pytest.param(
            _set_value(entity_id="number.offset"), {"number.offset"}, id="on-the-step"
        ),
        pytest.param(
            {
                "action": "input_number.set_value",
                "data": {"entity_id": "number.offset", "value": 5},
            },
            {"number.offset"},
            id="in-the-data",
        ),
        pytest.param(
            {
                "action": "input_number.set_value",
                "data": {"entity_id": "input_number.offset", "value": 5},
                "data_template": {"entity_id": "number.offset"},
            },
            {"number.offset"},
            id="data-template-goes-over-data",
        ),
        pytest.param(
            _set_value({"entity_id": "input_number.offset, number.offset"}),
            {"number.offset"},
            id="comma-separated",
        ),
        pytest.param(
            _set_value({"entity_id": ["input_number.offset", "number.ghost"]}),
            {"number.ghost"},
            id="a-list-and-one-that-does-not-exist",
        ),
        pytest.param(
            _set_value(
                {
                    "entity_id": ["number.offset", "number.ghost"],
                    "exclude": {"entity_id": "number.ghost"},
                }
            ),
            {"number.offset"},
            id="one-left-out-again",
        ),
        pytest.param(
            {
                "action": "input_number.set_value",
                "target": {
                    "entity_id": "number.offset",
                    "exclude": {"entity_id": "number.ghost"},
                },
                "data": {"value": 5, "exclude": {"entity_id": "number.offset"}},
            },
            {"number.offset"},
            id="the-target-exclude-goes-over-the-data-one",
        ),
        pytest.param(
            {
                "action": "select.select_option",
                "target": {"entity_id": "input_select.mode"},
                "data": {"option": "away"},
            },
            {"input_select.mode"},
            id="select-on-a-dropdown-helper",
        ),
        pytest.param(
            {"action": "input_button.press", "target": {"entity_id": "button.bell"}},
            {"button.bell"},
            id="button-helper-on-a-button",
        ),
        pytest.param(
            {"if": [], "then": [_set_value({"entity_id": "number.offset"})]},
            {"number.offset"},
            id="nested",
        ),
        pytest.param(
            {
                "service_template": "input_number.set_value",
                "target": {"entity_id": "number.offset"},
                "data": {"value": 5},
            },
            {"number.offset"},
            id="a-plain-service-template",
        ),
        pytest.param(
            {
                "service": "input_number.set_value",
                "target": {"entity_id": "number.offset"},
                "data": {"value": 5},
            },
            {"number.offset"},
            id="the-old-service-key",
        ),
    ],
)
async def test_where_an_entity_of_another_kind_is_found(
    hass: HomeAssistant, domain: str, step: dict[str, Any], found: set[str]
) -> None:
    """Anywhere Home Assistant takes an entity ID written out for an action."""
    assert await _wrong(hass, domain, [step]) == found


@pytest.mark.usefixtures("house")
@pytest.mark.parametrize("domain", ["automation", "script"])
@pytest.mark.parametrize(
    "step",
    [
        pytest.param(
            _set_value({"entity_id": "input_number.offset"}), id="its-own-kind"
        ),
        pytest.param(
            _set_value({"entity_id": "group.offsets"}),
            id="an-old-style-group",
        ),
        pytest.param(
            _set_value({"entity_id": "{{ 'number.offset' }}"}), id="a-template"
        ),
        pytest.param(
            _set_value("{{ {'entity_id': 'number.offset'} }}"), id="a-templated-target"
        ),
        pytest.param(
            {
                "action": "input_number.set_value",
                "data": "{{ {'entity_id': 'number.offset', 'value': 5} }}",
            },
            id="templated-data",
        ),
        pytest.param(
            {
                "action": "input_number.set_value",
                "data": {"entity_id": "number.offset", "value": 5},
                "target": {"entity_id": "input_number.offset"},
            },
            id="data-under-a-target",
        ),
        pytest.param(
            _set_value(
                {
                    "entity_id": ["input_number.offset", "number.offset"],
                    "exclude": {"entity_id": "number.offset"},
                }
            ),
            id="left-out-again",
        ),
        pytest.param(
            _set_value(
                {
                    "entity_id": ["input_number.offset", "number.offset"],
                    "exclude": {"area_id": "garage"},
                }
            ),
            id="left-out-by-area",
        ),
        pytest.param(
            _set_value(
                {
                    "entity_id": "number.offset",
                    "exclude": {"entity_id": "group.offsets"},
                }
            ),
            id="left-out-by-group",
        ),
        pytest.param(
            {
                "action": "input_number.set_value",
                "target": {"entity_id": "number.offset"},
                "data": "{{ {'value': 5, 'exclude': {'entity_id': 'number.offset'}} }}",
            },
            id="left-out-in-templated-data",
        ),
        pytest.param(
            _set_value(
                "{{ {'exclude': {'entity_id': 'number.offset'}} }}",
                entity_id="number.offset",
            ),
            id="left-out-in-a-templated-target",
        ),
        pytest.param(_set_value({"entity_id": "all"}), id="all"),
        pytest.param(_set_value({"entity_id": "none"}), id="none"),
        pytest.param(_set_value({"area_id": "number"}), id="an-area"),
        pytest.param(
            _set_value({"device_id": "0123456789abcdef0123456789abcdef"}),
            id="a-device",
        ),
        pytest.param(_set_value({"label_id": "number"}), id="a-label"),
        pytest.param(_set_value({"floor_id": "number"}), id="a-floor"),
        pytest.param(
            _set_value({"entity_id": "number.offset"}, enabled=False),
            id="a-disabled-step",
        ),
        pytest.param(
            {
                "service_template": "{{ 'input_number' }}.set_value",
                "target": {"entity_id": "number.offset"},
                "data": {"value": 5},
            },
            id="a-templated-service-template",
        ),
        pytest.param(
            {
                "action": "homeassistant.turn_on",
                "target": {"entity_id": "number.offset"},
            },
            id="an-action-without-a-domain-filter",
        ),
        pytest.param(
            {"variables": {"later": _set_value({"entity_id": "number.offset"})}},
            id="an-action-shaped-value",
        ),
    ],
)
async def test_what_is_left_alone(
    hass: HomeAssistant, domain: str, step: dict[str, Any]
) -> None:
    """Only literal entity IDs, of no group, in a step that runs."""
    assert await _wrong(hass, domain, [step]) == set()


@pytest.mark.usefixtures("house")
@pytest.mark.parametrize("domain", ["automation", "script"])
async def test_an_action_without_a_description_is_not_judged(
    hass: HomeAssistant, domain: str
) -> None:
    """A custom action that says nothing about what it takes takes anything."""
    hass.services.async_register("haunted", "boo", lambda _call: None)
    step = {"action": "haunted.boo", "target": {"entity_id": "number.offset"}}

    assert await _wrong(hass, domain, [step]) == set()


@pytest.mark.usefixtures("house")
@pytest.mark.parametrize("domain", ["automation", "script"])
async def test_an_integration_action_on_another_domain_is_not_judged(
    hass: HomeAssistant, domain: str
) -> None:
    """Like `hue.activate_scene` on scenes: it handles them itself."""
    hass.services.async_register("haunted", "boo", lambda _call: None)
    async_set_service_schema(
        hass, "haunted", "boo", {"target": {"entity": {"domain": "scene"}}}
    )
    step = {"action": "haunted.boo", "target": {"entity_id": "number.offset"}}

    assert await _wrong(hass, domain, [step]) == set()


@pytest.mark.usefixtures("house")
@pytest.mark.parametrize("domain", ["automation", "script"])
async def test_a_filter_without_a_domain_is_not_judged(
    hass: HomeAssistant, domain: str
) -> None:
    """One filter that takes any entity makes the action take any entity."""
    hass.services.async_register("haunted", "boo", lambda _call: None)
    async_set_service_schema(
        hass,
        "haunted",
        "boo",
        {"target": {"entity": [{"domain": "haunted"}, {"integration": "haunted"}]}},
    )
    step = {"action": "haunted.boo", "target": {"entity_id": "number.offset"}}

    assert await _wrong(hass, domain, [step]) == set()


@pytest.mark.usefixtures("house")
async def test_the_issue_goes_once_the_automation_is_fixed(
    hass: HomeAssistant,
) -> None:
    """Fixed and reloaded, nothing is wrong any more."""
    await _async_set_up(
        hass, "automation", [_set_value({"entity_id": "number.offset"})]
    )
    repair = AutomationSpookRepair(hass)
    issue_id = f"{repair.repair}_automation.offset"

    await repair._async_inspect_with_cleanup()
    assert async_issue_about(ir.async_get(hass), issue_id) is not None

    fixed = {
        "automation": {
            "id": "offset",
            "alias": "Offset",
            "triggers": [{"trigger": "event", "event_type": "go"}],
            "actions": [
                {
                    "action": "number.set_value",
                    "target": {"entity_id": "number.offset"},
                    "data": {"value": 5},
                }
            ],
        }
    }
    with patch(
        "homeassistant.config.load_yaml_config_file", autospec=True, return_value=fixed
    ):
        await hass.services.async_call("automation", "reload", blocking=True)
    await hass.async_block_till_done()

    await repair._async_inspect_with_cleanup()
    assert async_issue_about(ir.async_get(hass), issue_id) is None


@pytest.mark.usefixtures("house")
async def test_an_issue_stays_when_the_actions_cannot_be_read(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Not knowing what the actions take is no reason to drop an issue."""
    await _async_set_up(
        hass, "automation", [_set_value({"entity_id": "number.offset"})]
    )
    repair = AutomationSpookRepair(hass)
    issue_id = f"{repair.repair}_automation.offset"

    await repair._async_inspect_with_cleanup()
    assert async_issue_about(ir.async_get(hass), issue_id) is not None

    async def _broken(_hass: HomeAssistant) -> dict[str, Any]:
        message = "No module named 'hassil'"
        raise ModuleNotFoundError(message)

    monkeypatch.setattr(
        "custom_components.spook.references.action_extraction.async_get_all_descriptions",
        _broken,
    )
    await repair._async_inspect_with_cleanup()
    assert "Failed to read what the actions take" in caplog.text
    assert async_issue_about(ir.async_get(hass), issue_id) is not None

    # Never activated, so nothing else calls off the look once more.
    repair._async_call_off_the_look_once_more()


@pytest.mark.parametrize("repair_class", [AutomationSpookRepair, ScriptSpookRepair])
def test_looks_again_when_actions_change(repair_class: type) -> None:
    """An action showing up changes what is judged."""
    assert EVENT_SERVICE_REGISTERED in repair_class.inspect_events


@pytest.mark.usefixtures("house")
@pytest.mark.parametrize("domain", ["automation", "script"])
async def test_a_draft_is_checked_the_same_way(
    hass: HomeAssistant, domain: str
) -> None:
    """A draft gets told before it is saved, by the same repair."""
    steps = [
        _set_value({"entity_id": "number.offset"}),
        _set_value({"entity_id": "input_number.offset"}),
        _set_value({"entity_id": "number.parked"}, enabled=False),
    ]
    draft: dict[str, Any] = (
        {"triggers": [], "actions": steps}
        if domain == "automation"
        else {"sequence": steps}
    )

    found = await async_check_draft(hass, domain, draft)

    assert found == {"targets": ["number.offset"]}
