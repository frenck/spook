"""Tests for remembering what AI agents may do in this house."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import async_fire_time_changed

from custom_components.spook.base.settings import (
    AGENT_INSTRUCTIONS_LONGEST,
    AGENT_TOOLS,
    STORAGE_KEY,
    AgentTools,
    Settings,
    async_get_settings,
    async_setup_settings,
)

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant


async def _write_it_down(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
    """Let the save delay pass, and the save land."""
    freezer.tick(timedelta(minutes=1))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


async def test_everything_is_on_by_default(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an install that upgrades has every tool on, and writes nothing."""
    await async_setup_settings(hass)

    assert async_get_settings(hass).agent_tools == AgentTools(
        groups_off=frozenset(),
        tools_off=frozenset(),
        look_only=False,
        instructions="",
        ask_credit=True,
    )

    # Something else changes, and still nothing of the agents goes on disk.
    async_get_settings(hass).async_set_rules_enabled({"empty_areas": False})
    await _write_it_down(hass, freezer)

    assert AGENT_TOOLS not in hass_storage[STORAGE_KEY]["data"]


async def test_what_is_off_is_written_down(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test only what is off is kept, and switched back on it is gone."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    assert settings.async_set_agent_tools(
        groups={"energy": False, "xray": False},
        tools={"spook__notes": False},
        look_only=True,
        instructions="  The porch light stays on.  ",
        ask_credit=False,
    )
    await _write_it_down(hass, freezer)

    assert hass_storage[STORAGE_KEY]["data"][AGENT_TOOLS] == {
        "groups_off": ["energy", "xray"],
        "tools_off": ["spook__notes"],
        "look_only": True,
        "instructions": "The porch light stays on.",
        "ask_credit": False,
    }

    assert settings.async_set_agent_tools(
        groups={"energy": True, "xray": True},
        tools={"spook__notes": True},
        look_only=False,
        instructions="",
        ask_credit=True,
    )
    await _write_it_down(hass, freezer)

    assert AGENT_TOOLS not in hass_storage[STORAGE_KEY]["data"]
    assert settings.agent_tools == AgentTools()


async def test_left_out_stays_as_it_is(hass: HomeAssistant) -> None:
    """Test switching one tool leaves the rest of what was set alone."""
    settings = async_get_settings(hass)
    settings.async_set_agent_tools(
        groups={"energy": False}, look_only=True, instructions="Hi", ask_credit=False
    )

    settings.async_set_agent_tools(tools={"spook__notes": False})

    assert settings.agent_tools == AgentTools(
        groups_off=frozenset({"energy"}),
        tools_off=frozenset({"spook__notes"}),
        look_only=True,
        instructions="Hi",
        ask_credit=False,
    )


async def test_no_change_says_so(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test asking for what already is changes nothing, and writes nothing."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    assert not settings.async_set_agent_tools(
        groups={"energy": True},
        tools={"spook__notes": True},
        look_only=False,
        ask_credit=True,
    )
    await _write_it_down(hass, freezer)

    assert STORAGE_KEY not in hass_storage


async def test_instructions_too_long_change_nothing(hass: HomeAssistant) -> None:
    """Test instructions too long are refused, and the rest is not switched."""
    settings = async_get_settings(hass)

    with pytest.raises(ValueError, match="characters at most"):
        settings.async_set_agent_tools(
            groups={"energy": False},
            instructions="x" * (AGENT_INSTRUCTIONS_LONGEST + 1),
        )

    assert settings.agent_tools == AgentTools()

    # Spaces around it do not count.
    settings.async_set_agent_tools(
        instructions=f"  {'x' * AGENT_INSTRUCTIONS_LONGEST}  "
    )
    assert settings.agent_tools.instructions == "x" * AGENT_INSTRUCTIONS_LONGEST


async def test_names_spook_does_not_know_are_kept(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a tool that is not there this run is still off once it is back."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {
            "rules": {},
            AGENT_TOOLS: {
                "groups_off": ["from_a_later_spook"],
                "tools_off": ["spook__failed_to_load"],
            },
        },
    }
    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    settings.async_set_agent_tools(look_only=True)
    await _write_it_down(hass, freezer)

    assert hass_storage[STORAGE_KEY]["data"][AGENT_TOOLS] == {
        "groups_off": ["from_a_later_spook"],
        "tools_off": ["spook__failed_to_load"],
        "look_only": True,
    }


@pytest.mark.parametrize(
    ("stored", "expected"),
    [
        ("everything", AgentTools()),
        ({"groups_off": "energy"}, AgentTools()),
        (
            {"groups_off": ["energy", 3, "", None], "tools_off": [{"a": 1}]},
            AgentTools(groups_off=frozenset({"energy"})),
        ),
        ({"look_only": "yes"}, AgentTools()),
        ({"look_only": 1}, AgentTools()),
        ({"ask_credit": "no"}, AgentTools()),
        ({"ask_credit": 0}, AgentTools()),
        ({"ask_credit": False}, AgentTools(ask_credit=False)),
        ({"instructions": ["Hi"]}, AgentTools()),
        (
            {"instructions": "x" * (AGENT_INSTRUCTIONS_LONGEST + 1)},
            AgentTools(),
        ),
        (
            {"look_only": True, "instructions": "  Hi  "},
            AgentTools(look_only=True, instructions="Hi"),
        ),
    ],
)
def test_what_cannot_be_read_is_on(
    hass: HomeAssistant, stored: Any, expected: AgentTools
) -> None:
    """Test a damaged file never takes more from agents than it says plainly."""
    settings = Settings(hass, stored={"rules": {}, AGENT_TOOLS: stored})

    assert settings.agent_tools == expected
