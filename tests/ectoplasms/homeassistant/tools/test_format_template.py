"""Tests for the spook__format_template tool.

How a template is formatted is held in `tests/templates/test_formatting.py`.
These pin what the tool hands out, and that agents are told to use it.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.writing.guide import TOPICS, async_guide

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from pytest_homeassistant.common import MockUser

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__format_template"


def test_a_model_finds_it_by_the_words_it_searches_for(hass: HomeAssistant) -> None:
    """Test the description carries the words people ask with."""
    tool = next(tool for tool in hass.data[llm_tools.DATA_TOOLS] if tool.name == _NAME)

    described = tool.description.lower()
    for words in ("format", "template", "jinja", "tidy", "readable", "pretty print"):
        assert words in described, words
    assert tool.annotations.read_only


def test_every_request_says_to_use_it(hass: HomeAssistant) -> None:
    """Test the prompt that goes with every request sends every template here."""
    prompt = llm_tools.build_prompt(llm_tools.async_get_spook_tools(hass))

    assert (
        "Every template you write or change goes through spook__format_template "
        "before you show or save it" in prompt
    )


async def test_the_guide_says_to_use_it(hass: HomeAssistant) -> None:
    """Test the templates topic of the guide says it, and offers the tool."""
    guide = await async_guide(hass)
    topic = guide.topics["templates"]

    assert "templates" in TOPICS
    assert _NAME in topic.tools
    assert any(_NAME in line.get("write", "") for line in topic.lines)


async def test_formats_every_template_given(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test each template comes back formatted, or as it was when it already is."""
    result = await call(
        _NAME,
        hass_admin_user,
        templates=[
            "{{states('sun.sun')|upper}}",
            "{{ states('sun.sun') }}",
            (
                "{{ states.light | selectattr('state', 'eq', 'on')"
                " | map(attribute='entity_id') | list | count }}"
            ),
        ],
    )

    assert not result.error, result.data
    assert result.data["templates"] == [
        {"formatted": "{{ states('sun.sun') | upper }}", "changed": True},
        {"formatted": "{{ states('sun.sun') }}", "changed": False},
        {
            "formatted": (
                "{{\n"
                "  states.light\n"
                "    | selectattr('state', 'eq', 'on')\n"
                "    | map(attribute='entity_id')\n"
                "    | list\n"
                "    | count\n"
                "}}"
            ),
            "changed": True,
        },
    ]
    assert "| block" in result.data["yaml"]


async def test_a_template_that_does_not_parse_says_why(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a broken template comes back as it was, with Home Assistant's reason."""
    result = await call(_NAME, hass_admin_user, templates=["{{ states('sun.sun' }}"])

    assert not result.error, result.data
    (answer,) = result.data["templates"]
    assert answer["formatted"] == "{{ states('sun.sun' }}"
    assert answer["changed"] is False
    assert answer["error"].startswith("line 1: ")
