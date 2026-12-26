"""Tests that what an agent is told of a draft and a condition stays the same.

`spook__check_draft` reads the rules of the dry run on what is safe to repeat,
and `spook__test_condition` checks the way the dry run does. The dry run learned
to give its reasons as codes for the editor; an agent must not notice. So their
answers are kept in `same_answers.json`, down to the last word.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import json
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final

import pytest
from tests.dry_run.questions import QUESTIONS

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

_ANSWERS: Final = Path(__file__).with_name("same_answers.json")

# The explanation of each rule, which has tests of its own, and who said it.
_BESIDES: Final = frozenset({"credit", "next", "rules"})

_DOOR: Final = {"condition": "state", "entity_id": "binary_sensor.door", "state": "on"}

CONDITIONS: Final[dict[str, Any]] = {
    "holds": _DOOR,
    "does_not_hold": {**_DOOR, "state": "off"},
    "nobody": {**_DOOR, "entity_id": "binary_sensor.gone"},
    "several": [_DOOR, {**_DOOR, "state": "off"}],
    "holds_others": {"and": [_DOOR, {"not": [_DOOR]}]},
    "a_template": {
        "condition": "template",
        "value_template": "{{ is_state('binary_sensor.door', 'on') }}",
    },
    "a_template_that_fails": {
        "condition": "template",
        "value_template": "{{ states('sensor.gone') | float > 3 }}",
    },
    "disabled": {**_DOOR, "enabled": False},
    "no_condition": {"condition": "state"},
}


@pytest.fixture(autouse=True)
def door(hass: HomeAssistant) -> None:
    """Open the door."""
    hass.states.async_set("binary_sensor.door", "on")


def _kept() -> dict[str, Any]:
    """Return the answers as they always were."""
    return json.loads(_ANSWERS.read_text(encoding="utf-8"))


def _told(result: Any) -> Any:
    """Return what an agent is told, less what is the same in every answer."""
    data = {key: value for key, value in result.data.items() if key not in _BESIDES}
    return json.loads(json.dumps({"error": result.error, "data": data}))


@pytest.mark.parametrize("name", sorted(QUESTIONS))
async def test_a_check_of_a_draft_says_the_same(
    call: CallTool, hass_admin_user: MockUser, name: str
) -> None:
    """Test every draft of the dry run gets the review it always got."""
    question = QUESTIONS[name]
    result = await call(
        "spook__check_draft",
        hass_admin_user,
        kind=question["kind"],
        config=question["config"],
    )

    assert _told(result) == _kept()["drafts"][name]


@pytest.mark.parametrize("name", sorted(CONDITIONS))
async def test_a_condition_says_the_same(
    call: CallTool, hass_admin_user: MockUser, name: str
) -> None:
    """Test every condition gets the answer it always got."""
    result = await call(
        "spook__test_condition", hass_admin_user, condition=CONDITIONS[name]
    )

    assert _told(result) == _kept()["conditions"][name]
