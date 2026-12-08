"""Tests for the tools that read and change LLM conversation agents."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any
from unittest.mock import ANY, patch

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.config_entries import ConfigEntryState, ConfigSubentryData
from homeassistant.core import Context
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.assist.tools import pipeline_data
import pytest
from tests.tool_helpers import async_call_tool, async_set_up_spook_tools

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

_LIST = "spook__list_conversation_agents"
_UPDATE = "spook__update_conversation_agent"

_API_KEY = "sk-do-not-show-me"
_DOOR_CODE = "hunter2"
_BUTLER = "01BUTLERBUTLERBUTLERBUTLaa"
_KITCHEN = "01KITCHENKITCHENKITCHENKbb"
_TASKS = "01TASKSTASKSTASKSTASKSTAcc"
_BUTLER_ENTITY = "conversation.butler"
_KITCHEN_ENTITY = "conversation.kitchen"
_COOLER = 0.4


@pytest.fixture(autouse=True)
async def spook_tools(hass: HomeAssistant) -> None:
    """Set up Assist with its APIs, and find Spook's tools."""
    await async_set_up_spook_tools(hass)
    assert await async_setup_component(hass, "llm", {})
    assert await async_setup_component(hass, "assist_pipeline", {})


@pytest.fixture
async def openai(hass: HomeAssistant) -> MockConfigEntry:
    """Return an AI integration with two agents and an AI Task.

    The Butler has a prompt with a door code in it, and Assist plus an API
    that is gone. The Kitchen is on the recommended settings. The Butler is
    the agent of the preferred pipeline.
    """
    entry = MockConfigEntry(
        domain="openai_conversation",
        title="ChatGPT",
        data={"api_key": _API_KEY},
        subentries_data=[
            ConfigSubentryData(
                subentry_id=_BUTLER,
                subentry_type="conversation",
                title="Butler",
                unique_id=None,
                data={
                    "prompt": f"You are a butler. door_password={_DOOR_CODE}",
                    "llm_hass_api": ["assist", "knx"],
                    "recommended": False,
                    "chat_model": "gpt-4o",
                    "temperature": 1.0,
                    "max_tokens": 3000,
                    "web_search": False,
                },
            ),
            ConfigSubentryData(
                subentry_id=_KITCHEN,
                subentry_type="conversation",
                title="Kitchen",
                unique_id=None,
                data={"recommended": True, "llm_hass_api": "assist"},
            ),
            ConfigSubentryData(
                subentry_id=_TASKS,
                subentry_type="ai_task_data",
                title="Tasks",
                unique_id=None,
                data={"recommended": True},
            ),
            ConfigSubentryData(
                subentry_id="01SPEECHSPEECHSPEECHSPEdd",
                subentry_type="tts",
                title="Speech",
                unique_id=None,
                data={"voice": "marin"},
            ),
        ],
    )
    entry.add_to_hass(hass)

    registry = er.async_get(hass)
    for domain, subentry_id, object_id in (
        ("conversation", _BUTLER, "butler"),
        ("conversation", _KITCHEN, "kitchen"),
        ("ai_task", _TASKS, "tasks"),
    ):
        registry.async_get_or_create(
            domain,
            "openai_conversation",
            subentry_id,
            config_entry=entry,
            config_subentry_id=subentry_id,
            suggested_object_id=object_id,
        )

    store = pipeline_data(hass).pipeline_store
    pipeline = await store.async_create_item(
        {
            "conversation_engine": _BUTLER_ENTITY,
            "conversation_language": "en",
            "language": "en",
            "name": "Butler voice",
            "stt_engine": None,
            "stt_language": None,
            "tts_engine": None,
            "tts_language": None,
            "tts_voice": None,
            "wake_word_entity": None,
            "wake_word_id": None,
        }
    )
    store.async_set_preferred_item(pipeline.id)
    return entry


def _agent(result: ToolResult, name: str) -> dict[str, Any]:
    """Return one agent of the list by its name."""
    return next(agent for agent in result.data["agents"] if agent["name"] == name)


