"""Tests for the spook__migration_check tool.

A house set up the way Home Assistant sets one up: automations and scripts
from YAML and with an ID, as the editor saves them, a scene and a stored
dashboard. Each carries something a rule finds, next to something it
leaves alone.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.setup import async_setup_component

import pytest
from tests.ectoplasms.homeassistant.tools.conftest import offered

if TYPE_CHECKING:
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

    # Why: what Home Assistant keeps says `action`. Should that ever keep
    # `service`, this fails, and the rule can look at saved scripts again.
    script = hass.data[DATA_INSTANCES]["script"].get_entity("script.old_script")
    assert script.raw_config["sequence"][0] == {"action": "light.turn_on"}

    result = await call(_NAME, hass_admin_user, family="mistake")
    assert "not_checked" not in result.data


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


def test_offered_while_home_assistant_is(hass: HomeAssistant) -> None:
    """Test the linting tools go with Home Assistant's own integration."""
    tools = {"spook__check_draft", "spook__migration_check", "spook__get_guide"}
    assert tools <= offered(hass)

    hass.config.components.remove("homeassistant")
    assert not tools & offered(hass)
