"""Tests for changing the `my:` icons: keywords, a new name, and removing one.

The file is the truth. Keywords and old names go inside it, in
`<metadata>`, and whatever is written, the strict reader reads back.
"""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import MagicMock

from custom_components.spook.icons import checking as icon_checking
from custom_components.spook.ectoplasms.spook.tools import update_my_icon
from custom_components.spook.ectoplasms.spook.websocket import (
    local_icons_delete,
    local_icons_list,
    local_icons_update,
)
from custom_components.spook.icons.usage import DATA_ICON_USAGE
from custom_components.spook.icons.local_icon_writing import (
    LocalIconChange,
    LocalIconWriteError,
    async_change_local_icon,
    async_delete_local_icon,
    with_words,
)
from custom_components.spook.icons.local_icons import (
    MAX_FILE_SIZE,
    async_get_local_icons,
    async_setup_local_icons,
    parse_icon,
    tidy_keywords,
)
import pytest
from tests.icons.icon_helpers import install_frontend

from homeassistant.core import CoreState
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers.llm import LLMContext

if TYPE_CHECKING:
    from collections.abc import AsyncIterator
    from pathlib import Path

    from homeassistant.core import HomeAssistant

_BOAT = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">\n'
    '  <path d="M2 20h20l-3-6H5z"/>\n'
    "</svg>\n"
)
_SHED = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M1 1z"/></svg>'
_BALL = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle r="1"/></svg>'
)

# What Inkscape writes, more or less: namespaces of its own, notes, comments.
_INKSCAPE = b"""<?xml version="1.0" encoding="UTF-8"?>
<svg
   xmlns="http://www.w3.org/2000/svg"
   xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
   xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"
   viewBox="0 0 24 24"
   inkscape:version="1.3">
  <sodipodi:namedview id="view" inkscape:zoom="8"/>
  <!-- the hull -->
  <path inkscape:label="hull" d="M2 20h20l-3-6H5z"/>
</svg>
"""


def _write(folder: Path, files: dict[str, str]) -> None:
    """Put these files in the folder."""
    folder.mkdir(parents=True, exist_ok=True)
    for name, content in files.items():
        (folder / name).write_text(content, encoding="utf-8")


@pytest.fixture(name="folder")
async def fixture_folder(hass: HomeAssistant, tmp_path: Path) -> AsyncIterator[Path]:
    """Give the configuration a folder with a boat, a shed and a broken ball."""
    hass.config.config_dir = str(tmp_path)
    folder = tmp_path / "spook" / "icons"
    await hass.async_add_executor_job(
        _write, folder, {"boat.svg": _BOAT, "shed.svg": _SHED, "ball.svg": _BALL}
    )
    unload = await async_setup_local_icons(hass)
    yield folder
    unload()
    if (usage := hass.data.get(DATA_ICON_USAGE)) is not None:
        usage.async_stop()


def test_words_go_in_the_metadata_and_read_back() -> None:
    """Keywords and old names in `<metadata>`, read back by the strict reader."""
    written = with_words(
        _BOAT.encode(), keywords=["Sail Boat", "harbour"], aliases=["ship"]
    )

    assert written.decode() == (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">\n'
        "  <metadata>\n"
        "    <keywords>sail-boat, harbour</keywords>\n"
        "    <aliases>ship</aliases>\n"
        "  </metadata>\n"
        '  <path d="M2 20h20l-3-6H5z" />\n'
        "</svg>\n"
    )
    icon = parse_icon(written)
    assert icon.keywords == ("sail-boat", "harbour")
    assert icon.aliases == ("ship",)
    assert icon.path == "M2 20h20l-3-6H5z"


def test_what_an_editor_wrote_stays() -> None:
    """Its namespaces keep their prefixes, its comments and notes stay."""
    written = with_words(_INKSCAPE, keywords=["boat"], aliases=[]).decode()

    assert 'xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"' in written
    assert '<sodipodi:namedview id="view" inkscape:zoom="8" />' in written
    assert "<!-- the hull -->" in written
    assert '<path inkscape:label="hull" d="M2 20h20l-3-6H5z" />' in written
    assert "ns0" not in written
    assert parse_icon(written.encode()).keywords == ("boat",)


def test_words_are_replaced_and_go_when_empty() -> None:
    """Writing again replaces them. Without any, `<metadata>` goes too."""
    once = with_words(_BOAT.encode(), keywords=["boat"], aliases=["ship"])
    again = with_words(once, keywords=["sailing"], aliases=["ship"])
    assert parse_icon(again).keywords == ("sailing",)
    assert again.decode().count("<keywords>") == 1

    empty = with_words(again, keywords=[], aliases=[])
    assert "metadata" not in empty.decode()
    assert not parse_icon(empty).keywords


