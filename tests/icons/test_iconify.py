"""Tests for taking an icon from Iconify into your own `my:` icons.

Iconify's API is mocked: nothing here reaches the internet. The answers are
cut from real ones, of 2026-12-06.
"""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import MagicMock

import aiohttp

from custom_components.spook.icons import iconify
from custom_components.spook.icons import iconify_words
from custom_components.spook.ectoplasms.spook.tools import add_icon, search_iconify
from custom_components.spook.ectoplasms.spook.websocket import (
    iconify_icon,
    iconify_search,
    iconify_sets,
    local_icons_create,
    local_icons_inspect,
)
from custom_components.spook.icons.local_icon_writing import (
    LocalIconChange,
    async_change_local_icon,
)
from custom_components.spook.icons.local_icons import (
    IconOrigin,
    async_setup_local_icons,
    parse_icon,
)
import pytest
import voluptuous as vol

if TYPE_CHECKING:
    from collections.abc import AsyncIterator
    from pathlib import Path

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.test_util.aiohttp import AiohttpClientMocker

    from homeassistant.core import HomeAssistant

API = iconify.ICONIFY_API

_LUCIDE = {
    "name": "Lucide",
    "total": 2177,
    "author": {
        "name": "Lucide Contributors",
        "url": "https://github.com/lucide-icons/lucide",
    },
    "license": {
        "title": "ISC",
        "spdx": "ISC",
        "url": "https://github.com/lucide-icons/lucide/blob/main/LICENSE",
    },
    "height": 24,
    "category": "UI 24px",
    "palette": False,
}

COLLECTIONS = {
    "lucide": _LUCIDE,
    "mdi": {
        "name": "Material Design Icons",
        "total": 7447,
        "author": {"name": "Pictogrammers"},
        "license": {"title": "Apache 2.0", "spdx": "Apache-2.0"},
        "category": "Material",
        "palette": False,
    },
    # A colour set: Home Assistant draws one colour.
    "twemoji": {**_LUCIDE, "name": "Twitter Emoji", "palette": True},
    # An emoji set drawn in one colour is still no icon set.
    "emojione-monotone": {**_LUCIDE, "name": "Emoji One", "category": "Emoji"},
    # Iconify hides the sets it no longer offers.
    "feather": {**_LUCIDE, "name": "Feather", "hidden": True},
    # A link that goes nowhere a browser should follow.
    "odd": {
        **_LUCIDE,
        "name": "Odd",
        "license": {"title": "MIT", "url": "javascript:alert(1)"},
    },
}

_HEATER = (
    '<g fill="none" stroke="currentColor" stroke-linecap="round" '
    'stroke-linejoin="round" stroke-width="2"><path d="M11 8c2-3-2-3 0-6m4.5 '
    '6c2-3-2-3 0-6M6 10h.01M6 14h.01M10 16v-4m4 4v-4m4 4v-4"/><path d="M20 6a2 '
    "2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h3M5 "
    '20v2m14-2v2"/></g>'
)
_RADIATOR = '<path fill="currentColor" d="M2 22v-8a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v8h-2v-2H4v2z"/>'
_DASHED = (
    '<path fill="none" stroke="currentColor" stroke-dasharray="2 2" d="M4 12h16"/>'
)

LUCIDE = {
    "prefix": "lucide",
    "width": 24,
    "height": 24,
    "icons": {"heater": {"body": _HEATER}, "dashed": {"body": _DASHED}},
}
MDI = {
    "prefix": "mdi",
    "width": 24,
    "height": 24,
    "aliases": {"heater": {"parent": "radiator"}},
    "icons": {"radiator": {"body": _RADIATOR}},
}
MDI_COLLECTION = {
    "prefix": "mdi",
    "categories": {"Home Automation": ["radiator", "fan"], "Weather": ["sun"]},
}


@pytest.fixture(name="folder")
async def fixture_folder(hass: HomeAssistant, tmp_path: Path) -> AsyncIterator[Path]:
    """Set up the reader on a configuration with an empty icon folder."""
    hass.config.config_dir = str(tmp_path)
    folder = tmp_path / "spook" / "icons"
    folder.mkdir(parents=True)
    unload = await async_setup_local_icons(hass)
    yield folder
    unload()


