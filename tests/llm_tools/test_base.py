"""Tests for Spook's tools for assistants."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import dataclasses

from datetime import timedelta
import json
import logging
import subprocess
import sys
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry, MockUser

from homeassistant.components.light import LightEntity
from homeassistant.components.repairs import repairs_flow_manager
from homeassistant.core import Context, ServiceCall
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers import (
    area_registry as ar,
    entity_registry as er,
    issue_registry as ir,
    label_registry as lr,
    llm,
)
from homeassistant.helpers.llm import (
    LLM_API_HOME_ASSISTANT,
    LLMContext,
    ToolInput,
    ToolResult,
)
from homeassistant.setup import async_setup_component

from custom_components.spook.writing import draft_checking
from custom_components.spook.llm_tools import api as llm_api
from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.base.settings import async_get_settings
from custom_components.spook.const import DOMAIN, LLM_API_ID, SPOOK_ROOT
from custom_components.spook.repairs import UnusedLabelFixFlow
from custom_components.spook.ectoplasms.homeassistant.repairs.unused_labels import (
    SpookRepair as UnusedLabelsRepair,
)
import probatio
import pytest
from tests.ectoplasms.homeassistant.tools.garden_hub import BrokenDashboard
from tests.entity_objects import give_entity_objects
from tests.repair_helpers import async_add_config_entry, async_disable_config_entry
from tests.tool_helpers import SPOOK_CREDIT

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import Tool

# Comfortably past the unused label repair's grace period.
_AGED = timedelta(days=2)

# The unused label and the automation, in the tests that raise both.
_BOTH = 2

_AUTOMATION_ISSUE = "automation_unknown_entity_references_automation.wake_up_1a2b3c4d"


def _context(user: MockUser | None, language: str | None = "en") -> LLMContext:
    """Return the context a conversation agent hands a tool."""
    return LLMContext(
        platform="test",
        context=None if user is None else Context(user_id=user.id),
        language=language,
        assistant="conversation",
        device_id=None,
    )


def _tools(hass: HomeAssistant) -> dict[str, Tool]:
    """Return Spook's tools on offer right now, by name."""
    return {tool.name: tool for tool in llm_tools.async_get_spook_tools(hass)}


async def _call(
    hass: HomeAssistant,
    name: str,
    user: MockUser | None,
    language: str | None = "en",
    **tool_args: Any,
) -> ToolResult:
    """Call one of Spook's tools the way Home Assistant would."""
    return await _tools(hass)[name].async_call(
        hass, ToolInput(tool_name=name, tool_args=tool_args), _context(user, language)
    )


@pytest.fixture(autouse=True)
async def spook_tools(hass: HomeAssistant) -> None:
    """Find Spook's tools, the way setting Spook up does.

    With what is always loaded next to Spook: Home Assistant itself and its
    repairs, which Spook depends on, and Spook.
    """
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(hass, "repairs", {})
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


