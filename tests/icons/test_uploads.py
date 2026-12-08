"""Tests for saving an uploaded SVG file as one of your icons.

The panel shows what the cleaner makes of a file with
`spook/local_icons/clean`, and saves it with `spook/local_icons/create`,
which cleans it again: what a browser sends is never taken as cleaned. A file
in the folder that Spook cannot use is cleaned up the same way, from its
repair, and kept next to it as `<file>.original`.
"""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

import base64
from pathlib import Path
from typing import TYPE_CHECKING, Any
from unittest.mock import MagicMock

from homeassistant.data_entry_flow import FlowResultType

from custom_components.spook.icons import local_icons
from custom_components.spook.ectoplasms.spook.repairs.unusable_icon_files import (
    SpookRepair,
)
from custom_components.spook.ectoplasms.spook.tools import add_icon
from custom_components.spook.ectoplasms.spook.websocket import (
    local_icons_clean,
    local_icons_create,
)
from custom_components.spook.icons.cleaning import icon_file_content
from custom_components.spook.icons.local_icon_writing import (
    LocalIconWriteError,
    async_create_local_icon,
)
from custom_components.spook.icons.local_icons import (
    async_setup_local_icons,
    parse_icon,
)
from custom_components.spook.repairs import (
    UnusableIconFileFixFlow,
    async_create_fix_flow,
)
import pytest
import voluptuous as vol
from tests.repair_helpers import wire_fix_flow

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">{}</svg>'
_SQUARE = _SVG.format('<path d="M4 4h16v16H4z"/>')
_STROKED = _SVG.format(
    '<path d="M4 12H20" fill="none" stroke="currentColor" stroke-width="2"/>'
)


_PICTURES = Path(__file__).parents[1] / "fixtures" / "picture_tracing"
_CAT = base64.b64encode((_PICTURES / "silhouette-cat.png").read_bytes()).decode()
_LOGO = base64.b64encode((_PICTURES / "logo.png").read_bytes()).decode()


def _files_in(folder: Path) -> list[str]:
    """Return the names of the files in a folder, sorted."""
    return sorted(file.name for file in folder.iterdir())


@pytest.fixture(name="folder")
async def fixture_folder(hass: HomeAssistant, tmp_path: Path) -> AsyncIterator[Path]:
    """Set up the reader on a configuration with an empty icon folder."""
    hass.config.config_dir = str(tmp_path)
    folder = tmp_path / "spook" / "icons"
    folder.mkdir(parents=True)
    unload = await async_setup_local_icons(hass)
    yield folder
    unload()


async def _ask(command: type, hass: HomeAssistant, **fields: Any) -> MagicMock:
    """Ask a command, the way the websocket does after its schema."""
    connection = MagicMock()
    msg = {"id": 1, **vol.Schema(command.schema)(fields)}
    await command().async_handle(hass, connection, msg)
    return connection


async def _clean(hass: HomeAssistant, **fields: Any) -> dict[str, Any]:
    """Return what `spook/local_icons/clean` answers."""
    connection = await _ask(local_icons_clean.SpookWebSocketCommand, hass, **fields)
    connection.send_error.assert_not_called()
    return connection.send_result.call_args.args[1]


async def _create(hass: HomeAssistant, **fields: Any) -> MagicMock:
    """Return the connection `spook/local_icons/create` answered on."""
    return await _ask(local_icons_create.SpookWebSocketCommand, hass, **fields)


def _error(connection: MagicMock) -> str:
    """Return the code a command failed with."""
    connection.send_result.assert_not_called()
    return connection.send_error.call_args.args[1]


def test_writing_is_for_administrators() -> None:
    """Both commands are about the configuration's files."""
    assert local_icons_clean.SpookWebSocketCommand.admin_only is True
    assert local_icons_create.SpookWebSocketCommand.admin_only is True


