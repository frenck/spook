"""Tests for the spook__next_steps tool.

The queue finds nothing of its own, so these pin how it puts together what
the other tools read: which group a step lands in, the order, the paging,
what happens when a source fails or is not there, and that every step
names a tool a model really has, with arguments that tool takes.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from dataclasses import replace
from datetime import timedelta
import sys
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

import voluptuous as vol

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import PERCENTAGE
from homeassistant.helpers import (
    device_registry as dr,
    entity_registry as er,
    issue_registry as ir,
    llm,
)
from homeassistant.setup import async_setup_component

from custom_components.spook.ui_helpers import tools as helper_tools
from custom_components.spook.house import tools as house_tools
from custom_components.spook.ideas import tools as idea_tools
from custom_components.spook.writing import migration_checking
from custom_components.spook.house import next_steps
from custom_components.spook.const import DOMAIN
from custom_components.spook.ideas.finding import CREDIT
from custom_components.spook.writing.lint_rules import RULES
from custom_components.spook.writing.migration_checking import MigrationCheck
from custom_components.spook.llm_tools.base import (
    CREDIT_ASK,
    DATA_TOOLS,
    async_get_spook_tools,
)
import pytest
from tests.ectoplasms.homeassistant.tools.conftest import offered
from tests.home_battery_helpers import async_make_home_battery
from tests.tool_helpers import SPOOK_CREDIT

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext, ToolResult
    from homeassistant.util.json import JsonObjectType

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__next_steps"


@pytest.fixture(autouse=True)
async def repairs(hass: HomeAssistant) -> None:
    """Set up Home Assistant's repairs, which Spook always has next to it."""
    assert await async_setup_component(hass, "repairs", {})


def _repair(hass: HomeAssistant, issue_id: str, automation: str) -> None:
    """Raise an issue shaped like the automation entity reference repair's."""
    ir.async_create_issue(
        hass,
        DOMAIN,
        issue_id,
        is_fixable=False,
        issue_domain="automation",
        severity=ir.IssueSeverity.WARNING,
        translation_key="automation_unknown_entity_references",
        translation_placeholders={
            "automation": automation,
            "entity_id": f"automation.{issue_id}",
            "edit": f"/config/automation/edit/{issue_id}",
            "entities": "- `light.bedrom`",
        },
    )


def _failed_integration(hass: HomeAssistant) -> None:
    """Add an integration that keeps retrying its setup."""
    entry = MockConfigEntry(domain="broken", title="Broken hub")
    entry.add_to_hass(hass)
    entry.mock_state(hass, ConfigEntryState.SETUP_RETRY, reason="Hub is offline")


def _updates(hass: HomeAssistant) -> None:
    """Have two updates waiting, and one that is up to date."""
    hass.config.components.add("update")
    hass.states.async_set("update.router", "on", {"friendly_name": "Router"})
    hass.states.async_set("update.core", "on", {"friendly_name": "Home Assistant"})
    hass.states.async_set("update.phone", "off", {"friendly_name": "Phone"})


def _helper_candidates(monkeypatch: pytest.MonkeyPatch, found: int) -> None:
    """Have the helper candidates find this many templates."""

    async def _async_find(_hass: HomeAssistant) -> list[object]:
        return [object()] * found

    monkeypatch.setattr(helper_tools, "async_find_candidates", _async_find)


def _ideas(
    monkeypatch: pytest.MonkeyPatch, *, fitting: bool = True, not_wanted: int = 0
) -> None:
    """Have two ideas fit fully, best first, one of them maybe there already.

    The ideas the person does not want are left out where they are found,
    so they never get here: only how many there are.
    """

    def _candidate(idea_id: str, score: int, *, covered: bool) -> SimpleNamespace:
        return SimpleNamespace(
            fit="full",
            idea=SimpleNamespace(
                id=idea_id, title=idea_id.replace("_", " ").capitalize()
            ),
            score=SimpleNamespace(value=score),
            covered=[object()] if covered else [],
        )

    async def _async_candidates(
        _hass: HomeAssistant, _queries: list[str], **_kwargs: Any
    ) -> SimpleNamespace:
        return SimpleNamespace(
            ideas=[
                _candidate("porch_light", 81, covered=False),
                _candidate("laundry_done", 74, covered=True),
            ]
            if fitting
            else [],
            not_wanted=not_wanted,
        )

    monkeypatch.setattr(idea_tools, "async_idea_candidates", _async_candidates)