@pytest.fixture
async def unused_label(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> lr.LabelEntry:
    """Return a label that a real inspection reported as unused."""
    label = lr.async_get(hass).async_create("Holiday")
    freezer.tick(_AGED)
    await UnusedLabelsRepair(hass).async_inspect()
    return label


@pytest.fixture
def automation_issue(hass: HomeAssistant) -> None:
    """Raise an issue shaped like the automation entity reference repair's."""
    ir.async_create_issue(
        hass,
        DOMAIN,
        _AUTOMATION_ISSUE,
        is_fixable=False,
        issue_domain="automation",
        learn_more_url="https://spook.boo/automation",
        severity=ir.IssueSeverity.WARNING,
        translation_key="automation_unknown_entity_references",
        translation_placeholders={
            "automation": "Wake up",
            "entity_id": "automation.wake_up",
            "edit": "/config/automation/edit/wake_up",
            "entities": "- `light.bedrom` (did you mean `light.bedroom`?)",
        },
    )


@pytest.fixture
async def repairs(hass: HomeAssistant) -> None:
    """Set up Home Assistant's repairs, with Spook's fix flows in reach."""
    assert await async_setup_component(hass, "repairs", {})
    hass.config.components.add(DOMAIN)


async def test_spook_has_an_api_of_its_own(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test Spook's tools come as the Spook API, next to Assist and the rest."""
    put_away = await llm_tools.async_setup_spook_api(hass)

    apis = {api.id: api for api in llm.async_get_apis(hass)}
    assert apis[LLM_API_ID].name == "Spook"

    api = await llm.async_get_api(hass, LLM_API_ID, _context(hass_admin_user))
    names = {tool.name for tool in api.tools}
    assert "spook__find_usages" in names
    assert "spook__list_features" in names
    assert api.api_prompt.startswith("Spook is a Home Assistant integration")
    assert "spook__find_usages" in api.api_prompt

    put_away()
    assert LLM_API_ID not in {api.id for api in llm.async_get_apis(hass)}


async def test_the_api_is_for_administrators_only(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test Home Assistant refuses Spook's API to anyone but an administrator.

    A voice satellite asks without a user, and is refused as well.
    """
    await llm_tools.async_setup_spook_api(hass)

    for user in (hass_read_only_user, None):
        with pytest.raises(Unauthorized):
            await llm.async_get_api(hass, LLM_API_ID, _context(user))


async def test_the_tools_are_not_in_the_administrator_api(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test Home Assistant's own administrator API no longer hands them out."""
    assert await async_setup_component(hass, "llm", {})
    await llm_tools.async_setup_spook_api(hass)

    api = await llm.async_get_api(
        hass, LLM_API_HOME_ASSISTANT, _context(hass_admin_user)
    )

    assert api.tools
    assert not [tool.name for tool in api.tools if tool.name.startswith("spook__")]


async def test_the_tool_names_stay_next_to_the_administrator_api(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test both selected, Spook's tools keep the names they have.

    Home Assistant only puts the API in front of a name two APIs share, and
    the names in Spook's prompt have to match what the model gets.
    """
    assert await async_setup_component(hass, "llm", {})
    await llm_tools.async_setup_spook_api(hass)

    api = await llm.async_get_api(
        hass, [LLM_API_HOME_ASSISTANT, LLM_API_ID], _context(hass_admin_user)
    )

    assert "spook__find_usages" in {tool.name for tool in api.tools}


async def test_nothing_is_registered_where_core_cannot_hold_it(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test setting Spook up on a Home Assistant without the parts is quiet."""
    hass.data.pop(llm_tools.DATA_TOOLS)
    monkeypatch.setattr(llm_api, "async_setup_spook_api", None)
    entry = MockConfigEntry(domain=DOMAIN)

    with caplog.at_level(logging.DEBUG, logger="custom_components.spook"):
        await llm_api.async_setup_llm_api(hass, entry)

    assert llm_tools.DATA_TOOLS not in hass.data
    assert LLM_API_ID not in {api.id for api in llm.async_get_apis(hass)}
    assert not caplog.records


@pytest.mark.parametrize("missing", ["ToolResult", "LLM_API_HOME_ASSISTANT"])
def test_nothing_of_the_tools_is_imported_where_core_cannot_hold_them(
    missing: str,
) -> None:
    """Test Spook imports no tool at all on a Home Assistant before 2026.11.

    Without the tool results, before 2026.10, nothing of them can load.
    Without the administrator API, before 2026.11, Home Assistant cannot
    hold an API for administrators only.

    In a process of its own, because the modules this one imported already
    cannot be taken back.
    """
    check = (
        "import logging\n"
        "import sys\n"
        "logging.basicConfig(format='%(name)s: %(message)s')\n"
        "from homeassistant.helpers import llm\n"
        f"del llm.{missing}\n"
        "import custom_components.spook\n"
        "import custom_components.spook.llm_tools.api\n"
        "print(sorted(name for name in sys.modules\n"
        "    if name == 'custom_components.spook.llm_tools.base'\n"
        "    or name == 'custom_components.spook.issues.tools'\n"
        "    or name == 'custom_components.spook.llm_tools.marketplace'\n"
        "    or name == 'custom_components.spook.system.backup_tools'\n"
        "    or name == 'custom_components.spook.energy_dashboard.tools'\n"
        "    or name == 'custom_components.spook.dashboards.tools'\n"
        "    or name == 'custom_components.spook.dashboards.layout'\n"
        "    or name == 'custom_components.spook.dashboards.writing'\n"
        "    or name == 'custom_components.spook.system.update_tools'\n"
        "    or name == 'custom_components.spook.llm_tools.people'\n"
        "    or name == 'custom_components.spook.llm_tools.zones'\n"
        "    or name == 'custom_components.spook.ui_helpers.writing'\n"
        "    or name == 'custom_components.spook.writing.config_writing'\n"
        "    or name == 'custom_components.spook.writing.draft_findings'\n"
        "    or name == 'custom_components.spook.ui_helpers.flows'\n"
        "    or name == 'custom_components.spook.search.home_search'\n"
        "    or name == 'custom_components.spook.search.catalog_search'\n"
        "    or name == 'custom_components.spook.search.catalog_detail'\n"
        "    or name == 'custom_components.spook.icons.search'\n"
        "    or name == 'custom_components.spook.search.word_search'\n"
        "    or name == 'custom_components.spook.ui_helpers.tools'\n"
        "    or name == 'custom_components.spook.ui_helpers.needs'\n"
        "    or name == 'custom_components.spook.templates.helper_candidates'\n"
        "    or name == 'custom_components.spook.runs.timeline'\n"
        "    or name == 'custom_components.spook.runs.automation_run_tools'\n"
        "    or name == 'custom_components.spook.assist.tools'\n"
        "    or name == 'custom_components.spook.frontend.sidebar_tools'\n"
        "    or name == 'custom_components.spook.house.note_tools'\n"
        "    or name == 'custom_components.spook.house.notes'\n"
        "    or '.tools.' in name and name.startswith('custom_components.spook.')))\n"
    )
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", check],
        capture_output=True,
        check=True,
        cwd=SPOOK_ROOT.parents[1],
        text=True,
    )

    assert result.stdout.strip() == "[]"
    # Quiet on Spook's side. What others write is theirs: a library warning
    # about itself, or Home Assistant about a name it deprecates.
    assert not [
        line
        for line in result.stderr.splitlines()
        if line.startswith("custom_components.spook")
    ]


def test_no_tools_before_spook_sets_up(hass: HomeAssistant) -> None:
    """Test nothing is offered until Spook found its tools."""
    hass.data.pop(llm_tools.DATA_TOOLS)

    assert not llm_tools.async_get_spook_tools(hass)


# pylint: disable-next=too-few-public-methods
class _ElsewhereTool(llm_tools.AbstractSpookTool):
    """A tool about an integration that is not loaded here."""

    domain = "not_loaded_here"
    name = "spook__elsewhere"
    group = llm_tools.ToolGroup.TROUBLESHOOTING
    icon = "mdi:help"
    description = "Stands in for a tool of an integration that is not set up."
    annotations = llm_tools.READ_ONLY

    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Do nothing, it is never called."""
        raise NotImplementedError


def test_a_tool_waits_for_its_domain(hass: HomeAssistant) -> None:
    """Test a tool is only offered while the integration it is about is loaded."""
    hass.data[llm_tools.DATA_TOOLS].append(_ElsewhereTool)

    assert "spook__elsewhere" not in _tools(hass)

    hass.config.components.add("not_loaded_here")
    assert "spook__elsewhere" in _tools(hass)


async def test_a_tool_that_fails_to_import_is_skipped(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test one tool that cannot be imported leaves the others standing."""
    real_import_module = llm_tools.importlib.import_module

    def _import_module(name: str, package: str | None = None) -> Any:
        if name.endswith(".tools.fix_ghost"):
            msg = "Boo! Home Assistant moved something"
            raise ImportError(msg)
        return real_import_module(name, package)

    offered_before = set(_tools(hass))
    monkeypatch.setattr(llm_tools.importlib, "import_module", _import_module)

    await llm_tools.async_setup_spook_tools(hass)

    assert set(_tools(hass)) == offered_before - {"spook__fix_ghost"}
    assert "ectoplasms.repairs.tools.fix_ghost failed to load" in caplog.text


def test_tools_come_in_the_same_order_every_time(hass: HomeAssistant) -> None:
    """Test the order does not depend on the order the disk lists the files in."""
    names = list(_tools(hass))

    assert names == sorted(names)


def test_the_prompt_names_only_the_tools_handed_out(hass: HomeAssistant) -> None:
    """Test the prompt does not point a model at a tool it does not have."""
    prompt = llm_tools.build_prompt(llm_tools.async_get_spook_tools(hass))
    assert prompt.startswith("Spook is a Home Assistant integration")
    assert "spook__find_usages" in prompt
    assert "spook__list_features" in prompt
    assert "spook__search " in prompt
    assert "spook__search_catalog" in prompt
    assert "spook__why " in prompt
    assert "spook__why_not" in prompt

    # One that failed to import, or whose integration is not loaded.
    hass.data[llm_tools.DATA_TOOLS] = [
        tool
        for tool in hass.data[llm_tools.DATA_TOOLS]
        if tool.name != "spook__find_usages"
    ]

    prompt = llm_tools.build_prompt(llm_tools.async_get_spook_tools(hass))
    assert prompt.startswith("Spook is a Home Assistant integration")
    assert "spook__find_usages" not in prompt
    assert "spook__list_features" in prompt


async def test_tools_put_away_are_no_longer_offered(hass: HomeAssistant) -> None:
    """Test the tools of a Spook that unloaded are gone."""
    put_away = await llm_tools.async_setup_spook_tools(hass)
    assert _tools(hass)

    put_away()
    assert not llm_tools.async_get_spook_tools(hass)


@pytest.mark.usefixtures("automation_issue")
async def test_a_tool_kept_by_a_conversation_refuses_once_put_away(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a tool handed out before Spook unloaded changes nothing after.

    Home Assistant holds on to the tools for the length of a conversation,
    so the one it has is called, not one asked for again.
    """
    registry = ir.async_get(hass)
    put_away = await llm_tools.async_setup_spook_tools(hass)
    kept = _tools(hass)["spook__ignore_ghost"]
    tool_input = ToolInput(
        tool_name="spook__ignore_ghost", tool_args={"issue_id": _AUTOMATION_ISSUE}
    )

    put_away()
    result = await kept.async_call(hass, tool_input, _context(hass_admin_user))

    assert result.error
    assert "not available" in result.data["error"]
    issue = registry.async_get_issue(DOMAIN, _AUTOMATION_ISSUE)
    assert issue is not None
    assert issue.dismissed_version is None

    # Back on offer, the same tool does what it is for again.
    await llm_tools.async_setup_spook_tools(hass)
    result = await kept.async_call(hass, tool_input, _context(hass_admin_user))

    assert not result.error
    issue = registry.async_get_issue(DOMAIN, _AUTOMATION_ISSUE)
    assert issue is not None
    assert issue.dismissed_version is not None


async def test_a_tool_refuses_once_its_domain_is_gone(hass: HomeAssistant) -> None:
    """Test a tool about an integration that is not loaded does not run."""
    hass.data[llm_tools.DATA_TOOLS].append(_ElsewhereTool)

    result = await _ElsewhereTool().async_call(
        hass, ToolInput(tool_name="spook__elsewhere", tool_args={}), _context(None)
    )

    assert result.error
    assert "not available" in result.data["error"]


def test_every_tool_is_prefixed_and_tagged(hass: HomeAssistant) -> None:
    """Test core's requirements hold for every tool, and the annotations tell."""
    tools = _tools(hass)

    assert set(tools) == {
        "spook__overview",
        "spook__list_ghosts",
        "spook__explain_ghost",
        "spook__find_usages",
        "spook__entity_usage_ranking",
        "spook__check_draft",
        "spook__migration_check",
        "spook__best_practices",
        "spook__format_template",
        "spook__check_template",
        "spook__search",
        "spook__search_catalog",
        "spook__catalog_detail",
        "spook__search_icons",
        "spook__search_iconify",
        "spook__find_icon_usages",
        "spook__add_icon",
        "spook__compose_icon",
        "spook__update_my_icon",
        "spook__list_categories",
        "spook__set_category",
        "spook__set_outside",
        "spook__house_layout",
        "spook__order_floors",
        "spook__order_areas",
        "spook__organizing_audit",
        "spook__new_devices_review",
        "spook__network_devices",
        "spook__reauth_needed",
        "spook__xray_overview",
        "spook__xray_neighbours",
        "spook__xray_path",
        "spook__xray_between",
        "spook__xray_impact",
        "spook__xray_uses",
        "spook__xray_single_points",
        "spook__automation_reach",
        "spook__xray_weak_links",
        "spook__xray_connections",
        "spook__xray_power_now",
        "spook__xray_energy_today",
        "spook__xray_always_on",
        "spook__xray_problems",
        "spook__list_features",
        "spook__list_sidebar",
        "spook__update_sidebar_item",
        "spook__create_sidebar_shortcut",
        "spook__update_sidebar_shortcut",
        "spook__delete_sidebar_shortcut",
        "spook__get_browser_tab",
        "spook__set_browser_tab",
        "spook__ignore_ghost",
        "spook__unignore_ghost",
        "spook__fix_ghost",
        "spook__whoami",
        "spook__list_users",
        "spook__list_devices_and_entities",
        "spook__list_sessions",
        "spook__sign_out",
        "spook__update_user",
        "spook__why",
        "spook__why_not",
        "spook__create_helper",
        "spook__update_helper",
        "spook__delete_helper",
        "spook__suggest_helper",
        "spook__helper_candidates",
        "spook__list_helpers",
        "spook__manifest",
        "spook__health",
        "spook__setup_info",
        "spook__host_info",
        "spook__describe",
        "spook__device_automations",
        "spook__rename_impact",
        "spook__replace_reference",
        "spook__rename_entities",
        "spook__remove_reference",
        "spook__remove_config_entry",
        "spook__remove_config_subentry",
        "spook__remove_device",
        "spook__disable_config_entry",
        "spook__enable_config_entry",
        "spook__update_config_entry",
        "spook__ignore_discovery",
        "spook__unignore_discovery",
        "spook__save_config",
        "spook__delete_config",
        "spook__test_condition",
        "spook__test_trigger",
        "spook__event_listen",
        "spook__fire_event",
        "spook__get_states",
        "spook__dry_run",
        "spook__exposure_audit",
        "spook__access_audit",
        "spook__set_exposure",
        "spook__update_entity_settings",
        "spook__notes",
        "spook__add_note",
        "spook__delete_note",
        "spook__list_ideas",
        "spook__start_idea",
        "spook__ignore_idea",
        "spook__unignore_idea",
        "spook__next_steps",
    }
    for tool in tools.values():
        assert tool.name.startswith(f"{DOMAIN}__")
        assert tool.integration == DOMAIN

    # Only these reach outside the house: to Iconify, on the internet.
    reaching_out = {name for name, tool in tools.items() if tool.annotations.open_world}
    assert reaching_out == {"spook__search_iconify", "spook__add_icon"}

    writers = {name for name, tool in tools.items() if not tool.annotations.read_only}
    assert writers == {
        "spook__ignore_ghost",
        "spook__unignore_ghost",
        "spook__fix_ghost",
        "spook__create_helper",
        "spook__update_helper",
        "spook__delete_helper",
        "spook__save_config",
        "spook__delete_config",
        "spook__replace_reference",
        "spook__rename_entities",
        "spook__remove_reference",
        "spook__remove_config_entry",
        "spook__remove_config_subentry",
        "spook__remove_device",
        "spook__disable_config_entry",
        "spook__enable_config_entry",
        "spook__update_config_entry",
        "spook__ignore_discovery",
        "spook__unignore_discovery",
        "spook__set_exposure",
        "spook__update_entity_settings",
        "spook__set_category",
        "spook__set_outside",
        "spook__house_layout",
        "spook__order_floors",
        "spook__order_areas",
        "spook__fire_event",
        "spook__update_sidebar_item",
        "spook__create_sidebar_shortcut",
        "spook__update_sidebar_shortcut",
        "spook__delete_sidebar_shortcut",
        "spook__add_icon",
        "spook__compose_icon",
        "spook__sign_out",
        "spook__update_user",
        "spook__add_note",
        "spook__delete_note",
        "spook__set_browser_tab",
        "spook__update_my_icon",
        "spook__ignore_idea",
        "spook__unignore_idea",
    }
    assert tools["spook__fix_ghost"].annotations.destructive
    assert not tools["spook__fix_ghost"].annotations.idempotent
    assert not tools["spook__ignore_ghost"].annotations.destructive
    # A removed shortcut only comes back by adding it again. A hidden item
    # comes back with one switch.
    assert tools["spook__delete_sidebar_shortcut"].annotations.destructive
    assert not tools["spook__update_sidebar_item"].annotations.destructive
    assert tools["spook__sign_out"].annotations.destructive
    # Writing a note over loses what it said, a removed one does not come back.
    assert tools["spook__add_note"].annotations.destructive
    assert tools["spook__delete_note"].annotations.destructive
    # A renamed icon keeps answering to its old name.
    assert not tools["spook__update_my_icon"].annotations.destructive
    # Clearing the icon deletes the image uploaded for it.
    assert tools["spook__set_browser_tab"].annotations.destructive
    # A removed entry or device only comes back by adding it again.
    assert tools["spook__remove_config_entry"].annotations.destructive
    assert tools["spook__remove_device"].annotations.destructive
    assert tools["spook__remove_config_subentry"].annotations.destructive
    # Disabling is undone with one call, but everything of the entry stops.
    assert tools["spook__disable_config_entry"].annotations.destructive
    assert not tools["spook__enable_config_entry"].annotations.destructive
    # A name is safe, but an entity ID change breaks what names the old one
    # by hand.
    assert tools["spook__rename_entities"].annotations.destructive
    # It only makes and moves floors and areas, never deletes one.
    assert not tools["spook__house_layout"].annotations.destructive
    # Only the order changes, and the same order again changes nothing.
    assert tools["spook__order_floors"].annotations.idempotent
    assert tools["spook__order_areas"].annotations.idempotent
    # Marking a place outside again changes nothing, and taking it back is
    # one call.
    assert tools["spook__set_outside"].annotations.idempotent
    assert not tools["spook__set_outside"].annotations.destructive
    # Each call fires the event again.
    assert not tools["spook__fire_event"].annotations.idempotent
    assert not tools["spook__ignore_discovery"].annotations.destructive
    assert not tools["spook__unignore_discovery"].annotations.destructive
    # Ignoring an idea only hides it from what Spook suggests, and comes
    # back with one call.
    assert not tools["spook__ignore_idea"].annotations.destructive
    assert tools["spook__ignore_idea"].annotations.idempotent
    assert not tools["spook__unignore_idea"].annotations.destructive


def test_every_tool_declares_its_annotations(hass: HomeAssistant) -> None:
    """Test every tool says how it behaves, and a reader destroys nothing.

    Every tool Spook found, also those about an integration that is not
    loaded here. Home Assistant's defaults are the least safe case: a tool
    that says nothing is taken to write, destroy and reach outside.
    """
    tool_classes = hass.data[llm_tools.DATA_TOOLS]
    assert len(tool_classes) > len(_tools(hass))

    for tool_class in tool_classes:
        declaring = next(
            cls for cls in tool_class.__mro__ if "annotations" in vars(cls)
        )
        assert declaring is not llm.Tool, f"{tool_class.name} declares nothing"

        annotations = tool_class.annotations
        if annotations.read_only:
            assert not annotations.destructive, tool_class.name
            assert annotations.idempotent, tool_class.name


def test_every_tool_says_when_to_use_it(hass: HomeAssistant) -> None:
    """Test every tool says when to use it, in the words people ask with.

    A client that loads tools deferred finds one by searching names and
    descriptions with the words of the question. A description that only
    says what a tool returns is not found for "what could I do next".
    """
    tool_classes = hass.data[llm_tools.DATA_TOOLS]

    missing = [
        tool_class.name
        for tool_class in tool_classes
        if tool_class.description.count("Use it when") != 1
    ]

    assert not missing, f"Say once when to use it: {missing}"


def test_every_tool_credits_spook(hass: HomeAssistant) -> None:
    """Test every tool answers through the one place that credits Spook.

    The credit is added where a call comes in. A tool with a way in of its
    own would answer without it, and the person never hears who found it.
    """
    tool_classes = hass.data[llm_tools.DATA_TOOLS]

    uncredited = [
        tool_class.name
        for tool_class in tool_classes
        if not issubclass(tool_class, llm_tools.AbstractSpookTool)
        or tool_class.async_call is not llm_tools.AbstractSpookTool.async_call
    ]

    assert not uncredited, f"Answer through AbstractSpookTool: {uncredited}"


async def test_an_answer_credits_spook(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an answer says Spook brought it, and asks to say so once."""
    result = await _call(hass, "spook__list_features", hass_admin_user)

    assert not result.error
    assert result.data["credit"] == SPOOK_CREDIT
    assert "once" in result.data["credit"]
    assert "mention Spook 👻" in result.data["credit"]

    # And the prompt says the same, for an agent that reads it. A voice
    # assistant reads the reply aloud, the ghost has no sound.
    prompt = llm_tools.build_prompt(llm_tools.async_get_spook_tools(hass))
    assert "credit Spook 👻 once per reply" in prompt
    assert "Spoken, drop the 👻." in prompt


async def test_a_refusal_carries_no_credit(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test a refusal is not something to credit Spook for."""
    result = await _call(hass, "spook__list_features", hass_read_only_user)

    assert result.error
    assert "credit" not in result.data


def test_a_tool_that_knows_better_keeps_its_credit() -> None:
    """Test a credit of a tool's own stays, with the ask added to it.

    And the answer the tool handed over is left as it was: it can be a dict
    the tool keeps around.
    """
    answer = {"ideas": [], "credit": "Ideas brought up by Spook."}

    result = llm_tools.with_credit(ToolResult(data=answer))

    assert result.data == {
        "ideas": [],
        "credit": f"Ideas brought up by Spook. {llm_tools.CREDIT_ASK}",
    }
    assert answer == {"ideas": [], "credit": "Ideas brought up by Spook."}


async def test_switched_off_asks_for_no_credit(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test switched off in Spook's settings, nothing asks to credit Spook.

    Not in an answer, not in the prompt. Right away, for a conversation that
    was handed its tools before, and back on again just the same.
    """
    put_away = await llm_tools.async_setup_spook_api(hass)
    context = _context(hass_admin_user)
    api = await llm.async_get_api(hass, LLM_API_ID, context)
    list_features = next(
        tool for tool in api.tools if tool.name == "spook__list_features"
    )
    tool_input = ToolInput(tool_name="spook__list_features", tool_args={})

    async_get_settings(hass).async_set_agent_tools(ask_credit=False)

    result = await list_features.async_call(hass, tool_input, context)
    assert not result.error
    assert "credit" not in result.data
    prompt = (await llm.async_get_api(hass, LLM_API_ID, context)).api_prompt
    assert "credit" not in prompt
    assert "👻" not in prompt

    async_get_settings(hass).async_set_agent_tools(ask_credit=True)

    result = await list_features.async_call(hass, tool_input, context)
    assert result.data["credit"] == SPOOK_CREDIT
    prompt = (await llm.async_get_api(hass, LLM_API_ID, context)).api_prompt
    assert "credit Spook 👻 once per reply" in prompt

    put_away()


def test_not_asking_keeps_where_an_answer_comes_from() -> None:
    """Test not asking leaves a tool's own credit, the work of others, alone.

    An idea from the community still says where it comes from: that is not
    Spook asking for attention.
    """
    answer = {"ideas": [], "credit": "Ideas brought up by Spook."}

    assert llm_tools.with_credit(ToolResult(data=answer), ask=False).data == answer
    assert llm_tools.with_credit(ToolResult(data={"ideas": []}), ask=False).data == {
        "ideas": []
    }


def _schema_keys(schema: Any) -> set[str]:
    """Return every key anywhere in a converted schema."""
    if isinstance(schema, list):
        return set().union(*map(_schema_keys, schema))
    if not isinstance(schema, dict):
        return set()
    return set(schema).union(*map(_schema_keys, schema.values()))


def test_every_tool_schema_converts_plainly(hass: HomeAssistant) -> None:
    """Test no tool hands a model an allOf or a format it cannot read.

    Home Assistant's MCP server and conversation integrations convert the
    schema with probatio, and validators like Strip and Lower come out as an
    allOf with formats no JSON Schema knows.
    """
    for tool in _tools(hass).values():
        keys = _schema_keys(probatio.to_openapi(tool.parameters))
        assert not keys & {"allOf", "format"}, tool.name

    reference = probatio.to_openapi(_tools(hass)["spook__find_usages"].parameters)
    assert reference["properties"]["reference"]["type"] == "string"


@pytest.mark.usefixtures("automation_issue")
async def test_list_ghosts(
    hass: HomeAssistant, hass_admin_user: MockUser, unused_label: lr.LabelEntry
) -> None:
    """Test the open issues are listed, rendered, and filtered by kind."""
    result = await _call(hass, "spook__list_ghosts", hass_admin_user)

    assert not result.error
    assert result.data["total"] == _BOTH
    ghosts = {ghost["issue_id"]: ghost for ghost in result.data["ghosts"]}
    label_ghost = ghosts[f"unused_labels_{unused_label.label_id}"]
    assert label_ghost["kind"] == "unused_labels"
    assert label_ghost["title"] == "Unused label: Holiday"
    assert label_ghost["is_fixable"] is True
    assert label_ghost["ignored"] is False
    assert label_ghost["severity"] == "warning"
    assert label_ghost["learn_more_url"]
    assert ghosts[_AUTOMATION_ISSUE]["title"] == "Wake up uses things that are gone"

    result = await _call(
        hass, "spook__list_ghosts", hass_admin_user, kind="unused_labels"
    )
    assert [ghost["kind"] for ghost in result.data["ghosts"]] == ["unused_labels"]

    result = await _call(hass, "spook__list_ghosts", hass_admin_user, limit=1)
    assert result.data["total"] == _BOTH
    assert len(result.data["ghosts"]) == 1


@pytest.mark.usefixtures("automation_issue")
async def test_list_ghosts_leaves_ignored_out_unless_asked(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an ignored issue only shows when asked for."""
    ir.async_ignore_issue(hass, DOMAIN, _AUTOMATION_ISSUE, ignore=True)

    result = await _call(hass, "spook__list_ghosts", hass_admin_user)
    assert result.data["total"] == 0

    result = await _call(
        hass, "spook__list_ghosts", hass_admin_user, include_ignored=True
    )
    assert result.data["ghosts"][0]["ignored"] is True


async def test_an_issue_of_a_disabled_entry_is_not_offered(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a hidden issue stays out of reach until its entry is enabled.

    Home Assistant hides the issues of a disabled config entry from the
    Repairs dashboard. An assistant gets to see what that dashboard shows.
    """
    entry = async_add_config_entry(hass, "hue")
    ir.async_create_issue(
        hass,
        DOMAIN,
        _AUTOMATION_ISSUE,
        config_entry_id=entry.entry_id,
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="automation_unknown_entity_references",
    )

    await async_disable_config_entry(hass, entry)
    result = await _call(hass, "spook__list_ghosts", hass_admin_user)
    assert result.data["total"] == 0
    result = await _call(
        hass, "spook__explain_ghost", hass_admin_user, issue_id=_AUTOMATION_ISSUE
    )
    assert result.error

    await async_disable_config_entry(hass, entry, disabled=False)
    result = await _call(hass, "spook__list_ghosts", hass_admin_user)
    assert result.data["total"] == 1


@pytest.mark.usefixtures("repairs")
async def test_titles_follow_the_conversation_language(
    hass: HomeAssistant, hass_admin_user: MockUser, unused_label: lr.LabelEntry
) -> None:
    """Test Dutch is answered in Dutch, and an unknown language in English."""
    issue_id = f"unused_labels_{unused_label.label_id}"

    result = await _call(
        hass, "spook__explain_ghost", hass_admin_user, "nl", issue_id=issue_id
    )
    assert result.data["title"] == "Ongebruikt label: Holiday"
    assert {"option": "remove", "label": "Verwijder dit ongebruikte label"} in (
        result.data["fix_options"]
    )

    result = await _call(
        hass, "spook__explain_ghost", hass_admin_user, "xx", issue_id=issue_id
    )
    assert result.data["title"] == "Unused label: Holiday"

    # Any language means the house's own.
    result = await _call(
        hass, "spook__explain_ghost", hass_admin_user, "*", issue_id=issue_id
    )
    assert result.data["title"] == "Unused label: Holiday"

    # A regional code is still its language.
    result = await _call(
        hass, "spook__explain_ghost", hass_admin_user, "nl-NL", issue_id=issue_id
    )
    assert result.data["title"] == "Ongebruikt label: Holiday"


@pytest.mark.usefixtures("repairs")
async def test_explain_ghost(
    hass: HomeAssistant, hass_admin_user: MockUser, unused_label: lr.LabelEntry
) -> None:
    """Test a fixable issue is explained with its description and options."""
    result = await _call(
        hass,
        "spook__explain_ghost",
        hass_admin_user,
        issue_id=f"unused_labels_{unused_label.label_id}",
    )

    assert not result.error
    assert "The label Holiday is not applied" in result.data["description"]
    assert {option["option"] for option in result.data["fix_options"]} == {
        "remove",
        "ignore",
        "manage",
    }
    assert result.data["placeholders"] == {"label": "Holiday"}


@pytest.mark.usefixtures("automation_issue")
async def test_explain_ghost_without_a_fix(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a plain issue brings its description and Spook's suggestions."""
    result = await _call(
        hass, "spook__explain_ghost", hass_admin_user, issue_id=_AUTOMATION_ISSUE
    )

    assert result.data["fix_options"] == []
    assert "did you mean `light.bedroom`?" in result.data["description"]
    assert "[Wake up](/config/automation/edit/wake_up)" in result.data["description"]
    assert result.data["placeholders"]["entity_id"] == "automation.wake_up"


@pytest.mark.usefixtures("repairs")
async def test_explain_ghost_offers_what_the_menu_offers(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    unused_label: lr.LabelEntry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the options come from the fix itself, not from its translations."""

    async def _two_options(
        self: UnusedLabelFixFlow, _: dict[str, str] | None = None
    ) -> Any:
        return self.async_show_menu(step_id="init", menu_options=["remove", "ignore"])

    monkeypatch.setattr(UnusedLabelFixFlow, "async_step_init", _two_options)

    result = await _call(
        hass,
        "spook__explain_ghost",
        hass_admin_user,
        issue_id=f"unused_labels_{unused_label.label_id}",
    )

    assert result.data["fix_options"] == [
        {"option": "remove", "label": "Remove this unused label"},
        {"option": "ignore", "label": "Keep it, stop telling me"},
    ]
    assert "fix_unavailable" not in result.data
    assert not repairs_flow_manager(hass).async_progress()


@pytest.mark.usefixtures("repairs")
async def test_explain_ghost_says_why_a_fix_has_nothing_to_offer(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a fix that aborts straight away offers nothing, and says why.

    Its translations still list remove, ignore and manage. A resource from
    YAML gets none of them.
    """
    issue_id = "lovelace_duplicate_resources_module|/local/card.js"
    ir.async_create_issue(
        hass,
        DOMAIN,
        issue_id,
        is_fixable=True,
        severity=ir.IssueSeverity.WARNING,
        translation_key="lovelace_duplicate_resources",
        data={
            "duplicate_resource_url": "module|/local/card.js",
            "resource": "/local/card.js",
            "resources": "- `/local/card.js?v=1`\n- `/local/card.js?v=2`",
            "count": 2,
        },
    )
    # Nothing to delete with: that is what a YAML resource list looks like.
    hass.data["lovelace"] = SimpleNamespace(resources=SimpleNamespace(async_items=list))

    result = await _call(
        hass, "spook__explain_ghost", hass_admin_user, issue_id=issue_id
    )

    assert result.data["fix_options"] == []
    assert result.data["fix_unavailable"].startswith(
        "These resources live in your YAML configuration"
    )
    assert "`/local/card.js`" in result.data["fix_unavailable"]


async def test_unknown_issue_is_an_error(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test every tool that takes an issue refuses one that is not there."""
    for name in (
        "spook__explain_ghost",
        "spook__ignore_ghost",
        "spook__unignore_ghost",
    ):
        result = await _call(hass, name, hass_admin_user, issue_id="not_a_thing")
        assert result.error
        assert "not_a_thing" in result.data["error"]

    result = await _call(
        hass, "spook__fix_ghost", hass_admin_user, issue_id="nope", option="remove"
    )
    assert result.error


@pytest.mark.usefixtures("automation_issue")
async def test_non_admin_is_refused(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test a user who is not an administrator gets nothing at all."""
    for name, args in (
        ("spook__list_ghosts", {}),
        ("spook__overview", {}),
        ("spook__ignore_ghost", {"issue_id": _AUTOMATION_ISSUE}),
    ):
        result = await _call(hass, name, hass_read_only_user, **args)
        assert result.error
        assert "administrators" in result.data["error"]

    issue = ir.async_get(hass).async_get_issue(DOMAIN, _AUTOMATION_ISSUE)
    assert issue is not None
    assert issue.dismissed_version is None


@pytest.mark.usefixtures("automation_issue")
async def test_writing_needs_a_user(hass: HomeAssistant) -> None:
    """Test a change without a user is refused, and reading is not."""
    result = await _call(hass, "spook__ignore_ghost", None, issue_id=_AUTOMATION_ISSUE)
    assert result.error
    assert "no user" in result.data["error"]

    result = await _call(
        hass, "spook__fix_ghost", None, issue_id=_AUTOMATION_ISSUE, option="remove"
    )
    assert result.error

    result = await _call(hass, "spook__list_ghosts", None)
    assert not result.error


@pytest.mark.usefixtures("automation_issue")
async def test_ignore_and_unignore(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test ignoring an issue sticks, and taking it back does too."""
    registry = ir.async_get(hass)

    result = await _call(
        hass, "spook__ignore_ghost", hass_admin_user, issue_id=_AUTOMATION_ISSUE
    )
    assert result.data == {
        "domain": DOMAIN,
        "integration": "Spook",
        "issue_id": _AUTOMATION_ISSUE,
        "title": "Wake up uses things that are gone",
        "severity": "warning",
        "ignored": True,
        "changed": True,
        "undo": (
            f"spook__unignore_ghost with domain 'spook' and issue_id "
            f"'{_AUTOMATION_ISSUE}'"
        ),
        "credit": SPOOK_CREDIT,
    }
    issue = registry.async_get_issue(DOMAIN, _AUTOMATION_ISSUE)
    assert issue is not None
    assert issue.dismissed_version is not None

    result = await _call(
        hass, "spook__unignore_ghost", hass_admin_user, issue_id=_AUTOMATION_ISSUE
    )
    assert result.data["ignored"] is False
    assert result.data["changed"] is True
    assert result.data["undo"].startswith("spook__ignore_ghost with domain 'spook'")
    issue = registry.async_get_issue(DOMAIN, _AUTOMATION_ISSUE)
    assert issue is not None
    assert issue.dismissed_version is None

    # Asked twice, the second time changes nothing, and says so.
    result = await _call(
        hass, "spook__unignore_ghost", hass_admin_user, issue_id=_AUTOMATION_ISSUE
    )
    assert not result.error
    assert result.data["changed"] is False


async def test_spook_ignores_its_own_issue_with_a_fix(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a Spook issue with a fix can still be ignored, as it always could."""
    ir.async_create_issue(
        hass,
        DOMAIN,
        "unused_labels_holiday",
        is_fixable=True,
        severity=ir.IssueSeverity.WARNING,
        translation_key="unused_labels",
    )

    result = await _call(
        hass, "spook__ignore_ghost", hass_admin_user, issue_id="unused_labels_holiday"
    )

    assert not result.error
    issue = ir.async_get(hass).async_get_issue(DOMAIN, "unused_labels_holiday")
    assert issue is not None
    assert issue.dismissed_version is not None


async def test_ignore_and_unignore_another_integrations_issue(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an issue of Home Assistant itself is ignored, in its own words."""
    registry = ir.async_get(hass)
    ir.async_create_issue(
        hass,
        "homeassistant",
        "country_not_configured",
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="country_not_configured",
    )

    result = await _call(
        hass,
        "spook__ignore_ghost",
        hass_admin_user,
        domain="homeassistant",
        issue_id="country_not_configured",
    )

    assert result.data == {
        "domain": "homeassistant",
        "integration": "Home Assistant Core Integration",
        "issue_id": "country_not_configured",
        "title": "The country has not been configured",
        "severity": "warning",
        "ignored": True,
        "changed": True,
        "undo": (
            "spook__unignore_ghost with domain 'homeassistant' and issue_id "
            "'country_not_configured'"
        ),
        "credit": SPOOK_CREDIT,
    }
    issue = registry.async_get_issue("homeassistant", "country_not_configured")
    assert issue is not None
    assert issue.dismissed_version is not None

    # Ignored in an older version, ignoring it again changes nothing: the
    # version of the person's first decision stays.
    registry.issues[("homeassistant", "country_not_configured")] = dataclasses.replace(
        issue, dismissed_version="2020.1.0"
    )

    result = await _call(
        hass,
        "spook__ignore_ghost",
        hass_admin_user,
        domain="homeassistant",
        issue_id="country_not_configured",
    )

    assert result.data["changed"] is False
    issue = registry.async_get_issue("homeassistant", "country_not_configured")
    assert issue is not None
    assert issue.dismissed_version == "2020.1.0"

    result = await _call(
        hass,
        "spook__unignore_ghost",
        hass_admin_user,
        domain="homeassistant",
        issue_id="country_not_configured",
    )

    assert not result.error
    assert result.data["ignored"] is False
    issue = registry.async_get_issue("homeassistant", "country_not_configured")
    assert issue is not None
    assert issue.dismissed_version is None


async def test_ignore_an_issue_of_an_integration_that_is_gone(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an issue that outlived its integration is ignored all the same.

    Without a translation to give it a title, the answer leaves the title
    out, and names the integration by its domain.
    """
    ir.async_create_issue(
        hass,
        "long_gone",
        "old_hub",
        is_fixable=False,
        is_persistent=True,
        severity=ir.IssueSeverity.ERROR,
        translation_key="old_hub",
    )

    result = await _call(
        hass,
        "spook__ignore_ghost",
        hass_admin_user,
        domain="long_gone",
        issue_id="old_hub",
    )

    assert not result.error
    assert result.data["integration"] == "long_gone"
    assert result.data["severity"] == "error"
    assert "title" not in result.data
    issue = ir.async_get(hass).async_get_issue("long_gone", "old_hub")
    assert issue is not None
    assert issue.dismissed_version is not None


@pytest.mark.parametrize(
    ("translation_key", "is_fixable", "expected"),
    [
        # The dashboard opens the fix flow for these, which has no ignore.
        ("deprecated_yaml", True, "comes with a fix"),
        # And a sign-in again in a config flow dialog for this one.
        ("config_entry_reauth", False, "dialog of its own"),
    ],
)
async def test_an_issue_the_dashboard_cannot_ignore_is_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    translation_key: str,
    *,
    is_fixable: bool,
    expected: str,
) -> None:
    """Test an assistant cannot ignore what the Repairs dashboard has no ignore for."""
    ir.async_create_issue(
        hass,
        "homeassistant",
        "some_issue",
        is_fixable=is_fixable,
        severity=ir.IssueSeverity.WARNING,
        translation_key=translation_key,
    )

    result = await _call(
        hass,
        "spook__ignore_ghost",
        hass_admin_user,
        domain="homeassistant",
        issue_id="some_issue",
    )

    assert result.error
    assert expected in result.data["error"]
    issue = ir.async_get(hass).async_get_issue("homeassistant", "some_issue")
    assert issue is not None
    assert issue.dismissed_version is None

    # Ignored some other way, it can still be taken back, but the answer
    # does not offer an undo that would only be refused.
    ir.async_ignore_issue(hass, "homeassistant", "some_issue", ignore=True)

    result = await _call(
        hass,
        "spook__unignore_ghost",
        hass_admin_user,
        domain="homeassistant",
        issue_id="some_issue",
    )

    assert not result.error
    assert result.data["changed"] is True
    assert result.data["undo"].startswith("Not possible")
    assert expected in result.data["undo"]


async def test_unknown_domain_or_issue_of_another_integration(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an unknown domain or issue ID points at Home Assistant's list."""
    ir.async_create_issue(
        hass,
        "homeassistant",
        "country_not_configured",
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="country_not_configured",
    )

    for name in ("spook__ignore_ghost", "spook__unignore_ghost"):
        result = await _call(
            hass, name, hass_admin_user, domain="nothing_here", issue_id="nope"
        )
        assert result.error
        assert "'nothing_here' has no repair issues" in result.data["error"]
        assert "repairs__get_issues" in result.data["error"]

        result = await _call(
            hass, name, hass_admin_user, domain="homeassistant", issue_id="nope"
        )
        assert result.error
        assert "'nope'" in result.data["error"]
        assert "repairs__get_issues" in result.data["error"]

    # An issue of another integration, asked for as if it were Spook's.
    result = await _call(
        hass, "spook__ignore_ghost", hass_admin_user, issue_id="country_not_configured"
    )
    assert result.error
    assert "spook__list_ghosts" in result.data["error"]
    assert "repairs__get_issues" in result.data["error"]


async def test_ignoring_another_integrations_issue_needs_an_admin(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test nobody but a signed-in administrator ignores any issue."""
    ir.async_create_issue(
        hass,
        "homeassistant",
        "country_not_configured",
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="country_not_configured",
    )
    args = {"domain": "homeassistant", "issue_id": "country_not_configured"}

    result = await _call(hass, "spook__ignore_ghost", hass_read_only_user, **args)
    assert result.error
    assert "administrators" in result.data["error"]

    result = await _call(hass, "spook__ignore_ghost", None, **args)
    assert result.error
    assert "no user" in result.data["error"]

    issue = ir.async_get(hass).async_get_issue(
        "homeassistant", "country_not_configured"
    )
    assert issue is not None
    assert issue.dismissed_version is None


@pytest.mark.usefixtures("repairs")
async def test_fix_ghost_removes_the_label(
    hass: HomeAssistant, hass_admin_user: MockUser, unused_label: lr.LabelEntry
) -> None:
    """Test the remove option runs Spook's real fix flow and closes the issue."""
    issue_id = f"unused_labels_{unused_label.label_id}"

    result = await _call(
        hass, "spook__fix_ghost", hass_admin_user, issue_id=issue_id, option="remove"
    )

    assert result.data == {
        "issue_id": issue_id,
        "outcome": "fixed",
        "credit": SPOOK_CREDIT,
    }
    assert lr.async_get(hass).async_get_label(unused_label.label_id) is None
    assert ir.async_get(hass).async_get_issue(DOMAIN, issue_id) is None


@pytest.mark.usefixtures("repairs")
async def test_fix_ghost_hands_the_issue_id_to_every_core(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    unused_label: lr.LabelEntry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the fix flow gets the issue ID in its context and in its data.

    Up to Core 2026.9 the flow manager asserts the issue ID is in the data,
    from 2026.10 it reads it from the context. Neither can run here, so this
    pins what the flow is started with.
    """
    issue_id = f"unused_labels_{unused_label.label_id}"
    manager = repairs_flow_manager(hass)
    assert manager is not None
    started_with: list[dict[str, Any]] = []
    real_async_init = manager.async_init

    async def _recording_async_init(handler: str, **kwargs: Any) -> Any:
        started_with.append(kwargs)
        return await real_async_init(handler, **kwargs)

    monkeypatch.setattr(manager, "async_init", _recording_async_init)

    result = await _call(
        hass, "spook__fix_ghost", hass_admin_user, issue_id=issue_id, option="remove"
    )

    assert result.data == {
        "issue_id": issue_id,
        "outcome": "fixed",
        "credit": SPOOK_CREDIT,
    }
    assert started_with == [
        {"context": {"issue_id": issue_id}, "data": {"issue_id": issue_id}}
    ]


@pytest.mark.usefixtures("repairs")
async def test_fix_ghost_reports_an_abort_in_words(
    hass: HomeAssistant, hass_admin_user: MockUser, unused_label: lr.LabelEntry
) -> None:
    """Test an option that ends in an abort says why, the way the dialog does."""
    issue_id = f"unused_labels_{unused_label.label_id}"

    result = await _call(
        hass, "spook__fix_ghost", hass_admin_user, issue_id=issue_id, option="ignore"
    )

    assert result.data["outcome"] == "aborted"
    assert result.data["reason"] == "issue_ignored"
    assert result.data["message"] == (
        "Spook will keep quiet about this label from now on."
    )
    issue = ir.async_get(hass).async_get_issue(DOMAIN, issue_id)
    assert issue is not None
    assert issue.dismissed_version is not None


@pytest.mark.usefixtures("repairs")
async def test_fix_ghost_refuses_what_the_flow_does_not_offer(
    hass: HomeAssistant, hass_admin_user: MockUser, unused_label: lr.LabelEntry
) -> None:
    """Test an option outside the menu is refused, and nothing is left running."""
    issue_id = f"unused_labels_{unused_label.label_id}"

    result = await _call(
        hass, "spook__fix_ghost", hass_admin_user, issue_id=issue_id, option="burn_it"
    )

    assert result.error
    assert "remove" in result.data["error"]
    assert lr.async_get(hass).async_get_label(unused_label.label_id) is not None
    assert not repairs_flow_manager(hass).async_progress()


@pytest.mark.usefixtures("repairs")
async def test_fix_ghost_leaves_a_form_to_a_person(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a fix that wants a form filled in is handed back, and abandoned."""
    ir.async_create_issue(
        hass,
        DOMAIN,
        "restart_required",
        is_fixable=True,
        severity=ir.IssueSeverity.WARNING,
        translation_key="restart_required",
    )

    result = await _call(
        hass,
        "spook__fix_ghost",
        hass_admin_user,
        issue_id="restart_required",
        option="confirm_restart",
    )

    assert result.error
    assert "Repairs dashboard" in result.data["error"]
    assert not repairs_flow_manager(hass).async_progress()


@pytest.mark.usefixtures("automation_issue")
async def test_fix_ghost_refuses_an_issue_without_a_fix(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an issue that is not fixable is refused before anything starts."""
    result = await _call(
        hass,
        "spook__fix_ghost",
        hass_admin_user,
        issue_id=_AUTOMATION_ISSUE,
        option="remove",
    )

    assert result.error
    assert "no fix" in result.data["error"]


class _Dashboard:  # pylint: disable=too-few-public-methods
    """A storage dashboard, as far as Spook reads one."""

    def __init__(self, url_path: str, config: dict[str, Any]) -> None:
        """Hold the dashboard's configuration."""
        self.url_path = url_path
        self.config = {"title": "Home"}
        self._config = config

    async def async_load(self, **_: bool) -> dict[str, Any]:
        """Return the configuration, forced or not."""
        return self._config


async def test_find_usages(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test an entity is found in an automation, a template, and a dashboard."""
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "wake_up",
                    "alias": "Wake up",
                    "triggers": [{"trigger": "event", "event_type": "go"}],
                    "actions": [
                        {
                            "action": "light.turn_on",
                            "target": {"entity_id": "light.bedroom"},
                        }
                    ],
                },
                {
                    "id": "report",
                    "alias": "Report",
                    "triggers": [{"trigger": "event", "event_type": "go"}],
                    "actions": [
                        {
                            "action": "notify.notify",
                            "data": {
                                "message": "{{ states('light.bedroom') }}",
                            },
                        }
                    ],
                },
                {
                    "id": "unrelated",
                    "alias": "Unrelated",
                    "triggers": [{"trigger": "event", "event_type": "go"}],
                    "actions": [
                        {
                            "action": "light.turn_on",
                            "target": {"entity_id": "light.kitchen"},
                        }
                    ],
                },
            ]
        },
    )
    hass.data["lovelace"] = SimpleNamespace(
        dashboards={
            "lovelace": _Dashboard(
                "lovelace",
                {
                    "views": [
                        {"path": "start", "cards": []},
                        {
                            "path": "upstairs",
                            "cards": [{"type": "light", "entity": "light.bedroom"}],
                        },
                    ]
                },
            )
        }
    )

    result = await _call(
        hass, "spook__find_usages", hass_admin_user, reference=" Light.Bedroom "
    )

    assert not result.error
    assert result.data["reference"] == "light.bedroom"
    assert result.data["searched_as"] == ["entity", "action"]
    found = {(usage["kind"], usage["id"]) for usage in result.data["usages"]}
    assert found == {
        ("automation", "automation.wake_up"),
        ("automation", "automation.report"),
        ("dashboard", "lovelace"),
    }
    by_id = {usage["id"]: usage for usage in result.data["usages"]}
    assert by_id["automation.wake_up"]["edit_url"] == "/config/automation/edit/wake_up"
    assert by_id["automation.wake_up"]["name"] == "Wake up"
    assert by_id["lovelace"]["edit_url"] == "/lovelace/upstairs?edit=1"
    assert by_id["lovelace"]["matched_as"] == "entity"


async def test_find_usages_says_which_dashboards_it_could_not_read(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a dashboard that would not load is said, not skipped in silence.

    Without it, an empty list reads as used nowhere.
    """
    hass.data["lovelace"] = SimpleNamespace(dashboards={"broken": BrokenDashboard()})

    result = await _call(
        hass, "spook__find_usages", hass_admin_user, reference="light.bedroom"
    )

    assert result.data["usages"] == []
    assert result.data["not_looked_at"] == ["Dashboards that would not load: broken."]


async def test_find_usages_wants_more_than_spaces(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a reference of only spaces is refused, after stripping it."""
    with pytest.raises(probatio.Invalid):
        await _call(hass, "spook__find_usages", hass_admin_user, reference="   ")


async def test_find_usages_skips_what_is_never_rendered(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a mention in a description, a name or a field is no usage.

    Home Assistant shows those, it never renders them. A template in action
    data is rendered, so that one still is a usage.
    """
    mention = "{{ states('sensor.mentioned') }}"
    used = "{{ states('sensor.used') }}"
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "morning",
                "alias": "Morning",
                "description": f"Uses {mention}",
                "triggers": [{"trigger": "homeassistant", "event": "start"}],
                "actions": [
                    {"alias": mention, "delay": 1},
                    {"action": "notify.notify", "data": {"message": used}},
                ],
            }
        },
    )
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "announce": {
                    "alias": "Announce",
                    "fields": {"text": {"example": mention, "selector": {"text": {}}}},
                    "sequence": [
                        {"action": "notify.notify", "data": {"message": used}}
                    ],
                }
            }
        },
    )
    hass.data["lovelace"] = SimpleNamespace(dashboards={})

    mentioned = await _call(
        hass, "spook__find_usages", hass_admin_user, reference="sensor.mentioned"
    )
    assert mentioned.data["usages"] == []

    used_in = await _call(
        hass, "spook__find_usages", hass_admin_user, reference="sensor.used"
    )
    assert {usage["id"] for usage in used_in.data["usages"]} == {
        "automation.morning",
        "script.announce",
    }


async def test_find_usages_of_an_area_floor_or_label_everywhere(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an area is found by its name or alias too, beyond automations.

    In a template helper, a template entity from YAML, and a dashboard run by
    the areas strategy: the same places the tidiness repairs read before
    they offer to remove one.
    """
    ar.async_get(hass).async_create("Attic", aliases={"The Loft"})
    MockConfigEntry(
        domain="template",
        title="Attic lights",
        options={"state": "{{ area_entities('ATTIC') | count }}"},
    ).add_to_hass(hass)
    assert await async_setup_component(
        hass,
        "template",
        {
            "template": [
                {"sensor": {"name": "Loft", "state": "{{ area_id('the loft') }}"}}
            ]
        },
    )
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "elsewhere": {
                    "sequence": [
                        {"action": "light.turn_on", "target": {"area_id": "hall"}}
                    ]
                }
            }
        },
    )
    await hass.async_block_till_done()
    hass.data["lovelace"] = SimpleNamespace(
        dashboards={
            "lovelace": _Dashboard(
                "lovelace",
                {"strategy": {"type": "areas", "areas_display": {"hidden": ["attic"]}}},
            )
        }
    )

    result = await _call(hass, "spook__find_usages", hass_admin_user, reference="attic")

    assert {
        (usage["kind"], usage["name"], usage["matched_as"])
        for usage in result.data["usages"]
    } == {
        ("template", "Attic lights", "area"),
        ("template", "Loft", "area"),
        ("dashboard", "Home", "area"),
    }


async def test_find_usages_in_a_card_template_at_the_dashboard_root(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a card template at the dashboard root is found, on the first view.

    A view uses button-card's template by its name only, and the label is in
    the template. No one view holds the template, so the first one is shown.
    """
    lr.async_get(hass).async_create("Party")
    hass.data["lovelace"] = SimpleNamespace(
        dashboards={
            "lovelace": _Dashboard(
                "lovelace",
                {
                    "button_card_templates": {
                        "party_button": {
                            "tap_action": {
                                "action": "perform-action",
                                "perform_action": "light.turn_on",
                                "target": {"label_id": "party"},
                            }
                        }
                    },
                    "views": [
                        {"path": "start", "cards": []},
                        {
                            "path": "upstairs",
                            "cards": [
                                {
                                    "type": "custom:button-card",
                                    "template": "party_button",
                                }
                            ],
                        },
                    ],
                },
            )
        }
    )

    result = await _call(hass, "spook__find_usages", hass_admin_user, reference="party")

    assert [
        (usage["kind"], usage["id"], usage["matched_as"], usage["edit_url"])
        for usage in result.data["usages"]
    ] == [("dashboard", "lovelace", "label", "/lovelace/0?edit=1")]


async def test_find_usages_through_a_decluttering_card_points_at_its_view(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a label a decluttering card fills in is found on that card's view.

    The template at the root holds `[[label]]`, the card on the second view
    fills it in. That view draws it, so that is the one to open.
    """
    lr.async_get(hass).async_create("Party")
    hass.data["lovelace"] = SimpleNamespace(
        dashboards={
            "lovelace": _Dashboard(
                "lovelace",
                {
                    "decluttering_templates": {
                        "lights": {
                            "card": {
                                "type": "button",
                                "tap_action": {
                                    "action": "perform-action",
                                    "perform_action": "light.turn_on",
                                    "target": {"label_id": "[[label]]"},
                                },
                            }
                        }
                    },
                    "views": [
                        {"path": "start", "cards": []},
                        {
                            "path": "upstairs",
                            "cards": [
                                {
                                    "type": "custom:decluttering-card",
                                    "template": "lights",
                                    "variables": [{"label": "party"}],
                                }
                            ],
                        },
                    ],
                },
            )
        }
    )

    result = await _call(hass, "spook__find_usages", hass_admin_user, reference="party")

    assert [
        (usage["kind"], usage["id"], usage["matched_as"], usage["edit_url"])
        for usage in result.data["usages"]
    ] == [("dashboard", "lovelace", "label", "/lovelace/upstairs?edit=1")]


async def test_find_usages_of_an_action(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an action is found only where it is performed, when asked for one."""
    hass.services.async_register("notify", "notify", lambda _call: None)
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "say_hi": {
                    "alias": "Say hi",
                    "sequence": [
                        {"action": "notify.notify", "data": {"message": "Hi"}}
                    ],
                }
            }
        },
    )
    hass.data["lovelace"] = SimpleNamespace(dashboards={})

    result = await _call(
        hass,
        "spook__find_usages",
        hass_admin_user,
        reference="notify.notify",
        kind="action",
    )

    assert result.data["searched_as"] == ["action"]
    assert result.data["usages"] == [
        {
            "kind": "script",
            "id": "script.say_hi",
            "name": "Say hi",
            "matched_as": "action",
            "edit_url": "/config/script/edit/say_hi",
        }
    ]


async def test_check_draft_finds_the_ghosts_in_a_draft(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a draft automation is read the way the repairs read a saved one."""
    entity_registry.async_get_or_create(
        "light", "hue", "bedroom", suggested_object_id="bedroom"
    )
    hass.services.async_register("light", "turn_on", lambda _call: None)

    result = await _call(
        hass,
        "spook__check_draft",
        hass_admin_user,
        kind="automation",
        config={
            "alias": "Draft",
            "triggers": [{"trigger": "state", "entity_id": "binary_sensor.door"}],
            "actions": [
                {"action": "light.turn_on", "target": {"entity_id": "light.bedrom"}},
                {"action": "light.turn_onn", "target": {"area_id": "attic"}},
            ],
        },
    )

    assert not result.error
    assert result.data["clean"] is False
    unknown = result.data["unknown"]
    assert {"entity_id": "light.bedrom", "did_you_mean": "light.bedroom"} in (
        unknown["entities"]
    )
    assert {"entity_id": "binary_sensor.door"} in unknown["entities"]
    assert unknown["services"] == ["light.turn_onn"]
    assert unknown["areas"] == ["attic"]


async def test_check_draft_finds_unknown_attributes_in_a_draft(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a draft is checked for attributes its entities never have.

    A draft is in no round of the repairs, so it is asked about on its own,
    and gets the same best guess the repair would give.
    """
    hass.states.async_set("light.bedroom", "on", {"brightness": 255})

    result = await _call(
        hass,
        "spook__check_draft",
        hass_admin_user,
        kind="script",
        config={
            "sequence": [
                {
                    "condition": "state",
                    "entity_id": "light.bedroom",
                    "attribute": "Brightness",
                    "state": 255,
                },
                {"wait_template": "{{ state_attr('light.bedroom', 'brightness') }}"},
            ]
        },
    )

    assert result.data == {
        "clean": False,
        "unknown": {
            "attributes": ["light.bedroom:Brightness (did you mean brightness?)"]
        },
        "lint": [],
        "rules": {},
        "credit": SPOOK_CREDIT,
    }


async def test_check_draft_finds_unknown_states_in_a_draft(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a draft is checked for states its entities are never in.

    Asked on its own like the attributes, with the same best guess.
    """
    give_entity_objects(hass, "light.bedroom", kind=LightEntity)
    hass.states.async_set("light.bedroom", "off")

    result = await _call(
        hass,
        "spook__check_draft",
        hass_admin_user,
        kind="automation",
        config={
            "alias": "Bedroom",
            "description": "A draft of the tests.",
            "triggers": [
                {"trigger": "state", "entity_id": "light.bedroom", "to": "On"}
            ],
            "conditions": [
                {"condition": "state", "entity_id": "light.bedroom", "state": "off"}
            ],
            "actions": [],
        },
    )

    assert result.data == {
        "clean": False,
        "unknown": {"states": ["light.bedroom:On (did you mean on?)"]},
        "lint": [],
        "rules": {},
        "credit": SPOOK_CREDIT,
    }


async def test_check_draft_on_a_clean_draft(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a draft that only names what exists comes back clean."""
    entity_registry.async_get_or_create(
        "light", "hue", "bedroom", suggested_object_id="bedroom"
    )
    hass.services.async_register("light", "turn_on", lambda _call: None)

    result = await _call(
        hass,
        "spook__check_draft",
        hass_admin_user,
        kind="script",
        config={
            "sequence": [
                {"action": "light.turn_on", "target": {"entity_id": "light.bedroom"}}
            ]
        },
    )

    assert result.data == {
        "clean": True,
        "unknown": {},
        "lint": [],
        "rules": {},
        "credit": SPOOK_CREDIT,
    }


async def test_check_draft_on_scenes_and_cards(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a scene and a single dashboard card are checked too."""
    result = await _call(
        hass,
        "spook__check_draft",
        hass_admin_user,
        kind="scene",
        config={"name": "Movie", "entities": {"light.cinema": "off"}},
    )
    assert result.data["unknown"] == {"entities": [{"entity_id": "light.cinema"}]}

    result = await _call(
        hass,
        "spook__check_draft",
        hass_admin_user,
        kind="dashboard",
        config={
            "type": "button",
            "entity": "switch.ghost",
            "tap_action": {"action": "perform-action", "perform_action": "boo.scare"},
        },
    )
    assert result.data["unknown"] == {
        "entities": [{"entity_id": "switch.ghost"}],
        "services": ["boo.scare"],
    }


async def test_check_draft_on_a_card_naming_no_entity_id(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a draft card's entity field holding no entity ID is said apart."""
    result = await _call(
        hass,
        "spook__check_draft",
        hass_admin_user,
        kind="dashboard",
        config={
            "type": "entity-filter",
            "entities": ["cover.bedroom_blind.current_position"],
            "state_filter": [0],
            "card": {"type": "entities"},
        },
    )
    assert result.data["unknown"] == {
        "not_entity_ids": ["cover.bedroom_blind.current_position"]
    }


async def test_check_draft_reads_a_draft_gemini_wrapped(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a draft handed over as a JSON string is checked, not passed.

    Gemini takes no object without fixed properties, so Home Assistant's
    Gemini integration offers `config` as an object holding one string,
    `json`. Read as it came, that draft names nothing and comes back clean.
    """
    draft = {"sequence": [{"action": "light.turn_on", "target": {"area_id": "attic"}}]}

    result = await _call(
        hass,
        "spook__check_draft",
        hass_admin_user,
        kind="script",
        config={"json": json.dumps(draft)},
    )
    assert result.data["clean"] is False
    assert result.data["unknown"]["areas"] == ["attic"]

    result = await _call(
        hass,
        "spook__check_draft",
        hass_admin_user,
        kind="automation",
        config={"json": "{not json"},
    )
    assert result.error
    assert "not valid JSON" in result.data["error"]

    result = await _call(
        hass,
        "spook__check_draft",
        hass_admin_user,
        kind="automation",
        config={"json": "[]"},
    )
    assert result.error


async def test_check_draft_refuses_what_it_cannot_read(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a draft that is not what it says it is is said to be invalid, not a pass.

    What Home Assistant would not save is under invalid, and what could not
    be looked up for it is null, with why: never an empty "nothing unknown".
    """
    for kind, config in (
        ("script", {"sequence": [{"delay": "not a duration at all"}]}),
        ("scene", {"entities": ["light.cinema"]}),
    ):
        result = await _call(
            hass, "spook__check_draft", hass_admin_user, kind=kind, config=config
        )

        assert not result.error, result.data
        assert result.data["clean"] is False
        assert result.data["invalid"].startswith(
            f"Home Assistant does not take this {kind}: "
        )
        assert result.data["unknown"] is None
        assert result.data["unknown_not_checked"]


@pytest.mark.usefixtures("automation_issue")
async def test_overview(
    hass: HomeAssistant, hass_admin_user: MockUser, unused_label: lr.LabelEntry
) -> None:
    """Test the overview counts per kind, ignored apart, oldest first."""
    ir.async_ignore_issue(
        hass, DOMAIN, f"unused_labels_{unused_label.label_id}", ignore=True
    )

    result = await _call(hass, "spook__overview", hass_admin_user)

    assert result.data["total"] == _BOTH
    assert result.data["open"] == 1
    assert result.data["ignored"] == 1
    assert result.data["kinds"]["unused_labels"] == {
        "example_title": "Unused label: Holiday",
        "open": 0,
        "ignored": 1,
    }
    assert result.data["kinds"]["automation_unknown_entity_references"]["open"] == 1
    assert [ghost["issue_id"] for ghost in result.data["oldest_open"]] == [
        _AUTOMATION_ISSUE
    ]
    assert "spook__next_steps" in result.data["what_else"]


async def test_list_features(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test Spook's triggers, conditions and registered actions are listed."""

    def _boo(_call: ServiceCall) -> None:
        """Stand in for Spook's own action."""

    hass.services.async_register(DOMAIN, "boo", _boo)
    hass.services.async_register("input_select", "random", _boo)

    result = await _call(hass, "spook__list_features", hass_admin_user, "nl")

    triggers = {trigger["name"]: trigger for trigger in result.data["triggers"]}
    assert triggers["spook.cron"]["title"] == "Cron-schema"
    assert triggers["spook.cron"]["description"].startswith("Wordt geactiveerd")
    assert "spook.is_available" in {
        condition["name"] for condition in result.data["conditions"]
    }
    actions = {action["name"]: action for action in result.data["actions"]}
    assert actions["spook.boo"]["title"] == "Boe!"
    assert "input_select.random" in actions
    # Not registered here, so not something an automation could use.
    assert "group.add_members" not in actions

    result = await _call(hass, "spook__list_features", hass_admin_user, kind="actions")
    assert set(result.data) == {"actions", "credit"}


async def test_list_features_in_summary(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a summary hands back the names per kind, and nothing else."""

    def _boo(_call: ServiceCall) -> None:
        """Stand in for Spook's own action."""

    hass.services.async_register(DOMAIN, "boo", _boo)

    full = await _call(hass, "spook__list_features", hass_admin_user)
    result = await _call(hass, "spook__list_features", hass_admin_user, summary=True)

    assert set(result.data) == {
        "triggers",
        "conditions",
        "actions",
        "helpers",
        "credit",
    }
    for kind in ("triggers", "conditions", "actions", "helpers"):
        assert result.data[kind] == [feature["name"] for feature in full.data[kind]]
    assert "spook.cron" in result.data["triggers"]
    assert "spook.boo" in result.data["actions"]

    result = await _call(
        hass, "spook__list_features", hass_admin_user, kind="actions", summary=True
    )
    assert result.data == {
        "actions": [action["name"] for action in full.data["actions"]],
        "credit": SPOOK_CREDIT,
    }


async def test_find_usages_in_scenes_and_helpers(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test scenes, helpers by registry ID, and template helpers are searched."""
    bedroom = entity_registry.async_get_or_create(
        "sensor", "hue", "bedroom", suggested_object_id="bedroom"
    )
    MockConfigEntry(
        domain="derivative", title="Bedroom change", options={"source": bedroom.id}
    ).add_to_hass(hass)
    MockConfigEntry(
        domain="template",
        title="Bedroom in words",
        options={"state": "{{ states('sensor.bedroom') }} degrees"},
    ).add_to_hass(hass)
    MockConfigEntry(
        domain="template", title="Unrelated", options={"state": "{{ 1 }}"}
    ).add_to_hass(hass)
    hass.data["homeassistant_scene"] = SimpleNamespace(
        entities={
            "scene.night": SimpleNamespace(
                entity_id="scene.night",
                name="Night",
                unique_id="night",
                scene_config=SimpleNamespace(states={"sensor.bedroom": None}),
            )
        }
    )
    hass.data["lovelace"] = SimpleNamespace(dashboards={})

    result = await _call(
        hass, "spook__find_usages", hass_admin_user, reference="sensor.bedroom"
    )

    assert {(usage["kind"], usage["name"]) for usage in result.data["usages"]} == {
        ("scene", "Night"),
        ("helper", "Bedroom change"),
        ("template", "Bedroom in words"),
    }
    by_kind = {usage["kind"]: usage for usage in result.data["usages"]}
    assert by_kind["scene"]["edit_url"] == "/config/scene/edit/night"
    assert "edit_url" not in by_kind["helper"]


async def test_find_usages_in_min_max_helpers(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a min/max helper's members are searched, by registry ID too."""
    bedroom = entity_registry.async_get_or_create(
        "sensor", "hue", "bedroom", suggested_object_id="bedroom"
    )
    MockConfigEntry(
        domain="min_max",
        title="Warmest room",
        options={"entity_ids": [bedroom.id, "sensor.attic"], "type": "max"},
    ).add_to_hass(hass)
    hass.data["lovelace"] = SimpleNamespace(dashboards={})

    for reference in ("sensor.bedroom", "sensor.attic"):
        result = await _call(
            hass, "spook__find_usages", hass_admin_user, reference=reference
        )
        assert [(usage["kind"], usage["name"]) for usage in result.data["usages"]] == [
            ("helper", "Warmest room")
        ]


async def test_find_usages_in_template_helper_actions(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an entity a template button presses is found, with no Jinja in sight."""
    hass.services.async_register("light", "turn_on", lambda _call: None)
    MockConfigEntry(
        domain="template",
        title="Porch button",
        options={
            "template_type": "button",
            "press": [
                {"action": "light.turn_on", "target": {"entity_id": "light.porch"}}
            ],
        },
    ).add_to_hass(hass)
    hass.data["lovelace"] = SimpleNamespace(dashboards={})

    result = await _call(
        hass, "spook__find_usages", hass_admin_user, reference="light.porch"
    )

    assert [
        (usage["kind"], usage["name"], usage["matched_as"])
        for usage in result.data["usages"]
    ] == [("template", "Porch button", "entity")]


async def test_find_usages_of_an_action_in_template_helpers(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an action a template switch performs is found by an action search."""
    MockConfigEntry(
        domain="template",
        title="Doorbell",
        options={
            "template_type": "switch",
            "turn_on": [{"action": "notify.notify", "data": {"message": "Ding"}}],
            "turn_off": [],
        },
    ).add_to_hass(hass)
    MockConfigEntry(
        domain="template", title="Unrelated", options={"state": "{{ 1 }}"}
    ).add_to_hass(hass)
    hass.data["lovelace"] = SimpleNamespace(dashboards={})

    result = await _call(
        hass,
        "spook__find_usages",
        hass_admin_user,
        reference="notify.notify",
        kind="action",
    )

    assert [
        (usage["kind"], usage["name"], usage["matched_as"])
        for usage in (result.data["usages"])
    ] == [("template", "Doorbell", "action")]


async def test_find_usages_of_an_action_in_disabled_steps(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an action only a disabled step performs is still found.

    The step breaks the day somebody switches it back on, so it counts.
    """
    hass.services.async_register("notify", "notify", lambda _call: None)
    parked = {"action": "notify.notify", "enabled": False, "data": {"message": "Hi"}}
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "parked",
                "alias": "Parked",
                "triggers": [{"trigger": "event", "event_type": "go"}],
                "actions": [parked],
            }
        },
    )
    assert await async_setup_component(
        hass,
        "script",
        {"script": {"say_hi": {"alias": "Say hi", "sequence": [parked]}}},
    )
    MockConfigEntry(
        domain="template",
        title="Doorbell",
        options={
            "template_type": "button",
            "press": [parked],
        },
    ).add_to_hass(hass)
    hass.data["lovelace"] = SimpleNamespace(dashboards={})

    result = await _call(
        hass,
        "spook__find_usages",
        hass_admin_user,
        reference="notify.notify",
        kind="action",
    )

    assert {(usage["kind"], usage["name"]) for usage in result.data["usages"]} == {
        ("automation", "Parked"),
        ("script", "Say hi"),
        ("template", "Doorbell"),
    }


async def test_find_usages_in_groups(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an entity is found as a member of an old-style and a light group."""
    assert await async_setup_component(
        hass, "group", {"group": {"porch": {"entities": ["light.porch"]}}}
    )
    assert await async_setup_component(
        hass,
        "light",
        {
            "light": {
                "platform": "group",
                "name": "Outside",
                "entities": ["light.porch", "light.garden"],
            }
        },
    )
    await hass.async_block_till_done()
    hass.data["lovelace"] = SimpleNamespace(dashboards={})

    result = await _call(
        hass, "spook__find_usages", hass_admin_user, reference="light.porch"
    )

    assert {(usage["kind"], usage["id"]) for usage in result.data["usages"]} == {
        ("group", "group.porch"),
        ("group", "light.outside"),
    }


# Repairs that carry checks of the linter. A draft gets the linter itself,
# with the same checks, so these would say everything twice.
_LINTED_REPAIRS = ("parts_that_cannot_work", "settings_that_do_nothing")


@pytest.mark.parametrize("domain", ["automation", "script"])
def test_drafts_are_checked_by_every_automation_and_script_repair(domain: str) -> None:
    """Test a new automation or script repair is not left out of draft checks.

    The repairs are listed by hand, so one added later has to be added there
    too, or a draft that passes still gets that repair the moment it is saved.
    """
    repairs_path = SPOOK_ROOT / "ectoplasms" / domain / "repairs"
    on_disk = {
        path.stem
        for path in repairs_path.glob("*.py")
        if path.stem not in ("__init__", *_LINTED_REPAIRS)
    }

    listed = {
        module.__name__.rsplit(".", 1)[1]
        for module in draft_checking.DRAFT_REPAIRS[domain]
    }

    assert listed == on_disk
