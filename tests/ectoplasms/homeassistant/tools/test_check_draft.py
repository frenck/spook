"""Tests for the linter half of the spook__check_draft tool.

Every rule is pinned twice: a draft it has to find, and the same draft
written the way Home Assistant reads it today, which it has to leave alone.
The reference half is tested in `tests/llm_tools/test_base.py`.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.core import SupportsResponse
from homeassistant.loader import async_get_integration

from custom_components.spook.writing import lint_rules
from custom_components.spook.base.configuration_cache import read_once
from custom_components.spook.dry_run.verdicts import every_run, not_safe_to_repeat
from custom_components.spook.writing.lint_rules import RULES, RULES_BY_ID, Family
from custom_components.spook.templates.reading import templates_in_configuration
from tests.tool_helpers import SPOOK_CREDIT
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant, ServiceCall

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__check_draft"


def _automation(*actions: dict[str, Any], **extra: Any) -> dict[str, Any]:
    """Return a draft automation, written today, running these actions."""
    return {
        "alias": "Draft",
        "description": "A draft of the tests.",
        "triggers": [{"trigger": "event", "event_type": "spook_boo"}],
        "actions": list(actions),
        **extra,
    }


def _script(*steps: dict[str, Any], **extra: Any) -> dict[str, Any]:
    """Return a draft script running these steps."""
    return {"sequence": list(steps), **extra}


def _markdown(content: str) -> dict[str, Any]:
    """Return a draft markdown card."""
    return {"type": "markdown", "content": content}


def _with_conditions(*conditions: Any, **extra: Any) -> dict[str, Any]:
    """Return a draft automation, written today, with these conditions."""
    return _automation(conditions=list(conditions), **extra)


def _light_on(behavior: Any) -> dict[str, Any]:
    """Return a light trigger of Home Assistant's, with this behavior."""
    return {
        "trigger": "light.turned_on",
        "target": {"entity_id": ["light.kitchen", "light.hall"]},
        "options": {"behavior": behavior},
    }


def _started() -> dict[str, Any]:
    """Return the trigger of Home Assistant starting."""
    return {"trigger": "homeassistant", "event": "start"}


def _repeating(
    *actions: dict[str, Any], triggers: list[dict[str, Any]] | None = None, **extra: Any
) -> dict[str, Any]:
    """Return a draft automation that looks again at start and after a reload."""
    return {
        "alias": "Draft",
        "description": "Idempotent. Warns while a leak sensor is wet.",
        "triggers": triggers
        or [
            _started(),
            {"trigger": "event", "event_type": "automation_reloaded"},
            {"trigger": "state", "entity_id": "binary_sensor.leak", "to": "on"},
        ],
        "actions": list(actions),
        **extra,
    }


def _view(*sections: dict[str, Any], **extra: Any) -> dict[str, Any]:
    """Return a draft dashboard of one sections view, holding these sections."""
    return {"views": [{"type": "sections", "sections": list(sections), **extra}]}


@pytest.fixture(autouse=True)
async def actions(hass: HomeAssistant) -> None:
    """Register an action of every kind of response, and the light ones.

    Without these, an action called in a draft is unknown, and that is the
    reference check's to say. And know the light integration, the way a
    house with lights does: whose its triggers are is asked of it.
    """
    await async_get_integration(hass, "light")

    def _nothing(_call: ServiceCall) -> None:
        return None

    def _answer(_call: ServiceCall) -> dict[str, Any]:
        return {"answer": 42}

    hass.services.async_register("spook", "nothing", _nothing)
    hass.services.async_register(
        "spook", "only", _answer, supports_response=SupportsResponse.ONLY
    )
    hass.services.async_register(
        "spook", "maybe", _answer, supports_response=SupportsResponse.OPTIONAL
    )
    hass.services.async_register("light", "turn_on", _nothing)
    hass.services.async_register("light", "toggle", _nothing)
    hass.services.async_register("notify", "notify", _nothing)
    hass.services.async_register("notify", "send_message", _nothing)

    # A temperature, the way a sensor says it is one.
    hass.states.async_set(
        "sensor.spook_temperature", "19.5", {"device_class": "temperature"}
    )


# Each rule, as a draft it finds, where, and what. Then the same written well.
_FOUND: list[tuple[str, str, dict[str, Any], str, str]] = [
    (
        "response_not_given",
        "automation",
        _automation({"action": "spook.nothing", "response_variable": "answer"}),
        "actions[0]",
        "spook.nothing",
    ),
    (
        "response_required",
        "script",
        _script({"action": "spook.only"}),
        "sequence[0]",
        "spook.only",
    ),
    (
        "numeric_state_never",
        "automation",
        _automation(
            {
                "if": [
                    {
                        "condition": "numeric_state",
                        "entity_id": "sensor.temperature",
                        "above": 30,
                        "below": "20",
                    }
                ],
                "then": [],
            }
        ),
        "actions[0].if[0]",
        "above 30, below 20",
    ),
    (
        "mode_setting_unused",
        "script",
        _script({"delay": 1}, mode="single", max=10),
        "max",
        "max with mode single",
    ),
    (
        "wait_without_timeout",
        "script",
        _script(
            {
                "wait_for_trigger": [{"trigger": "event", "event_type": "spook_boo"}],
                "continue_on_timeout": False,
            }
        ),
        "sequence[0]",
        "continue_on_timeout without timeout",
    ),
    (
        "light_mireds",
        "automation",
        _automation(
            {
                "action": "light.turn_on",
                "target": {"entity_id": "light.kitchen"},
                "data": {"color_temp": 370},
            }
        ),
        "actions[0].data",
        "color_temp",
    ),
    (
        "light_mireds",
        "scene",
        {
            "name": "Movie",
            "entities": {"light.cinema": {"state": "on", "color_temp": 370}},
        },
        "entities.light.cinema",
        "color_temp",
    ),
    (
        "device_attr_config_entries",
        "script",
        _script(
            {
                "variables": {
                    "entries": "{{ device_attr('abc', 'config_entries') | list }}"
                }
            }
        ),
        "sequence[0].variables.entries",
        "device_attr config_entries",
    ),
    (
        "device_attr_config_entries",
        "dashboard",
        _markdown("{{ 'light.kitchen' | device_attr('primary_config_entry') }}"),
        "markdown card 0",
        "device_attr primary_config_entry",
    ),
    (
        "relative_time",
        "dashboard",
        _markdown("Seen {{ relative_time(states.sensor.x.last_changed) }} ago"),
        "markdown card 0",
        "relative_time",
    ),
    (
        "hide_entity",
        "automation",
        _automation(hide_entity=True),
        "hide_entity",
        "hide_entity",
    ),
    (
        "top_level_renamed",
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "trigger": [{"trigger": "event", "event_type": "spook_boo"}],
            "actions": [],
        },
        "trigger",
        "trigger (now triggers)",
    ),
    (
        "trigger_platform",
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [{"platform": "event", "event_type": "spook_boo"}],
            "actions": [],
        },
        "triggers[0]",
        "platform: event",
    ),
    (
        "service_renamed",
        "script",
        _script(
            {"choose": [{"conditions": [], "sequence": [{"service": "spook.nothing"}]}]}
        ),
        "sequence[0].choose[0].sequence[0]",
        "service: spook.nothing",
    ),
    (
        "template_keys",
        "script",
        _script({"action": "spook.nothing", "data_template": {"x": "{{ 1 }}"}}),
        "sequence[0]",
        "data_template (now data)",
    ),
    (
        "trigger_behavior_renamed",
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [_light_on("last")],
            "actions": [],
        },
        "triggers[0].options.behavior",
        "behavior: last (now all)",
    ),
    (
        "states_object",
        "dashboard",
        _markdown("It is {{ states.sensor.outside.state }} outside"),
        "markdown card 0",
        "states.sensor.outside.state",
    ),
    (
        "template_condition_is_state",
        "automation",
        _with_conditions("{{ is_state('light.kitchen', 'on') }}"),
        "conditions[0]",
        "{{ is_state('light.kitchen', 'on') }}",
    ),
    (
        "start_without_reload",
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [
                _started(),
                {"trigger": "state", "entity_id": "sensor.outside"},
            ],
            "actions": [],
        },
        "triggers[0]",
        "homeassistant start, without automation_reloaded",
    ),
    (
        "toggle_when_reevaluating",
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [
                {"trigger": "state", "entity_id": "binary_sensor.motion"},
                {"trigger": "time_pattern", "minutes": "/5"},
            ],
            "actions": [
                {"action": "light.toggle", "target": {"entity_id": "light.porch"}}
            ],
        },
        "actions[0]",
        "light.toggle",
    ),
    (
        "not_safe_to_repeat_when_reevaluating",
        "automation",
        _repeating({"action": "tts.speak", "data": {"message": "Water!"}}),
        "actions[0]",
        "tts.speak",
    ),
    (
        "notification_when_reevaluating",
        "automation",
        _repeating(
            {"action": "notify.mobile_app_phone", "data": {"message": "Water!"}}
        ),
        "actions[0]",
        "notify.mobile_app_phone",
    ),
    (
        "dashboard_call_service",
        "dashboard",
        {
            "type": "button",
            "entity": "light.kitchen",
            "tap_action": {"action": "call-service", "service": "light.toggle"},
        },
        "tap_action",
        "action: call-service",
    ),
    (
        "card_layout_options",
        "dashboard",
        _view(
            {
                "type": "grid",
                "cards": [
                    {
                        "type": "tile",
                        "entity": "light.kitchen",
                        "layout_options": {"grid_columns": 2},
                    }
                ],
            }
        ),
        "views[0].sections[0].cards[0].layout_options",
        "layout_options",
    ),
    (
        "view_panel",
        "dashboard",
        {"title": "Map", "panel": True, "cards": [{"type": "map"}]},
        "panel",
        "panel: true",
    ),
    (
        "section_title",
        "dashboard",
        _view({"type": "grid", "title": "Kitchen", "cards": []}),
        "views[0].sections[0].title",
        "title: Kitchen",
    ),
    (
        "notify_notify",
        "script",
        _script({"action": "notify.notify", "data": {"message": "Boo"}}),
        "sequence[0]",
        "notify.notify",
    ),
    (
        "without_alias_or_description",
        "automation",
        {
            "alias": "Draft",
            "description": "",
            "triggers": [{"trigger": "event", "event_type": "spook_boo"}],
            "actions": [],
        },
        "description",
        "no description",
    ),
    (
        "default_never_used",
        "script",
        _script(
            {
                "action": "spook.nothing",
                "data": {
                    "level": "{{ state_attr('light.kitchen', 'brightness') "
                    "| default(0) }}"
                },
            }
        ),
        "sequence[0].data.level",
        "state_attr(...) | default(...)",
    ),
    (
        "zero_degrees_passes",
        "automation",
        _with_conditions("{{ states('sensor.spook_temperature') | float(0) < 18 }}"),
        "conditions[0]",
        "states('sensor.spook_temperature') | float(0) < 18",
    ),
]