def test_saving_takes_no_cleaned_paths_from_the_browser() -> None:
    """The schema has no field for a path: the file is cleaned again."""
    schema = vol.Schema(local_icons_create.SpookWebSocketCommand.schema)
    with pytest.raises(vol.Invalid):
        schema({"name": "boat", "content": _SQUARE, "path": "M0 0h24v24H0z"})


def test_one_source_at_a_time() -> None:
    """The text of a file, or a file in the folder: not both."""
    schema = vol.Schema(local_icons_clean.SpookWebSocketCommand.schema)
    with pytest.raises(vol.Invalid):
        schema({"content": _SQUARE, "file": "boat.svg"})


async def test_clean_shows_what_came_out_and_writes_nothing(
    hass: HomeAssistant, folder: Path
) -> None:
    """The icon, the notes, the original, and the name it would get."""
    answer = await _clean(hass, content=_STROKED, file_name="Heat Pump.svg")

    assert answer["name"] == "heat-pump"
    assert answer["taken"] is False
    icon = answer["icon"]
    assert icon["viewBox"] == "0 0 24 24"
    assert icon["fitted"] is False
    assert icon["notes"] == [{"code": "outlined", "placeholders": {}}]
    assert icon["original"] == [{"path": icon["path"], "opacity": 1.0}]
    assert icon["size"] == len(icon_file_content(icon["path"]))
    assert not _files_in(folder)


async def test_clean_answers_a_refused_file_with_why(
    hass: HomeAssistant, folder: Path
) -> None:
    """Not an error: one bad file in a batch is no failure of the command."""
    del folder
    answer = await _clean(hass, content="<svg><text>Hi</text></svg>")

    assert "icon" not in answer
    assert answer["refused"]["code"] == "text"
    assert answer["refused"]["message"].startswith("it has text in it")


async def test_clean_traces_a_picture_and_says_how(
    hass: HomeAssistant, folder: Path
) -> None:
    """A picture is traced, the threshold Spook picked said, for the slider."""
    answer = await _clean(hass, picture=_CAT, file_name="Silhouette Cat.png")

    assert answer["name"] == "silhouette-cat"
    assert answer["trace"] == {"threshold": 50, "smoothing": 50, "invert": False}
    icon = answer["icon"]
    assert icon["fitted"] is True
    assert icon["notes"] == [{"code": "traced", "placeholders": {}}]
    # The browser has the picture itself to show next to it.
    assert icon["original"] == []
    assert parse_icon(icon_file_content(icon["path"])).path == icon["path"]
    assert not _files_in(folder)


async def test_clean_keeps_the_settings_of_a_refused_picture(
    hass: HomeAssistant, folder: Path
) -> None:
    """Nothing left at a threshold is refused, with the settings to try another."""
    del folder
    answer = await _clean(hass, picture=_LOGO, threshold=99, smoothing=10)

    assert answer["refused"]["code"] == "picture_nothing"
    assert answer["trace"] == {"threshold": 99, "smoothing": 10, "invert": False}


async def test_clean_says_what_is_no_picture(hass: HomeAssistant, folder: Path) -> None:
    """A file that is no picture Spook reads is refused, without settings."""
    del folder
    answer = await _clean(hass, picture=base64.b64encode(_SQUARE.encode()).decode())

    assert answer["refused"]["code"] == "picture_unreadable"
    assert "trace" not in answer


def test_a_picture_comes_in_base64() -> None:
    """Anything else is refused by the schema, before it is read."""
    schema = vol.Schema(local_icons_clean.SpookWebSocketCommand.schema)
    with pytest.raises(vol.Invalid):
        schema({"picture": "not base64 at all!"})
    with pytest.raises(vol.Invalid):
        schema({"picture": _CAT, "content": _SQUARE})
    with pytest.raises(vol.Invalid):
        schema({"picture": _CAT, "threshold": 100})