@pytest.fixture(name="api")
def fixture_api(aioclient_mock: AiohttpClientMocker) -> AiohttpClientMocker:
    """Answer like Iconify does, for the sets and icons above."""
    aioclient_mock.get(f"{API}/collections", json=COLLECTIONS)
    aioclient_mock.get(f"{API}/lucide.json", json=LUCIDE)
    aioclient_mock.get(f"{API}/mdi.json", json=MDI)
    aioclient_mock.get(f"{API}/collection?prefix=mdi", json=MDI_COLLECTION)
    aioclient_mock.get(f"{API}/collection?prefix=lucide", json={"prefix": "lucide"})
    return aioclient_mock


def _files_in(folder: Path) -> list[str]:
    """Return the names of the files in a folder, sorted."""
    return sorted(file.name for file in folder.iterdir())


def _search_answer(icons: list[str], total: int | None = None) -> dict[str, Any]:
    """Return what Iconify's search answers."""
    return {"icons": icons, "total": total or len(icons), "limit": 32, "start": 0}


async def _ask(command: type, hass: HomeAssistant, **fields: Any) -> MagicMock:
    """Ask a command, the way the websocket does after its schema."""
    connection = MagicMock()
    msg = {"id": 1, **vol.Schema(command.schema or {})(fields)}
    await command().async_handle(hass, connection, msg)
    return connection


def _result(connection: MagicMock) -> Any:
    """Return what a command answered, after it did not fail."""
    connection.send_error.assert_not_called()
    return connection.send_result.call_args.args[1]


def _error(connection: MagicMock) -> str:
    """Return the code a command failed with."""
    connection.send_result.assert_not_called()
    return connection.send_error.call_args.args[1]


def _calls_to(api: AiohttpClientMocker, path: str) -> list[Any]:
    """Return the requests made to a path of the API, with their URL."""
    return [call for call in api.mock_calls if call[1].path == path]


def test_iconify_is_for_administrators() -> None:
    """What is typed leaves the house, and saving writes a file."""
    assert iconify_sets.SpookWebSocketCommand.admin_only is True
    assert iconify_search.SpookWebSocketCommand.admin_only is True
    assert iconify_icon.SpookWebSocketCommand.admin_only is True


def test_saving_takes_one_source() -> None:
    """An icon of Iconify, or the text of a file: not both."""
    schema = vol.Schema(local_icons_create.SpookWebSocketCommand.schema)
    with pytest.raises(vol.Invalid):
        schema({"name": "heater", "iconify": "lucide:heater", "content": "<svg/>"})


@pytest.mark.usefixtures("api")
async def test_sets_leave_out_colour_emoji_and_hidden_ones(hass: HomeAssistant) -> None:
    """Home Assistant draws one colour, and a link is only to a web page."""
    answer = _result(await _ask(iconify_sets.SpookWebSocketCommand, hass))

    assert [found["prefix"] for found in answer["sets"]] == ["lucide", "mdi", "odd"]
    assert answer["sets"][0] == {
        "prefix": "lucide",
        "name": "Lucide",
        "total": 2177,
        "license": "ISC",
        "license_url": "https://github.com/lucide-icons/lucide/blob/main/LICENSE",
        "author": "Lucide Contributors",
        "author_url": "https://github.com/lucide-icons/lucide",
    }
    assert "license_url" not in answer["sets"][2]


async def test_sets_are_asked_once_a_day(
    hass: HomeAssistant, api: AiohttpClientMocker, freezer: FrozenDateTimeFactory
) -> None:
    """Iconify adds a set now and then, not every minute."""
    await iconify.async_get_sets(hass)
    await iconify.async_get_sets(hass)
    asked = _calls_to(api, "/collections")
    assert len(asked) == 1

    freezer.tick(timedelta(days=1, seconds=1))
    await iconify.async_get_sets(hass)
    assert _calls_to(api, "/collections") == [*asked, asked[0]]


