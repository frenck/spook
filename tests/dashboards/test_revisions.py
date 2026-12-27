"""One version of a dashboard told from another."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from homeassistant.components.lovelace.dashboard import LovelaceStorage

from custom_components.spook.dashboards.revisions import dashboard_revision
from custom_components.spook.writing.revisions import InvalidDraftError

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


async def test_a_revision_is_of_one_dashboard(hass: HomeAssistant) -> None:
    """Test another dashboard under the same URL path is another version."""
    config = {"views": []}
    first = LovelaceStorage(hass, {"id": "one", "url_path": "dash-home"})
    second = LovelaceStorage(hass, {"id": "two", "url_path": "dash-home"})

    revision = dashboard_revision(first, config)
    assert dashboard_revision(first, {"views": []}) == revision
    assert dashboard_revision(first, {"views": [{}]}) != revision
    assert dashboard_revision(second, config) != revision
    assert dashboard_revision(first, config, metadata=second.config) != revision


@pytest.mark.parametrize("value", [2**53, float("inf"), object()])
async def test_what_an_editor_cannot_hold(hass: HomeAssistant, value: object) -> None:
    """Test there is no revision of what JavaScript would change."""
    dashboard = LovelaceStorage(hass, {"id": "one", "url_path": "dash-home"})
    with pytest.raises(InvalidDraftError):
        dashboard_revision(dashboard, {"views": [{"value": value}]})