async def test_create_traces_a_picture_again_with_the_settings_asked(
    hass: HomeAssistant, folder: Path
) -> None:
    """What the preview showed is never taken: the picture is traced again."""
    preview = await _clean(hass, picture=_CAT, threshold=30, smoothing=90)
    connection = await _create(
        hass, picture=_CAT, threshold=30, smoothing=90, name="cat"
    )

    connection.send_result.assert_called_once_with(1, {"icon": "my:cat"})
    written = parse_icon((folder / "cat.svg").read_bytes())
    assert written.path == preview["icon"]["path"]

    other = await _create(hass, picture=_CAT, name="cat-rough", smoothing=0)
    other.send_error.assert_not_called()
    assert parse_icon((folder / "cat-rough.svg").read_bytes()).path != written.path


async def test_create_refuses_a_picture_that_cannot_be_traced(
    hass: HomeAssistant, folder: Path
) -> None:
    """Nothing is written, and why is the error."""
    connection = await _create(hass, picture=_LOGO, threshold=99, name="spook")

    assert _error(connection) == "picture_nothing"
    assert not _files_in(folder)


async def test_clean_says_a_name_is_taken(hass: HomeAssistant, folder: Path) -> None:
    """So the panel can ask to replace it."""
    (folder / "boat.svg").write_text(_SQUARE)

    answer = await _clean(hass, content=_SQUARE, file_name="boat.svg")

    assert answer["taken"] is True


async def test_create_writes_a_cleaned_icon_the_reader_takes(
    hass: HomeAssistant, folder: Path
) -> None:
    """Written as Spook's own SVG, and in the set right away."""
    connection = await _create(hass, content=_STROKED, name="heat-pump")

    connection.send_result.assert_called_once_with(1, {"icon": "my:heat-pump"})
    written = (folder / "heat-pump.svg").read_bytes()
    assert b"stroke" not in written
    assert parse_icon(written).view_box == "0 0 24 24"
    found = hass.data[local_icons.DATA_LOCAL_ICONS].current
    assert "heat-pump" in found.icons


async def test_create_makes_the_folder(hass: HomeAssistant, tmp_path: Path) -> None:
    """The first icon from the panel, without a folder yet."""
    hass.config.config_dir = str(tmp_path)
    unload = await async_setup_local_icons(hass)

    connection = await _create(hass, content=_SQUARE, name="square")

    connection.send_result.assert_called_once_with(1, {"icon": "my:square"})
    assert (tmp_path / "spook" / "icons" / "square.svg").is_file()
    unload()


async def test_create_refuses_a_name_no_icon_can_have(
    hass: HomeAssistant, folder: Path
) -> None:
    """Checked before it touches a path: no slashes, no dots."""
    for name in ("../boat", "Boat", "boat.svg", "a--b"):
        connection = await _create(hass, content=_SQUARE, name=name)
        assert _error(connection) == "invalid_name"
    assert not _files_in(folder)


async def test_create_does_not_write_over_an_icon_unless_asked(
    hass: HomeAssistant, folder: Path
) -> None:
    """Taken, until the panel says to replace it."""
    (folder / "boat.svg").write_text(_SVG.format('<path d="M0 0h2v2z"/>'))

    assert _error(await _create(hass, content=_SQUARE, name="boat")) == "name_taken"

    connection = await _create(hass, content=_SQUARE, name="boat", replace=True)
    connection.send_result.assert_called_once()
    assert parse_icon((folder / "boat.svg").read_bytes()).path == "M4 4H20V20H4Z"


async def test_create_refuses_a_file_that_cannot_be_cleaned(
    hass: HomeAssistant, folder: Path
) -> None:
    """With the code the clean gave."""
    connection = await _create(hass, content="<svg><text>Hi</text></svg>", name="hi")

    assert _error(connection) == "text"
    assert not _files_in(folder)


