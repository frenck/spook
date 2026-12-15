"""Tests for the spook__migration_check tool.

A house set up the way Home Assistant sets one up: automations and scripts
from YAML and with an ID, as the editor saves them, a scene and a stored
dashboard. Each carries something a rule finds, next to something it
leaves alone.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from homeassistant.core import SupportsResponse
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.setup import async_setup_component

from custom_components.spook.writing import migration_checking
from custom_components.spook.writing.lint_rules import RULES, Family
from custom_components.spook.writing.migration_checking import (
    WITHOUT_ADVICE,
    Saved,
    async_migration_check,
)
import pytest
from tests.ectoplasms.homeassistant.tools.conftest import offered

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__migration_check"

# What the house below has to find, in all.
_FINDINGS = 6


@pytest.fixture
async def house(hass: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    """Set up an automation, a script, a scene and a dashboard, written in old ways.

    The automation, from YAML without an ID, names its triggers the old
    way, twice over, and holds a numeric state condition nothing passes.
    Next to it one written today, saved by the editor. The script uses
    `service`, which Home Assistant rewrites as it loads, and `max` with a
    mode that never reads it. The scene sets a light by mireds only, and
    the dashboard has a markdown card with `relative_time`.
    """
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "alias": "Old ways",
                    "trigger": [{"platform": "event", "event_type": "spook_boo"}],
                    "conditions": [
                        {
                            "condition": "numeric_state",
                            "entity_id": "sensor.temperature",
                            "above": 25,
                            "below": 25,
                        }
                    ],
                    "actions": [],
                },
                {
                    "id": "new_ways",
                    "alias": "New ways",
                    "triggers": [{"trigger": "event", "event_type": "spook_boo"}],
                    "actions": [],
                },
            ]
        },
    )
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "old_script": {
                    "mode": "restart",
                    "max": 5,
                    "sequence": [{"service": "light.turn_on"}],
                }
            }
        },
    )
    assert await async_setup_component(
        hass,
        "scene",
        {
            "scene": [
                {
                    "id": "movie",
                    "name": "Movie",
                    "entities": {"light.cinema": {"state": "on", "color_temp": 370}},
                }
            ]
        },
    )

    hass_storage["lovelace"] = {
        "version": 1,
        "key": "lovelace",
        "data": {
            "config": {
                "views": [
                    {
                        "cards": [
                            {
                                "type": "markdown",
                                "content": "Since {{ relative_time(now()) }}",
                            }
                        ]
                    }
                ]
            }
        },
    }
    assert await async_setup_component(hass, "lovelace", {})
    await hass.async_block_till_done()


def _found(data: dict[str, Any]) -> set[tuple[str, str, str]]:
    """Return what was found, by what it is in and the rule."""
    return {(row["id"], row["rule"], row["where"]) for row in data["findings"]}


@pytest.mark.usefixtures("house")
async def test_everything_saved_is_checked(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test every kind is read, each finding placed, the worst first."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error, result.data
    data = result.data
    assert data["checked"] == {
        "automation": 2,
        "script": 1,
        "scene": 1,
        "dashboard": 1,
    }
    assert _found(data) == {
        ("automation.old_ways", "numeric_state_never", "conditions[0]"),
        ("automation.old_ways", "top_level_renamed", "trigger"),
        ("automation.old_ways", "trigger_platform", "trigger[0]"),
        ("script.old_script", "mode_setting_unused", "max"),
        ("scene.movie", "light_mireds", "entities.light.cinema"),
        ("lovelace", "relative_time", "markdown card 0"),
    }
    assert data["total"] == _FINDINGS
    assert data["counts"]["top_level_renamed"] == 1

    # A step that fails every time before a name that still works.
    assert data["findings"][0]["rule"] == "numeric_state_never"
    assert data["findings"][-1]["rule"] in ("top_level_renamed", "trigger_platform")

    # Written in YAML without an ID, and said so: no editor can change it.
    automation_row = next(
        row for row in data["findings"] if row["kind"] == "automation"
    )
    assert automation_row["yaml"] is True
    assert automation_row["name"] == "Old ways"
    assert "yaml" not in next(row for row in data["findings"] if row["kind"] == "scene")

    # Explained once per rule found.
    assert set(data["rules"]) == {row["rule"] for row in data["findings"]}


@pytest.mark.usefixtures("house")
async def test_what_saved_configuration_cannot_show_is_said(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a rule Home Assistant hides by loading is named, not passed.

    The script uses `service`, and Home Assistant turned it into `action`
    while loading it: no saved script can show it, so no clean answer may
    claim to have looked.
    """
    result = await call(_NAME, hass_admin_user, rule="service_renamed")

    assert result.data["findings"] == []
    assert result.data["not_checked"]["rules"] == ["service_renamed"]

    result = await call(_NAME, hass_admin_user, family="mistake")
    assert "not_checked" not in result.data

    # Why: what Home Assistant keeps says `action`. Home Assistant 2027.1
    # keeps `service` (home-assistant/core#197067): from there on the rule
    # can look at saved scripts again.
    script = hass.data[DATA_INSTANCES]["script"].get_entity("script.old_script")
    if script.raw_config["sequence"][0] == {"service": "light.turn_on"}:
        pytest.xfail("Home Assistant keeps service now: the rule can look again")
    assert script.raw_config["sequence"][0] == {"action": "light.turn_on"}


