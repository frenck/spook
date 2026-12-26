"""Tests for the scene parts that can never work repair."""

# pylint: disable=wrong-import-order,duplicate-code  # The repairs of one kind share a shape.
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.scene.repairs.parts_that_cannot_work import (
    SpookRepair,
)
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

ISSUE = "scene_parts_that_cannot_work_scene.movie"


async def test_a_light_set_by_mireds_only_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a light set by color_temp alone is reported, and one with kelvin too is not."""
    assert await async_setup_component(
        hass,
        "scene",
        {
            "scene": [
                {
                    "id": "movie",
                    "name": "Movie",
                    "entities": {
                        "light.cinema": {"state": "on", "color_temp": 370},
                        "light.hall": {
                            "state": "on",
                            "color_temp": 370,
                            "color_temp_kelvin": 2700,
                        },
                        "light.porch": {"state": "on", "color_temp": None},
                        # Turned off, a light is only turned off.
                        "light.attic": {"state": "off", "color_temp": 370},
                        "switch.popcorn": {"state": "on"},
                    },
                }
            ]
        },
    )
    await hass.async_block_till_done()

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_key == "scene_parts_that_cannot_work"
    assert issue.translation_placeholders == {
        "edit": "/config/scene/edit/movie",
        "entity_id": "scene.movie",
        "found": "- `light.cinema`: `color_temp`",
        "scene": "Movie",
    }
    assert issue.learn_more_url == "https://spook.boo/scene#lights-a-scene-cannot-set"


async def test_a_scene_made_by_an_action_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a scene made with scene.create, that nothing can edit, is not reported."""
    assert await async_setup_component(hass, "scene", {})
    await hass.async_block_till_done()
    await hass.services.async_call(
        "scene",
        "create",
        {
            "scene_id": "movie",
            "entities": {"light.cinema": {"state": "on", "color_temp": 370}},
        },
        blocking=True,
    )
    await hass.async_block_till_done()
    assert hass.states.get("scene.movie")

    await SpookRepair(hass).async_inspect()

    assert async_issue_about(issue_registry, ISSUE) is None