_CLEAN: list[tuple[str, str, dict[str, Any]]] = [
    (
        "response_not_given",
        "automation",
        _automation({"action": "spook.maybe", "response_variable": "answer"}),
    ),
    (
        "response_required",
        "script",
        _script({"action": "spook.only", "response_variable": "answer"}),
    ),
    (
        "numeric_state_never",
        "automation",
        _automation(
            {
                "if": [
                    {
                        "condition": "numeric_state",
                        "entity_id": "sensor.temperature",
                        "above": 20,
                        "below": "input_number.limit",
                    }
                ],
                "then": [],
            }
        ),
    ),
    ("mode_setting_unused", "script", _script({"delay": 1}, mode="queued", max=10)),
    (
        "wait_without_timeout",
        "script",
        _script(
            {
                "wait_template": "{{ is_state('light.x', 'on') }}",
                "timeout": 5,
                "continue_on_timeout": False,
            }
        ),
    ),
    (
        "light_mireds",
        "automation",
        _automation(
            {
                "action": "light.turn_on",
                "target": {"entity_id": "light.kitchen"},
                "data": {"color_temp_kelvin": 2700},
            }
        ),
    ),
    (
        "light_mireds",
        "scene",
        {
            "name": "Movie",
            "entities": {
                "light.cinema": {
                    "state": "on",
                    "color_temp": 370,
                    "color_temp_kelvin": 2700,
                }
            },
        },
    ),
    (
        # The scene editor of 2021.4 to 2022.10 kept a null for a light that
        # was off, or in another colour mode. That sets nothing.
        "light_mireds",
        "scene",
        {
            "name": "Night",
            "entities": {
                "light.cinema": {"state": "on", "color_mode": "hs", "color_temp": None}
            },
        },
    ),
    (
        "device_attr_config_entries",
        "dashboard",
        _markdown("{{ device_attr('abc', 'config_entry_id') }}"),
    ),
    ("relative_time", "dashboard", _markdown("{{ time_since(now()) }}")),
    ("hide_entity", "automation", _automation()),
    ("top_level_renamed", "automation", _automation()),
    ("trigger_platform", "automation", _automation()),
    ("service_renamed", "script", _script({"action": "spook.nothing"})),
    (
        "template_keys",
        "script",
        _script({"action": "spook.nothing", "data": {"x": "{{ 1 }}"}}),
    ),
    (
        "trigger_behavior_renamed",
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [_light_on("all")],
            "actions": [],
        },
    ),
    (
        "states_object",
        "dashboard",
        _markdown("It is {{ states('sensor.outside') }} outside"),
    ),
    (
        "template_condition_is_state",
        "automation",
        _with_conditions(
            {"condition": "state", "entity_id": "light.kitchen", "state": "on"}
        ),
    ),
    (
        "start_without_reload",
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [
                _started(),
                {"trigger": "event", "event_type": "automation_reloaded"},
                {"trigger": "state", "entity_id": "sensor.outside"},
            ],
            "actions": [],
        },
    ),
    (
        "toggle_when_reevaluating",
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [
                {"trigger": "state", "entity_id": "binary_sensor.motion"},
                {"trigger": "time_pattern", "minutes": "/5"},
            ],
            "actions": [
                {"action": "light.turn_on", "target": {"entity_id": "light.porch"}}
            ],
        },
    ),
    (
        "not_safe_to_repeat_when_reevaluating",
        "automation",
        _repeating({"action": "valve.close_valve"}),
    ),
    (
        "notification_when_reevaluating",
        "automation",
        _repeating(
            {
                "action": "persistent_notification.create",
                "data": {"message": "Water!", "notification_id": "leak"},
            }
        ),
    ),
    (
        "dashboard_call_service",
        "dashboard",
        {
            "type": "button",
            "entity": "light.kitchen",
            "tap_action": {
                "action": "perform-action",
                "perform_action": "light.toggle",
                "data": {},
            },
        },
    ),
    (
        "card_layout_options",
        "dashboard",
        _view(
            {
                "type": "grid",
                "cards": [
                    {
                        "type": "tile",
                        "entity": "light.kitchen",
                        "grid_options": {"columns": 6},
                    }
                ],
            }
        ),
    ),
    ("view_panel", "dashboard", {"title": "Map", "type": "panel", "cards": []}),
    (
        "section_title",
        "dashboard",
        _view(
            {
                "type": "grid",
                "cards": [{"type": "heading", "heading": "Kitchen"}],
            }
        ),
    ),
    (
        "notify_notify",
        "script",
        _script(
            {
                "action": "notify.send_message",
                "target": {"entity_id": "notify.pixel"},
                "data": {"message": "Boo"},
            }
        ),
    ),
    ("without_alias_or_description", "automation", _automation()),
    (
        "default_never_used",
        "script",
        _script(
            {
                "action": "spook.nothing",
                "data": {
                    "level": "{{ state_attr('light.kitchen', 'brightness') "
                    "| default(0, true) }}"
                },
            }
        ),
    ),
    (
        "zero_degrees_passes",
        "automation",
        _with_conditions(
            "{{ has_value('sensor.spook_temperature') and "
            "states('sensor.spook_temperature') | float(0) < 18 }}"
        ),
    ),
]


