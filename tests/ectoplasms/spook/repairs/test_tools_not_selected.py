"""Tests for the repair about assistants without Spook's tools."""

# pylint: disable=protected-access,wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from datetime import timedelta

from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    async_fire_time_changed,
    mock_config_flow,
    mock_integration,
    mock_platform,
)

from homeassistant.config_entries import ConfigEntryDisabler, ConfigFlow
from homeassistant.loader import async_get_integration
from homeassistant.setup import async_setup_component

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.spook.repairs.tools_not_selected import (
    SpookRepair,
)
import pytest
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant
    from homeassistant.helpers import issue_registry as ir

_REPAIR = "spook_tools_not_selected"


@pytest.fixture(autouse=True)
async def spook_api(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Offer Spook's API, the way setting Spook up does.

    Returns what takes it away again. The API goes with the test's Home
    Assistant either way.
    """
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(hass, "repairs", {})
    hass.config.components.add(DOMAIN)
    return await llm_tools.async_setup_spook_api(hass)


def _mcp_server(hass: HomeAssistant, **data: Any) -> MockConfigEntry:
    """Add an MCP server, with what it keeps in its data.

    Titled after the APIs it serves, the way the MCP server titles its entry.
    """
    entry = MockConfigEntry(
        domain="mcp_server",
        title="Home Assistant",
        data={"all_llm_apis": False, "require_admin": True, **data},
    )
    entry.add_to_hass(hass)
    return entry


def _ai_integration(hass: HomeAssistant, *agents: tuple[str, Any]) -> MockConfigEntry:
    """Add an AI integration, with a conversation agent per name and selection."""
    entry = MockConfigEntry(
        domain="openai_conversation",
        title="OpenAI",
        subentries_data=[
            {
                "subentry_id": f"agent{number}",
                "subentry_type": "conversation",
                "title": name,
                "data": {"llm_hass_api": selected},
                "unique_id": None,
            }
            for number, (name, selected) in enumerate(agents)
        ],
    )
    entry.add_to_hass(hass)
    return entry


async def _inspect(hass: HomeAssistant) -> None:
    """Run one inspection, cleanup included."""
    await SpookRepair(hass)._async_inspect_with_cleanup()  # noqa: SLF001


async def test_an_agent_with_only_the_administrator_api_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test an agent that had Spook's tools through the administrator API.

    Named by the agent, not only by the integration it comes with: one
    integration holds several.
    """
    entry = _ai_integration(
        hass,
        ("Butler", ["assist", "homeassistant"]),
        ("Kitchen", ["assist"]),
    )

    await _inspect(hass)

    issue = async_issue_about(issue_registry, f"{_REPAIR}_{entry.entry_id}")
    assert issue
    assert issue.translation_placeholders["name"] == "OpenAI"
    assert issue.translation_placeholders["assistants"] == "- Butler"
    assert issue.translation_placeholders["edit"] == (
        "/config/integrations/integration/openai_conversation"
    )


@pytest.mark.parametrize(
    "selected",
    [
        ["homeassistant"],
        # Entries made before more than one API could be selected.
        "homeassistant",
    ],
)
async def test_an_mcp_server_with_only_the_administrator_api_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, selected: Any
) -> None:
    """Test the MCP server, which keeps its selection on the entry itself.

    Named after the integration, not after its entry: that one is titled
    after the APIs it serves, and would say "Home Assistant".
    """
    await async_get_integration(hass, "mcp_server")
    entry = _mcp_server(hass, llm_hass_api=selected)

    await _inspect(hass)

    issue = async_issue_about(issue_registry, f"{_REPAIR}_{entry.entry_id}")
    assert issue
    assert issue.translation_placeholders["name"] == "Model Context Protocol"
    assert issue.translation_placeholders["assistants"] == "- Model Context Protocol"


