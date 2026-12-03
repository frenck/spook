"""Tests for the linter half of the spook__check_draft tool.

Every rule is pinned twice: a draft it has to find, and the same draft
written the way Home Assistant reads it today, which it has to leave alone.
The reference half is tested in `tests/test_llm.py`.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from homeassistant.core import SupportsResponse

from custom_components.spook import lint_rules
from custom_components.spook.configuration_cache import read_once
from custom_components.spook.lint_rules import RULES
from custom_components.spook.template_reading import templates_in_configuration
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


@pytest.fixture(autouse=True)
def actions(hass: HomeAssistant) -> None:
    """Register an action of every kind of response, and the light ones.

    Without these, an action called in a draft is unknown, and that is the
    reference check's to say.
    """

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
]


def test_every_rule_is_pinned_both_ways() -> None:
    """Test no rule goes without a draft it finds and one it leaves alone."""
    rules = {rule.id for rule in RULES}

    assert {rule for rule, *_ in _FOUND} == rules
    assert {rule for rule, *_ in _CLEAN} == rules


def test_every_rule_says_where_home_assistant_does_it() -> None:
    """Test every rule points at Home Assistant's code, and has a guide line."""
    assert len({rule.id for rule in RULES}) == len(RULES)

    for rule in RULES:
        assert rule.core.startswith("homeassistant/"), rule.id
        assert rule.says, rule.id
        assert rule.instead, rule.id
        assert rule.avoid, rule.id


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
    assert result.data["clean"] is False
    assert {"rule": rule, "where": where, "found": found} in result.data["lint"]
    assert set(result.data["rules"][rule]) >= {"family", "says", "instead"}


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

    assert result.data == {"clean": True, "unknown": {}, "lint": [], "rules": {}}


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
