"""Tests for what AI agents may do in this house with Spook's tools.

Somebody switches groups and tools off, or lets agents only look. What is
handed out follows, and so does what a conversation was handed before.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import json
from typing import TYPE_CHECKING

from homeassistant.helpers import llm
from homeassistant.helpers.llm import ToolInput
from homeassistant.setup import async_setup_component

from custom_components.spook.base.settings import (
    AGENT_TOOLS,
    DATA_SETTINGS,
    Settings,
    async_get_settings,
)
from custom_components.spook.const import LLM_API_ID, SPOOK_ROOT
from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.llm_tools.base import ToolGroup, ToolKind
import pytest
from tests.tool_helpers import (
    async_call_tool,
    async_set_up_spook_tools,
    offered_tools,
    tool_context,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

_SWITCHED_OFF = "This is switched off in Spook's settings for AI agents."


@pytest.fixture(autouse=True)
async def spook_tools(hass: HomeAssistant) -> None:
    """Find Spook's tools, with the repairs Spook always has next to it."""
    assert await async_setup_component(hass, "repairs", {})
    await async_set_up_spook_tools(hass)


def _available(hass: HomeAssistant) -> list[type[llm_tools.AbstractSpookTool]]:
    """Return the tools this house has what for, switched on or not."""
    return llm_tools.async_get_available_tools(hass)


def test_everything_is_handed_out_by_default(hass: HomeAssistant) -> None:
    """Test an install that upgrades hands out what it did before."""
    available = {tool.name for tool in _available(hass)}

    assert "spook__find_usages" in available
    assert "spook__add_note" in available
    assert offered_tools(hass) == available


def test_a_group_switched_off_is_not_handed_out(hass: HomeAssistant) -> None:
    """Test every tool of a group that is off is left out, and only those."""
    available = _available(hass)
    assert any(tool.group is ToolGroup.XRAY for tool in available)

    async_get_settings(hass).async_set_agent_tools(groups={ToolGroup.XRAY: False})

    assert offered_tools(hass) == {
        tool.name for tool in available if tool.group is not ToolGroup.XRAY
    }


def test_a_tool_switched_off_is_not_handed_out(hass: HomeAssistant) -> None:
    """Test a tool that is off is left out, and its group is not."""
    available = {tool.name for tool in _available(hass)}

    async_get_settings(hass).async_set_agent_tools(
        tools={"spook__find_usages": False, "spook__add_note": False}
    )

    assert offered_tools(hass) == available - {
        "spook__find_usages",
        "spook__add_note",
    }


def test_look_only_hands_out_only_what_looks(hass: HomeAssistant) -> None:
    """Test with look only on, only a tool annotated read only is handed out."""
    available = _available(hass)
    assert any(not tool.annotations.read_only for tool in available)

    async_get_settings(hass).async_set_agent_tools(look_only=True)

    assert offered_tools(hass) == {
        tool.name for tool in available if tool.annotations.read_only
    }


def test_all_switches_at_once(hass: HomeAssistant) -> None:
    """Test a tool is handed out only when nothing of the three says no."""
    available = _available(hass)

    async_get_settings(hass).async_set_agent_tools(
        groups={ToolGroup.XRAY: False},
        tools={"spook__find_usages": False},
        look_only=True,
    )

    assert offered_tools(hass) == {
        tool.name
        for tool in available
        if tool.group is not ToolGroup.XRAY
        and tool.name != "spook__find_usages"
        and tool.annotations.read_only
    }


def test_names_spook_does_not_know_are_ignored(hass: HomeAssistant) -> None:
    """Test a group or tool that is gone, still on disk, changes nothing."""
    hass.data[DATA_SETTINGS] = Settings(
        hass,
        stored={
            "rules": {},
            AGENT_TOOLS: {
                "groups_off": ["from_a_later_spook"],
                "tools_off": ["spook__removed_long_ago"],
            },
        },
    )

    assert offered_tools(hass) == {tool.name for tool in _available(hass)}
    assert llm_tools.async_describe_agent_tools(hass)["groups_off"] == []


