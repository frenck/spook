"""Tests for the spook__best_practices tool.

What the guide says is held in `tests/writing/test_guide.py`. These pin what the
tool hands out of it: where to start when asked for nothing, one topic when
asked for one, and only tools an assistant can really call.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import json
import re
from typing import TYPE_CHECKING

import probatio

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.writing.guide import CARDS, TOPICS
from custom_components.spook.writing.lint_rules import RULES
import pytest

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from pytest_homeassistant.common import MockUser

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__best_practices"

# A tool of Spook, the way the guide names one in a sentence.
_TOOL_NAME = re.compile(r"\bspook__[a-z_]+\b")


def test_a_model_finds_it_by_the_words_it_searches_for(hass: HomeAssistant) -> None:
    """Test the name, title and description say best practices, and for what."""
    tool = next(tool for tool in hass.data[llm_tools.DATA_TOOLS] if tool.name == _NAME)

    assert tool.title == "Best practices for Home Assistant"
    described = tool.description.lower()
    for words in (
        "best practices",
        "how to write",
        "automations",
        "scripts",
        "templates",
        "dashboards",
    ):
        assert words in described, words

    # A skill is what an assistant app has, and Spook ships one too: this is
    # not it.
    assert "skill" not in described
    assert "skill" not in tool.title.lower()


def test_the_prompt_says_when_to_read_it(hass: HomeAssistant) -> None:
    """Test every request carries one sentence that sends a model here first."""
    tool = next(tool for tool in hass.data[llm_tools.DATA_TOOLS] if tool.name == _NAME)

    assert tool.prompt_hint == (
        "Before writing or changing an automation, script, scene, template or "
        "dashboard, read spook__best_practices for that topic."
    )
    assert tool.prompt_hint in llm_tools.build_prompt(
        llm_tools.async_get_spook_tools(hass)
    )


async def test_without_a_topic_where_to_start(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test asked for nothing in particular, the guide says where to start."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert set(result.data) == {"start", "topics", "cards", "next", "credit"}
    assert [row["topic"] for row in result.data["topics"]] == list(TOPICS)
    assert all(row["covers"] for row in result.data["topics"])
    assert [row["card"] for row in result.data["cards"]] == list(CARDS)
    assert all(row["also_called"] for row in result.data["cards"])


async def test_the_start_opens_with_idempotent_or_an_event(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the first thing an assistant reads is the first decision to take."""
    result = await call(_NAME, hass_admin_user)

    start = result.data["start"]
    assert next(iter(start)) == "first"
    assert "idempotent" in start["first"].lower()
    assert "event" in start["first"].lower()

    # The decision has a topic of its own, second only to what an automation is.
    assert TOPICS.index("idempotent") == 1


@pytest.mark.parametrize("topic", TOPICS)
async def test_a_topic_is_served(
    call: CallTool, hass_admin_user: MockUser, topic: str
) -> None:
    """Test each topic comes back whole: what it covers, its lines, its pages."""
    result = await call(_NAME, hass_admin_user, topic=topic)

    assert not result.error
    assert result.data["topic"] == topic
    assert result.data["title"]
    assert result.data["summary"]
    assert result.data["guide"]
    assert result.data["docs"]

    for line in result.data["guide"]:
        assert line["write"]
        assert line["why"]
        assert line["docs"].startswith("https://")

    # What a tool hands out has to survive the trip to the assistant.
    json.dumps(result.data)


