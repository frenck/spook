"""Tests for what a run opens, unlocks or arms, or may."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

import pytest

from homeassistant.core import State
from homeassistant.helpers import (
    area_registry as ar,
    entity_registry as er,
)
from pytest_homeassistant.common import async_mock_service

from custom_components.spook.dry_run.doors import door
from custom_components.spook.dry_run.editor import Question, async_editor_dry_run

from .conftest import automation

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("house")

# More than an answer tells of any other kind.
LOCKS: Final = 300
UNLOCK: Final = {"action": "lock.unlock", "target": {"entity_id": "lock.front"}}
HALL: Final = {"action": "light.turn_on", "target": {"entity_id": "light.hall"}}
DOOR_OPEN: Final = {
    "condition": "state",
    "entity_id": "binary_sensor.door",
    "state": "on",
}


@pytest.fixture(autouse=True)
def _what_opens(hass: HomeAssistant) -> None:
    """Add a lock, a garage door, a blind, and what holds them."""
    hass.states.async_set("lock.front", "locked")
    hass.states.async_set("cover.garage", "closed", {"device_class": "garage"})
    hass.states.async_set("cover.blind", "open", {"device_class": "blind"})
    hass.states.async_set("cover.all", "open", {"entity_id": ["cover.garage"]})
    hass.states.async_set("scene.leave", "unknown", {"entity_id": ["lock.front"]})
    hass.states.async_set("scene.hue", "unknown")
    hass.states.async_set("script.leave", "off")
    for domain, action in (
        ("lock", "unlock"),
        ("cover", "open_cover"),
        ("valve", "open_valve"),
        ("scene", "turn_on"),
        ("script", "leave"),
    ):
        async_mock_service(hass, domain, action)


async def _run(hass: HomeAssistant, *steps: Any, **more: Any) -> dict[str, Any]:
    """Return the walk of these steps."""
    answer = await async_editor_dry_run(
        hass, Question(kind="automation", config=automation(*steps), **more)
    )
    return answer["run"]


def _names(found: list[dict[str, Any]]) -> list[Any]:
    """Return what was found, short."""
    return [
        (each["step"], each.get("entity_id", "any"), each.get("through"))
        for each in found
    ]


@pytest.mark.parametrize(
    ("entity_id", "device_class", "what"),
    [
        ("lock.front", None, "lock"),
        ("alarm_control_panel.home", None, "alarm"),
        ("valve.garden", "water", "valve"),
        ("cover.x", "door", "door"),
        ("cover.x", "garage", "garage"),
        ("cover.x", "gate", "gate"),
        # It says nothing of itself, so it can be any of them.
        ("cover.x", None, "cover"),
        ("cover.x", "blind", None),
        ("light.hall", None, None),
        ("binary_sensor.door", "door", None),
    ],
)
def test_what_an_entity_opens(
    entity_id: str, device_class: str | None, what: str | None
) -> None:
    """Test it goes by the domain and the device class."""
    attributes = {} if device_class is None else {"device_class": device_class}

    assert door(State(entity_id, "on", attributes)) == what
    assert door(None) is None


async def test_what_the_run_reaches(hass: HomeAssistant) -> None:
    """Test what it surely reaches, with what the call does to it."""
    run = await _run(
        hass,
        HALL,
        UNLOCK,
        {"action": "cover.open_cover", "target": {"entity_id": "cover.blind"}},
        # Not there, so not reached.
        {"action": "lock.unlock", "target": {"entity_id": "lock.back"}},
    )

    assert _names(run["doors"]) == [("action/1", "lock.front", None)]
    assert run["doors"][0]["door"] == "lock"
    assert run["doors"][0]["action"] == "lock.unlock"
    assert run["doors"][0]["verdict"]["is"] == "unknown"
    assert run["may_reach"] == []


async def test_one_behind_a_group_or_an_area(hass: HomeAssistant) -> None:
    """Test a lock nobody named is found all the same."""
    area = ar.async_get(hass).async_create("Porch")
    registry = er.async_get(hass)
    lock = registry.async_get_or_create("lock", "test", "1", suggested_object_id="in")
    registry.async_update_entity(lock.entity_id, area_id=area.id)
    hass.states.async_set(lock.entity_id, "locked")

    run = await _run(
        hass,
        {"action": "cover.open_cover", "target": {"entity_id": "cover.all"}},
        {"action": "lock.unlock", "target": {"area_id": area.id}},
    )

    assert _names(run["doors"]) == [
        ("action/0", "cover.all", None),
        ("action/0", "cover.garage", "cover.all"),
        ("action/1", lock.entity_id, None),
    ]


@pytest.mark.parametrize(
    ("step", "found"),
    [
        # What it aims at is not known.
        (
            {"action": "lock.unlock", "target": {"entity_id": "{{ trigger.lock }}"}},
            [("action/0", "any", None)],
        ),
        ({"action": "{{ trigger.do }}"}, [("action/0", "any", None)]),
        # A light it does not know is no lock.
        (
            {"action": "light.turn_on", "target": {"entity_id": "{{ trigger.x }}"}},
            [],
        ),
        # It starts something else, that says what it does or does not.
        ({"scene": "scene.leave"}, [("action/0", "lock.front", "scene.leave")]),
        (
            {"action": "scene.turn_on", "target": {"entity_id": "scene.leave"}},
            [("action/0", "lock.front", "scene.leave")],
        ),
        ({"scene": "scene.hue"}, [("action/0", "any", None)]),
        ({"action": "script.leave"}, [("action/0", "any", None)]),
        # Steps nobody walked.
        (
            {"parallel": [HALL, UNLOCK]},
            [("action/0/parallel/1/sequence/0", "lock.front", None)],
        ),
        ({"parallel": [{**UNLOCK, "enabled": False}]}, []),
    ],
)
async def test_what_the_run_may_reach(
    hass: HomeAssistant, step: dict[str, Any], found: list[Any]
) -> None:
    """Test a step Spook cannot tell says what it can open."""
    run = await _run(hass, step)

    assert run["end"]["how"] == "cannot_tell"
    assert run["doors"] == []
    assert _names(run["may_reach"]) == found


async def test_only_what_can_still_come(hass: HomeAssistant) -> None:
    """Test a branch the run did not take opens nothing."""
    stop = {"parallel": [HALL]}
    unknown = {"condition": "template", "value_template": "{{ trigger.x }}"}
    garage = {"action": "cover.open_cover", "target": {"entity_id": "cover.garage"}}

    run = await _run(
        hass,
        {"if": [DOOR_OPEN], "then": [stop, garage], "else": [UNLOCK]},
        {"action": "lock.unlock", "target": {"entity_id": "all"}},
    )
    assert _names(run["may_reach"]) == [
        ("action/0/then/1", "cover.garage", None),
        ("action/1", "lock.front", None),
    ]

    # At the conditions of an option, that one and the ones after it can come.
    run = await _run(
        hass,
        {
            "choose": [
                {
                    "conditions": [{**DOOR_OPEN, "state": "off"}],
                    "sequence": [UNLOCK],
                },
                {"conditions": [unknown], "sequence": [garage]},
            ],
            "default": [UNLOCK],
        },
    )
    assert _names(run["may_reach"]) == [
        ("action/0/default/0", "lock.front", None),
        ("action/0/choose/1/sequence/0", "cover.garage", None),
    ]


async def test_nothing_is_known_before_the_first_step(hass: HomeAssistant) -> None:
    """Test a condition at the top that is not known leaves every step possible."""
    config = automation(
        UNLOCK,
        conditions=[{"condition": "template", "value_template": "{{ trigger.x }}"}],
    )

    answer = await async_editor_dry_run(
        hass, Question(kind="automation", config=config)
    )

    assert _names(answer["run"]["may_reach"]) == [("action/0", "lock.front", None)]


async def test_one_handed_over(hass: HomeAssistant) -> None:
    """Test a lock in the data of a call is told, as what may be."""
    async_mock_service(hass, "guard", "watch")

    run = await _run(
        hass, {"action": "guard.watch", "data": {"lock_entity": "lock.front"}}
    )
    assert run["may_reach"][0]["why"]["code"] == "handed_over"

    run = await _run(
        hass, {"action": "guard.watch", "data": {"lock_entity": "{{ trigger.x }}"}}
    )
    assert run["may_reach"][0]["why"]["code"] == "step_hands_over"
    assert run["may_reach"][0]["any"] is True


async def test_none_is_ever_left_out(hass: HomeAssistant) -> None:
    """Test a call on hundreds of locks names all of them."""
    for number in range(LOCKS):
        hass.states.async_set(f"lock.door_{number}", "locked")

    run = await _run(hass, {"action": "lock.unlock", "target": {"entity_id": "all"}})

    assert len(run["doors"]) == LOCKS + 1
    assert len(run["steps"][0]["entities"]) < LOCKS
    assert run["limits"] == ["entities_cut"]