def test_every_rule_is_pinned_both_ways() -> None:
    """Test no rule goes without a draft it finds and one it leaves alone."""
    rules = {rule.id for rule in RULES}

    assert {rule for rule, *_ in _FOUND} == rules
    assert {rule for rule, *_ in _CLEAN} == rules


def test_every_rule_says_where_home_assistant_does_it() -> None:
    """Test every rule points at Home Assistant's code, and has a guide line.

    A rule about dashboards points at the frontend, which reads them.
    """
    assert len({rule.id for rule in RULES}) == len(RULES)

    for rule in RULES:
        if rule.applies_to == {"dashboard"}:
            assert rule.core.startswith("frontend: src/"), rule.id
        else:
            assert rule.core.startswith("homeassistant/"), rule.id
        assert rule.says, rule.id
        assert rule.instead, rule.id
        assert rule.avoid, rule.id


# A page of Home Assistant's documentation, and the anchor of a heading on
# it as the website makes them: lowercase, digits, hyphens and underscores.
_DOCS = re.compile(r"https://www\.home-assistant\.io/[a-z0-9_./-]+/(#[a-z0-9_-]+)?")


def test_every_rule_links_to_the_docs() -> None:
    """Test every rule names the page that says how to write it, and hands it out."""
    for rule in RULES:
        assert _DOCS.fullmatch(rule.docs), rule.id
        assert rule.as_dict()["docs"] == rule.docs


def test_the_rules_come_worst_first() -> None:
    """Test the rules are in family order, advice last.

    The tools hand findings out in the order of the rules.
    """
    order = list(Family)
    families = [order.index(rule.family) for rule in RULES]

    assert families == sorted(families)
    assert RULES[-1].family is Family.ADVICE


@pytest.mark.parametrize(
    "case", _FOUND, ids=[f"{rule}-{kind}" for rule, kind, *_ in _FOUND]
)
async def test_a_rule_finds_what_it_is_about(
    call: CallTool,
    hass_admin_user: MockUser,
    case: tuple[str, str, dict[str, Any], str, str],
) -> None:
    """Test a rule finds the draft it is about, says where, and explains once."""
    rule, kind, config, where, found = case

    result = await call(_NAME, hass_admin_user, kind=kind, config=config)

    assert not result.error, result.data
    assert {"rule": rule, "where": where, "found": found} in result.data["lint"]
    assert set(result.data["rules"][rule]) >= {"family", "says", "instead", "docs"}
    if result.data["rules"][rule]["family"] != Family.ADVICE:
        assert result.data["clean"] is False