async def test_every_rule_is_in_the_guide_of_its_topic(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the tool hands out every rule of the linter, under its own ID."""
    told: dict[str, str] = {}

    for topic in TOPICS:
        result = await call(_NAME, hass_admin_user, topic=topic)
        told |= {
            line["rule"]: line["write"]
            for line in result.data["guide"]
            if "rule" in line
        }

    assert told == {rule.id: rule.instead for rule in RULES}


async def test_a_rule_line_says_what_the_linter_says(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a rule is told with its why, its release and its page."""
    result = await call(_NAME, hass_admin_user, topic="lights")

    rule = next(rule for rule in RULES if rule.id == "light_mireds")
    assert result.data["guide"][-1] == {
        "write": "Use color_temp_kelvin: 2700 (in kelvin).",
        "not": "light.turn_on with color_temp: 370, or kelvin: 2700",
        "why": rule.says,
        "rule": "light_mireds",
        "family": "removed",
        "since": "2026.3",
        "docs": rule.docs,
    }


async def test_an_example_comes_back_as_written(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an example is the YAML itself, line breaks and all."""
    result = await call(_NAME, hass_admin_user, topic="idempotent")

    examples = [line["example"] for line in result.data["guide"] if "example" in line]
    assert len(examples) == 1
    assert examples[0].startswith('alias: "Hallway light"\n')
    assert examples[0].endswith("\n")
    assert (
        '\n  - alias: "Home Assistant started"\n    trigger: homeassistant\n'
        in (examples[0])
    )


async def test_the_guide_only_names_tools_that_exist(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test every tool the guide sends an assistant to is one Spook has."""
    known = {tool.name for tool in hass.data[llm_tools.DATA_TOOLS]}
    named: set[str] = set()

    start = await call(_NAME, hass_admin_user)
    named |= set(_TOOL_NAME.findall(json.dumps(start.data)))

    for topic in TOPICS:
        result = await call(_NAME, hass_admin_user, topic=topic)
        named |= set(result.data["tools"])
        named |= set(_TOOL_NAME.findall(json.dumps(result.data)))

    for card in CARDS:
        result = await call(_NAME, hass_admin_user, card=card)
        named |= set(_TOOL_NAME.findall(json.dumps(result.data)))

    assert named
    assert named <= known, sorted(named - known)


async def test_an_unknown_topic_is_refused(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a topic the guide does not have is refused, not answered empty."""
    with pytest.raises(probatio.Invalid):
        await call(_NAME, hass_admin_user, topic="ghosts")


@pytest.mark.parametrize("card", CARDS)
async def test_a_card_guide_is_served(
    call: CallTool, hass_admin_user: MockUser, card: str
) -> None:
    """Test each card guide comes back whole, and says to check it is there."""
    result = await call(_NAME, hass_admin_user, card=card)

    assert not result.error
    assert result.data["card"] == card
    for key in (
        "title",
        "also_called",
        "summary",
        "repositories",
        "what_it_is_for",
        "stock_first",
        "templates",
        "options",
        "gotchas",
        "check_first",
    ):
        assert result.data[key], key

    # The kind of an example is for the tests: an assistant gets the YAML.
    for example in result.data.get("examples", []):
        assert set(example) == {"about", "yaml"}
        assert example["yaml"].endswith("\n")

    json.dumps(result.data)


async def test_an_example_of_a_card_comes_back_as_written(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a card example is the YAML itself, quotes and all."""
    result = await call(_NAME, hass_admin_user, card="bubble_card")

    (pop_up, *_) = result.data["examples"]
    assert pop_up["yaml"].startswith("type: custom:bubble-card\ncard_type: pop-up\n")
    assert 'hash: "#bedroom"\n' in pop_up["yaml"]


async def test_a_topic_and_a_card_at_once_is_refused(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test one question at a time: a topic, or a card."""
    result = await call(_NAME, hass_admin_user, topic="dashboards", card="mushroom")

    assert result.error
    assert "not both" in str(result.data)


async def test_an_unknown_card_is_refused(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a card the guide has no guide for is refused, not answered empty."""
    with pytest.raises(probatio.Invalid):
        await call(_NAME, hass_admin_user, card="ghost-card")


def test_the_description_names_the_cards(hass: HomeAssistant) -> None:
    """Test a model sees the card guides in the tool, by the names they go by."""
    tool = next(tool for tool in hass.data[llm_tools.DATA_TOOLS] if tool.name == _NAME)

    for card in CARDS:
        assert card in tool.description, card
    assert "Mushroom" in tool.description
    assert "Bubble Card" in tool.description
