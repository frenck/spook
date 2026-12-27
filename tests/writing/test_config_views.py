"""Tests for saving through the editor Home Assistant shares.

From Home Assistant Core 2027.1, the automation, script and scene editors
save through an editor each of those integrations hands out. Spook saves
through that very editor, under its lock.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

import importlib
from typing import TYPE_CHECKING

from homeassistant.setup import async_setup_component

from custom_components.spook.writing import config_views
import pytest

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.skipif(
    not config_views.SHARED_EDITORS, reason="The views save by themselves here"
)


@pytest.mark.parametrize("domain", ["automation", "script", "scene"])
async def test_the_very_editor_the_views_use(hass: HomeAssistant, domain: str) -> None:
    """Test Spook holds the lock a save in the editor waits for."""
    assert await async_setup_component(hass, "config", {})
    assert await async_setup_component(hass, domain, {})

    ours = config_views.editor_view(hass, domain)
    again = config_views.editor_view(hass, domain)
    integration = importlib.import_module(f"homeassistant.components.{domain}")
    theirs = integration.async_get_config_editor(hass)

    assert ours.editor is theirs
    assert ours.path == theirs.path
    assert ours.mutation_lock is again.mutation_lock
    assert not ours.mutation_lock.locked()
    async with ours.mutation_lock:
        # pylint: disable-next=protected-access
        assert theirs._lock.locked()  # noqa: SLF001


async def test_a_draft_is_checked_by_the_editor(hass: HomeAssistant) -> None:
    """Test a draft is turned down by the editor's own check, and taken by it."""
    assert await async_setup_component(hass, "config", {})
    assert await async_setup_component(hass, "scene", {})

    refused = await config_views.async_validate_config(
        hass, "scene", "draft", {"platform": "homeassistant", "states": {}}
    )
    taken = await config_views.async_validate_config(
        hass, "scene", "draft", {"name": "Evening", "entities": {}}
    )

    assert refused is not None
    assert taken is None