async def _as_agent(
    hass: HomeAssistant, user: MockUser, agent_id: str, **tool_args: Any
) -> ToolResult:
    """Call the update tool the way the agent with this entity would."""
    tool = next(
        tool for tool in llm_tools.async_get_spook_tools(hass) if tool.name == _UPDATE
    )
    return await tool.async_call(
        hass,
        ToolInput(tool_name=_UPDATE, tool_args=tool_args),
        LLMContext(
            platform="openai_conversation",
            context=Context(user_id=user.id),
            language="en",
            assistant="conversation",
            device_id=None,
            agent_id=agent_id,
        ),
    )


# Listing.


async def test_the_list_shows_how_each_agent_is_set_up(
    hass: HomeAssistant, hass_admin_user: MockUser, openai: MockConfigEntry
) -> None:
    """Test the model, prompt, APIs, options and pipelines of each agent."""
    result = await async_call_tool(hass, _LIST, hass_admin_user)

    assert not result.error, result.data
    butler = _agent(result, "Butler")
    assert butler["kind"] == "conversation"
    assert butler["entity_id"] == _BUTLER_ENTITY
    assert butler["entry_id"] == openai.entry_id
    assert butler["subentry_id"] == _BUTLER
    assert butler["settings_in"] == "subentry"
    assert butler["model"] == "gpt-4o"
    assert butler["recommended"] is False
    assert butler["prompt"].startswith("You are a butler.")
    assert butler["apis"] == [
        {
            "id": "assist",
            "name": "Device control",
            "registered": True,
            "admin_only": False,
        },
        {"id": "knx", "name": None, "registered": False, "admin_only": None},
    ]
    # A count of tokens is not a secret.
    assert butler["options"] == {
        "temperature": 1.0,
        "max_tokens": 3000,
        "web_search": False,
    }
    assert butler["pipelines"] == [
        {"pipeline_id": ANY, "name": "Butler voice", "preferred": True}
    ]
    assert butler["preferred_pipeline_agent"] is True

    # A selection from before more than one could be made is a list too.
    kitchen = _agent(result, "Kitchen")
    assert [api["id"] for api in kitchen["apis"]] == ["assist"]
    assert kitchen["prompt"] is None
    assert kitchen["pipelines"] == []
    assert kitchen["preferred_pipeline_agent"] is False

    # An AI Task has no prompt and no APIs, and speech is not an agent.
    tasks = _agent(result, "Tasks")
    assert tasks["kind"] == "ai_task"
    assert tasks["entity_id"] == "ai_task.tasks"
    assert "prompt" not in tasks
    assert "apis" not in tasks
    assert {agent["name"] for agent in result.data["agents"]} == {
        "Butler",
        "Kitchen",
        "Tasks",
    }

    # Home Assistant's own agent has nothing to read.
    assert {"entity_id": "conversation.home_assistant", "name": ANY} in (
        result.data["other_agents"]
    )