def test_words_of_another_editor_in_metadata_stay() -> None:
    """A `<metadata>` with something else in it stays, with that in it."""
    content = _BOAT.replace(
        '  <path d="M2', '  <metadata><title>Mine</title></metadata>\n  <path d="M2'
    ).encode()

    written = with_words(content, keywords=["boat"], aliases=[])
    assert "<title>Mine</title>" in written.decode()
    assert (
        "<title>Mine</title>" in with_words(written, keywords=[], aliases=[]).decode()
    )


def test_a_file_without_a_namespace_gets_one() -> None:
    """Read the same either way: the SVG namespace is the file's own."""
    content = b'<svg viewBox="0 0 24 24"><path d="M1 1z"/></svg>'

    written = with_words(content, keywords=["dot"], aliases=[])

    assert written.decode() == (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">'
        '<metadata><keywords>dot</keywords></metadata><path d="M1 1z" /></svg>\n'
    )


def test_keywords_written_by_hand_are_found_like_the_picker_finds_them() -> None:
    """`Heat Pump` is `heat-pump`: the picker turns spaces into hyphens."""
    content = _BOAT.replace(
        '  <path d="M2',
        "  <metadata><keywords>Heat Pump, , boat,boat</keywords>"
        "<aliases>old-boat, Not A Name</aliases></metadata>\n"
        '  <path d="M2',
    ).encode()

    icon = parse_icon(content)

    assert icon.keywords == ("heat-pump", "boat")
    assert icon.aliases == ("old-boat",)


def test_keywords_are_tidied() -> None:
    """Lower case, hyphens for spaces, a comma makes two, each once."""
    assert tidy_keywords(["Heat  Pump", "a, b", "", "a", "  "]) == (
        "heat-pump",
        "a",
        "b",
    )


async def test_keywords_are_written_into_the_file(
    hass: HomeAssistant, folder: Path
) -> None:
    """The panel's list and the picker's both get them right away."""
    name, icon = await async_change_local_icon(
        hass, "boat", LocalIconChange(keywords=("sailing", "Harbour Town"))
    )

    assert name == "boat"
    assert icon.keywords == ("sailing", "harbour-town")
    content = (folder / "boat.svg").read_bytes()
    assert parse_icon(content).keywords == ("sailing", "harbour-town")

    connection = MagicMock()
    await local_icons_list.SpookWebSocketCommand().async_handle(
        hass, connection, {"id": 1}
    )
    boat = connection.send_result.call_args.args[1]["icons"][0]
    assert boat == {
        "name": "boat",
        "path": "M2 20h20l-3-6H5z",
        "viewBox": "0 0 24 24",
        "keywords": ["sailing", "harbour-town"],
    }


async def test_a_rename_keeps_the_old_name_working(
    hass: HomeAssistant, folder: Path
) -> None:
    """The file moves, the old name goes in it, and still draws the icon."""
    name, icon = await async_change_local_icon(
        hass, "boat", LocalIconChange(new_name="sailboat")
    )

    assert name == "sailboat"
    assert icon.aliases == ("boat",)
    assert not (folder / "boat.svg").exists()
    assert parse_icon((folder / "sailboat.svg").read_bytes()).aliases == ("boat",)

    found = await async_get_local_icons(hass)
    assert "boat" not in found.icons
    assert found.aliases == {"boat": "sailboat"}
    assert found.resolve("boat") == "sailboat"

    # Twice: both old names answer.
    await async_change_local_icon(hass, "sailboat", LocalIconChange(new_name="yacht"))
    found = await async_get_local_icons(hass)
    assert found.aliases == {"boat": "yacht", "sailboat": "yacht"}

    # And back: a name it had is its own again, and no alias of itself.
    await async_change_local_icon(hass, "yacht", LocalIconChange(new_name="boat"))
    found = await async_get_local_icons(hass)
    assert found.icons["boat"].aliases == ("sailboat", "yacht")


async def test_the_list_hands_out_the_old_names(
    hass: HomeAssistant, folder: Path
) -> None:
    """The dashboard bundle draws the icon for them too."""
    del folder
    await async_change_local_icon(hass, "boat", LocalIconChange(new_name="sailboat"))

    connection = MagicMock()
    await local_icons_list.SpookWebSocketCommand().async_handle(
        hass, connection, {"id": 1}
    )

    icons = connection.send_result.call_args.args[1]["icons"]
    assert [icon["name"] for icon in icons] == ["sailboat", "shed"]
    assert icons[0]["aliases"] == ["boat"]