def _steps(result: ToolResult, group: str | None = None) -> list[dict[str, Any]]:
    """Return the steps of the answer, of one group or all of them."""
    assert not result.error, result.data
    return [step for step in result.data["steps"] if group in (None, step["group"])]


async def test_refused_without_an_administrator(
    hass: HomeAssistant, call: CallTool, paulus: User
) -> None:
    """Test a user who is not an administrator, or no user at all, gets nothing.

    The queue names integrations, devices and repairs, which can name the
    people of the house.
    """
    _failed_integration(hass)

    for user in (paulus, None):
        result = await call(_NAME, user)

        assert result.error
        assert "steps" not in result.data


async def test_nothing_to_do(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test a house with nothing to do says so, with every group counted."""
    result = await call(_NAME, hass_admin_user)

    assert _steps(result) == []
    assert result.data["totals"] == {"fix": 0, "maintain": 0, "grow": 0}
    assert result.data["hint"] == "Nothing to do from what Spook could read."
    assert "could_not_read" not in result.data
    assert "next" not in result.data
    assert result.data["credit"] == SPOOK_CREDIT


async def test_fix_worst_first_then_biggest(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test fix holds the failed integration first, then the repairs.

    The integration is an error and the repairs are warnings, so it goes
    first although the repairs cover more. The repairs are named by the one
    waiting the longest.
    """
    _repair(hass, "wake_up", "Wake up")
    freezer.tick(timedelta(minutes=1))
    _repair(hass, "porch", "Porch light")
    _failed_integration(hass)

    result = await call(_NAME, hass_admin_user)

    integrations, repairs = _steps(result, "fix")
    assert integrations == {
        "group": "fix",
        "fact": (
            "Integrations that did not set up, are retrying, or would not "
            "unload: Broken hub"
        ),
        "count": 1,
        "unit": "integrations",
        "severity": "error",
        "next": {"tool": "spook__health", "arguments": {"section": "integrations"}},
    }
    assert repairs["unit"] == "repairs"
    assert repairs["severity"] == "warning"
    assert (repairs["count"], "Wake up" in repairs["fact"]) == (2, True)
    assert repairs["fact"].startswith(
        "Open Spook repairs of kind automation_unknown_entity_references, the oldest: "
    )
    assert repairs["next"] == {
        "tool": "spook__list_ghosts",
        "arguments": {"kind": "automation_unknown_entity_references"},
    }
    assert result.data["totals"] == {"fix": 2, "maintain": 0, "grow": 0}


async def test_ignored_repairs_are_no_step(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a repair somebody ignored is not a step: they decided on it."""
    _repair(hass, "wake_up", "Wake up")
    ir.async_get(hass).async_ignore(DOMAIN, "wake_up", ignore=True)

    result = await call(_NAME, hass_admin_user)

    assert _steps(result, "fix") == []


async def test_maintain_holds_the_updates(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the updates waiting are one step, and not the one up to date."""
    _updates(hass)

    result = await call(_NAME, hass_admin_user)

    assert _steps(result, "maintain") == [
        {
            "group": "maintain",
            "fact": "Updates waiting: Home Assistant, Router",
            "count": 2,
            "unit": "updates",
            "severity": "warning",
            "next": {"tool": "spook__list_updates", "arguments": {}},
        }
    ]


async def test_grow_holds_ideas_and_helpers(
    call: CallTool,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test grow ranks by count, and the ideas come with Spook's credit."""
    _ideas(monkeypatch)
    _helper_candidates(monkeypatch, 3)

    result = await call(_NAME, hass_admin_user)

    assert _steps(result, "grow") == [
        {
            "group": "grow",
            "fact": "Templates doing by hand what a helper does better",
            "count": 3,
            "unit": "templates",
            "next": {"tool": "spook__helper_candidates", "arguments": {}},
        },
        {
            "group": "grow",
            "fact": "Ideas that fit this house fully, 1 of them maybe there already",
            "count": 2,
            "unit": "ideas",
            "ideas": [
                {"id": "porch_light", "title": "Porch light", "score": 81},
                {
                    "id": "laundry_done",
                    "title": "Laundry done",
                    "score": 74,
                    "maybe_there_already": True,
                },
            ],
            "next": {"tool": "spook__list_ideas", "arguments": {"fit": "full"}},
        },
    ]
    assert result.data["credit"] == f"{CREDIT} {CREDIT_ASK}"


async def test_grow_says_the_ideas_not_wanted(
    call: CallTool,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test grow says how many ideas it left out because they are not wanted.

    spook__ignore_idea promises it.
    """
    _ideas(monkeypatch, not_wanted=1)

    result = await call(_NAME, hass_admin_user, group="grow")

    assert [step["unit"] for step in _steps(result)] == ["ideas"]
    assert result.data["left_out"] == [
        {
            "source": "ideas",
            "note": (
                "1 idea that fits this house fully left out: the person said "
                "they do not want it. spook__list_ideas with not_wanted true "
                "shows them."
            ),
        }
    ]


async def test_grow_says_why_when_every_idea_is_not_wanted(
    call: CallTool,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test grow says why it has no ideas when the person said no to all.

    Otherwise that reads as a house nothing fits.
    """
    _ideas(monkeypatch, fitting=False, not_wanted=3)

    result = await call(_NAME, hass_admin_user, group="grow")

    assert _steps(result) == []
    assert result.data["left_out"] == [
        {
            "source": "ideas",
            "note": (
                "3 ideas that fit this house fully left out: the person said "
                "they do not want them. spook__list_ideas with not_wanted true "
                "shows them."
            ),
        }
    ]


async def test_grow_without_ideas_not_wanted_says_nothing_left_out(
    call: CallTool,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test there is no left_out when the person said no to nothing."""
    _ideas(monkeypatch)

    result = await call(_NAME, hass_admin_user, group="grow")

    assert _steps(result)
    assert "left_out" not in result.data


async def test_grow_points_to_more_ideas(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test grow points to spook__list_ideas, and only when grow is answered.

    Grow names only a few ideas. Without the pointer, an agent takes those
    for all there is, and never finds the catalogue.
    """
    for group in (None, "grow"):
        arguments = {} if group is None else {"group": group}
        result = await call(_NAME, hass_admin_user, **arguments)

        assert _steps(result) == []
        assert result.data["more_ideas"] == (
            "For more ideas that fit this house, call spook__list_ideas."
        )

    for group in ("fix", "maintain"):
        result = await call(_NAME, hass_admin_user, group=group)

        assert not result.error
        assert "more_ideas" not in result.data


async def test_no_more_ideas_without_its_tool(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test grow does not point to spook__list_ideas when it is not on offer.

    Like a catalogue that failed to import: the ideas source is skipped,
    and a pointer to a tool the agent does not have only misleads.
    """
    hass.data[DATA_TOOLS] = [
        tool for tool in hass.data[DATA_TOOLS] if tool.name != "spook__list_ideas"
    ]

    result = await call(_NAME, hass_admin_user, group="grow")

    assert not result.error
    assert "ideas" in {row["source"] for row in result.data["skipped"]}
    assert "more_ideas" not in result.data


async def test_what_no_source_reads_is_pointed_to(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test maintain and grow say which tools look where they do not.

    Only for the groups answered, and only for a tool on offer.
    """
    result = await call(_NAME, hass_admin_user)

    assert "spook__organizing_audit" in result.data["what_else"]
    assert "spook__network_devices" in result.data["what_else"]

    result = await call(_NAME, hass_admin_user, group="fix")

    assert "what_else" not in result.data

    hass.data[DATA_TOOLS] = [
        tool for tool in hass.data[DATA_TOOLS] if tool.name != "spook__network_devices"
    ]

    result = await call(_NAME, hass_admin_user, group="grow")

    assert "what_else" not in result.data


async def test_a_failing_source_is_said_and_the_rest_answers(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test a source that fails is listed, without its message, and logged.

    Its message could hold anything, so only its type goes to the model.
    The backup integration that is there but has no manager says why in
    words of its own.
    """
    _failed_integration(hass)
    hass.config.components.add("backup")

    def _broken(_hass: HomeAssistant, _below: int) -> None:
        msg = "secret in a message"
        raise RuntimeError(msg)

    monkeypatch.setattr(house_tools, "async_low_batteries", _broken)

    result = await call(_NAME, hass_admin_user)

    assert [step["unit"] for step in _steps(result)] == ["integrations"]
    assert result.data["could_not_read"] == [
        {
            "source": "backups",
            "tool": "spook__list_backups",
            "reason": "the backup integration is not available right now",
        },
        {
            "source": "batteries",
            "tool": "spook__health",
            "reason": "it failed unexpectedly (RuntimeError); the log has more",
        },
    ]
    assert "secret in a message" not in str(result.data)
    assert "could not read batteries" in caplog.text


async def test_nothing_read_but_failures_says_so(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
) -> None:
    """Test an empty queue with a source that failed is not called all clear."""
    hass.config.components.add("backup")

    result = await call(_NAME, hass_admin_user)

    assert _steps(result) == []
    assert result.data["hint"] == (
        "Nothing to do from what Spook could read, but some sources could not be read."
    )


async def test_an_integration_not_there_is_no_failure(
    call: CallTool,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the sources of integrations that are not loaded are skipped.

    No energy, recorder, backups, updates, Marketplace or conversation here:
    none of them is read, none is said to have failed, and each is said to
    be skipped, with why.
    """
    read: list[str] = []

    def _watched(source: next_steps.Source) -> next_steps.Source:
        async def _async_read(
            hass: HomeAssistant, llm_context: LLMContext
        ) -> list[next_steps.Step]:
            read.append(source.name)
            return await source.read(hass, llm_context)

        return replace(source, read=_async_read)

    monkeypatch.setattr(
        next_steps, "SOURCES", tuple(_watched(source) for source in next_steps.SOURCES)
    )

    result = await call(_NAME, hass_admin_user)

    assert "could_not_read" not in result.data
    assert sorted(read) == [
        "batteries",
        "helper_candidates",
        "ideas",
        "integrations",
        "saved_configuration",
        "spook_repairs",
        "unavailable",
    ]
    skipped = {row["source"]: row["why"] for row in result.data["skipped"]}
    assert set(skipped) == {
        "marketplace",
        "assistants",
        "home_assistant_repairs",
        "statistics",
        "energy_dashboard",
        "backups",
        "updates",
        "energy_gaps",
    }
    assert skipped["backups"] == "the backup integration is not set up"
    assert skipped["home_assistant_repairs"].startswith(
        "Home Assistant does not offer this tool"
    )


async def test_limit_offset_and_next(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a group is cut at the limit, and next says how to read on."""
    _failed_integration(hass)
    _repair(hass, "wake_up", "Wake up")
    _ideas(monkeypatch)
    _helper_candidates(monkeypatch, 1)

    result = await call(_NAME, hass_admin_user, limit=1)

    assert [step["unit"] for step in _steps(result)] == ["integrations", "ideas"]
    assert result.data["totals"] == {"fix": 2, "maintain": 0, "grow": 2}
    assert result.data["next"] == (
        "1 more in fix, 1 more in grow. Ask again with that group and offset 1."
    )

    result = await call(_NAME, hass_admin_user, group="fix", limit=1, offset=1)

    assert [step["unit"] for step in _steps(result)] == ["repairs"]
    assert result.data["totals"] == {"fix": 2}
    assert "next" not in result.data

    result = await call(_NAME, hass_admin_user, group="fix", offset=5)

    assert _steps(result) == []
    assert "past the end" in result.data["hint"]


async def test_group_filter(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a group asked for is the only one read and answered."""
    _failed_integration(hass)
    _updates(hass)

    def _not_read(*_args: Any) -> None:
        pytest.fail("A source of another group was read")

    monkeypatch.setattr(helper_tools, "async_find_candidates", _not_read)

    result = await call(_NAME, hass_admin_user, group="maintain")

    assert [step["group"] for step in _steps(result)] == ["maintain"]
    assert set(result.data["totals"]) == {"maintain"}
    assert result.data["credit"] == SPOOK_CREDIT


async def test_every_next_is_a_real_tool(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test every step names a tool on offer, with arguments it takes.

    Against the tools Spook really registered, so a renamed tool or
    argument breaks this, not a conversation. Home Assistant's own tool is
    checked against what its API hands out.
    """
    _failed_integration(hass)
    _repair(hass, "wake_up", "Wake up")
    _core_repair(hass)
    _home_assistant_api(hass)
    _updates(hass)
    _ideas(monkeypatch)
    _helper_candidates(monkeypatch, 1)
    hass.states.async_set("sensor.gone", "unavailable")

    result = await call(_NAME, hass_admin_user, limit=20)

    tools = {tool.name: tool for tool in async_get_spook_tools(hass)}
    tools[_GetIssuesTool.name] = _GetIssuesTool()
    steps = _steps(result)
    assert [step["unit"] for step in steps] == [
        "integrations",
        "repairs",
        "repairs",
        "entities",
        "updates",
        "ideas",
        "templates",
    ]
    for step in steps:
        tool = tools[step["next"]["tool"]]
        tool.parameters(step["next"]["arguments"])

    # Every source, also those not read here, names a tool Spook has, or
    # Home Assistant's own.
    registered = {tool.name for tool in hass.data[DATA_TOOLS]}
    assert {source.tool for source in next_steps.SOURCES} <= registered | {
        "repairs__get_issues"
    }
    assert _NAME in offered(hass)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class _GetIssuesTool(llm.Tool):
    """Home Assistant's own tool for its repairs, as 2026.12 names it.

    Its arguments as there, so a step that hands it others fails here.
    """

    name = "repairs__get_issues"
    description = "Retrieve active Home Assistant repair issues."
    parameters = vol.Schema(
        {
            vol.Optional("domain"): [str],
            vol.Optional("severity"): vol.In(["critical", "error", "warning"]),
            vol.Optional("include_ignored"): bool,
        }
    )

    async def async_call(
        self,
        _hass: HomeAssistant,
        _tool_input: llm.ToolInput,
        _llm_context: LLMContext,
    ) -> JsonObjectType:
        """Return nothing: only its name and arguments are tested."""
        return {}


# An API does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class _HomeAssistantAPI(llm.API):
    """Home Assistant's administrator API, with its tool for repairs."""

    async def async_get_api_instance(self, llm_context: LLMContext) -> llm.APIInstance:
        """Return the API with the one tool."""
        return llm.APIInstance(
            api=self,
            api_prompt="",
            llm_context=llm_context,
            tools=[_GetIssuesTool()],
        )


def _home_assistant_api(hass: HomeAssistant) -> None:
    """Offer Home Assistant's administrator API, the way 2026.12 does."""
    llm.async_register_api(
        hass,
        _HomeAssistantAPI(
            hass=hass, id="homeassistant", name="Home Assistant", requires_admin=True
        ),
    )


def _core_repair(hass: HomeAssistant) -> None:
    """Raise an issue of an integration, not Spook's."""
    ir.async_create_issue(
        hass,
        "hue",
        "bridge_gone",
        is_fixable=False,
        severity=ir.IssueSeverity.ERROR,
        translation_key="bridge_gone",
    )


async def test_home_assistant_repairs_with_its_tool(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test Home Assistant's own repairs are a step while its tool is on offer.

    Not the ignored ones, and not Spook's, which are steps of their own.
    """
    _core_repair(hass)
    ir.async_create_issue(
        hass,
        "zha",
        "ignored_one",
        is_fixable=False,
        severity=ir.IssueSeverity.ERROR,
        translation_key="ignored_one",
    )
    ir.async_get(hass).async_ignore("zha", "ignored_one", ignore=True)
    _repair(hass, "wake_up", "Wake up")
    _home_assistant_api(hass)

    result = await call(_NAME, hass_admin_user)

    assert _steps(result, "fix")[0] == {
        "group": "fix",
        "fact": "Open Home Assistant repairs of severity error, from: hue",
        "count": 1,
        "unit": "repairs",
        "severity": "error",
        "next": {
            "tool": "repairs__get_issues",
            "arguments": {"severity": "error", "include_ignored": False},
        },
    }
    assert [step["next"]["tool"] for step in _steps(result, "fix")] == [
        "repairs__get_issues",
        "spook__list_ghosts",
    ]


async def test_home_assistant_repairs_without_its_tool(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test Home Assistant's repairs are left out quietly without its tool.

    Before 2026.12 it has no tool for them, and a step must never send a
    model to a tool it lacks.
    """
    _core_repair(hass)

    result = await call(_NAME, hass_admin_user)

    assert _steps(result) == []
    assert "could_not_read" not in result.data
    assert {
        "source": "home_assistant_repairs",
        "tool": "repairs__get_issues",
        "why": (
            "Home Assistant does not offer this tool to this request: its "
            "administrator API has no such tool before 2026.12"
        ),
    } in result.data["skipped"]


async def test_a_source_that_cannot_import_is_said(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a source whose engine no longer imports fails alone.

    Like a part of Home Assistant that moved: the sources reading through
    it are said to have failed, and every other one still answers.
    """
    _failed_integration(hass)
    _updates(hass)
    monkeypatch.setitem(sys.modules, "custom_components.spook.house.tools", None)

    result = await call(_NAME, hass_admin_user)

    units = [step["unit"] for step in _steps(result)]
    assert "updates" in units
    assert "integrations" not in units
    assert {
        row["source"]: row["reason"] for row in result.data["could_not_read"]
    } == dict.fromkeys(
        ("integrations", "unavailable", "batteries"),
        "it failed unexpectedly (ModuleNotFoundError); the log has more",
    )


async def test_unavailable_says_when_it_cannot_tell(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the unavailable step says it can be short when every state is new.

    Every state changing within the day is what a restart does: then how
    long an entity was unavailable cannot be told, and the step says so
    rather than passing a short list off as complete. A day later it can
    tell, and says nothing. With nothing unavailable at all, a restart
    alone makes no step.
    """
    hass.states.async_set("sensor.fine", "21")

    result = await call(_NAME, hass_admin_user)

    assert _steps(result, "fix") == []

    hass.states.async_set("sensor.gone", "unavailable")

    result = await call(_NAME, hass_admin_user)

    (step,) = _steps(result, "fix")
    assert step["count"] == 0
    assert step["next"] == {
        "tool": "spook__health",
        "arguments": {"section": "unavailable"},
    }
    assert "changed within that window" in step["note"]

    freezer.tick(timedelta(hours=25))

    result = await call(_NAME, hass_admin_user)

    (step,) = _steps(result, "fix")
    assert step["count"] == 1
    assert "note" not in step


async def test_a_marketplace_without_its_entry_is_skipped(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a Marketplace that is loaded but not set up is skipped, not failed."""
    hass.config.components.add("marketplace")

    result = await call(_NAME, hass_admin_user)

    assert "could_not_read" not in result.data
    assert {
        "source": "marketplace",
        "tool": "spook__marketplace_warnings",
        "why": "the Marketplace is not set up",
    } in result.data["skipped"]


async def test_unavailable_of_a_failed_integration_is_no_step(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an entity of a failed integration does not bring the restart note.

    That is one step, at the integration, as spook__health counts it too.
    """
    entry = MockConfigEntry(domain="broken", title="Broken hub")
    entry.add_to_hass(hass)
    entry.mock_state(hass, ConfigEntryState.SETUP_RETRY, reason="Hub is offline")
    entity = er.async_get(hass).async_get_or_create(
        "sensor", "broken", "power", config_entry=entry
    )
    hass.states.async_set(entity.entity_id, "unavailable")

    result = await call(_NAME, hass_admin_user)

    assert [step["unit"] for step in _steps(result, "fix")] == ["integrations"]


async def test_unreadable_dashboards_are_said_next_to_the_findings(
    call: CallTool, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test what could not be read is said, and what was read still counts."""
    # A mistake or what is removed is a repair's to report, so upkeep.
    rule = next(rule for rule in RULES if rule.family == "deprecated")

    async def _async_check(_hass: HomeAssistant) -> MigrationCheck:
        return MigrationCheck(
            findings=[{"kind": "automation", "id": "a", "rule": rule.id}],
            unreadable=["broken_dashboard"],
        )

    monkeypatch.setattr(migration_checking, "async_migration_check", _async_check)

    result = await call(_NAME, hass_admin_user)

    assert [step["next"] for step in _steps(result, "maintain")] == [
        {"tool": "spook__migration_check", "arguments": {"rule": rule.id}}
    ]
    assert result.data["could_not_read"] == [
        {
            "source": "saved_configuration",
            "tool": "spook__migration_check",
            "reason": (
                "these dashboards could not be read, so they were not checked: "
                "broken_dashboard"
            ),
        }
    ]


async def test_advice_on_what_is_saved_is_no_step(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test what only advice is about is nothing to do next, and breaks nothing.

    With the real check, not a stand-in: advice has no group of steps, and
    one finding of it used to take every finding of what is saved along.
    """
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "advice",
                    "alias": "Advice",
                    "triggers": [{"trigger": "event", "event_type": "spook_boo"}],
                    "conditions": ["{{ is_state('light.kitchen', 'on') }}"],
                    "actions": [],
                },
                {
                    "id": "old",
                    "alias": "Old",
                    "triggers": [{"trigger": "event", "event_type": "spook_boo"}],
                    "conditions": [
                        "{{ relative_time(states.sensor.outside.last_changed) }}",
                        "{{ is_state('light.kitchen', 'on') }}",
                    ],
                    "actions": [],
                },
            ]
        },
    )
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user)

    assert not result.error, result.data
    assert "saved_configuration" not in [
        row["source"] for row in result.data.get("could_not_read", [])
    ]
    assert [
        step["next"]
        for step in _steps(result)
        if step["next"]["tool"] == "spook__migration_check"
    ] == [
        {
            "tool": "spook__migration_check",
            "arguments": {"rule": "relative_time"},
        }
    ]


async def test_a_rule_a_repair_carries_is_no_step_of_its_own(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test what a repair already reports is not a second step for the linter.

    A numeric state condition no value can meet is an open repair, and a
    step as that. Saying it again as a finding of the linter counts it twice.
    """
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "never",
                    "alias": "Never",
                    "triggers": [{"trigger": "event", "event_type": "spook_boo"}],
                    "conditions": [
                        {
                            "condition": "numeric_state",
                            "entity_id": "sensor.outside",
                            "above": 30,
                            "below": 10,
                        }
                    ],
                    "actions": [],
                },
            ]
        },
    )
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user)

    assert not result.error, result.data
    assert [
        step
        for step in _steps(result)
        if step["next"]["tool"] == "spook__migration_check"
    ] == []


def _batteries(
    monkeypatch: pytest.MonkeyPatch,
    rows: list[tuple[str, str | None, str, Any]],
    unreadable: int = 0,
) -> None:
    """Have these batteries be low: device ID, name, entity ID, level."""

    def _async_low(_hass: HomeAssistant, _below: int) -> house_tools.LowBatteries:
        return house_tools.LowBatteries(
            [
                {
                    "device_id": device_id,
                    "device": name,
                    "entity_id": entity_id,
                    "level": level,
                }
                for device_id, name, entity_id, level in rows
            ],
            devices=len(rows),
            unreadable=unreadable,
        )

    monkeypatch.setattr(house_tools, "async_low_batteries", _async_low)


async def test_batteries_count_devices_not_names(
    call: CallTool, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test two devices of the same name are two, one with two batteries is one."""
    _batteries(
        monkeypatch,
        [
            ("front", "Door sensor", "sensor.front_battery", 5),
            ("back", "Door sensor", "sensor.back_battery", 8),
            ("remote", None, "sensor.remote_battery_1", 10),
            ("remote", None, "sensor.remote_battery_2", 12),
        ],
    )

    result = await call(_NAME, hass_admin_user, group="maintain")

    (step,) = _steps(result)
    assert step["count"] == 3  # noqa: PLR2004
    assert step["fact"] == (
        "Devices with a battery at or below 20%: Door sensor, Door sensor, "
        "sensor.remote_battery_1"
    )


async def test_a_home_battery_is_no_step(
    call: CallTool, hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the battery of the energy dashboard at 5 percent asks for nothing.

    It is run down on purpose. A remote at 5 percent next to it does.
    """
    entry = MockConfigEntry(domain="inverter")
    entry.add_to_hass(hass)

    def battery(name: str) -> str:
        device = dr.async_get(hass).async_get_or_create(
            config_entry_id=entry.entry_id, identifiers={("inverter", name)}, name=name
        )
        level = er.async_get(hass).async_get_or_create(
            "sensor",
            "inverter",
            name,
            device_id=device.id,
            original_device_class="battery",
            unit_of_measurement=PERCENTAGE,
        )
        hass.states.async_set(level.entity_id, "5")
        return device.id

    battery("Remote")
    await async_make_home_battery(hass, battery("Home battery"))

    result = await call(_NAME, hass_admin_user, group="maintain")

    (step,) = _steps(result)
    assert step["fact"] == "Devices with a battery at or below 20%: Remote"


async def test_batteries_without_a_reading_are_said(
    call: CallTool, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test devices whose battery gives no reading are named, not passed over.

    With nothing low, an empty list would read as every battery being
    fine; with something low, the step stays next to the note.
    """
    _batteries(monkeypatch, [], unreadable=2)

    result = await call(_NAME, hass_admin_user, group="maintain")

    assert _steps(result) == []
    (row,) = result.data["could_not_read"]
    assert row["source"] == "batteries"
    assert row["reason"].startswith("2 devices with a battery gave no reading")

    _batteries(monkeypatch, [("front", "Door", "sensor.front_battery", 5)], 1)

    result = await call(_NAME, hass_admin_user, group="maintain")

    (step,) = _steps(result)
    assert step["count"] == 1
    assert [row["source"] for row in result.data["could_not_read"]] == ["batteries"]


@pytest.mark.parametrize(
    ("levels", "fact"),
    [
        (["low", "low"], "Devices that say their battery is low: A, B"),
        (
            [5, "low"],
            (
                "Devices with a battery at or below 20%, or that say their battery "
                "is low: A, B"
            ),
        ),
    ],
)
async def test_batteries_that_say_low_have_no_percentage(
    call: CallTool,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
    levels: list[Any],
    fact: str,
) -> None:
    """Test a device that only says low is not said to be below a percentage."""
    _batteries(
        monkeypatch,
        [
            (name.lower(), name, f"binary_sensor.{name.lower()}", level)
            for name, level in zip(("A", "B"), levels, strict=True)
        ],
    )

    result = await call(_NAME, hass_admin_user, group="maintain")

    (step,) = _steps(result)
    assert step["fact"] == fact
