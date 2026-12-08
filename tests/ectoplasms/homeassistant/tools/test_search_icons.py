"""Tests for Spook's tool that finds the name of an icon.

Spook's own icons are the real set, with the Dutch keywords Weblate wrote.
The Material Design Icons come from a small installed frontend, its list
shaped like the one Home Assistant ships: a name with its keywords.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
import json
import threading
from typing import TYPE_CHECKING

from custom_components.spook.icons import search as icon_search
from custom_components.spook.frontend import static_files
from custom_components.spook.ectoplasms.homeassistant.tools import search_icons
from custom_components.spook.icons.search import keyword_language, split_keywords
from custom_components.spook.icons.local_icons import async_setup_local_icons
import pytest
from tests.icons.icon_helpers import install_frontend, uninstall_frontend

if TYPE_CHECKING:
    from collections.abc import AsyncIterator
    from pathlib import Path

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

    from .conftest import CallTool

_TOOL = "spook__search_icons"

# As the frontend lists them, keywords and all.
_MDI_ICONS = {
    "heat-pump": ["home automation", "hvac"],
    "lamp": ["home automation"],
    "lightbulb": ["home automation", "bulb", "light"],
    "robot-vacuum": ["device tech", "home automation", "roomba"],
    "stove": ["food drink", "cooking", "cooker"],
}


@pytest.fixture
def frontend(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """Install a frontend that draws a few Material Design Icons."""
    folder = install_frontend(monkeypatch, tmp_path, tuple(_MDI_ICONS))
    (folder / "iconList.json").write_text(
        json.dumps(
            [{"name": name, "keywords": words} for name, words in _MDI_ICONS.items()]
        )
    )


@pytest.fixture
def bundle() -> None:
    """Build the dashboard bundle, which draws Spook's own icons."""
    directory = static_files.STATIC_PATH / "dashboard"
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "spook.js").write_text("// The dashboard bundle.")


def _icons(result: ToolResult) -> list[str]:
    """Return the icons a search found, in order."""
    assert not result.error, result.data
    return [row["icon"] for row in result.data["results"]]


