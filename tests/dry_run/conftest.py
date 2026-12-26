"""A small house to dry run automations and scripts in.

Lights and a switch that are only states, with actions that only record
they were called: what a real run would do is in the records, what the dry
run says is in its answer, and the two can be held against each other.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from pytest_homeassistant.common import async_mock_service

from homeassistant.setup import async_setup_component

from custom_components.spook.dry_run import async_dry_run
from custom_components.spook.dry_run.editor import Question, async_editor_dry_run
import pytest

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, ServiceCall

# What the mocked actions recorded, by action.
type Calls = dict[str, list[ServiceCall]]

MOCKED_ACTIONS = (
    "light.turn_on",
    "light.turn_off",
    "light.toggle",
    "switch.turn_on",
    "switch.turn_off",
    "notify.phone",
    "shell_command.reboot",
)

DIMMABLE = {"supported_color_modes": ["brightness"], "color_mode": "brightness"}


@pytest.fixture
async def house(hass: HomeAssistant) -> Calls:
    """Set up the house: lights, a switch, a guest mode, and the actions."""
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"guest": {"name": "Guest"}}}
    )
    assert await async_setup_component(
        hass,
        "input_number",
        {"input_number": {"level": {"min": 0, "max": 100, "initial": 40}}},
    )

    hass.states.async_set("light.lounge", "on", {**DIMMABLE, "brightness": 153})
    hass.states.async_set("light.hall", "off", DIMMABLE)
    hass.states.async_set("light.porch", "unavailable")
    hass.states.async_set("switch.coffee", "off")
    hass.states.async_set("binary_sensor.door", "on")
    await hass.async_block_till_done()

    calls: Calls = {}
    for action in MOCKED_ACTIONS:
        domain, service = action.split(".")
        calls[action] = async_mock_service(hass, domain, service)
    return calls


async def dry_run(
    hass: HomeAssistant, config: dict[str, Any], kind: str = "automation", **kwargs: Any
) -> dict[str, Any]:
    """Return the dry run of a draft."""
    return await async_dry_run(hass, kind, config, **kwargs)


def automation(*actions: dict[str, Any], **extra: Any) -> dict[str, Any]:
    """Return an automation started by the door, with these actions."""
    return {
        "triggers": [
            {"trigger": "state", "entity_id": "binary_sensor.door", "id": "door"}
        ],
        "actions": list(actions),
        **extra,
    }


async def editor_run(hass: HomeAssistant, *steps: Any, **more: Any) -> dict[str, Any]:
    """Return the walk the editor gets of these steps, asked with more or not."""
    answer = await async_editor_dry_run(
        hass, Question(kind="automation", config=automation(*steps), **more)
    )
    return answer["run"]


def say(message: Any) -> dict[str, Any]:
    """Return a step that says something."""
    return {"action": "notify.phone", "data": {"message": message}}


AFTER: Final = say("After")