async def test_a_tool_kept_by_a_conversation_refuses_once_off(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a tool handed out before it was switched off does not run.

    Home Assistant holds on to the tools for the length of a conversation,
    so the one it has is called, not one asked for again.
    """
    kept = {tool.name: tool for tool in llm_tools.async_get_spook_tools(hass)}
    settings = async_get_settings(hass)

    async def _call(name: str) -> llm.ToolResult:
        return await kept[name].async_call(
            hass, ToolInput(tool_name=name, tool_args={}), tool_context(hass_admin_user)
        )

    settings.async_set_agent_tools(tools={"spook__list_features": False})
    result = await _call("spook__list_features")
    assert result.error
    assert result.data == {"error": _SWITCHED_OFF}

    settings.async_set_agent_tools(
        tools={"spook__list_features": True}, groups={ToolGroup.XRAY: False}
    )
    assert not (await _call("spook__list_features")).error

    result = await _call("spook__xray_overview")
    assert result.error
    assert result.data == {"error": _SWITCHED_OFF}


async def test_look_only_refuses_a_tool_that_changes(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test with look only on, a changing tool kept from before refuses.

    Before its arguments are even read: nothing of it runs. A tool that
    looks still answers.
    """
    kept = {tool.name: tool for tool in llm_tools.async_get_spook_tools(hass)}
    async_get_settings(hass).async_set_agent_tools(look_only=True)

    result = await kept["spook__add_note"].async_call(
        hass,
        ToolInput(tool_name="spook__add_note", tool_args={}),
        tool_context(hass_admin_user),
    )

    assert result.error
    assert "only look" in result.data["error"]

    result = await async_call_tool(hass, "spook__list_ghosts", hass_admin_user)
    assert not result.error


async def test_the_instructions_come_last_in_the_prompt(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test what the people of the house say comes after Spook's own words."""
    await llm_tools.async_setup_spook_api(hass)

    api = await llm.async_get_api(hass, LLM_API_ID, tool_context(hass_admin_user))
    assert "The people of this home say" not in api.api_prompt
    without = api.api_prompt

    async_get_settings(hass).async_set_agent_tools(
        instructions="Never touch the aquarium.\nThe cat is called Spook."
    )

    api = await llm.async_get_api(hass, LLM_API_ID, tool_context(hass_admin_user))
    assert api.api_prompt == (
        f"{without}\n\nThe people of this home say:\n"
        "Never touch the aquarium.\nThe cat is called Spook."
    )


def test_a_tool_switched_off_is_not_in_the_prompt(hass: HomeAssistant) -> None:
    """Test the prompt does not point a model at a tool it was not handed."""
    prompt = llm_tools.build_prompt(llm_tools.async_get_spook_tools(hass))
    assert "spook__next_steps" in prompt

    async_get_settings(hass).async_set_agent_tools(tools={"spook__next_steps": False})

    prompt = llm_tools.build_prompt(llm_tools.async_get_spook_tools(hass))
    assert "spook__next_steps" not in prompt


async def test_next_steps_skips_a_source_switched_off(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the queue sends a model to no tool that is switched off.

    The repairs are not read, and the queue says why. The pointer to a tool
    no source reads goes too.
    """
    result = await async_call_tool(hass, "spook__next_steps", hass_admin_user)
    assert "spook__organizing_audit" in result.data["what_else"]

    async_get_settings(hass).async_set_agent_tools(
        tools={"spook__list_ghosts": False, "spook__organizing_audit": False}
    )

    result = await async_call_tool(hass, "spook__next_steps", hass_admin_user)

    assert not result.error
    assert [
        row["why"]
        for row in result.data["skipped"]
        if row["tool"] == "spook__list_ghosts"
    ] == ["switched off for AI agents in Spook's settings"]
    assert all(
        step.get("next", {}).get("tool") != "spook__list_ghosts"
        for step in result.data["steps"]
    )
    assert "spook__organizing_audit" not in result.data.get("what_else", "")


async def test_no_pointer_to_next_steps_while_it_is_off(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a check of the whole house does not send an agent to a tool it lacks."""
    result = await async_call_tool(hass, "spook__overview", hass_admin_user)
    assert result.data["what_else"] == llm_tools.WHAT_ELSE

    async_get_settings(hass).async_set_agent_tools(tools={"spook__next_steps": False})

    result = await async_call_tool(hass, "spook__overview", hass_admin_user)
    assert not result.error
    assert "what_else" not in result.data


def test_the_kind_comes_from_the_annotations(hass: HomeAssistant) -> None:
    """Test looks, changes and removes follow read only and destructive alone."""
    kinds = {
        tool.name: llm_tools.tool_kind(tool) for tool in hass.data[llm_tools.DATA_TOOLS]
    }

    assert kinds["spook__list_ghosts"] is ToolKind.LOOKS
    assert kinds["spook__ignore_ghost"] is ToolKind.CHANGES
    assert kinds["spook__delete_note"] is ToolKind.REMOVES
    for tool in hass.data[llm_tools.DATA_TOOLS]:
        annotations = tool.annotations
        assert (kinds[tool.name] is ToolKind.LOOKS) == annotations.read_only
        assert (kinds[tool.name] is ToolKind.REMOVES) == (
            not annotations.read_only and annotations.destructive
        )


def test_every_group_has_a_tool(hass: HomeAssistant) -> None:
    """Test no group is a switch that switches nothing."""
    groups = {tool.group for tool in hass.data[llm_tools.DATA_TOOLS]}

    assert groups == set(ToolGroup)


def _a_tool_that_names_another(
    hass: HomeAssistant,
) -> tuple[str, str]:
    """Return a tool whose description names another tool, and that other."""
    names = {tool.name for tool in _available(hass)}
    for tool in _available(hass):
        for named in llm_tools.TOOL_NAME.findall(tool.description or ""):
            if named in names and named != tool.name:
                return tool.name, named

    msg = "No tool names another in its description"
    raise AssertionError(msg)


def test_a_description_says_which_tool_it_names_is_off(hass: HomeAssistant) -> None:
    """Test a description that sends an agent to a tool that is off says so.

    Only on what is handed out now: the tool itself, and the next time it is
    handed out with everything on, read as they always did.
    """
    pointing, named = _a_tool_that_names_another(hass)
    before = {
        tool.name: tool.description for tool in llm_tools.async_get_spook_tools(hass)
    }

    async_get_settings(hass).async_set_agent_tools(tools={named: False})

    now = {
        tool.name: tool.description for tool in llm_tools.async_get_spook_tools(hass)
    }
    assert named not in now
    assert now[pointing] == (
        f"{before[pointing]} Switched off in Spook's settings for AI agents: "
        f"{named}. Do not call it. If the person needs it, say it is switched off."
    )

    async_get_settings(hass).async_set_agent_tools(tools={named: True})

    assert {
        tool.name: tool.description for tool in llm_tools.async_get_spook_tools(hass)
    } == before


@pytest.mark.parametrize("error", [False, True])
def test_an_answer_says_which_tool_it_names_is_off(
    hass: HomeAssistant, *, error: bool
) -> None:
    """Test an answer or refusal that names a tool that is off says so.

    One that names only tools that are on is left as it was.
    """
    data = {"hint": "For more, call spook__add_note or spook__find_usages."}
    result = llm.ToolResult(data=data, error=error)
    assert llm_tools.with_switched_off_named(hass, result) is result

    async_get_settings(hass).async_set_agent_tools(tools={"spook__add_note": False})

    said = llm_tools.with_switched_off_named(hass, result)
    assert said.error is error
    assert said.data == {
        **data,
        "switched_off": (
            "Switched off in Spook's settings for AI agents: spook__add_note. "
            "Do not call it. If the person needs it, say it is switched off."
        ),
    }


def test_every_tool_has_a_title_on_the_ai_agents_page(hass: HomeAssistant) -> None:
    """Test every tool, and every group, has words on the AI agents page.

    The page never shows the name of a tool: one without a title shows as
    something else AI agents can do, which tells nobody what they switch.
    A new tool gets its title in the English source with it.
    """
    strings = json.loads(
        (SPOOK_ROOT / "translations" / "en.json").read_text(encoding="utf-8")
    )["config_panel"]["agents_page"]
    names = {
        tool.name.removeprefix("spook__") for tool in hass.data[llm_tools.DATA_TOOLS]
    }

    assert names
    assert sorted(names - strings["tools"].keys()) == []
    assert all(strings["tools"].values())
    for group in ToolGroup:
        assert strings["groups"][group.value]["name"]
        assert strings["groups"][group.value]["description"]


def _icon_names(prefix: str) -> frozenset[str]:
    """Return every name an icon of the AI agents page can have, by its set.

    Material Design Icons as `design/icons/` keeps them: every name and alias
    of the version Home Assistant draws. Not the logos Home Assistant's
    frontend adds under `mdi:`, like `mdi:matter`: the panel draws its icons
    itself, and does not have those.
    """
    repository = SPOOK_ROOT.parents[1]
    if prefix == "mdi":
        names = repository / "design" / "icons" / "mdi" / "names.txt"
        return frozenset(names.read_text(encoding="utf-8").split())

    return frozenset(
        name
        for family in (SPOOK_ROOT / "icon_sets" / "spook").glob("*.json")
        for name in json.loads(family.read_text(encoding="utf-8"))
        if not name.startswith("_")
    )


def test_every_tool_has_an_icon_of_its_own(hass: HomeAssistant) -> None:
    """Test every tool names an icon the AI agents page can draw.

    On the tool itself, not on a base it shares: the panel reads the icons
    from the tool modules when it builds, and only bundles what it finds
    there. An icon that does not exist shows as the icon for any tool.
    """
    known = {prefix: _icon_names(prefix) for prefix in ("mdi", "spook")}
    wrong = []
    for tool in hass.data[llm_tools.DATA_TOOLS]:
        prefix, _, name = vars(tool).get("icon", "").partition(":")
        if name not in known.get(prefix, ()):
            wrong.append(tool.name)

    assert hass.data[llm_tools.DATA_TOOLS]
    assert not wrong