async def test_a_selection_in_the_options_is_read_too(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test an integration that keeps the selection in its options."""
    entry = MockConfigEntry(
        domain="extended_openai_conversation",
        title="Extended",
        options={"llm_hass_api": "homeassistant"},
    )
    entry.add_to_hass(hass)

    await _inspect(hass)

    assert async_issue_about(issue_registry, f"{_REPAIR}_{entry.entry_id}")


@pytest.mark.parametrize(
    "selected",
    [
        ["homeassistant", "spook"],
        ["spook"],
        ["assist"],
        [],
        None,
    ],
)
async def test_what_never_lost_the_tools_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, selected: Any
) -> None:
    """Test only the administrator API without Spook's raises anything.

    Whoever never selected the administrator API never had Spook's tools,
    and is not told about them now.
    """
    entry = _ai_integration(hass, ("Butler", selected))

    await _inspect(hass)

    assert not async_issue_about(issue_registry, f"{_REPAIR}_{entry.entry_id}")


async def test_an_mcp_server_serving_every_api_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test an MCP server serving all APIs, whatever its old selection says."""
    entry = _mcp_server(hass, all_llm_apis=True, llm_hass_api=["homeassistant"])

    await _inspect(hass)

    assert not async_issue_about(issue_registry, f"{_REPAIR}_{entry.entry_id}")


async def test_a_disabled_entry_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test an integration nobody uses right now hands nobody any tools."""
    entry = _mcp_server(hass, llm_hass_api=["homeassistant"])
    await hass.config_entries.async_set_disabled_by(
        entry.entry_id, ConfigEntryDisabler.USER
    )

    await _inspect(hass)

    assert not async_issue_about(issue_registry, f"{_REPAIR}_{entry.entry_id}")


async def test_nothing_is_reported_without_spook_api(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, spook_api: CALLBACK_TYPE
) -> None:
    """Test a Home Assistant that cannot hold Spook's API is not told to pick it."""
    entry = _mcp_server(hass, llm_hass_api=["homeassistant"])
    spook_api()

    await _inspect(hass)

    assert not async_issue_about(issue_registry, f"{_REPAIR}_{entry.entry_id}")


async def test_selecting_spook_takes_the_issue_down(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the issue goes once Spook's API is selected next to it."""
    entry = _mcp_server(hass, llm_hass_api=["homeassistant"])
    await _inspect(hass)
    assert async_issue_about(issue_registry, f"{_REPAIR}_{entry.entry_id}")

    hass.config_entries.async_update_entry(
        entry, data={**entry.data, "llm_hass_api": ["homeassistant", "spook"]}
    )
    await _inspect(hass)

    assert not async_issue_about(issue_registry, f"{_REPAIR}_{entry.entry_id}")


async def _async_let_the_debouncer_go(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Move past the cooldown of the repair's debouncer, and let it look."""
    freezer.tick(timedelta(seconds=5))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


async def test_selecting_spook_in_the_options_is_noticed(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the repair looks again when the selection changes, by itself.

    The way the MCP server's options do it: the selection goes into the
    entry's data, which a look is not told about, and the entry reloads.
    """

    async def _async_nothing_to_do(*_: Any) -> None:
        """Set the entry up or unload it, with nothing to do either way."""

    mock_integration(
        hass,
        MockModule(
            "mock_mcp",
            async_setup_entry=_async_nothing_to_do,
            async_unload_entry=_async_nothing_to_do,
        ),
    )
    mock_platform(hass, "mock_mcp.config_flow")

    class _Flow(ConfigFlow, domain="mock_mcp"):
        """A config flow that does nothing."""

    with mock_config_flow("mock_mcp", _Flow):
        entry = MockConfigEntry(
            domain="mock_mcp", data={"llm_hass_api": ["homeassistant"]}
        )
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)

        repair = SpookRepair(hass)
        await repair.async_activate()
        await _async_let_the_debouncer_go(hass, freezer)
        assert async_issue_about(issue_registry, f"{_REPAIR}_{entry.entry_id}")

        hass.config_entries.async_update_entry(
            entry, data={"llm_hass_api": ["homeassistant", "spook"]}
        )
        assert await hass.config_entries.async_reload(entry.entry_id)
        await _async_let_the_debouncer_go(hass, freezer)

        assert not async_issue_about(issue_registry, f"{_REPAIR}_{entry.entry_id}")
        await repair.async_deactivate()