async def test_an_icon_of_that_name_wins_over_an_old_name(
    hass: HomeAssistant, folder: Path
) -> None:
    """Somebody made a new `boat` after the rename: that one is `my:boat`."""
    await async_change_local_icon(hass, "boat", LocalIconChange(new_name="sailboat"))
    await hass.async_add_executor_job(_write, folder, {"boat.svg": _SHED})

    found = await async_get_local_icons(hass)

    assert found.resolve("boat") == "boat"
    assert "boat" not in found.aliases


@pytest.mark.parametrize(
    ("new_name", "code"),
    [
        ("shed", "name_taken"),
        ("ball", "name_taken"),
        ("Sail Boat", "invalid_name"),
        ("sail_boat", "invalid_name"),
    ],
)
async def test_a_name_that_cannot_be_is_refused(
    hass: HomeAssistant, folder: Path, new_name: str, code: str
) -> None:
    """Another icon's, a broken file's, or no name an icon can have."""
    with pytest.raises(LocalIconWriteError) as caught:
        await async_change_local_icon(hass, "boat", LocalIconChange(new_name=new_name))

    assert caught.value.code == code
    assert (folder / "boat.svg").read_text(encoding="utf-8") == _BOAT


async def test_an_old_name_of_another_icon_is_taken(
    hass: HomeAssistant, folder: Path
) -> None:
    """It still draws that one."""
    del folder
    await async_change_local_icon(hass, "boat", LocalIconChange(new_name="sailboat"))

    with pytest.raises(LocalIconWriteError) as caught:
        await async_change_local_icon(hass, "shed", LocalIconChange(new_name="boat"))

    assert caught.value.code == "name_taken"
    assert "sailboat" in str(caught.value)


@pytest.mark.parametrize("name", ["pumpkin", "ball", "spook:ghost"])
async def test_only_icons_in_the_folder_change(
    hass: HomeAssistant, folder: Path, name: str
) -> None:
    """Not one that is not there, a broken file, or another set."""
    del folder
    with pytest.raises(LocalIconWriteError) as caught:
        await async_change_local_icon(hass, name, LocalIconChange(keywords=("x",)))

    assert caught.value.code == "not_found"


async def test_a_file_that_would_get_too_big_is_left_alone(
    hass: HomeAssistant, folder: Path
) -> None:
    """The reader would refuse it, so it is not written."""
    padded = _BOAT.replace("</svg>", f"<!-- {'x' * (MAX_FILE_SIZE - 700)} --></svg>")
    await hass.async_add_executor_job(_write, folder, {"boat.svg": padded})
    await async_get_local_icons(hass)

    with pytest.raises(LocalIconWriteError) as caught:
        await async_change_local_icon(
            hass,
            "boat",
            LocalIconChange(keywords=tuple(f"keyword-{n}" * 3 for n in range(50))),
        )

    assert caught.value.code == "too_big"
    assert (folder / "boat.svg").read_text(encoding="utf-8") == padded


async def test_nothing_is_left_behind_next_to_the_file(
    hass: HomeAssistant, folder: Path
) -> None:
    """The file is written next to its place first, then put there."""
    await async_change_local_icon(hass, "boat", LocalIconChange(keywords=("a",)))

    files = await hass.async_add_executor_job(lambda: list(folder.iterdir()))
    assert sorted(file.name for file in files) == [
        "ball.svg",
        "boat.svg",
        "shed.svg",
    ]


async def test_delete_removes_the_file(hass: HomeAssistant, folder: Path) -> None:
    """Gone from the folder and from the set."""
    await async_delete_local_icon(hass, "boat")

    assert not (folder / "boat.svg").exists()
    assert "boat" not in (await async_get_local_icons(hass)).icons

    with pytest.raises(LocalIconWriteError) as caught:
        await async_delete_local_icon(hass, "boat")
    assert caught.value.code == "not_found"


async def test_an_old_name_is_no_unknown_icon(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    folder: Path,
) -> None:
    """The repairs know the old names: a dashboard with one is fine."""
    del folder
    install_frontend(monkeypatch, tmp_path / "frontend")

    async def _async_has_dashboard_bundle(_hass: HomeAssistant) -> bool:
        return True

    monkeypatch.setattr(
        icon_checking, "async_has_dashboard_bundle", _async_has_dashboard_bundle
    )
    await async_change_local_icon(hass, "boat", LocalIconChange(new_name="sailboat"))

    icons = await icon_checking.async_require_mdi_icons(hass)

    assert icons.unknown_name("my:boat") is None
    assert icons.unknown_name("my:sailboat") is None
    assert icons.unknown_name("my:pumpkin") == "pumpkin"