async def test_iconify_down_says_so(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    """With a code for the panel, and nothing kept: the next try asks again."""
    aioclient_mock.get(f"{API}/collections", exc=aiohttp.ClientError())

    connection = await _ask(iconify_sets.SpookWebSocketCommand, hass)
    assert _error(connection) == "iconify_unreachable"

    connection = await _ask(iconify_search.SpookWebSocketCommand, hass, query="fan")
    assert _error(connection) == "iconify_unreachable"
    assert [call[1].path for call in aioclient_mock.mock_calls] == [
        "/collections",
        "/collections",
    ]


async def test_a_slow_answer_is_no_answer(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    """A timeout is Iconify not reached, like any other."""
    aioclient_mock.get(f"{API}/collections", exc=TimeoutError())

    connection = await _ask(iconify_sets.SpookWebSocketCommand, hass)
    assert _error(connection) == "iconify_unreachable"


async def test_an_answer_that_is_no_json_says_so(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    """Not taken for a list with nothing in it."""
    aioclient_mock.get(f"{API}/collections", text="<html>Down</html>")

    connection = await _ask(iconify_sets.SpookWebSocketCommand, hass)
    assert _error(connection) == "iconify_bad_answer"


async def test_an_answer_too_big_is_not_read(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Spook reads so much of an answer, and no more."""
    monkeypatch.setattr(iconify, "_MAX_ANSWER", 100)
    aioclient_mock.get(f"{API}/collections", json=COLLECTIONS)

    connection = await _ask(iconify_sets.SpookWebSocketCommand, hass)
    assert _error(connection) == "iconify_bad_answer"


async def test_search_hands_out_cleaned_paths_with_their_licence(
    hass: HomeAssistant, api: AiohttpClientMocker
) -> None:
    """Path data only, never an SVG of somebody else, and an alias followed."""
    api.get(
        f"{API}/search",
        json=_search_answer(["lucide:heater", "mdi:heater"]),
    )

    answer = _result(
        await _ask(iconify_search.SpookWebSocketCommand, hass, query=" heater ")
    )

    assert answer["more"] is False
    lucide, mdi = answer["icons"]
    assert lucide["icon"] == "lucide:heater"
    assert lucide["set"] == "Lucide"
    assert lucide["license"] == "ISC"
    assert lucide["license_url"].startswith("https://github.com/lucide-icons")
    assert lucide["path"].startswith("M")
    assert "<" not in lucide["path"]
    # Drawn as its parent, the radiator.
    assert mdi["path"].startswith("M")
    assert mdi["license"] == "Apache 2.0"
    assert "license_url" not in mdi

    search = _calls_to(api, "/search")[0][1]
    assert search.query["query"] == "heater"
    assert search.query["limit"] == "32"
    # Only the sets Spook offers: never a colour set, an emoji set, a hidden one.
    assert search.query["prefixes"] == "lucide,mdi,odd"


async def test_search_only_in_the_sets_asked_for(
    hass: HomeAssistant, api: AiohttpClientMocker
) -> None:
    """A set Spook does not offer stays out, asked for or not."""
    api.get(f"{API}/search", json=_search_answer([]))

    await _ask(
        iconify_search.SpookWebSocketCommand,
        hass,
        query="heater",
        sets=["mdi", "twemoji"],
    )

    assert _calls_to(api, "/search")[0][1].query["prefixes"] == "mdi"


async def test_no_sets_to_search_is_no_search(
    hass: HomeAssistant, api: AiohttpClientMocker
) -> None:
    """A filter that matches none of the sets finds nothing, not everything."""
    found = await iconify.async_search(hass, "heater", prefixes=[])

    assert found == iconify.SearchPage((), more=False)
    assert not _calls_to(api, "/search")


async def test_search_greys_out_what_cannot_be_an_icon(
    hass: HomeAssistant, api: AiohttpClientMocker
) -> None:
    """With why, not an error: the rest of the page is fine."""
    api.get(
        f"{API}/search",
        json=_search_answer(["lucide:dashed", "lucide:gone", "lucide:heater"]),
    )

    answer = _result(
        await _ask(iconify_search.SpookWebSocketCommand, hass, query="heater")
    )

    dashed, gone, heater = answer["icons"]
    assert dashed["refused"]["code"] == "dashes"
    assert "path" not in dashed
    assert gone["refused"]["code"] == "iconify_not_found"
    assert "path" in heater


async def test_a_set_that_does_not_answer_fails_only_its_icons(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    """One question per set: the others still come."""
    aioclient_mock.get(f"{API}/collections", json=COLLECTIONS)
    aioclient_mock.get(f"{API}/lucide.json", json=LUCIDE)
    aioclient_mock.get(f"{API}/mdi.json", status=500)
    aioclient_mock.get(
        f"{API}/search", json=_search_answer(["mdi:heater", "lucide:heater"])
    )

    answer = _result(
        await _ask(iconify_search.SpookWebSocketCommand, hass, query="heater")
    )

    mdi, lucide = answer["icons"]
    assert mdi["refused"]["code"] == "iconify_bad_answer"
    assert "path" in lucide


async def test_a_later_page_asks_for_the_pages_before(
    hass: HomeAssistant, api: AiohttpClientMocker
) -> None:
    """Iconify's API refuses `start`: the page is cut from a longer answer."""
    icons = [f"lucide:heater{'-x' * number}" for number in range(40)]
    api.get(f"{API}/search", json=_search_answer(icons, total=64))
    api.get(f"{API}/lucide.json", json=LUCIDE)

    answer = _result(
        await _ask(iconify_search.SpookWebSocketCommand, hass, query="heater", page=1)
    )

    assert [icon["icon"] for icon in answer["icons"]] == icons[32:]
    assert answer["more"] is True
    search = _calls_to(api, "/search")[0][1]
    assert search.query["limit"] == "64"
    assert "start" not in search.query


def test_an_alias_is_turned_and_flipped_like_iconify_draws_it() -> None:
    """A turn adds up along aliases, a flip of a flip is none."""
    answer = {
        "width": 24,
        "height": 24,
        "icons": {"arrow": {"body": "<path d='M0 0h1v1z'/>", "rotate": 1}},
        "aliases": {
            "arrow-down": {"parent": "arrow", "rotate": 1},
            "arrow-flipped": {"parent": "arrow-down", "hFlip": True},
        },
    }

    svg = iconify.icon_svg(answer, "arrow-flipped").decode()

    assert svg.startswith(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">'
    )
    assert 'transform="rotate(180 12 12) translate(24 0) scale(-1 1)"' in svg


def test_an_icon_without_a_size_is_iconify_s_own_16() -> None:
    """And a wide one keeps its width."""
    answer = {"icons": {"wide": {"body": "<path d='M0 0h1v1z'/>", "width": 20}}}

    assert b'viewBox="0 0 20 16"' in iconify.icon_svg(answer, "wide")


def test_a_size_that_is_no_number_is_the_set_s() -> None:
    """Python reads infinity and not-a-number from JSON too."""
    answer = {
        "width": 24,
        "height": 24,
        "icons": {
            "odd": {"body": "<path d='M0 0h1v1z'/>", "width": float("nan")},
            "turned": {"body": "<path d='M0 0h1v1z'/>", "rotate": float("inf")},
        },
    }

    assert b'viewBox="0 0 24 24"' in iconify.icon_svg(answer, "odd")
    assert b"transform" not in iconify.icon_svg(answer, "turned")


def test_an_alias_loop_is_no_icon() -> None:
    """Followed a few times, then given up."""
    answer = {"aliases": {"a": {"parent": "b"}, "b": {"parent": "a"}}}

    with pytest.raises(iconify.IconifyError):
        iconify.icon_svg(answer, "a")


@pytest.mark.usefixtures("api")
async def test_an_icon_picked_comes_with_a_free_name_and_keywords(
    hass: HomeAssistant, folder: Path
) -> None:
    """Its own name, or with its set's when taken; its words, categories, search."""
    (folder / "heater.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">'
        '<path d="M4 4h16v16H4z"/></svg>'
    )
    await iconify.async_get_sets(hass)

    answer = _result(
        await _ask(
            iconify_icon.SpookWebSocketCommand,
            hass,
            icon="mdi:heater",
            query="heat pump",
        )
    )

    assert answer["name"] == "mdi-heater"
    assert answer["taken"] is False
    # The categories are of the icon it draws: an alias has none of its own.
    assert answer["keywords"] == ["heater", "heat-pump"]
    assert answer["set"]["license"] == "Apache 2.0"
    assert answer["cleaned"]["viewBox"] == "0 0 24 24"
    assert _files_in(folder) == ["heater.svg"]


@pytest.mark.usefixtures("api")
async def test_the_keywords_take_the_set_s_categories(hass: HomeAssistant) -> None:
    """Where the set has any, like Material Design Icons."""
    keywords = await iconify.async_keywords(hass, "mdi:radiator", None)

    assert keywords == ("radiator", "home-automation")


async def test_an_icon_of_a_colour_set_is_never_handed_out(
    hass: HomeAssistant, api: AiohttpClientMocker, folder: Path
) -> None:
    """Asked for by name anyway: not a set Spook takes from."""
    connection = await _ask(
        iconify_icon.SpookWebSocketCommand, hass, icon="twemoji:ghost"
    )

    assert _error(connection) == "iconify_not_found"
    assert not _calls_to(api, "/twemoji.json")
    del folder


@pytest.mark.usefixtures("api")
async def test_saved_with_where_it_came_from(hass: HomeAssistant, folder: Path) -> None:
    """Fetched again, cleaned again, with its source, licence and maker."""
    connection = await _ask(
        local_icons_create.SpookWebSocketCommand,
        hass,
        iconify="lucide:heater",
        name="heater",
        keywords=["heater", "Space Heater"],
    )

    connection.send_result.assert_called_once_with(1, {"icon": "my:heater"})
    written = (folder / "heater.svg").read_bytes()
    assert b"stroke" not in written
    icon = parse_icon(written)
    assert icon.keywords == ("heater", "space-heater")
    assert icon.origin == IconOrigin(
        source="iconify:lucide:heater",
        license="ISC",
        license_url="https://github.com/lucide-icons/lucide/blob/main/LICENSE",
        author="Lucide Contributors",
        author_url="https://github.com/lucide-icons/lucide",
    )

    inspected = _result(await _ask(local_icons_inspect.SpookWebSocketCommand, hass))
    assert inspected["icons"][0]["origin"] == {
        "source": "iconify:lucide:heater",
        "license": "ISC",
        "license_url": "https://github.com/lucide-icons/lucide/blob/main/LICENSE",
        "author": "Lucide Contributors",
        "author_url": "https://github.com/lucide-icons/lucide",
    }


@pytest.mark.usefixtures("api")
async def test_where_it_came_from_survives_a_rename(
    hass: HomeAssistant, folder: Path
) -> None:
    """And new keywords: it is the file's, from then on."""
    await _ask(
        local_icons_create.SpookWebSocketCommand,
        hass,
        iconify="lucide:heater",
        name="heater",
    )

    await async_change_local_icon(
        hass, "heater", LocalIconChange(new_name="radiator", keywords=("warm",))
    )

    icon = parse_icon((folder / "radiator.svg").read_bytes())
    assert icon.origin is not None
    assert icon.origin.source == "iconify:lucide:heater"
    assert icon.keywords == ("warm",)


@pytest.mark.usefixtures("api")
async def test_saving_a_refused_icon_writes_nothing(
    hass: HomeAssistant, folder: Path
) -> None:
    """The same refusal as in the search."""
    connection = await _ask(
        local_icons_create.SpookWebSocketCommand,
        hass,
        iconify="lucide:dashed",
        name="dashed",
    )

    assert _error(connection) == "dashes"
    assert not _files_in(folder)


def test_the_reader_follows_only_links_to_a_web_page() -> None:
    """A file written by hand ends up as a link in the panel."""
    icon = parse_icon(
        b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><metadata>'
        b"<source>iconify:odd:thing</source>"
        b'<license href="javascript:alert(1)">MIT</license>'
        b'<author href="https://example.com">Somebody</author>'
        b'</metadata><path d="M4 4h16v16H4z"/></svg>'
    )

    assert icon.origin == IconOrigin(
        source="iconify:odd:thing",
        license="MIT",
        author="Somebody",
        author_url="https://example.com",
    )


async def test_an_agent_searches_iconify(
    hass: HomeAssistant, api: AiohttpClientMocker
) -> None:
    """Names it can hand to spook__add_icon, each with set and licence."""
    api.get(f"{API}/search", json=_search_answer(["lucide:heater"]))

    result = await _agent_search(hass, query="heater")

    assert result.data["icons"] == [
        {"icon": "lucide:heater", "set": "Lucide", "license": "ISC"}
    ]


@pytest.mark.usefixtures("api")
async def test_an_agent_adds_an_icon_of_iconify(
    hass: HomeAssistant, folder: Path
) -> None:
    """With where it came from, to pass the licence on."""
    result = await add_icon.SpookTool()._async_run(  # noqa: SLF001
        hass, {"iconify": "lucide:heater", "name": "heater"}, MagicMock()
    )

    assert result.data["icon"] == "my:heater"
    assert result.data["license"] == "ISC"
    assert result.data["source"] == "iconify:lucide:heater"
    assert parse_icon((folder / "heater.svg").read_bytes()).keywords == ("heater",)


async def test_an_agent_gives_one_drawing(hass: HomeAssistant, folder: Path) -> None:
    """An SVG or an icon of Iconify, never both, never neither."""
    result = await add_icon.SpookTool()._async_run(  # noqa: SLF001
        hass, {"name": "heater"}, MagicMock()
    )

    assert "one of them" in result.data["error"]
    assert not _files_in(folder)


# Logo sets, by Iconify's category and by prefix.
_WITH_BRANDS = {
    **COLLECTIONS,
    "simple-icons": {**_LUCIDE, "name": "Simple Icons", "category": "Brands / Social"},
    "devicon-plain": {**_LUCIDE, "name": "Devicon Plain", "category": "Programming"},
    "fa6-brands": {**_LUCIDE, "name": "Font Awesome Brands", "category": None},
}


async def _agent_search(hass: HomeAssistant, **args: Any) -> Any:
    """Return what the agent tool answers, after its schema."""
    return await search_iconify.SpookTool()._async_run(  # noqa: SLF001
        hass, search_iconify.SpookTool.parameters(args), MagicMock()
    )


async def test_an_agent_search_leaves_out_logo_sets(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    """Test logo sets, where "fire" finds Firefox, are searched only when asked."""
    aioclient_mock.get(f"{API}/collections", json=_WITH_BRANDS)
    aioclient_mock.get(
        f"{API}/search", json=_search_answer([f"lucide:flame-{n}" for n in range(9)])
    )

    await _agent_search(hass, query="fire")
    await _agent_search(hass, query="fire", include_brands=True)
    await _agent_search(hass, query="fire", sets=["simple-icons"])

    by_default, with_brands, named = (
        call[1].query["prefixes"] for call in _calls_to(aioclient_mock, "/search")
    )
    assert by_default == "lucide,mdi,odd"
    assert with_brands == "devicon-plain,fa6-brands,lucide,mdi,odd,simple-icons"
    assert named == "simple-icons"


async def test_the_panel_still_searches_every_set(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    """The panel shows what it finds, logo sets too: a person picks there."""
    aioclient_mock.get(f"{API}/collections", json=_WITH_BRANDS)
    aioclient_mock.get(f"{API}/search", json=_search_answer([]))

    await iconify.async_search(hass, "fire")

    assert (
        "simple-icons" in _calls_to(aioclient_mock, "/search")[0][1].query["prefixes"]
    )


async def test_an_agent_search_of_little_tries_each_word(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    """Test each word is searched when the whole finds little, the last first."""
    aioclient_mock.get(f"{API}/collections", json=COLLECTIONS)
    aioclient_mock.get(
        f"{API}/search", params={"query": "Pellet stove"}, json=_search_answer([])
    )
    aioclient_mock.get(
        f"{API}/search",
        params={"query": "stove"},
        json=_search_answer(["mdi:stove", "lucide:heater"]),
    )
    aioclient_mock.get(
        f"{API}/search",
        params={"query": "pellet"},
        json=_search_answer(["mdi:grain", "mdi:stove"]),
    )

    result = await _agent_search(hass, query="Pellet stove")

    assert [(row["icon"], row["found_by"]) for row in result.data["icons"]] == [
        ("mdi:stove", "stove"),
        ("lucide:heater", "stove"),
        ("mdi:grain", "pellet"),
    ]
    assert result.data["searched"] == {"Pellet stove": 0, "stove": 2, "pellet": 2}
    assert "each word" in result.data["searched_note"]


async def test_an_agent_search_that_finds_plenty_asks_once(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    """Enough for the whole query: no word is searched on its own."""
    aioclient_mock.get(f"{API}/collections", json=COLLECTIONS)
    plenty = [f"lucide:heater-{number}" for number in range(iconify_words.FEW)]
    aioclient_mock.get(f"{API}/search", json=_search_answer(plenty))

    result = await _agent_search(hass, query="space heater")

    assert len(_calls_to(aioclient_mock, "/search")) == 1
    assert "searched" not in result.data
    assert all("found_by" not in row for row in result.data["icons"])


def test_the_words_to_try_most_telling_first() -> None:
    """The last word is the thing, the rest says which kind; filler is left out."""
    assert iconify_words.words_to_try("pellet stove") == ["stove", "pellet"]
    assert iconify_words.words_to_try("icon of a washing machine") == [
        "machine",
        "washing",
    ]
    assert not iconify_words.words_to_try("stove")
    assert not iconify_words.words_to_try("fan fan")
    assert not iconify_words.words_to_try("the icon")

    # One word left once the filler is out: the whole query had more.
    assert iconify_words.words_to_try("icon of a heater") == ["heater"]
