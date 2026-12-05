"""Tests for the states a dry run assumes instead of the real ones.

Each pins both sides: the answer under the assumption, and the answer the
house gives without it. An assumption that only reached some reads would
give an answer no run could ever give.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.const import EVENT_STATE_CHANGED
from homeassistant.core import StateMachine, callback

from custom_components.spook.dry_run import DryRunError
import pytest

from .conftest import automation, dry_run

if TYPE_CHECKING:
    from homeassistant.core import Event, HomeAssistant

pytestmark = pytest.mark.usefixtures("house")

HALL_ON = {"action": "light.turn_on", "target": {"entity_id": "light.hall"}}


def _is(entity_id: str, state: str) -> dict[str, Any]:
    """Return a state condition."""
    return {"condition": "state", "entity_id": entity_id, "state": state}


async def test_a_condition_reads_the_assumed_state(hass: HomeAssistant) -> None:
    """Test a condition that fails in the house holds under the assumption."""
    config = automation(HALL_ON, conditions=[_is("switch.coffee", "on")])

    real = await dry_run(hass, config)
    assumed = await dry_run(hass, config, assume={"switch.coffee": "on"})

    assert real["ends"] == "condition_failed"
    assert assumed["conditions"]["result"] is True
    assert assumed["conditions"]["checked"][0]["state"] == "on"
    assert assumed["ends"] == "finished"
    assert assumed["assume"] == {"read": ["switch.coffee"], "not_read": []}


async def test_a_template_reads_the_assumed_state(hass: HomeAssistant) -> None:
    """Test every way a template reads a state sees the assumption.

    By name, with is_state and state_attr, and by walking a domain or the
    whole house, which Home Assistant does past `hass.states.get`.
    """
    config = automation(
        {"stop": "Done"},
        variables={
            "door": "{{ states('binary_sensor.door') }}",
            "closed": "{{ is_state('binary_sensor.door', 'off') }}",
            "brightness": "{{ state_attr('light.hall', 'brightness') }}",
            "lit": (
                "{{ states.light | selectattr('state', 'eq', 'on') "
                "| map(attribute='entity_id') | sort }}"
            ),
            "hall": (
                "{{ states | selectattr('entity_id', 'eq', 'light.hall') "
                "| map(attribute='state') | first }}"
            ),
        },
    )
    assume = {
        "binary_sensor.door": "off",
        "light.hall": {"state": "on", "attributes": {"brightness": 99}},
    }

    real = await dry_run(hass, config)
    assumed = await dry_run(hass, config, assume=assume)

    assert real["variables"] == {
        "door": "on",
        "closed": False,
        "brightness": None,
        "lit": ["light.lounge"],
        "hall": "off",
    }
    assert assumed["variables"] == {
        "door": "off",
        "closed": True,
        "brightness": 99,
        "lit": ["light.hall", "light.lounge"],
        "hall": "on",
    }


async def test_a_verdict_judges_the_assumed_state(hass: HomeAssistant) -> None:
    """Test a call that changes the hall now is already done under the assumption.

    The attributes not given stay as they are: the hall still dims.
    """
    real = await dry_run(hass, automation(HALL_ON))
    assumed = await dry_run(
        hass,
        automation(HALL_ON),
        assume={"light.hall": {"state": "on", "attributes": {"brightness": 200}}},
    )

    assert "changes" in real["steps"][0]["entities"]["light.hall"]
    assert real["changes_nothing"] is False
    assert assumed["steps"][0]["entities"] == {"light.hall": "already"}
    assert assumed["changes_nothing"] is True
    assert assumed["assume"]["read"] == ["light.hall"]


@pytest.mark.parametrize(
    ("target", "real_reach", "assumed_reach"),
    [
        ({"entity_id": "group.downstairs"}, ["light.lounge"], ["light.hall"]),
        (
            {"entity_id": "all", "exclude": {"entity_id": "group.downstairs"}},
            ["light.hall", "light.porch"],
            ["light.lounge", "light.porch"],
        ),
    ],
    ids=["aimed_at", "left_out"],
)
async def test_a_target_reads_the_assumed_group_members(
    hass: HomeAssistant,
    target: dict[str, Any],
    real_reach: list[str],
    assumed_reach: list[str],
) -> None:
    """Test the members of a group come from its assumed state.

    Home Assistant reads the members of an old-style group from the state
    of the group, to work out what a call reaches and what it leaves out.
    """
    hass.states.async_set("group.downstairs", "on", {"entity_id": ["light.lounge"]})
    config = automation({"action": "light.turn_on", "target": target})

    real = await dry_run(hass, config)
    assumed = await dry_run(
        hass,
        config,
        assume={
            "group.downstairs": {"attributes": {"entity_id": ["light.hall"]}},
        },
    )

    assert sorted(real["steps"][0]["entities"]) == real_reach
    assert sorted(assumed["steps"][0]["entities"]) == assumed_reach
    assert assumed["assume"] == {"read": ["group.downstairs"], "not_read": []}


async def test_a_change_taints_the_assumed_group(hass: HomeAssistant) -> None:
    """Test a change taints the groups an entity is in by their assumed members.

    The downstairs group holds the lounge, assumed to hold the hall. A call
    on the hall changes the group too, so a later read of the group is
    unknown. Working out which groups hold the hall reads no assumption:
    the coffee machine, assumed and never read, stays not read.
    """
    hass.states.async_set("group.downstairs", "on", {"entity_id": ["light.lounge"]})

    answer = await dry_run(
        hass,
        automation(
            {"action": "light.turn_on", "target": {"entity_id": "group.downstairs"}},
            _is("group.downstairs", "on"),
        ),
        assume={
            "group.downstairs": {"attributes": {"entity_id": ["light.hall"]}},
            "switch.coffee": "on",
        },
    )

    assert "changes" in answer["steps"][0]["entities"]["light.hall"]
    assert answer["ends"] == "cannot_tell"
    assert answer["why"] == "it reads group.downstairs, which action/0 changes"
    assert answer["assume"] == {
        "read": ["group.downstairs"],
        "not_read": ["switch.coffee"],
    }


async def test_an_earlier_change_still_wins(hass: HomeAssistant) -> None:
    """Test an assumption is the state now, not after a step changes it.

    The lounge is on; assumed off, the call turns it on, and a later read
    of it is unknown, not the assumed off.
    """
    answer = await dry_run(
        hass,
        automation(
            {"action": "light.turn_on", "target": {"entity_id": "light.lounge"}},
            _is("light.lounge", "off"),
        ),
        assume={"light.lounge": "off"},
    )

    assert "changes" in answer["steps"][0]["entities"]["light.lounge"]
    assert answer["ends"] == "cannot_tell"
    assert answer["why"] == "it reads light.lounge, which action/0 changes"


async def test_an_entity_without_a_state_is_reported_not_assumed(
    hass: HomeAssistant,
) -> None:
    """Test an assumption for an entity Home Assistant has no state for.

    It is not pretended: a real run finds nothing there, so neither does
    the walk. The answer says so, and which assumptions were never read.
    """
    answer = await dry_run(
        hass,
        automation(HALL_ON, conditions=[_is("binary_sensor.ghost", "on")]),
        assume={"binary_sensor.ghost": "on", "switch.coffee": "on"},
    )

    assert answer["ends"] == "condition_failed"
    assert answer["assume"] == {
        "read": [],
        "not_read": ["switch.coffee"],
        "not_found": ["binary_sensor.ghost"],
    }
    assert any("binary_sensor.ghost" in note for note in answer["notes"])


async def test_the_house_stays_as_it_is(hass: HomeAssistant) -> None:
    """Test assuming changes no state, fires no event, and leaves no stand-in."""
    changes: list[Event] = []

    @callback
    def _record(event: Event) -> None:
        changes.append(event)

    unsubscribe = hass.bus.async_listen(EVENT_STATE_CHANGED, _record)
    before = hass.states.get("light.hall")

    await dry_run(
        hass,
        automation(HALL_ON, conditions=[_is("light.hall", "on")]),
        assume={"light.hall": "on"},
    )
    await hass.async_block_till_done()
    unsubscribe()

    assert isinstance(hass.states, StateMachine)
    assert hass.states.get("light.hall") is before
    assert hass.states.get("light.hall").state == "off"
    assert not changes


@pytest.mark.parametrize(
    ("assume", "message"),
    [
        ({"not an entity": "on"}, "is no entity ID"),
        ({"switch.coffee": True}, "the way Home Assistant writes it"),
        ({"switch.coffee": {"state": "on", "since": "now"}}, "not with since"),
        ({"switch.coffee": {"attributes": "loud"}}, "are no object"),
    ],
)
async def test_what_cannot_be_assumed(
    hass: HomeAssistant, assume: dict[str, Any], message: str
) -> None:
    """Test an assumption that is no state is refused, not guessed at."""
    with pytest.raises(DryRunError, match=message):
        await dry_run(hass, automation(HALL_ON), assume=assume)