async def test_advice_never_makes_a_draft_unclean(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a draft with nothing wrong but advice is clean, the advice listed."""
    hass.states.async_set("sensor.outside", "12")
    hass.states.async_set("light.kitchen", "on")

    result = await call(
        _NAME,
        hass_admin_user,
        kind="automation",
        config=_with_conditions(
            "{{ is_state('light.kitchen', 'on') }}",
            "{{ states.sensor.outside.state | float(0) > 10 }}",
        ),
    )

    assert result.data["clean"] is True
    assert result.data["unknown"] == {}
    assert {row["rule"] for row in result.data["lint"]} == {
        "template_condition_is_state",
        "states_object",
    }
    assert result.data["rules"]["states_object"]["family"] == Family.ADVICE

    # Next to a finding of any other family, it is not.
    result = await call(
        _NAME,
        hass_admin_user,
        kind="automation",
        config=_with_conditions(
            "{{ is_state('light.kitchen', 'on') }}", hide_entity=True
        ),
    )
    assert result.data["clean"] is False


@pytest.mark.parametrize(
    ("rule", "kind", "config"),
    _CLEAN,
    ids=[f"{rule}-{kind}" for rule, kind, _ in _CLEAN],
)
async def test_a_rule_leaves_what_is_written_well_alone(
    call: CallTool,
    hass_admin_user: MockUser,
    rule: str,
    kind: str,
    config: dict[str, Any],
) -> None:
    """Test a rule finds nothing in the same draft written the way it says."""
    result = await call(_NAME, hass_admin_user, kind=kind, config=config)

    assert not result.error, result.data
    assert rule not in {row["rule"] for row in result.data["lint"]}


async def test_a_well_written_draft_is_clean(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a draft that names what exists, written today, is clean."""
    result = await call(
        _NAME,
        hass_admin_user,
        kind="script",
        config=_script({"action": "spook.only", "response_variable": "answer"}),
    )

    assert result.data == {
        "clean": True,
        "unknown": {},
        "lint": [],
        "rules": {},
        "credit": SPOOK_CREDIT,
    }


# A battery trigger with its threshold written the wrong way: the number goes
# under `number`, not straight under `value`. What an assistant wrote, and what
# the check said was clean while a save refused it.
_BATTERY_LOW = {
    "trigger": "battery.level_crossed_threshold",
    "target": {"entity_id": "sensor.remote_battery"},
    "options": {"threshold": {"type": "below", "value": 15}},
}


async def test_a_draft_home_assistant_does_not_take_is_not_clean(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a draft is validated the way the editor validates it on save.

    The same check spook__save_config refuses a save by, so a draft the
    check calls clean is never refused by the save.
    """
    config = _automation(
        {"action": "spook.only", "response_variable": "answer"},
        triggers=[_BATTERY_LOW],
    )

    result = await call(_NAME, hass_admin_user, kind="automation", config=config)

    assert not result.error, result.data
    assert result.data["clean"] is False
    assert result.data["invalid"].startswith(
        "Home Assistant does not take this automation: "
    )
    assert "triggers[0].options.threshold.value" in result.data["invalid"]

    # The draft the caller holds stays as written.
    assert config["triggers"] == [_BATTERY_LOW]

    # Written the way Home Assistant takes it, nothing is said.
    fixed = {
        **_BATTERY_LOW,
        "options": {"threshold": {"type": "below", "value": {"number": 15}}},
    }
    result = await call(
        _NAME,
        hass_admin_user,
        kind="automation",
        config={**config, "triggers": [fixed]},
    )
    assert "invalid" not in result.data


async def test_an_automation_icon_is_checked_the_way_a_save_takes_it(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an icon in an automation draft is no reason to call it invalid.

    spook__save_config takes it out and sets it on the entity. One that is
    no icon at all is still refused, as the save refuses it.
    """
    config = _automation({"action": "spook.only", "response_variable": "answer"})

    result = await call(
        _NAME,
        hass_admin_user,
        kind="automation",
        config={**config, "icon": "mdi:door"},
    )
    assert not result.error, result.data
    assert "invalid" not in result.data
    assert result.data["clean"] is True

    result = await call(
        _NAME,
        hass_admin_user,
        kind="automation",
        config={**config, "icon": "door"},
    )
    assert result.data["clean"] is False
    assert "is not an icon" in result.data["invalid"]


async def test_steps_that_do_not_validate_say_what_was_not_checked(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test steps that do not validate are invalid, not an error, nor "nothing unknown".

    What they name cannot be read, so unknown is null, with why.
    """
    result = await call(
        _NAME,
        hass_admin_user,
        kind="script",
        config=_script({"action": "spook.only", "not_a_step_option": True}),
    )

    assert not result.error, result.data
    assert result.data["clean"] is False
    assert "invalid" in result.data
    assert result.data["unknown"] is None
    assert "invalid" in result.data["unknown_not_checked"]


async def test_service_is_found_before_home_assistant_rewrites_it(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an old `service` is linted, even though the reference check runs too.

    Validating the steps the way Home Assistant does turns `service` into
    `action` in place. Linted after that, the draft would pass.
    """
    config = _script({"service": "spook.nothing"})

    result = await call(_NAME, hass_admin_user, kind="script", config=config)

    assert result.data["lint"] == [
        {
            "rule": "service_renamed",
            "where": "sequence[0]",
            "found": "service: spook.nothing",
        }
    ]
    assert result.data["unknown"] == {}


async def test_what_the_rules_cannot_judge_is_left_alone(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a rule says nothing about what only a run would tell.

    An action named by a template, one that is not there (the reference
    check's), a threshold that is an entity, and a draft made from a
    blueprint, which is only its inputs.
    """
    result = await call(
        _NAME,
        hass_admin_user,
        kind="automation",
        config=_automation(
            {"action": "{{ 'spook.nothing' }}", "response_variable": "answer"},
            {"action": "spook.gone", "response_variable": "answer"},
            {
                "condition": "numeric_state",
                "entity_id": "sensor.temperature",
                "above": "sensor.outside",
                "below": 10,
            },
        ),
    )

    assert result.data["lint"] == []
    assert result.data["unknown"]["services"] == ["spook.gone"]

    result = await call(
        _NAME,
        hass_admin_user,
        kind="automation",
        config={
            "use_blueprint": {
                "path": "motion_light.yaml",
                "input": {"service": "light.turn_on", "hide_entity": True},
            }
        },
    )
    assert result.data["lint"] == []


async def test_a_template_given_its_own_name_is_not_the_function(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a variable named like a deprecated function is the variable."""
    result = await call(
        _NAME,
        hass_admin_user,
        kind="script",
        config=_script(
            {"variables": {"relative_time": "{{ 5 }}"}},
            {"action": "spook.nothing", "data": {"x": "{{ relative_time(1) }}"}},
        ),
    )

    assert result.data["lint"] == []


async def test_a_disabled_step_is_left_alone(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test what never runs is not judged, like the repairs leave it.

    And what comes after it is still placed where it is written.
    """
    result = await call(
        _NAME,
        hass_admin_user,
        kind="script",
        config=_script(
            {"action": "spook.only", "enabled": False},
            {
                "action": "spook.nothing",
                "enabled": False,
                "data": {"x": "{{ relative_time(now()) }}"},
            },
            {"action": "spook.nothing", "response_variable": "answer"},
        ),
    )

    assert result.data["lint"] == [
        {"rule": "response_not_given", "where": "sequence[2]", "found": "spook.nothing"}
    ]


async def test_a_linted_draft_is_not_kept(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test what the linter reads from a draft is not remembered.

    Nobody hands that draft in again, so remembering what was read from it
    only keeps it, and the whole draft with it, until the cache drops it.
    """
    linted: list[Any] = []

    def _templates(config: Any) -> Any:
        linted.append(config)
        return templates_in_configuration(config)

    with patch.object(lint_rules, "templates_in_configuration", _templates):
        await call(
            _NAME,
            hass_admin_user,
            kind="script",
            config=_script({"action": "spook.nothing", "data": {"x": "{{ 1 }}"}}),
        )

    assert linted
    # Read again without remembering: something remembered would come back
    # as the very same object both times.
    with read_once():
        first = templates_in_configuration(linted[0])
        assert templates_in_configuration(linted[0]) is not first


async def test_what_was_found_says_which_topic_to_read(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a finding sends the assistant to the topic of its rule, advice too."""
    result = await call(
        _NAME,
        hass_admin_user,
        kind="automation",
        config={
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [{"platform": "state", "entity_id": "light.porch"}],
            "conditions": ["{{ is_state('light.porch', 'on') }}"],
            "actions": [],
        },
    )

    found = {row["rule"] for row in result.data["lint"]}
    assert found == {"trigger_platform", "template_condition_is_state"}
    assert result.data["next"] == (
        "Read spook__best_practices for how to write this today: "
        f"topic {RULES_BY_ID['trigger_platform'].topic} for trigger_platform; "
        f"topic {RULES_BY_ID['template_condition_is_state'].topic} "
        "for template_condition_is_state."
    )

    # Every topic it names is one the tool takes.
    for rule_id in found:
        served = await call(
            "spook__best_practices", hass_admin_user, topic=RULES_BY_ID[rule_id].topic
        )
        assert any(line.get("rule") == rule_id for line in served.data["guide"])


@pytest.mark.parametrize(
    "kind_of_trigger", [["state"], {"state": True}, None, 5, [["state"]]]
)
async def test_a_trigger_that_is_no_trigger_does_not_stop_the_linter(
    call: CallTool, hass_admin_user: MockUser, kind_of_trigger: Any
) -> None:
    """Test the linter reads past what Home Assistant would refuse.

    It runs before anything validated the draft, so what a trigger is can
    be anything. The rules that look at all triggers together still answer.
    """
    found = await _lint(
        call,
        hass_admin_user,
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [
                {"trigger": kind_of_trigger},
                {"trigger": "time_pattern", "minutes": "/5"},
            ],
            "actions": [{"action": "light.toggle"}],
        },
    )

    assert [row["rule"] for row in found] == ["toggle_when_reevaluating"]


@pytest.mark.parametrize("limit", [10**400, -(10**400), "high", "nan", [5], None])
async def test_a_limit_that_is_no_number_does_not_stop_the_linter(
    call: CallTool, hass_admin_user: MockUser, limit: Any
) -> None:
    """Test a numeric state limit can be anything, a number too large as well.

    A whole number too large for a float is no `ValueError`. The rule has
    nothing to say about it then, and the other rules still answer.
    """
    found = await _lint(
        call,
        hass_admin_user,
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [
                {
                    "trigger": "numeric_state",
                    "entity_id": "sensor.power",
                    "above": limit,
                    "below": 5,
                },
                {"platform": "time", "at": "07:00:00"},
            ],
            "actions": [],
        },
    )

    assert [row["rule"] for row in found] == ["trigger_platform"]


async def test_nothing_found_sends_nowhere(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a draft the linter has no words for is not sent off to read."""
    result = await call(
        _NAME,
        hass_admin_user,
        kind="automation",
        config=_automation(),
    )

    assert result.data["lint"] == []
    assert "next" not in result.data


async def _lint(
    call: CallTool, user: MockUser, kind: str, config: dict[str, Any]
) -> list[dict[str, str]]:
    """Return what the linter finds in a draft."""
    result = await call(_NAME, user, kind=kind, config=config)
    assert not result.error, result.data
    return result.data["lint"]


async def test_a_step_written_as_one_item_sits_at_its_own_path(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a branch or `then` holding one step gets no index it does not have."""
    found = await _lint(
        call,
        hass_admin_user,
        "script",
        _script(
            {"parallel": [{"sequence": [{"service": "spook.nothing"}]}]},
            {"if": [], "then": {"service": "spook.nothing"}},
        ),
    )

    assert [row["where"] for row in found] == [
        "sequence[0].parallel[0].sequence[0]",
        "sequence[1].then",
    ]


async def test_a_template_as_a_data_key_is_read(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a template Home Assistant renders as a key of action data counts."""
    found = await _lint(
        call,
        hass_admin_user,
        "script",
        _script({"action": "spook.nothing", "data": {"{{ relative_time(now()) }}": 1}}),
    )

    assert found == [
        {
            "rule": "relative_time",
            "where": "sequence[0].data.{{ relative_time(now()) }}",
            "found": "relative_time",
        }
    ]


async def test_text_that_is_never_rendered_is_left_alone(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an alias, description or field description is no template that runs.

    And a field still hides what Home Assistant offers by that name.
    """
    found = await _lint(
        call,
        hass_admin_user,
        "script",
        _script(
            {"alias": "Since {{ relative_time(now()) }}", "delay": 1},
            {"action": "spook.nothing", "data": {"x": "{{ relative_time(1) }}"}},
            description="Shows {{ relative_time(now()) }}",
            fields={"relative_time": {"description": "{{ relative_time(now()) }}"}},
        ),
    )

    assert found == []


async def test_device_attributes_by_name_and_in_scope(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the attribute is found by keyword, and a macro of that name is not it."""
    found = await _lint(
        call,
        hass_admin_user,
        "dashboard",
        _markdown(
            "{{ device_attr(device_or_entity_id='abc', attr_name='config_entries') }}"
            "{{ 'abc' is is_device_attr(attr_name='primary_config_entry', "
            "attr_value=1) }}"
        ),
    )
    assert {row["found"] for row in found} == {
        "device_attr config_entries",
        "device_attr primary_config_entry",
    }

    found = await _lint(
        call,
        hass_admin_user,
        "dashboard",
        _markdown(
            "{% macro device_attr(a, b) %}ok{% endmacro %}"
            "{{ device_attr('abc', 'config_entries') }}"
        ),
    )
    assert found == []


async def test_a_plain_service_template_is_the_action_it_names(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test `service_template` with a plain action name is held to that action."""
    found = await _lint(
        call,
        hass_admin_user,
        "script",
        _script(
            {"service_template": "spook.only"},
            {"service_template": "light.turn_on", "data": {"kelvin": 2700}},
        ),
    )

    assert {(row["rule"], row["where"]) for row in found} == {
        ("response_required", "sequence[0]"),
        ("light_mireds", "sequence[1].data"),
        ("template_keys", "sequence[0]"),
        ("template_keys", "sequence[1]"),
    }


def _toggling(*triggers: dict[str, Any], **extra: Any) -> dict[str, Any]:
    """Return a draft automation toggling the porch light on these triggers."""
    return {
        "alias": "Draft",
        "description": "A draft of the tests.",
        "triggers": list(triggers),
        "actions": [{"action": "light.toggle", "target": {"entity_id": "light.porch"}}],
        **extra,
    }


def _starting(*others: dict[str, Any]) -> dict[str, Any]:
    """Return a draft automation on Home Assistant starting, and these triggers."""
    return {"alias": "Draft", "triggers": [_started(), *others], "actions": []}


# What each new rule has to leave alone, and why, by the name of the case.
_SILENT: list[tuple[str, str, str, dict[str, Any]]] = [
    (
        "trigger_behavior_renamed",
        "a condition, where any is a value of today",
        "automation",
        _with_conditions(
            {
                "condition": "light.is_on",
                "target": {"entity_id": ["light.kitchen", "light.hall"]},
                "options": {"behavior": "any"},
            }
        ),
    ),
    (
        "trigger_behavior_renamed",
        "a template",
        "automation",
        {"alias": "Draft", "triggers": [_light_on("{{ 'any' }}")], "actions": []},
    ),
    (
        "trigger_behavior_renamed",
        "a value of today",
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [_light_on("each"), _light_on("first"), _light_on(["any"])],
            "actions": [],
        },
    ),
    (
        "trigger_behavior_renamed",
        "a custom integration's trigger",
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [
                {"trigger": "spook.something", "options": {"behavior": "any"}}
            ],
            "actions": [],
        },
    ),
    (
        "states_object",
        "what no function gives",
        "dashboard",
        _markdown(
            "{{ states.sensor.x.last_changed }} {{ states.sensor.x.last_updated }}"
            " {{ states.sensor.x.last_reported }} {{ states.sensor.x.entity_id }}"
            " {{ states.sensor.x.name }} {{ states.sensor.x.domain }}"
            " {{ states.sensor.x.object_id }} {{ states.sensor.x.context }}"
            " {{ states.sensor.x.attributes }}"
        ),
    ),
    (
        "states_object",
        "states looped over and filtered",
        "dashboard",
        _markdown(
            "{% for item in states.sensor %}{{ item.state }}{% endfor %}"
            "{{ states | selectattr('state', 'eq', 'on') | list }}"
            "{{ states.light | map(attribute='state') | list }}"
        ),
    ),
    (
        "states_object",
        "the state object handed on",
        "dashboard",
        _markdown("{{ expand(states.sensor.x) }} {{ states.sensor.x }}"),
    ),
    (
        "states_object",
        "a method of the attributes",
        "dashboard",
        _markdown("{{ states.sensor.x.attributes.items() | list }}"),
    ),
    (
        "states_object",
        "a macro argument named states",
        "dashboard",
        _markdown(
            "{% macro show(states) %}{{ states.sensor.x.state }}{% endmacro %}"
            "{{ show(some) }}"
        ),
    ),
    (
        "states_object",
        "a set named states",
        "dashboard",
        _markdown("{% set states = config %}{{ states.sensor.x.state }}"),
    ),
    (
        "states_object",
        "a variable of the configuration named states",
        "script",
        _script(
            {"variables": {"states": "{{ {} }}"}},
            {
                "action": "spook.nothing",
                "data": {"x": "{{ states.sensor.x.attributes.unit }}"},
            },
        ),
    ),
    (
        "template_condition_is_state",
        "not",
        "automation",
        _with_conditions("{{ not is_state('light.kitchen', 'on') }}"),
    ),
    (
        "template_condition_is_state",
        "and, or",
        "automation",
        _with_conditions(
            "{{ is_state('light.kitchen', 'on') and is_state('light.hall', 'on') }}",
            "{{ is_state('light.kitchen', 'on') or is_state('light.hall', 'on') }}",
        ),
    ),
    (
        "template_condition_is_state",
        "a filter",
        "automation",
        _with_conditions("{{ states('light.kitchen') | lower == 'on' }}"),
    ),
    (
        "template_condition_is_state",
        "a second expression",
        "automation",
        _with_conditions(
            "{{ is_state('light.kitchen', 'on') }}{{ is_state('light.hall', 'on') }}",
            "{% set x = 1 %}{{ is_state('light.kitchen', 'on') }}",
        ),
    ),
    (
        "template_condition_is_state",
        "an attribute",
        "automation",
        _with_conditions("{{ is_state_attr('light.kitchen', 'brightness', 255) }}"),
    ),
    (
        "template_condition_is_state",
        "a variable as entity or state",
        "automation",
        _with_conditions(
            "{{ is_state(trigger.entity_id, 'on') }}",
            "{{ is_state('light.kitchen', wanted) }}",
            "{{ states('light.kitchen') == wanted }}",
            variables={"wanted": "on"},
        ),
    ),
    (
        "template_condition_is_state",
        "a state that is the state of an input helper, or unknown",
        "automation",
        _with_conditions(
            "{{ is_state('select.mode', 'input_select.mode') }}",
            "{{ states('light.kitchen') == 'unknown' }}",
        ),
    ),
    (
        "template_condition_is_state",
        "the template's own is_state",
        "automation",
        # A variable of that name hides the function from the template.
        _with_conditions(
            "{{ is_state('light.kitchen', 'on') }}",
            variables={"is_state": "{{ 1 }}"},
        ),
    ),
    (
        "template_condition_is_state",
        "templates that are no condition",
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [
                {
                    "trigger": "template",
                    "value_template": "{{ is_state('light.kitchen', 'on') }}",
                },
                {
                    "trigger": "numeric_state",
                    "entity_id": "sensor.outside",
                    "value_template": "{{ states('sensor.outside') == '1' }}",
                    "above": 0,
                },
            ],
            "actions": [
                {"wait_template": "{{ is_state('light.kitchen', 'on') }}"},
            ],
        },
    ),
    (
        "template_condition_is_state",
        "a blueprint",
        "automation",
        {
            "use_blueprint": {
                "path": "motion_light.yaml",
                "input": {"check": "{{ is_state('light.kitchen', 'on') }}"},
            }
        },
    ),
    (
        "start_without_reload",
        "only Home Assistant's own triggers",
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [_started(), {"trigger": "homeassistant", "event": "shutdown"}],
            "actions": [],
        },
    ),
    (
        "start_without_reload",
        "the reload in a list of event types",
        "automation",
        _starting(
            {"trigger": "event", "event_type": ["spook_boo", "automation_reloaded"]},
            {"trigger": "state", "entity_id": "sensor.outside"},
        ),
    ),
    (
        "start_without_reload",
        "an event type that is a template",
        "automation",
        _starting(
            {"trigger": "event", "event_type": "{{ 'automation_reloaded' }}"},
            {"trigger": "state", "entity_id": "sensor.outside"},
        ),
    ),
    (
        "start_without_reload",
        "a start a wait waits for",
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [{"trigger": "state", "entity_id": "sensor.outside"}],
            "actions": [{"wait_for_trigger": [_started()]}],
        },
    ),
    (
        "start_without_reload",
        "disabled triggers",
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [
                _started(),
                {"trigger": "state", "entity_id": "sensor.outside", "enabled": False},
                {**_started(), "id": "off", "enabled": False},
            ],
            "actions": [],
        },
    ),
    (
        "toggle_when_reevaluating",
        "a trigger condition",
        "automation",
        _toggling(
            _started(),
            {"trigger": "state", "entity_id": "binary_sensor.button", "id": "press"},
            conditions=[{"condition": "trigger", "id": "press"}],
        ),
    ),
    (
        "toggle_when_reevaluating",
        "a template that reads the trigger",
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [
                {"trigger": "state", "entity_id": "binary_sensor.button"},
                {"trigger": "time_pattern", "minutes": "/5", "id": "tick"},
            ],
            "actions": [
                {
                    "if": "{{ trigger.id == 'tick' }}",
                    "then": [{"action": "light.turn_on"}],
                    "else": [{"action": "light.toggle"}],
                }
            ],
        },
    ),
    (
        "toggle_when_reevaluating",
        "a templated action",
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [
                {"trigger": "state", "entity_id": "binary_sensor.button"},
                {"trigger": "time_pattern", "minutes": "/5"},
            ],
            "actions": [{"action": "{{ 'light.toggle' }}"}],
        },
    ),
    (
        "toggle_when_reevaluating",
        "only a time pattern, which is a clock: a blinking light",
        "automation",
        _toggling(
            {"trigger": "time_pattern", "seconds": "/2"},
            {"trigger": "time_pattern", "minutes": "/5"},
        ),
    ),
    (
        "toggle_when_reevaluating",
        "nothing that runs without a change",
        "automation",
        _toggling({"trigger": "state", "entity_id": "binary_sensor.button"}),
    ),
    (
        "toggle_when_reevaluating",
        "a script",
        "script",
        _script({"action": "light.toggle"}),
    ),
    (
        "not_safe_to_repeat_when_reevaluating",
        "a trigger condition",
        "automation",
        _repeating(
            {
                "if": [{"condition": "trigger", "id": "leak"}],
                "then": [{"action": "tts.speak", "data": {"message": "Water!"}}],
            }
        ),
    ),
    (
        "notification_when_reevaluating",
        "only a time pattern, which is a clock: an hourly reminder",
        "automation",
        _repeating(
            {"action": "notify.notify", "data": {"message": "Stretch"}},
            triggers=[{"trigger": "time_pattern", "hours": "/1"}],
        ),
    ),
    (
        "notification_when_reevaluating",
        "only the start, which is the event: Home Assistant started",
        "automation",
        _repeating(
            {"action": "notify.notify", "data": {"message": "Started"}},
            triggers=[_started()],
        ),
    ),
    (
        "notification_when_reevaluating",
        "a trigger condition",
        "automation",
        _repeating(
            {
                "if": [{"condition": "trigger", "id": "leak"}],
                "then": [{"action": "notify.notify", "data": {"message": "Water!"}}],
            }
        ),
    ),
    (
        "notification_when_reevaluating",
        "dismissing a persistent notification",
        "automation",
        _repeating(
            {
                "action": "persistent_notification.dismiss",
                "data": {"notification_id": "leak"},
            }
        ),
    ),
    (
        "notification_when_reevaluating",
        "a persistent notification with an ID, which replaces itself",
        "automation",
        _repeating(
            {
                "action": "persistent_notification.create",
                "data": {"message": "Water!", "notification_id": "leak"},
            }
        ),
    ),
    (
        "notification_when_reevaluating",
        "clearing a notification",
        "automation",
        _repeating(
            {
                "action": "notify.mobile_app_phone",
                "data": {"message": "clear_notification", "data": {"tag": "leak"}},
            }
        ),
    ),
    (
        "not_safe_to_repeat_when_reevaluating",
        "a toggle, which has a rule of its own",
        "automation",
        _repeating({"action": "light.toggle"}),
    ),
    (
        "not_safe_to_repeat_when_reevaluating",
        "a script",
        "script",
        _script({"action": "tts.speak", "data": {"message": "Water!"}}),
    ),
    (
        "dashboard_call_service",
        "a custom card, and what it holds",
        "dashboard",
        {
            "type": "custom:stack-in-card",
            "tap_action": {"action": "call-service", "service": "light.toggle"},
            "cards": [
                {
                    "type": "button",
                    "tap_action": {"action": "call-service", "service": "x.y"},
                }
            ],
        },
    ),
    (
        "dashboard_call_service",
        "the call-service row and the service button, which are no action",
        "dashboard",
        {
            "type": "picture-elements",
            "image": "/local/house.png",
            "elements": [
                {
                    "type": "service-button",
                    "service": "light.toggle",
                    "service_data": {},
                    "title": "Toggle",
                }
            ],
            "entities": [
                {
                    "type": "call-service",
                    "name": "Toggle",
                    "service": "light.toggle",
                    "service_data": {},
                }
            ],
        },
    ),
    (
        "dashboard_call_service",
        "service on an action that is no action call",
        "dashboard",
        {
            "type": "button",
            "tap_action": {"action": "navigate", "navigation_path": "/x", "service": 1},
        },
    ),
    (
        "dashboard_call_service",
        "cards stored next to a strategy, which are never shown",
        "dashboard",
        {
            "views": [
                {
                    "strategy": {"type": "area", "area": "kitchen"},
                    "cards": [
                        {
                            "type": "button",
                            "tap_action": {"action": "call-service", "service": "x.y"},
                        }
                    ],
                }
            ]
        },
    ),
    (
        "dashboard_call_service",
        "what a tap sends along, even under a key a tap is read from",
        "dashboard",
        {
            "type": "button",
            "tap_action": {
                "action": "perform-action",
                "perform_action": "script.show",
                "data": {
                    "tap_action": {"action": "call-service", "service": "x.y"},
                },
            },
        },
    ),
    (
        "card_layout_options",
        "a custom card, and what it holds",
        "dashboard",
        _view(
            {
                "type": "grid",
                "cards": [
                    {"type": "custom:button-card", "layout_options": {}},
                    {
                        "type": "custom:stack-in-card",
                        "cards": [{"type": "tile", "layout_options": {}}],
                    },
                ],
            }
        ),
    ),
    (
        "view_panel",
        "a view that says its type",
        "dashboard",
        {"views": [{"type": "masonry", "panel": True, "cards": []}]},
    ),
    (
        "view_panel",
        "a custom view, and a dashboard a strategy makes",
        "dashboard",
        {"views": [{"type": "custom:big-view", "panel": True}]},
    ),
    (
        "view_panel",
        "a dashboard a strategy makes",
        "dashboard",
        {"strategy": {"type": "original-states"}, "views": [{"panel": True}]},
    ),
    (
        "section_title",
        "a grid card, which has a title of its own",
        "dashboard",
        {"views": [{"cards": [{"type": "grid", "title": "Kitchen", "cards": []}]}]},
    ),
    (
        "section_title",
        "a section a strategy makes, and a custom one",
        "dashboard",
        _view(
            {"strategy": {"type": "area", "area": "kitchen"}, "title": "Kitchen"},
            {"type": "custom:my-section", "title": "Hall"},
        ),
    ),
    (
        "notify_notify",
        "the named action of one phone",
        "script",
        _script({"action": "notify.mobile_app_pixel", "data": {"message": "Boo"}}),
    ),
    (
        "without_alias_or_description",
        "a script, which the guide does not ask it of",
        "script",
        _script({"action": "spook.nothing"}),
    ),
    (
        "default_never_used",
        "a default whose boolean only rendering tells",
        "script",
        _script(
            {
                "action": "spook.nothing",
                "data": {
                    "level": "{{ state_attr('light.kitchen', 'brightness') "
                    "| default(0, replace) }}"
                },
            }
        ),
    ),
    (
        "default_never_used",
        "a default after something that can be undefined",
        "script",
        _script(
            {
                "action": "spook.nothing",
                "data": {"level": "{{ level | default(0) }}"},
            }
        ),
    ),
    (
        "default_never_used",
        "a state_attr the script gives a value of its own",
        "script",
        _script(
            {
                "variables": {"state_attr": "{{ {} }}"},
            },
            {
                "action": "spook.nothing",
                "data": {"level": "{{ state_attr('x', 'y') | default(0) }}"},
            },
        ),
    ),
    (
        "zero_degrees_passes",
        "a comparison zero degrees fails",
        "automation",
        _with_conditions("{{ states('sensor.spook_temperature') | float(0) > 25 }}"),
    ),
    (
        "zero_degrees_passes",
        "a default that is not zero",
        "automation",
        _with_conditions("{{ states('sensor.spook_temperature') | float(20) < 18 }}"),
    ),
    (
        "zero_degrees_passes",
        "a sensor that is no temperature, where zero can be right",
        "automation",
        _with_conditions("{{ states('sensor.outside') | float(0) < 5 }}"),
    ),
    (
        "zero_degrees_passes",
        "a guard in another condition",
        "automation",
        _with_conditions(
            {
                "condition": "state",
                "entity_id": "sensor.spook_temperature",
                "state": ["unavailable", "unknown"],
                "match": "none",
            },
            "{{ states('sensor.spook_temperature') | float(0) < 18 }}",
        ),
    ),
    (
        "zero_degrees_passes",
        "a numeric state condition on the same sensor",
        "automation",
        _with_conditions(
            {
                "condition": "numeric_state",
                "entity_id": "sensor.spook_temperature",
                "above": -40,
            },
            "{{ states('sensor.spook_temperature') | float(0) < 18 }}",
        ),
    ),
]


@pytest.mark.parametrize(
    ("rule", "kind", "config"),
    [(rule, kind, config) for rule, _, kind, config in _SILENT],
    ids=[f"{rule}-{case}" for rule, case, *_ in _SILENT],
)
async def test_a_rule_stays_silent_where_it_cannot_be_sure(
    call: CallTool,
    hass_admin_user: MockUser,
    rule: str,
    kind: str,
    config: dict[str, Any],
) -> None:
    """Test a rule says nothing about what only looks like what it is about."""
    result = await call(_NAME, hass_admin_user, kind=kind, config=config)

    assert not result.error, result.data
    assert rule not in {row["rule"] for row in result.data["lint"]}


async def test_a_trigger_behavior_is_found_where_a_wait_waits_too(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the old behavior is found on a trigger a wait waits for."""
    found = await _lint(
        call,
        hass_admin_user,
        "script",
        _script({"wait_for_trigger": [_light_on("any")]}),
    )

    assert found == [
        {
            "rule": "trigger_behavior_renamed",
            "where": "sequence[0].wait_for_trigger[0].options.behavior",
            "found": "behavior: any (now each)",
        }
    ]


async def test_states_object_reads_are_found_once_each(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a state and an attribute read through the states object are each found."""
    found = await _lint(
        call,
        hass_admin_user,
        "script",
        _script(
            {
                "action": "spook.nothing",
                "data": {
                    "x": (
                        "{{ states.sensor.x.state }} {{ states.sensor.x.state }}"
                        " {{ states.sensor.x.attributes.unit }}"
                        " {{ states.sensor.x.attributes['friendly_name'] }}"
                    )
                },
            }
        ),
    )

    assert [row["found"] for row in found] == [
        "states.sensor.x.attributes.friendly_name",
        "states.sensor.x.attributes.unit",
        "states.sensor.x.state",
    ]


async def test_a_state_check_is_found_wherever_a_condition_sits(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a template condition checking one state is found in every place.

    Written out and in short, in the conditions of an automation, in a
    choose, an if, a repeat, inside and, or and not, and as a step.
    """
    check = "{{ is_state('light.kitchen', 'on') }}"
    found = await _lint(
        call,
        hass_admin_user,
        "automation",
        _automation(
            {
                "choose": [{"conditions": check, "sequence": []}],
                "default": [{"condition": check}],
            },
            {"if": [check], "then": []},
            {"repeat": {"while": [check], "sequence": []}},
            {
                "repeat": {
                    "until": ["{{ states('light.kitchen') == 'off' }}"],
                    "sequence": [],
                }
            },
            conditions=[
                {"condition": "template", "value_template": check},
                {"and": [check]},
                {"or": ["{{ 'on' == states('light.kitchen') }}"]},
                {"not": ["{{ is_state('light.kitchen', ['on', 'off']) }}"]},
                {"condition": [check]},
            ],
        ),
    )

    assert sorted(
        row["where"] for row in found if row["rule"] == "template_condition_is_state"
    ) == [
        "actions[0].choose[0].conditions",
        "actions[0].default[0]",
        "actions[1].if[0]",
        "actions[2].repeat.while[0]",
        "actions[3].repeat.until[0]",
        "conditions[0]",
        "conditions[1].and[0]",
        "conditions[2].or[0]",
        "conditions[3].not[0]",
        "conditions[4].condition[0]",
    ]


async def test_toggles_after_a_reload_and_at_start(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a toggle is found next to a start, and next to a reload event."""
    found = await _lint(
        call,
        hass_admin_user,
        "automation",
        _toggling(_started(), {"trigger": "state", "entity_id": "sensor.outside"}),
    )
    assert {"rule": "toggle_when_reevaluating", "where": "actions[0]"} in [
        {"rule": row["rule"], "where": row["where"]} for row in found
    ]

    found = await _lint(
        call,
        hass_admin_user,
        "automation",
        {
            "alias": "Draft",
            "description": "A draft of the tests.",
            "triggers": [{"trigger": "event", "event_type": "automation_reloaded"}],
            "actions": [{"parallel": [{"action": "homeassistant.toggle"}]}],
        },
    )
    assert found == [
        {
            "rule": "toggle_when_reevaluating",
            "where": "actions[0].parallel[0]",
            "found": "homeassistant.toggle",
        }
    ]


@pytest.mark.parametrize(
    "action",
    [
        "tts.speak",
        "media_player.play_media",
        "counter.increment",
        "input_number.decrement",
        "timer.start",
        "button.press",
        "vacuum.start",
    ],
)
async def test_what_a_rerun_does_again_is_found(
    call: CallTool, hass_admin_user: MockUser, action: str
) -> None:
    """Test every kind of action that does something new on a run is found."""
    found = await _lint(
        call,
        hass_admin_user,
        "automation",
        _repeating({"parallel": [{"action": action}]}),
    )

    assert found == [
        {
            "rule": "not_safe_to_repeat_when_reevaluating",
            "where": "actions[0].parallel[0]",
            "found": action,
        }
    ]


async def test_the_old_leak_alert_is_found(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the leak alert Spook drafted before is told it notifies on every look.

    It looked again at start and after a reload, and sent a new notification
    each time a sensor was still wet. Advice: the draft stays clean, the
    finding is listed.
    """
    result = await call(
        _NAME,
        hass_admin_user,
        kind="automation",
        config={
            "alias": "Water leak",
            "triggers": [
                {
                    "trigger": "spook.state_changed",
                    "options": {
                        "domain": "binary_sensor",
                        "device_class": "moisture",
                        "to": "on",
                    },
                },
                _started(),
                {"trigger": "event", "event_type": "automation_reloaded"},
            ],
            "actions": [
                {"variables": {"wet": "{{ ['Sink leak'] }}"}},
                {
                    "condition": "template",
                    "value_template": "{{ wet | count > 0 }}",
                },
                {
                    "action": "notify.mobile_app_phone",
                    "data": {
                        "title": "Water leak",
                        "message": "Water detected by {{ wet | join(', ') }}.",
                    },
                },
            ],
        },
    )

    assert {
        "rule": "notification_when_reevaluating",
        "where": "actions[2]",
        "found": "notify.mobile_app_phone",
    } in result.data["lint"]


@pytest.mark.parametrize(
    "step",
    [
        {"action": "notify.send_message", "data": {"message": "Water!"}},
        {"action": "persistent_notification.create", "data": {"message": "Water!"}},
        # Replaced on the phone, and it still alerts again.
        {
            "action": "notify.mobile_app_phone",
            "data": {"message": "Water!", "data": {"tag": "leak"}},
        },
        # Alerting once is only read by Android, and this phone is not known.
        {
            "action": "notify.mobile_app_phone",
            "data": {"message": "Water!", "data": {"tag": "leak", "alert_once": True}},
        },
    ],
    ids=["send_message", "persistent", "tagged", "alert_once_unknown_phone"],
)
async def test_a_notification_sent_again_on_every_look_is_found(
    call: CallTool, hass_admin_user: MockUser, step: dict[str, Any]
) -> None:
    """Test a notification that is a new message, or a new alert, is found."""
    found = await _lint(call, hass_admin_user, "automation", _repeating(step))

    assert found == [
        {
            "rule": "notification_when_reevaluating",
            "where": "actions[0]",
            "found": step["action"],
        }
    ]


async def test_an_android_phone_told_to_alert_once_is_left_alone(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a tagged notification an Android phone alerts about once is a state.

    An iPhone reads no alert_once: there it is found.
    """
    step = {
        "action": "notify.mobile_app_pixel",
        "data": {"message": "Water!", "data": {"tag": "leak", "alert_once": True}},
    }
    MockConfigEntry(
        domain="mobile_app", data={"device_name": "Pixel", "os_name": "Android"}
    ).add_to_hass(hass)
    MockConfigEntry(
        domain="mobile_app", data={"device_name": "iPhone", "os_name": "iOS"}
    ).add_to_hass(hass)

    assert await _lint(call, hass_admin_user, "automation", _repeating(step)) == []

    step["action"] = "notify.mobile_app_iphone"
    found = await _lint(call, hass_admin_user, "automation", _repeating(step))
    assert [row["rule"] for row in found] == ["notification_when_reevaluating"]


async def test_a_phone_notification_kept_as_a_state_is_left_alone(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a phone notification written the way the rule says to is not found.

    A fixed tag, alert_once, and cleared by that tag once the reason is
    gone: the rule's own advice, and what Spook's leak alert idea writes.
    Also on a phone that is not known to read alert_once. Without the clear,
    or with the clear of another tag, it is found.
    """
    warn = {
        "action": "notify.mobile_app_phone",
        "data": {"message": "Water!", "data": {"tag": "leak", "alert_once": True}},
    }
    clear = {
        "action": "notify.mobile_app_phone",
        "data": {"message": "clear_notification", "data": {"tag": "leak"}},
    }

    assert (
        await _lint(call, hass_admin_user, "automation", _repeating(warn, clear)) == []
    )

    other_tag = {**clear, "data": {**clear["data"], "data": {"tag": "other"}}}
    found = await _lint(
        call, hass_admin_user, "automation", _repeating(warn, other_tag)
    )
    assert [row["rule"] for row in found] == ["notification_when_reevaluating"]

    without_alert_once = {
        **warn,
        "data": {"message": "Water!", "data": {"tag": "leak"}},
    }
    found = await _lint(
        call, hass_admin_user, "automation", _repeating(without_alert_once, clear)
    )
    assert [row["rule"] for row in found] == ["notification_when_reevaluating"]


async def test_an_id_made_of_the_time_is_a_new_notification_every_run(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a notification ID or tag made of the time or chance replaces nothing.

    One made of what it is about stays an identity: the same leak, the same
    notification.
    """
    MockConfigEntry(
        domain="mobile_app", data={"device_name": "Pixel", "os_name": "Android"}
    ).add_to_hass(hass)
    new_each_run = [
        {
            "action": "persistent_notification.create",
            "data": {"message": "Water!", "notification_id": "{{ now().timestamp() }}"},
        },
        {
            "action": "persistent_notification.create",
            "data": {
                "message": "Water!",
                "notification_id": "{{ range(99) | random }}",
            },
        },
        {
            "action": "notify.mobile_app_pixel",
            "data": {
                "message": "Water!",
                "data": {"tag": "leak_{{ utcnow() }}", "alert_once": True},
            },
        },
    ]
    for step in new_each_run:
        found = await _lint(call, hass_admin_user, "automation", _repeating(step))
        assert [row["rule"] for row in found] == ["notification_when_reevaluating"]

    stable = {
        "action": "persistent_notification.create",
        "data": {"message": "Water!", "notification_id": "leak_{{ trigger.id }}"},
    }
    assert await _lint(call, hass_admin_user, "automation", _repeating(stable)) == []


@pytest.mark.parametrize(
    ("domain", "service"),
    [
        ("notify", "mobile_app_phone"),
        ("tts", "speak"),
        ("logbook", "log"),
        ("media_player", "media_play_pause"),
        ("button", "press"),
    ],
)
def test_the_dry_run_and_the_linter_agree(domain: str, service: str) -> None:
    """Test what a dry run says changes on every run is never safe to repeat."""
    assert every_run(domain, service)
    assert not_safe_to_repeat(domain, service)


async def test_old_action_names_are_found_on_everything_that_taps(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test every old name of an action config is found, wherever it sits."""
    found = await _lint(
        call,
        hass_admin_user,
        "dashboard",
        {
            "views": [
                {
                    "badges": [
                        {
                            "type": "entity",
                            "entity": "light.kitchen",
                            "hold_action": {
                                "action": "perform-action",
                                "service": "light.toggle",
                                "service_data": {"brightness": 1},
                            },
                        }
                    ],
                    "cards": [
                        {
                            "type": "vertical-stack",
                            "cards": [
                                {
                                    "type": "entities",
                                    "entities": [
                                        {
                                            "entity": "light.hall",
                                            "double_tap_action": {
                                                "action": "call-service",
                                                "perform_action": "light.toggle",
                                            },
                                        }
                                    ],
                                }
                            ],
                        }
                    ],
                }
            ]
        },
    )

    assert [(row["where"], row["found"]) for row in found] == [
        ("views[0].badges[0].hold_action", "service: light.toggle"),
        ("views[0].badges[0].hold_action", "service_data"),
        (
            "views[0].cards[0].cards[0].entities[0].double_tap_action",
            "action: call-service",
        ),
    ]


async def test_a_default_that_is_never_used_is_found_in_every_form(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test default after states is found with true too, and its short name."""
    found = await _lint(
        call,
        hass_admin_user,
        "script",
        _script(
            {
                "action": "spook.nothing",
                "data": {
                    "x": (
                        "{{ states('sensor.x') | default('off', true) }}"
                        " {{ state_attr('sensor.x', 'unit') | d('C', false) }}"
                    )
                },
            }
        ),
    )

    assert [row["found"] for row in found if row["rule"] == "default_never_used"] == [
        "state_attr(...) | d(...)",
        "states(...) | default(...)",
    ]


async def test_zero_degrees_is_found_either_way_round(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a gone temperature read as zero is found as a function and number first."""
    found = await _lint(
        call,
        hass_admin_user,
        "automation",
        _with_conditions(
            "{{ 18 > int(states('sensor.spook_temperature'), 0) }}",
            "{{ states('sensor.spook_temperature') | float(default=0.0) <= 0 }}",
        ),
    )

    assert [
        (row["where"], row["found"])
        for row in found
        if row["rule"] == "zero_degrees_passes"
    ] == [
        ("conditions[0]", "18 > states('sensor.spook_temperature') | int(0)"),
        ("conditions[1]", "states('sensor.spook_temperature') | float(0) <= 0"),
    ]


async def test_templates_not_in_house_style_are_listed_formatted(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a draft hands back its unformatted templates, formatted, and stays clean."""
    hass.states.async_set("light.kitchen", "on")

    result = await call(
        _NAME,
        hass_admin_user,
        kind="automation",
        config=_with_conditions("{{is_state('light.kitchen','on')}}"),
    )

    assert result.data["clean"] is True
    assert result.data["templates_to_format"] == [
        {
            "template": "{{is_state('light.kitchen','on')}}",
            "formatted": "{{ is_state('light.kitchen', 'on') }}",
        }
    ]
    assert "spook__format_template" in result.data["format"]
