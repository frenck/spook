"""Tests for the spook__check_template tool.

What is found, and where, is held in `tests/writing/test_template_checking.py`.
These pin what the tool hands out, and that agents find it.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.writing.guide import async_guide

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from pytest_homeassistant.common import MockUser

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__check_template"


def test_a_model_finds_it_by_the_words_it_searches_for(hass: HomeAssistant) -> None:
    """Test the description carries the words people ask with."""
    tool = next(tool for tool in hass.data[llm_tools.DATA_TOOLS] if tool.name == _NAME)

    described = tool.description.lower()
    for words in ("check", "template", "jinja", "validate", "debug", "lint"):
        assert words in described, words
    assert tool.annotations.read_only


async def test_the_guide_offers_it(hass: HomeAssistant) -> None:
    """Test the templates topic of the guide offers the tool."""
    guide = await async_guide(hass)

    assert _NAME in guide.topics["templates"].tools


async def test_says_what_is_wrong_and_where(
    call: CallTool, hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test each finding names what was written, on which line, and what it means."""
    hass.states.async_set("sensor.temperature", "21")

    result = await call(
        _NAME,
        hass_admin_user,
        templates=[
            "{{ states('sensor.temperature') }}",
            "{% set x = 1 %}\n{{ states('sensor.gone') ~ state('sensor.x') }}",
        ],
    )

    assert not result.error, result.data
    assert result.data["templates"][0] == {"clean": True, "findings": []}
    assert result.data["templates"][1] == {
        "clean": False,
        "findings": [
            {
                "kind": "unknown_entity",
                "severity": "warning",
                "written": "sensor.gone",
                "line": 2,
                "entity_id": "sensor.gone",
            },
            {
                "kind": "unknown_function",
                "severity": "error",
                "written": "state",
                "line": 2,
                "name": "state",
            },
        ],
    }
    assert set(result.data["kinds"]) == {"unknown_entity", "unknown_function"}


async def test_judges_a_condition_by_its_role(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a template that can never pass is only said to, given the role."""
    template = "{{ 'on' }}"

    plain = await call(_NAME, hass_admin_user, templates=[template])
    condition = await call(
        _NAME, hass_admin_user, templates=[template], role="condition"
    )

    assert plain.data["templates"][0]["clean"]
    assert [
        finding["kind"] for finding in condition.data["templates"][0]["findings"]
    ] == ["never_true"]


async def test_says_a_trigger_never_fires(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a trigger always true is said to never fire, not to never pass."""
    result = await call(
        _NAME, hass_admin_user, templates=["{{ true }}"], role="trigger"
    )

    [finding] = result.data["templates"][0]["findings"]
    assert finding["kind"] == "never_fires"
    assert "never_fires" in result.data["kinds"]


async def test_says_a_template_that_does_not_parse_is_not_clean(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a template Jinja cannot read is a syntax error, never clean."""
    result = await call(_NAME, hass_admin_user, templates=["{{ states('sensor.x')"])

    [answer] = result.data["templates"]
    assert not answer["clean"]
    [finding] = answer["findings"]
    assert finding["kind"] == "syntax_error"
    assert finding["severity"] == "error"
    assert finding["error"].startswith("line 1:")
    assert "syntax_error" in result.data["kinds"]


async def test_says_where_after_whitespace_in_front(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test whitespace in front of a template does not shift what was written."""
    result = await call(
        _NAME, hass_admin_user, templates=["\n  {{ states('sensor.gone') }}"]
    )

    [finding] = result.data["templates"][0]["findings"]
    assert finding["written"] == "sensor.gone"
    assert finding["line"] == 2  # noqa: PLR2004