async def test_the_commands_answer_and_refuse(
    hass: HomeAssistant, folder: Path
) -> None:
    """The icon as it is after, or the code of why not."""
    connection = MagicMock()
    await local_icons_update.SpookWebSocketCommand().async_handle(
        hass,
        connection,
        {"id": 1, "name": "boat", "new_name": "sailboat", "keywords": ["sea"]},
    )
    connection.send_result.assert_called_once_with(
        1,
        {
            "icon": {
                "name": "sailboat",
                "path": "M2 20h20l-3-6H5z",
                "viewBox": "0 0 24 24",
                "keywords": ["sea"],
                "aliases": ["boat"],
            }
        },
    )

    connection = MagicMock()
    await local_icons_update.SpookWebSocketCommand().async_handle(
        hass, connection, {"id": 2, "name": "sailboat", "new_name": "shed"}
    )
    connection.send_error.assert_called_once()
    assert connection.send_error.call_args.args[:2] == (2, "name_taken")

    connection = MagicMock()
    await local_icons_delete.SpookWebSocketCommand().async_handle(
        hass, connection, {"id": 3, "name": "sailboat"}
    )
    connection.send_result.assert_called_once_with(3)
    assert not (folder / "sailboat.svg").exists()

    connection = MagicMock()
    await local_icons_delete.SpookWebSocketCommand().async_handle(
        hass, connection, {"id": 4, "name": "sailboat"}
    )
    assert connection.send_error.call_args.args[:2] == (4, "not_found")


def test_the_commands_are_for_administrators() -> None:
    """They change files in the configuration."""
    assert local_icons_update.SpookWebSocketCommand.admin_only is True
    assert local_icons_delete.SpookWebSocketCommand.admin_only is True


def _context() -> LLMContext:
    """Return a context for a tool call."""
    return LLMContext(
        platform="test",
        context=None,
        language="en",
        assistant=None,
        device_id=None,
    )


async def test_an_agent_renames_and_gives_keywords(
    hass: HomeAssistant, folder: Path
) -> None:
    """With or without `my:` in front, like a model sends it."""
    result = await update_my_icon.SpookTool()._async_run(  # noqa: SLF001
        hass,
        {"name": "my:boat", "new_name": "my:sailboat", "keywords": ["sea"]},
        _context(),
    )

    assert not result.error
    assert result.data["icon"] == "my:sailboat"
    assert result.data["keywords"] == ["sea"]
    assert result.data["also_answers_to"] == ["my:boat"]
    assert (folder / "sailboat.svg").exists()


async def test_an_agent_is_told_why_not(hass: HomeAssistant, folder: Path) -> None:
    """Nothing asked, or a name that is taken."""
    del folder
    tool = update_my_icon.SpookTool()

    nothing = await tool._async_run(hass, {"name": "boat"}, _context())  # noqa: SLF001
    assert nothing.error

    taken = await tool._async_run(  # noqa: SLF001
        hass, {"name": "boat", "new_name": "shed"}, _context()
    )
    assert taken.error
    assert "Nothing changed" in taken.data["error"]


def _with_dashboard(hass: HomeAssistant, config: dict[str, Any] | None) -> None:
    """Hand Home Assistant one dashboard, or one that cannot be read."""

    async def async_load(*, force: bool) -> dict[str, Any]:
        del force
        if config is None:
            msg = "broken"
            raise HomeAssistantError(msg)
        return config

    hass.data["lovelace"] = SimpleNamespace(
        dashboards={
            "garden": SimpleNamespace(
                url_path="garden", config={"title": "Garden"}, async_load=async_load
            )
        }
    )


async def test_an_old_name_nothing_uses_goes(hass: HomeAssistant, folder: Path) -> None:
    """Out of the file, and no longer drawing the icon."""
    await async_change_local_icon(hass, "boat", LocalIconChange(new_name="sailboat"))
    await async_change_local_icon(hass, "sailboat", LocalIconChange(new_name="yacht"))

    _, icon = await async_change_local_icon(
        hass, "yacht", LocalIconChange(remove_aliases=("boat",))
    )

    assert icon.aliases == ("sailboat",)
    assert parse_icon((folder / "yacht.svg").read_bytes()).aliases == ("sailboat",)
    assert (await async_get_local_icons(hass)).resolve("boat") is None