@pytest.mark.usefixtures("house")
async def test_narrowed_by_kind_family_and_rule(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a kind, a family or a rule narrows what is checked."""
    result = await call(_NAME, hass_admin_user, kind="scene")
    assert result.data["checked"] == {"scene": 1}
    assert {row["rule"] for row in result.data["findings"]} == {"light_mireds"}

    result = await call(_NAME, hass_admin_user, family="renamed")
    assert {row["rule"] for row in result.data["findings"]} == {
        "top_level_renamed",
        "trigger_platform",
    }

    result = await call(_NAME, hass_admin_user, rule="relative_time")
    assert [row["id"] for row in result.data["findings"]] == ["lovelace"]


@pytest.mark.usefixtures("house")
async def test_limit_is_honoured(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test the findings stop at the limit, and say what to do for the rest."""
    limit = 2
    result = await call(_NAME, hass_admin_user, limit=limit)

    data = result.data
    assert len(data["findings"]) == limit
    assert data["total"] == _FINDINGS
    assert sum(data["counts"].values()) == _FINDINGS
    assert data["next"].startswith(f"{_FINDINGS - limit} more.")
    assert set(data["rules"]) == {row["rule"] for row in data["findings"]}

    result = await call(_NAME, hass_admin_user, limit=50)
    assert "next" not in result.data


async def test_a_house_with_nothing_saved(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a house without automations, scripts, scenes or dashboards."""
    result = await call(_NAME, hass_admin_user)

    assert result.data["checked"] == {}
    assert result.data["findings"] == []
    assert result.data["total"] == 0
    assert "spook__next_steps" in result.data["what_else"]


def test_offered_while_home_assistant_is(hass: HomeAssistant) -> None:
    """Test the linting tools go with Home Assistant's own integration."""
    tools = {"spook__check_draft", "spook__migration_check", "spook__best_practices"}
    assert tools <= offered(hass)

    hass.config.components.remove("homeassistant")
    assert not tools & offered(hass)


@pytest.mark.usefixtures("house")
async def test_offset_reads_on_where_the_last_answer_stopped(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test every finding can be reached, page by page, in the same order."""
    everything = (await call(_NAME, hass_admin_user)).data["findings"]

    result = await call(_NAME, hass_admin_user, limit=2, offset=2)
    assert result.data["findings"] == everything[2:4]
    assert result.data["total"] == _FINDINGS
    assert result.data["next"].startswith(
        f"{_FINDINGS - 4} more. Ask again with offset 4"
    )

    result = await call(_NAME, hass_admin_user, limit=2, offset=4)
    assert result.data["findings"] == everything[4:]
    assert "next" not in result.data


async def test_what_a_blueprint_switches_off_is_left_alone(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a saved blueprint automation is judged like the repairs judge it.

    A step its blueprint switches off with a template never runs, so a
    mistake in it is no finding. The same step switched on is one.
    """
    hass.services.async_register(
        "spook",
        "only",
        lambda _call: {"answer": 42},
        supports_response=SupportsResponse.ONLY,
    )
    owner = SimpleNamespace(referenced_blueprint="motion_light.yaml")
    saved = [
        Saved(
            kind="automation",
            id=f"automation.{name}",
            name=name,
            config={
                "triggers": [{"trigger": "event", "event_type": "spook_boo"}],
                "actions": [{"action": "spook.only", "enabled": enabled}],
            },
            blueprint="motion_light.yaml",
            owner=owner,
        )
        for name, enabled in (("off", "{{ false }}"), ("on", True))
    ]

    async def _saved(*_args: Any) -> AsyncIterator[Saved]:
        for item in saved:
            yield item

    with patch.object(migration_checking, "_async_saved", _saved):
        result = await call(_NAME, hass_admin_user)

    assert [(row["id"], row["rule"]) for row in result.data["findings"]] == [
        ("automation.on", "response_required")
    ]
    assert result.data["findings"][0]["blueprint"] == "motion_light.yaml"


async def test_advice_is_only_checked_when_asked_for(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test advice is left out, unless asked for by family or by rule.

    Counted only when checked: the counts and the total follow what was
    looked at.
    """
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "advice",
                    "alias": "Advice",
                    "description": "A draft of the tests.",
                    "triggers": [{"trigger": "event", "event_type": "spook_boo"}],
                    "conditions": ["{{ is_state('light.kitchen', 'on') }}"],
                    "actions": [],
                }
            ]
        },
    )
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user)
    assert result.data["findings"] == []
    assert result.data["total"] == 0
    assert result.data["counts"] == {}

    for asked in ({"family": "advice"}, {"rule": "template_condition_is_state"}):
        result = await call(_NAME, hass_admin_user, **asked)
        assert _found(result.data) == {
            ("automation.advice", "template_condition_is_state", "conditions[0]")
        }, asked
        assert result.data["total"] == 1
        assert result.data["rules"]["template_condition_is_state"]["family"] == (
            "advice"
        )

    # Another family keeps it out too.
    result = await call(_NAME, hass_admin_user, family="mistake")
    assert result.data["findings"] == []

    # And so does the check itself, for whoever asks it without naming rules:
    # what turns its findings into things to do has no place for advice.
    assert (await async_migration_check(hass)).findings == []
    assert not any(rule.family is Family.ADVICE for rule in WITHOUT_ADVICE)
    assert [
        row["rule"] for row in (await async_migration_check(hass, rules=RULES)).findings
    ] == ["template_condition_is_state"]


async def test_advice_on_what_a_blueprint_made_is_left_alone(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test advice is not given on a blueprint's work: that is its author's.

    What is wrong in it still is found.
    """
    owner = SimpleNamespace(referenced_blueprint="motion_light.yaml")
    config = {
        "alias": "Made",
        "description": "A draft of the tests.",
        "triggers": [{"trigger": "event", "event_type": "spook_boo"}],
        "conditions": ["{{ is_state('light.kitchen', 'on') }}"],
        "actions": [],
        "max": 5,
    }
    saved = [
        Saved(
            kind="automation",
            id="automation.made",
            name="made",
            config=config,
            blueprint="motion_light.yaml",
            owner=owner,
        ),
        Saved(kind="automation", id="automation.own", name="own", config=config),
    ]

    async def _saved(*_args: Any) -> AsyncIterator[Saved]:
        for item in saved:
            yield item

    with patch.object(migration_checking, "_async_saved", _saved):
        result = await call(_NAME, hass_admin_user, family="advice")
        assert [row["id"] for row in result.data["findings"]] == ["automation.own"]

        result = await call(_NAME, hass_admin_user, rule="mode_setting_unused")
        assert {row["id"] for row in result.data["findings"]} == {
            "automation.made",
            "automation.own",
        }


async def test_an_old_trigger_behavior_is_seen_when_saved(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test what Home Assistant keeps of an automation still says any.

    Home Assistant turns any into each as it validates the trigger, into a
    copy. Should it ever change what it keeps, this fails, and the rule has
    to say it cannot see saved automations.
    """
    assert await async_setup_component(hass, "light", {})
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "lights",
                    "alias": "Lights",
                    "triggers": [
                        {
                            "trigger": "light.turned_on",
                            "target": {"entity_id": ["light.a", "light.b"]},
                            "options": {"behavior": "any"},
                        }
                    ],
                    "actions": [],
                }
            ]
        },
    )
    await hass.async_block_till_done()

    automation = hass.data[DATA_INSTANCES]["automation"].get_entity("automation.lights")
    assert automation.raw_config["triggers"][0]["options"]["behavior"] == "any"

    result = await call(_NAME, hass_admin_user, rule="trigger_behavior_renamed")
    assert _found(result.data) == {
        (
            "automation.lights",
            "trigger_behavior_renamed",
            "triggers[0].options.behavior",
        )
    }
    assert "not_checked" not in result.data
