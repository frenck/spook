"""Tests for the scene unknown entity references repair."""

# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from custom_components.spook.ectoplasms.scene.repairs.unknown_entity_references import (
    SpookRepair,
)
from custom_components.spook.repairs import LookOutcome
import pytest
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir


def _mock_scene(unique_id: str | None) -> SimpleNamespace:
    """Return a mock Home Assistant scene entity."""
    return SimpleNamespace(
        entity_id="scene.movie_night",
        name="Movie Night",
        unique_id=unique_id,
        scene_config=SimpleNamespace(states={"light.ghost": {}}),
    )


@pytest.mark.parametrize(
    ("unique_id", "expected_edit_url"),
    [
        pytest.param("abc123", "/config/scene/edit/abc123", id="with_unique_id"),
        pytest.param(None, "/config/scene/dashboard", id="without_unique_id"),
    ],
)
async def test_issue_edit_url(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    unique_id: str | None,
    expected_edit_url: str,
) -> None:
    """Test the created issue links to the editor or the scene overview."""
    entities: dict[str, Any] = {"scene.movie_night": _mock_scene(unique_id)}
    hass.data["homeassistant_scene"] = SimpleNamespace(entities=entities)

    repair = SpookRepair(hass)
    await repair.async_inspect()

    issue = async_issue_about(
        issue_registry, "scene_unknown_entity_references_scene.movie_night"
    )
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["edit"] == expected_edit_url
    assert issue.translation_placeholders["entities"] == "- `light.ghost`"


@pytest.mark.parametrize(
    "scenes",
    [
        pytest.param(None, id="no_scenes_loaded"),
        pytest.param({}, id="no_scene_at_all"),
    ],
)
async def test_no_scene_is_nothing_to_look_at(
    hass: HomeAssistant, scenes: dict[str, Any] | None
) -> None:
    """Test a home without a scene of its own has nothing to judge."""
    if scenes is not None:
        hass.data["homeassistant_scene"] = SimpleNamespace(entities=scenes)
    repair = SpookRepair(hass)

    await repair._async_inspect_with_cleanup()

    assert repair.last_look
    assert repair.last_look.outcome is LookOutcome.NOTHING_TO_LOOK_AT


async def test_a_scene_with_nothing_wrong_is_fine(hass: HomeAssistant) -> None:
    """Test a scene setting only entities that exist is a look that went fine."""
    hass.states.async_set("light.ghost", "on")
    hass.data["homeassistant_scene"] = SimpleNamespace(
        entities={"scene.movie_night": _mock_scene("abc123")}
    )
    repair = SpookRepair(hass)

    await repair._async_inspect_with_cleanup()

    assert repair.last_look
    assert repair.last_look.outcome is LookOutcome.FINE