@pytest.mark.usefixtures("frontend", "bundle")
async def test_an_english_search_finds_both_sets(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the icon named exactly comes first, Spook's own variants next."""
    result = await call(_TOOL, hass_admin_user, queries=["heat pump"])

    icons = _icons(result)
    assert icons[0] == "mdi:heat-pump"
    assert "spook:heat-pump-off" in icons
    assert "spook:" in result.data["hint"]

    row = next(row for row in result.data["results"] if row["icon"] == icons[0])
    assert row == {"icon": "mdi:heat-pump", "keywords": ["home automation", "hvac"]}


@pytest.mark.usefixtures("frontend", "bundle")
async def test_a_dutch_search_finds_spook_icons_by_their_dutch_keywords(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a Dutch word finds the icon, and its keywords come in Dutch.

    The language of a region, `nl-NL`, has the Dutch keywords.
    """
    result = await call(
        _TOOL, hass_admin_user, language="nl-NL", queries=["warmtepomp"]
    )

    row = next(
        row for row in result.data["results"] if row["icon"] == "spook:heat-pump-off"
    )
    assert row["group"] == "air-and-heat"
    assert "warmtepomp" in row["keywords"]
    assert "heat pump" not in row["keywords"]

    # The English keywords are searched in Dutch too.
    english = await call(_TOOL, hass_admin_user, language="nl", queries=["heat pump"])
    assert "spook:heat-pump-off" in _icons(english)


@pytest.mark.usefixtures("frontend", "bundle")
async def test_the_limit(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test no more come back than asked, and the total says how many matched."""
    result = await call(_TOOL, hass_admin_user, queries=["heat pump"], limit=2)

    assert len(_icons(result)) == 2  # noqa: PLR2004
    assert result.data["total"] > 2  # noqa: PLR2004


@pytest.mark.usefixtures("frontend", "bundle")
async def test_nothing_found(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test a search that matches nothing says so, and what to try."""
    result = await call(_TOOL, hass_admin_user, queries=["quasar zyzzyva"])

    assert not result.error
    assert result.data["total"] == 0
    assert result.data["results"] == []
    assert result.data["hint"].startswith("Nothing matched")

    # No set here has it: say where else an icon comes from.
    assert "spook__search_iconify" in result.data["next"]
    assert "spook__compose_icon" in result.data["next"]


@pytest.mark.usefixtures("frontend")
async def test_all_but_a_word_is_found_partly(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a wish no icon matches in full finds what matches all but a word.

    Without Spook's own icons, there is no pellet stove: a stove is the
    closest there is, and said to be partial.
    """
    result = await call(_TOOL, hass_admin_user, queries=["pellet stove"])

    assert _icons(result) == ["mdi:stove"]
    assert result.data["partial"] is True
    assert result.data["hint"].startswith("Nothing matched every word")

    # A full match is not partial, and a partial one never comes with it.
    full = await call(_TOOL, hass_admin_user, queries=["stove"])
    assert _icons(full) == ["mdi:stove"]
    assert "partial" not in full.data


@pytest.mark.usefixtures("frontend", "bundle")
async def test_no_words_is_an_error(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test queries of only spaces and dashes are refused."""
    result = await call(_TOOL, hass_admin_user, queries=[" - "])

    assert result.error
    assert "no words" in result.data["error"]


@pytest.mark.usefixtures("frontend")
async def test_without_the_bundle_spook_icons_are_left_out(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test Spook's own icons are not offered where nothing draws them."""
    result = await call(_TOOL, hass_admin_user, queries=["heat pump"])

    assert _icons(result) == ["mdi:heat-pump"]
    assert "dashboard bundle is not built" in result.data["hint"]


@pytest.mark.usefixtures("bundle")
async def test_without_a_list_of_the_frontend_only_spook_icons(
    call: CallTool, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a frontend without its list leaves the Material Design Icons out."""
    uninstall_frontend(monkeypatch)

    result = await call(_TOOL, hass_admin_user, queries=["heat pump"])

    icons = _icons(result)
    assert icons
    assert all(icon.startswith("spook:") for icon in icons)
    assert "Material Design Icons are left out" in result.data["hint"]


async def test_nothing_to_search_is_an_error(
    call: CallTool, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test without either set, the tool says why instead of finding nothing."""
    uninstall_frontend(monkeypatch)

    result = await call(_TOOL, hass_admin_user, queries=["heat pump"])

    assert result.error
    assert "no icons to search" in result.data["error"]


@pytest.mark.parametrize(
    ("language", "expected"),
    [
        ("nl", "nl"),
        ("nl-BE", "nl"),
        ("pt-BR", "pt-BR"),
        ("pt-PT", "pt"),
        ("sr-Latn", None),
        ("en", None),
        ("fr", None),
    ],
)
def test_keyword_language(language: str, expected: str | None) -> None:
    """Test a region falls back to its language, a script does not."""
    assert keyword_language(language, ["en", "nl", "pt", "pt-BR", "sr"]) == expected


def test_split_keywords() -> None:
    """Test keywords split on the comma of the language, lowered."""
    assert split_keywords("Rolluik, screen\uff0c窗帘\u3001 ") == (
        "rolluik",
        "screen",
        "窗帘",
    )


def test_the_keywords_ship_with_the_integration() -> None:
    """Test the folder of the translated keywords is the one Weblate writes.

    A link, which the release zip follows. Broken, the search falls back to
    English without a word, so a test says it.
    """
    # pylint: disable-next=protected-access
    folder = icon_search._KEYWORDS  # noqa: SLF001
    assert folder.is_symlink()
    assert folder.resolve().parts[-3:] == ("design", "icons", "keywords")
    assert (folder / "nl.json").is_file()


@pytest.mark.usefixtures("frontend", "bundle")
async def test_a_cancelled_search_leaves_the_read_to_the_next(
    call: CallTool, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a search cancelled while the icons are read does not break the next.

    The read is shared: cancelling one search must not cancel it under the
    others, or leave a cancelled read behind for every search after.
    """
    reading = threading.Event()
    go_on = threading.Event()
    read = search_icons.read_icon_sets

    def slow_read(*args: object, **kwargs: object) -> icon_search.IconSets:
        reading.set()
        go_on.wait(5)
        return read(*args, **kwargs)

    monkeypatch.setattr(search_icons, "read_icon_sets", slow_read)

    first = asyncio.ensure_future(call(_TOOL, hass_admin_user, queries=["lamp"]))
    assert await asyncio.to_thread(reading.wait, 5)
    first.cancel()
    go_on.set()
    with pytest.raises(asyncio.CancelledError):
        await first

    result = await call(_TOOL, hass_admin_user, queries=["lamp"])

    assert "mdi:lamp" in _icons(result)


_BOAT = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">'
    '<path d="M2 20h20l-3-6H5z"/></svg>'
)


@pytest.fixture
async def own_icons(hass: HomeAssistant, tmp_path: Path) -> AsyncIterator[None]:
    """Put a `my:` icon in the configuration, and one file that is no icon."""
    hass.config.config_dir = str(tmp_path / "config")

    def _write() -> None:
        folder = tmp_path / "config" / "spook" / "icons"
        folder.mkdir(parents=True)
        (folder / "sail-boat.svg").write_text(_BOAT)
        (folder / "broken-boat.svg").write_text("<svg")

    await hass.async_add_executor_job(_write)
    unload = await async_setup_local_icons(hass)
    yield
    unload()


@pytest.mark.usefixtures("frontend", "bundle", "own_icons")
async def test_own_icons_are_found_by_name(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a `my:` icon is found by the words of its name, a broken file not."""
    result = await call(_TOOL, hass_admin_user, queries=["sail boat"])

    assert _icons(result)[0] == "my:sail-boat"
    assert result.data["results"][0] == {"icon": "my:sail-boat", "keywords": []}

    broken = await call(_TOOL, hass_admin_user, queries=["broken boat"])
    assert "my:broken-boat" not in _icons(broken)


@pytest.mark.usefixtures("frontend", "own_icons")
async def test_own_icons_are_left_out_without_the_bundle(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test without the bundle, nothing draws a `my:` icon, so none is found."""
    result = await call(_TOOL, hass_admin_user, queries=["sail boat"])

    assert "my:sail-boat" not in _icons(result)
    assert "'my:'" in result.data["hint"]