async def test_an_old_name_still_used_stays(hass: HomeAssistant, folder: Path) -> None:
    """Refused, with the places, and the file as it was."""
    await async_change_local_icon(hass, "boat", LocalIconChange(new_name="sailboat"))
    ar.async_get(hass).async_create("Harbour", icon="my:boat")
    before = (folder / "sailboat.svg").read_bytes()

    with pytest.raises(LocalIconWriteError) as caught:
        await async_change_local_icon(
            hass, "sailboat", LocalIconChange(remove_aliases=("boat",))
        )

    assert caught.value.code == "old_name_in_use"
    assert [usage.name for usage in caught.value.usages] == ["Harbour"]
    assert "Harbour" in str(caught.value)
    assert (folder / "sailboat.svg").read_bytes() == before


async def test_an_old_name_in_any_text_of_a_dashboard_stays(
    hass: HomeAssistant, folder: Path
) -> None:
    """A custom card or a template is passed over by the walks: not here."""
    del folder
    await async_change_local_icon(hass, "boat", LocalIconChange(new_name="sailboat"))
    _with_dashboard(
        hass,
        {
            "views": [
                {
                    "cards": [
                        {"type": "custom:mushroom-entity-card", "icon": "my:boat"},
                        {"type": "markdown", "content": "{{ 'my:boats' }}"},
                    ]
                }
            ]
        },
    )

    with pytest.raises(LocalIconWriteError) as caught:
        await async_change_local_icon(
            hass, "sailboat", LocalIconChange(remove_aliases=("boat",))
        )

    assert caught.value.code == "old_name_in_use"
    assert [(usage.kind, usage.id) for usage in caught.value.usages] == [
        ("dashboard", "garden")
    ]


async def test_an_old_name_is_kept_when_unsure(
    hass: HomeAssistant, folder: Path
) -> None:
    """Starting, or a dashboard that could not be read: no answer is no."""
    del folder
    await async_change_local_icon(hass, "boat", LocalIconChange(new_name="sailboat"))
    remove = LocalIconChange(remove_aliases=("boat",))

    _with_dashboard(hass, None)
    with pytest.raises(LocalIconWriteError) as caught:
        await async_change_local_icon(hass, "sailboat", remove)
    assert caught.value.code == "old_name_unsure"
    assert "garden" in str(caught.value)

    del hass.data["lovelace"]
    hass.set_state(CoreState.starting)
    with pytest.raises(LocalIconWriteError) as caught:
        await async_change_local_icon(hass, "sailboat", remove)
    assert caught.value.code == "old_name_unsure"

    hass.set_state(CoreState.running)
    _, icon = await async_change_local_icon(hass, "sailboat", remove)
    assert not icon.aliases


async def test_a_name_that_was_never_old_is_refused(
    hass: HomeAssistant, folder: Path
) -> None:
    """Only the old names of that icon, not another icon's own name."""
    del folder
    with pytest.raises(LocalIconWriteError) as caught:
        await async_change_local_icon(
            hass, "boat", LocalIconChange(remove_aliases=("shed",))
        )
    assert caught.value.code == "old_name_not_found"


async def test_the_command_and_the_tool_remove_old_names(
    hass: HomeAssistant, folder: Path
) -> None:
    """Both check the home themselves, and the tool hands over the places."""
    await async_change_local_icon(hass, "boat", LocalIconChange(new_name="sailboat"))
    area = ar.async_get(hass).async_create("Harbour", icon="my:boat")

    connection = MagicMock()
    await local_icons_update.SpookWebSocketCommand().async_handle(
        hass,
        connection,
        {"id": 1, "name": "sailboat", "remove_aliases": ["boat"]},
    )
    assert connection.send_error.call_args.args[:2] == (1, "old_name_in_use")

    tool = update_my_icon.SpookTool()
    used = await tool._async_run(  # noqa: SLF001
        hass, {"name": "my:sailboat", "remove_aliases": ["my:boat"]}, _context()
    )
    assert used.error
    assert used.data["used_in"][0]["name"] == "Harbour"

    ar.async_get(hass).async_update(area.id, icon="mdi:sail-boat")
    removed = await tool._async_run(  # noqa: SLF001
        hass, {"name": "my:sailboat", "remove_aliases": ["my:boat"]}, _context()
    )
    assert not removed.error
    assert removed.data["also_answers_to"] == []
    assert not parse_icon((folder / "sailboat.svg").read_bytes()).aliases
