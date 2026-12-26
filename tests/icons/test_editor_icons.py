"""Drawing and completing icons in remote editors."""

from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import AsyncMock

import pytest

from custom_components.spook.frontend import static_files
from custom_components.spook.icons import editor_icons
from custom_components.spook.icons.local_icons import LocalIcon, LocalIcons
from custom_components.spook.icons.search import Icon, IconSets

if TYPE_CHECKING:
    from collections.abc import Iterator
    from pathlib import Path

    from homeassistant.core import HomeAssistant


@pytest.fixture(autouse=True)
def clear_catalog() -> Iterator[None]:
    """Keep installed sets isolated between tests."""
    editor_icons.installed_catalog.cache_clear()
    yield
    editor_icons.installed_catalog.cache_clear()


async def test_catalog(hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep both languages searchable and keep user data out of the cache."""

    def read(language: str, *, with_spook: bool) -> IconSets:
        assert language == hass.config.language
        assert with_spook
        return IconSets(
            (Icon("spook", "ghost", None, ("spook", "boo"), ("ghost", "boo")),),
            has_spook=True,
            has_mdi=False,
            haystacks=(),
        )

    monkeypatch.setattr(editor_icons, "read_icon_sets", read)
    monkeypatch.setattr(
        editor_icons, "async_has_dashboard_bundle", AsyncMock(return_value=True)
    )
    local = AsyncMock(
        return_value=LocalIcons(
            icons={"boat": LocalIcon("M0 0Z", "0 0 24 24", keywords=("ship",))}
        )
    )
    monkeypatch.setattr(editor_icons, "async_get_local_icons", local)
    browser = AsyncMock(side_effect=[{"phu:lamp": ["light"]}, {}])
    monkeypatch.setattr(editor_icons, "async_browser_icons", browser)
    hass.states.async_set("sensor.a", "x", {"icon": "phu:lamp"})
    hass.states.async_set("sensor.b", "x", {"icon": "bad:../lamp"})
    result = await editor_icons.async_catalog(hass, "one")
    assert result["spook:ghost"] == ["spook", "boo", "ghost"]
    assert result["my:boat"] == ["ship"]
    assert result["phu:lamp"] == ["light"]
    assert "bad:../lamp" not in result
    browser.assert_awaited_once_with(hass, "one", None)
    local.side_effect = OSError
    other = await editor_icons.async_catalog(hass, "two")
    assert other["phu:lamp"] == []
    assert "my:boat" not in other


async def test_drawings(
    hass: HomeAssistant, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Request only custom names from the browser and preserve both layers."""
    monkeypatch.setattr(static_files, "STATIC_PATH", tmp_path)
    bundle = tmp_path / "dashboard"
    bundle.mkdir()
    (bundle / "spook.js").touch()
    (bundle / "spook-icons.json").write_text(
        '{"ghost":"M1 1Z","test":{"path":"M2 2Z","viewBox":"0 0 48 48"}}'
    )
    local = LocalIcons(
        icons={"boat": LocalIcon("M0 0Z", "0 0 12 12", "M4 4Z")},
        aliases={"ship": "boat"},
    )
    monkeypatch.setattr(
        editor_icons, "async_get_local_icons", AsyncMock(return_value=local)
    )
    browser = AsyncMock(return_value={"phu:lamp": {"path": "M3 3Z"}})
    monkeypatch.setattr(editor_icons, "async_browser_icons", browser)
    result = await editor_icons.async_drawings(
        hass, "one", ["spook:ghost", "spook:test", "my:ship", "my:none", "phu:lamp"]
    )
    browser.assert_awaited_once_with(hass, "one", ["phu:lamp"])
    assert result == {
        "spook:ghost": {"path": "M1 1Z"},
        "spook:test": {"path": "M2 2Z", "viewBox": "0 0 48 48"},
        "my:ship": {"path": "M0 0Z", "secondaryPath": "M4 4Z", "viewBox": "0 0 12 12"},
        "phu:lamp": {"path": "M3 3Z"},
    }
    (bundle / "spook.js").unlink()
    assert (
        await editor_icons.async_drawings(hass, "one", ["spook:ghost", "my:boat"]) == {}
    )
    assert browser.await_count == 1
