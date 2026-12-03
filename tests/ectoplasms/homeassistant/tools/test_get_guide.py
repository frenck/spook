"""Tests for the spook__get_guide tool.

The guide is made from the linter's rules. These pin that it says what
the rules say, so the two cannot drift apart.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

import probatio

from custom_components.spook.lint_rules import RULES, TOPICS
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__get_guide"


async def test_without_a_topic_the_topics(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test asked for nothing in particular, the guide lists its topics."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["topics"] == list(TOPICS)
    assert "actions" in TOPICS
    assert "templates" in TOPICS


async def test_every_rule_is_in_the_guide_of_its_topic(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test each topic says what its rules say, and every rule is in one."""
    seen: list[str] = []

    for topic in TOPICS:
        result = await call(_NAME, hass_admin_user, topic=topic)
        assert result.data["topic"] == topic
        seen.extend(line["write"] for line in result.data["guide"])

    assert seen
    assert sorted(seen) == sorted(rule.instead for rule in RULES)


async def test_a_guide_line_carries_the_why_and_the_release(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a line says what not to write, why, and since when, if known."""
    result = await call(_NAME, hass_admin_user, topic="lights")

    assert result.data["guide"] == [
        {
            "write": "Use color_temp_kelvin: 2700 (in kelvin).",
            "not": "light.turn_on with color_temp: 370, or kelvin: 2700",
            "why": next(rule.says for rule in RULES if rule.id == "light_mireds"),
            "family": "removed",
            "since": "2026.3",
        }
    ]


async def test_an_unknown_topic_is_refused(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a topic the guide does not have is refused, not answered empty."""
    with pytest.raises(probatio.Invalid):
        await call(_NAME, hass_admin_user, topic="ghosts")