async def test_create_stops_at_the_most_icons_a_folder_holds(
    hass: HomeAssistant, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A new name is refused; replacing one that is there is not."""
    monkeypatch.setattr("custom_components.spook.icons.local_icon_writing.MAX_ICONS", 2)
    (folder / "a.svg").write_text(_SQUARE)
    (folder / "b.svg").write_text(_SQUARE)

    assert _error(await _create(hass, content=_SQUARE, name="c")) == "too_many"
    (
        await _create(hass, content=_SQUARE, name="b", replace=True)
    ).send_result.assert_called_once()


async def test_a_file_spook_cannot_use_is_cleaned_up_in_its_place(
    hass: HomeAssistant, folder: Path
) -> None:
    """The cleaned icon takes its place, the file is kept next to it."""
    (folder / "Heat Pump.svg").write_text(_STROKED)
    await local_icons.async_get_local_icons(hass)

    answer = await _clean(hass, file="Heat Pump.svg")
    assert answer["name"] == "heat-pump"
    assert answer["icon"]["notes"] == [{"code": "outlined", "placeholders": {}}]

    connection = await _create(hass, file="Heat Pump.svg", name="heat-pump")

    connection.send_result.assert_called_once_with(1, {"icon": "my:heat-pump"})
    assert _files_in(folder) == [
        "Heat Pump.svg.original",
        "heat-pump.svg",
    ]
    assert (folder / "Heat Pump.svg.original").read_text() == _STROKED
    found = hass.data[local_icons.DATA_LOCAL_ICONS].current
    assert found.unusable == {}
    assert "heat-pump" in found.icons


async def test_a_file_cleaned_up_under_its_own_name_keeps_the_original(
    hass: HomeAssistant, folder: Path
) -> None:
    """`ball.svg` stays `ball.svg`, and the one before is `ball.svg.original`."""
    ball = _SVG.format('<circle cx="12" cy="12" r="10"/>')
    (folder / "ball.svg").write_text(ball)
    (folder / "ball.svg.original").write_text("an older one")

    connection = await _create(hass, file="ball.svg", name="ball")

    connection.send_result.assert_called_once()
    assert (folder / "ball.svg.original").read_text() == "an older one"
    assert (folder / "ball.svg.original.2").read_text() == ball
    assert parse_icon((folder / "ball.svg").read_bytes())


async def test_a_file_outside_the_folder_is_never_read(
    hass: HomeAssistant, folder: Path
) -> None:
    """Only a plain name of a file in the folder."""
    (folder.parent / "secret.svg").write_text(_SQUARE)

    for file in ("../secret.svg", "/etc/passwd", "..", "missing.svg"):
        connection = await _ask(
            local_icons_clean.SpookWebSocketCommand, hass, file=file
        )
        assert _error(connection) == "not_found"


async def test_create_never_takes_an_old_name(
    hass: HomeAssistant, folder: Path
) -> None:
    """An old name still draws the icon renamed from it: not even replaced."""
    (folder / "sail-boat.svg").write_text(
        _SVG.format(
            '<metadata><aliases>boat</aliases></metadata><path d="M4 4h16v16H4z"/>'
        )
    )

    connection = await _create(hass, content=_SQUARE, name="boat", replace=True)

    assert _error(connection) == "name_taken"
    assert _files_in(folder) == ["sail-boat.svg"]


async def test_the_writer_never_writes_through_a_link(
    hass: HomeAssistant, folder: Path
) -> None:
    """A link in the folder, to anywhere, is not written over."""
    outside = folder.parent / "outside.svg"
    outside.write_text("mine")
    (folder / "boat.svg").symlink_to(outside)

    with pytest.raises(LocalIconWriteError) as err:
        await async_create_local_icon(hass, "boat", _SQUARE.encode(), overwrite=True)

    assert err.value.code == "name_taken"
    assert outside.read_text() == "mine"


async def test_the_writer_refuses_what_the_reader_would(
    hass: HomeAssistant, folder: Path
) -> None:
    """The gate: nothing is written that `parse_icon` does not take."""
    with pytest.raises(LocalIconWriteError) as err:
        await async_create_local_icon(hass, "ball", b"<svg><circle r='1'/></svg>")

    assert err.value.code == "not_written"
    assert not _files_in(folder)


async def test_the_writer_refuses_a_folder_that_is_a_link(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    """The folder itself is not followed somewhere else either."""
    hass.config.config_dir = str(tmp_path)
    (tmp_path / "elsewhere").mkdir()
    (tmp_path / "spook").mkdir()
    (tmp_path / "spook" / "icons").symlink_to(tmp_path / "elsewhere")
    unload = await async_setup_local_icons(hass)

    with pytest.raises(LocalIconWriteError) as err:
        await async_create_local_icon(hass, "boat", _SQUARE.encode())

    unload()
    assert err.value.code == "folder"
    assert not _files_in(tmp_path / "elsewhere")


async def test_the_repair_offers_to_clean_up(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, folder: Path
) -> None:
    """Fixable, with the file in its data, pointing at the panel."""
    (folder / "Heat Pump.svg").write_text(_STROKED)
    await SpookRepair(hass)._async_inspect_with_cleanup()  # noqa: SLF001

    issue_id = "spook_unusable_icon_files_Heat Pump.svg"
    issue = issue_registry.async_get_issue("spook", issue_id)
    assert issue
    assert issue.is_fixable is True
    assert issue.data
    assert issue.data["unusable_icon_file"] == "Heat Pump.svg"

    flow = await async_create_fix_flow(hass, issue_id, dict(issue.data))
    assert isinstance(flow, UnusableIconFileFixFlow)
    flow = wire_fix_flow(hass, flow, issue_id)
    flow.data = dict(issue.data)

    menu = await flow.async_step_init()
    assert menu["type"] is FlowResultType.MENU
    assert menu["menu_options"] == ["clean_up", "manage", "ignore"]
    assert menu["description_placeholders"] == {
        "file": "Heat Pump.svg",
        "folder": "spook/icons",
        "icon": "my:heat-pump",
        "reason": issue.translation_placeholders["reason"],
    }

    result = await flow.async_step_clean_up()
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "clean_up"
    assert result["description_placeholders"] == {
        "file": "Heat Pump.svg",
        "url": "/spook/tools/icons?clean=Heat%20Pump.svg",
    }
    # Nothing changed: the panel does that, after a look.
    assert (folder / "Heat Pump.svg").read_text() == _STROKED


async def _add(hass: HomeAssistant, **args: Any) -> dict[str, Any]:
    """Return what the agent tool answers."""
    result = await add_icon.SpookTool()._async_run(hass, args, MagicMock())  # noqa: SLF001
    return result.data


async def test_an_agent_adds_a_drawing_as_an_icon(
    hass: HomeAssistant, folder: Path
) -> None:
    """Cleaned like an upload, with what was changed in words."""
    answer = await _add(hass, svg=_STROKED, name="my:heat-pump")

    assert answer == {
        "action": "created",
        "icon": "my:heat-pump",
        "changed": ["lines became outlines, as icons are filled"],
    }
    assert parse_icon((folder / "heat-pump.svg").read_bytes())


async def test_an_agent_never_replaces_an_icon(
    hass: HomeAssistant, folder: Path
) -> None:
    """A taken name is refused, and the file stays as it was."""
    (folder / "boat.svg").write_text(_SQUARE)

    answer = await _add(hass, svg=_STROKED, name="boat")

    assert "is taken" in answer["error"]
    assert (folder / "boat.svg").read_text() == _SQUARE


async def test_an_agent_hears_why_a_drawing_is_refused(
    hass: HomeAssistant, folder: Path
) -> None:
    """In words it can pass on, and nothing is written."""
    answer = await _add(hass, svg=_SVG.format("<text>Hi</text>"), name="hi")
    assert answer["error"].startswith("The drawing cannot be an icon: it has text")

    answer = await _add(hass, svg=_SQUARE, name="Big Boat")
    assert "no name an icon can have" in answer["error"]
    assert not _files_in(folder)


async def test_an_agent_traces_a_picture_into_an_icon(
    hass: HomeAssistant, folder: Path
) -> None:
    """Base64 as a data URL, wrapped over lines, is traced like in the panel."""
    wrapped = "\n".join(_CAT[start : start + 76] for start in range(0, len(_CAT), 76))

    answer = await _add(
        hass, picture=f"data:image/png;base64,{wrapped}", name="cat", smoothing=90
    )

    assert answer["action"] == "created"
    assert answer["icon"] == "my:cat"
    assert "traced from a picture" in answer["changed"][0]
    # Traced the way the panel's preview traces it, threshold and all.
    preview = await _clean(hass, picture=_CAT, smoothing=90)
    assert answer["trace"] == preview["trace"]
    assert parse_icon((folder / "cat.svg").read_bytes())


async def test_an_agent_traces_a_picture_in_the_configuration(
    hass: HomeAssistant, folder: Path, tmp_path: Path
) -> None:
    """A file in www is read; outside the open folders, nothing is."""
    www = tmp_path / "www"
    www.mkdir()
    (www / "cat.png").write_bytes((_PICTURES / "silhouette-cat.png").read_bytes())
    (tmp_path / "logo.png").write_bytes((_PICTURES / "logo.png").read_bytes())
    (tmp_path / ".storage").mkdir()
    hass.config.allowlist_external_dirs = {str(www)}

    answer = await _add(hass, picture_file="www/cat.png", name="cat")
    assert answer["icon"] == "my:cat"

    for given in ("logo.png", "www/../logo.png", "/etc/hostname", ".storage/x"):
        answer = await _add(hass, picture_file=given, name="other")
        assert "is not in a folder of the configuration" in answer["error"], given

    answer = await _add(hass, picture_file="www/gone.png", name="other")
    assert "There is no file 'www/gone.png'" in answer["error"]
    assert _files_in(folder) == ["cat.svg"]


async def test_an_agent_hears_a_picture_is_too_big(
    hass: HomeAssistant, folder: Path, tmp_path: Path
) -> None:
    """Over 2 MB is refused, sent along or as a file, before it is decoded."""
    huge = b"\x89PNG" + bytes(2 * 1024 * 1024)

    answer = await _add(hass, picture=base64.b64encode(huge).decode(), name="big")
    assert answer["code"] == "too_big"
    assert "over 2048 KB" in answer["error"]

    www = tmp_path / "www"
    www.mkdir()
    (www / "big.png").write_bytes(huge)
    hass.config.allowlist_external_dirs = {str(www)}

    answer = await _add(hass, picture_file="www/big.png", name="big")
    assert answer["code"] == "too_big"
    assert answer["error"].startswith("The picture cannot be an icon: it is")
    assert not _files_in(folder)


async def test_an_agent_hears_nothing_is_left_at_the_threshold(
    hass: HomeAssistant, folder: Path
) -> None:
    """With the threshold used, so it can try another, and nothing written."""
    answer = await _add(hass, picture=_LOGO, name="spook", threshold=99, smoothing=10)

    assert answer["code"] == "picture_nothing"
    assert "nothing of it is left to trace" in answer["error"]
    assert "another threshold, or invert, may work" in answer["error"]
    assert answer["trace"] == {"threshold": 99, "smoothing": 10, "invert": False}
    assert not _files_in(folder)


async def test_an_agent_traces_only_a_picture(
    hass: HomeAssistant, folder: Path
) -> None:
    """One source at a time, and tracing settings only for a picture."""
    answer = await _add(hass, picture=_CAT, svg=_SQUARE, name="cat")
    assert "one of them" in answer["error"]

    answer = await _add(hass, svg=_SQUARE, name="square", threshold=40)
    assert "for a picture only" in answer["error"]

    answer = await _add(hass, picture="not base64 at all!", name="cat")
    assert "not written in base64" in answer["error"]
    assert not _files_in(folder)