@pytest.mark.usefixtures("openai")
async def test_the_list_never_shows_a_secret(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the API key of the entry, and a secret inside a prompt, stay out."""
    result = await async_call_tool(hass, _LIST, hass_admin_user)

    written = json.dumps(result.data)
    assert _API_KEY not in written
    assert _DOOR_CODE not in written
    assert "api_key" not in written


async def test_an_agent_kept_in_the_entry_options(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an older integration's agent, read from its options, never its data."""
    entry = MockConfigEntry(
        domain="extended_openai_conversation",
        title="Extended",
        data={"api_key": _API_KEY},
        options={"prompt": "Be brief.", "chat_model": "gpt-4o-mini", "token": "x"},
    )
    entry.add_to_hass(hass)
    er.async_get(hass).async_get_or_create(
        "conversation",
        "extended_openai_conversation",
        "agent",
        config_entry=entry,
        suggested_object_id="extended",
    )

    result = await async_call_tool(hass, _LIST, hass_admin_user)

    extended = _agent(result, "Extended")
    assert extended["settings_in"] == "entry_options"
    assert extended["subentry_id"] is None
    assert extended["model"] == "gpt-4o-mini"
    assert extended["prompt"] == "Be brief."
    assert extended["options"] == {"token": "**REDACTED**"}
    assert _API_KEY not in json.dumps(result.data)


@pytest.mark.usefixtures("openai")
async def test_the_list_without_pipelines(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test pipelines that cannot be read are null, not an empty list."""
    with patch(
        "custom_components.spook.ai.conversation_agents.pipelines",
        side_effect=KeyError("assist_pipeline"),
    ):
        result = await async_call_tool(hass, _LIST, hass_admin_user)

    assert not result.error
    assert _agent(result, "Butler")["pipelines"] is None
    assert _agent(result, "Butler")["preferred_pipeline_agent"] is None
    assert "pipelines_note" in result.data


# Changing.


async def test_a_change_is_previewed_then_made(
    hass: HomeAssistant, hass_admin_user: MockUser, openai: MockConfigEntry
) -> None:
    """Test the preview changes nothing, and its token makes the change."""
    change = {
        "entry_id": openai.entry_id,
        "subentry_id": _BUTLER,
        "llm_hass_api": ["assist"],
        "model": "gpt-5",
        "options": {"temperature": _COOLER, "web_search": None},
    }

    preview = await async_call_tool(hass, _UPDATE, hass_admin_user, **change)

    assert not preview.error, preview.data
    assert preview.data["action"] == "nothing_changed"
    assert preview.data["agent"]["entity_id"] == _BUTLER_ENTITY
    assert preview.data["changes"] == [
        {"setting": "chat_model", "before": "gpt-4o", "after": "gpt-5"},
        {"setting": "llm_hass_api", "before": ["assist", "knx"], "after": ["assist"]},
        {"setting": "temperature", "before": 1.0, "after": _COOLER},
        {"setting": "web_search", "before": False, "after": None},
    ]
    assert openai.subentries[_BUTLER].data["chat_model"] == "gpt-4o"

    with patch.object(hass.config_entries, "async_schedule_reload") as reload:
        result = await async_call_tool(
            hass, _UPDATE, hass_admin_user, **change, confirm=preview.data["confirm"]
        )

    assert not result.error, result.data
    assert result.data["action"] == "updated"
    data = openai.subentries[_BUTLER].data
    assert data["chat_model"] == "gpt-5"
    assert data["llm_hass_api"] == ["assist"]
    assert data["temperature"] == _COOLER
    assert "web_search" not in data
    # The prompt it was not asked to change stays, secret and all.
    assert _DOOR_CODE in data["prompt"]
    # Not loaded, so nothing to reload: it picks it up when it loads.
    assert result.data["reload"] == "not_loaded"
    reload.assert_not_called()


async def test_a_loaded_entry_is_reloaded(
    hass: HomeAssistant, hass_admin_user: MockUser, openai: MockConfigEntry
) -> None:
    """Test an entry without an update listener of its own is reloaded."""
    openai.mock_state(hass, ConfigEntryState.LOADED)
    change = {
        "entry_id": openai.entry_id,
        "subentry_id": _BUTLER,
        "prompt": "You are a pirate butler.",
    }
    preview = await async_call_tool(hass, _UPDATE, hass_admin_user, **change)

    with patch.object(hass.config_entries, "async_schedule_reload") as reload:
        result = await async_call_tool(
            hass, _UPDATE, hass_admin_user, **change, confirm=preview.data["confirm"]
        )

    assert result.data["reload"] == "reloading"
    reload.assert_called_once_with(openai.entry_id)
    assert openai.subentries[_BUTLER].data["prompt"] == "You are a pirate butler."

    # Mocked loaded only: nothing is there to unload when the test ends.
    openai.mock_state(hass, ConfigEntryState.NOT_LOADED)


async def test_an_integration_that_reloads_itself_is_left_to_it(
    hass: HomeAssistant, hass_admin_user: MockUser, openai: MockConfigEntry
) -> None:
    """Test an entry with an update listener reloads itself, as after its form."""
    heard: list[str] = []

    async def _listener(_hass: HomeAssistant, entry: MockConfigEntry) -> None:
        heard.append(entry.subentries[_BUTLER].data["chat_model"])

    openai.add_update_listener(_listener)
    openai.mock_state(hass, ConfigEntryState.LOADED)
    change = {"entry_id": openai.entry_id, "subentry_id": _BUTLER, "model": "gpt-5"}
    preview = await async_call_tool(hass, _UPDATE, hass_admin_user, **change)

    with patch.object(hass.config_entries, "async_schedule_reload") as reload:
        result = await async_call_tool(
            hass, _UPDATE, hass_admin_user, **change, confirm=preview.data["confirm"]
        )
        await hass.async_block_till_done()

    assert result.data["reload"] == "by_integration"
    reload.assert_not_called()
    assert heard == ["gpt-5"]

    # Mocked loaded only: nothing is there to unload when the test ends.
    openai.mock_state(hass, ConfigEntryState.NOT_LOADED)


async def test_an_empty_selection_leaves_no_apis(
    hass: HomeAssistant, hass_admin_user: MockUser, openai: MockConfigEntry
) -> None:
    """Test no APIs is no key at all, the way the form stores it."""
    change = {"entry_id": openai.entry_id, "subentry_id": _BUTLER, "llm_hass_api": []}
    preview = await async_call_tool(hass, _UPDATE, hass_admin_user, **change)
    await async_call_tool(
        hass, _UPDATE, hass_admin_user, **change, confirm=preview.data["confirm"]
    )

    assert "llm_hass_api" not in openai.subentries[_BUTLER].data


async def test_the_same_settings_change_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser, openai: MockConfigEntry
) -> None:
    """Test a change to what it has already asks for no confirm."""
    result = await async_call_tool(
        hass,
        _UPDATE,
        hass_admin_user,
        entry_id=openai.entry_id,
        subentry_id=_BUTLER,
        model="gpt-4o",
    )

    assert result.data["action"] == "nothing_to_change"
    assert "confirm" not in result.data


async def test_a_token_of_another_change_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, openai: MockConfigEntry
) -> None:
    """Test the confirm token only fits the change that was previewed."""
    base = {"entry_id": openai.entry_id, "subentry_id": _BUTLER}
    preview = await async_call_tool(hass, _UPDATE, hass_admin_user, **base, model="a")

    result = await async_call_tool(
        hass,
        _UPDATE,
        hass_admin_user,
        **base,
        model="b",
        confirm=preview.data["confirm"],
    )

    assert result.error
    assert "not what the preview" in result.data["error"]
    assert openai.subentries[_BUTLER].data["chat_model"] == "gpt-4o"


@pytest.mark.parametrize(
    ("change", "refusal"),
    [
        (
            {"subentry_id": _BUTLER, "llm_hass_api": ["assist", "nope"]},
            "no LLM API nope",
        ),
        ({"subentry_id": _BUTLER, "prompt": "Hello {{ name"}, "does not read"),
        ({"subentry_id": _BUTLER, "options": {"banana": 1}}, "no setting banana"),
        ({"subentry_id": _BUTLER, "options": {"temperature": "hot"}}, "takes a number"),
        (
            {"subentry_id": _BUTLER, "options": {"api_key": "sk-new"}},
            "looks like a secret",
        ),
        ({"subentry_id": _BUTLER, "options": {"prompt": "Hi"}}, "its own argument"),
        (
            {
                "subentry_id": _BUTLER,
                "prompt": "You are a butler. door_password=**REDACTED**",
            },
            "where Spook hid a secret",
        ),
        ({"subentry_id": _TASKS, "prompt": "Hi"}, "AI Task, which has no prompt"),
        ({"subentry_id": _KITCHEN, "model": "gpt-5"}, "recommended settings"),
        (
            {"subentry_id": "01SPEECHSPEECHSPEECHSPEdd", "model": "x"},
            "not a conversation agent",
        ),
        ({"subentry_id": "nope:1234", "model": "x"}, "has no subentry"),
    ],
)
async def test_a_change_the_form_would_not_take_is_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    openai: MockConfigEntry,
    change: dict[str, Any],
    refusal: str,
) -> None:
    """Test what the integration's own form would refuse, Spook refuses too."""
    before = {key: dict(sub.data) for key, sub in openai.subentries.items()}

    result = await async_call_tool(
        hass,
        _UPDATE,
        hass_admin_user,
        entry_id=openai.entry_id,
        **change,
    )

    assert result.error
    assert refusal in result.data["error"]
    assert "Nothing was changed" in result.data["error"]
    assert {key: dict(sub.data) for key, sub in openai.subentries.items()} == before


async def test_recommended_off_takes_the_model_along(
    hass: HomeAssistant, hass_admin_user: MockUser, openai: MockConfigEntry
) -> None:
    """Test a setting another agent of the integration has, on one that has not.

    The Kitchen never stored a temperature, the Butler did, so the setting
    is known, and a number.
    """
    change = {
        "entry_id": openai.entry_id,
        "subentry_id": _KITCHEN,
        "model": "gpt-5",
        "options": {"recommended": False, "temperature": 0.2},
    }

    preview = await async_call_tool(hass, _UPDATE, hass_admin_user, **change)

    assert not preview.error, preview.data
    assert [row["setting"] for row in preview.data["changes"]] == [
        "chat_model",
        "recommended",
        "temperature",
    ]


async def test_the_agent_running_the_conversation_is_left_alone(
    hass: HomeAssistant, hass_admin_user: MockUser, openai: MockConfigEntry
) -> None:
    """Test the agent asking cannot change itself, and can change another."""
    change = {"entry_id": openai.entry_id, "subentry_id": _BUTLER, "model": "gpt-5"}

    itself = await _as_agent(hass, hass_admin_user, _BUTLER_ENTITY, **change)
    other = await _as_agent(hass, hass_admin_user, _KITCHEN_ENTITY, **change)

    assert itself.error
    assert "running this conversation" in itself.data["error"]
    assert not other.error, other.data
    assert other.data["action"] == "nothing_changed"


async def test_only_an_administrator_changes_an_agent(
    hass: HomeAssistant, hass_read_only_user: MockUser, openai: MockConfigEntry
) -> None:
    """Test a user who is not an administrator is refused."""
    result = await async_call_tool(
        hass,
        _UPDATE,
        hass_read_only_user,
        entry_id=openai.entry_id,
        subentry_id=_BUTLER,
        model="gpt-5",
    )

    assert result.error
    assert openai.subentries[_BUTLER].data["chat_model"] == "gpt-4o"


async def test_a_secret_hidden_inside_an_object_is_never_written_back(
    hass: HomeAssistant, hass_admin_user: MockUser, openai: MockConfigEntry
) -> None:
    """Test an object handed back with the mark of a hidden secret is refused.

    The list hides the key inside it. Writing the object back as shown
    would put the mark over the real key.
    """
    butler = openai.subentries[_BUTLER]
    hass.config_entries.async_update_subentry(
        openai,
        butler,
        data={**butler.data, "search": {"api_key": _API_KEY, "timeout": 10}},
    )
    listed = await async_call_tool(hass, _LIST, hass_admin_user)
    shown = _agent(listed, "Butler")["options"]["search"]
    assert shown == {"api_key": "**REDACTED**", "timeout": 10}

    result = await async_call_tool(
        hass,
        _UPDATE,
        hass_admin_user,
        entry_id=openai.entry_id,
        subentry_id=_BUTLER,
        options={"search": {**shown, "timeout": 20}},
    )

    assert result.error
    assert "where Spook hid a secret" in result.data["error"]
    assert openai.subentries[_BUTLER].data["search"]["api_key"] == _API_KEY

    # Without the mark, an object is taken like any other setting.
    result = await async_call_tool(
        hass,
        _UPDATE,
        hass_admin_user,
        entry_id=openai.entry_id,
        subentry_id=_BUTLER,
        options={"search": {"timeout": 20}},
    )
    assert not result.error, result.data


async def test_a_model_is_text_also_when_no_agent_stores_one(
    hass: HomeAssistant, hass_admin_user: MockUser, openai: MockConfigEntry
) -> None:
    """Test a model given as a number is refused with nothing to tell by.

    The integration's default agent stores no model, so no agent may have
    one to compare with. The integration calls the model with text.
    """
    butler = openai.subentries[_BUTLER]
    hass.config_entries.async_update_subentry(
        openai,
        butler,
        data={key: value for key, value in butler.data.items() if key != "chat_model"},
    )

    with patch(
        "custom_components.spook.ai.conversation_agents._integration_setting_keys",
        return_value={"chat_model"},
    ):
        result = await async_call_tool(
            hass,
            _UPDATE,
            hass_admin_user,
            entry_id=openai.entry_id,
            subentry_id=_KITCHEN,
            options={"recommended": False, "chat_model": 5},
        )

    assert result.error
    assert "chat_model takes a text, not a number" in result.data["error"]
    assert "chat_model" not in openai.subentries[_KITCHEN].data
