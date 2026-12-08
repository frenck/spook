"""Tests for composing an icon from others, in the panel and by an AI agent.

`spook/local_icons/compose` shows what a recipe makes, an icon to start from
and steps like off or a badge, and writes nothing. Saving composes it again,
with `spook/local_icons/create`, and keeps the recipe in the file, so it
opens in Compose again.

Each step is pinned by where it draws, the way a raster would see it: a
point that must be filled, and one that must not.
"""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any
from unittest.mock import MagicMock

from fontTools.svgLib.path import parse_path
import pathops

from custom_components.spook.icons import drawing as icon_drawing
from custom_components.spook.ectoplasms.spook.tools import compose_icon as tool
from custom_components.spook.ectoplasms.spook.websocket import (
    local_icons_compose,
    local_icons_create,
    local_icons_inspect,
)
from custom_components.spook.icons.cleaning import icon_file_content
from custom_components.spook.icons.composing import (
    RECIPE_SCHEMA,
    Drawing,
    IconComposingError,
    compose_icon,
    read_recipe,
)
from custom_components.spook.icons.local_icon_writing import with_words
from custom_components.spook.icons.local_icons import (
    async_setup_local_icons,
    parse_icon,
)
import pytest
import voluptuous as vol
from tests.icons.icon_helpers import install_frontend, uninstall_frontend

if TYPE_CHECKING:
    from collections.abc import AsyncIterator
    from pathlib import Path

    from homeassistant.core import HomeAssistant

# A square that fills the live area: every step shows on it.
_SQUARE = "M2 2H22V22H2Z"
# Only the left half: what turns, mirrors or flips shows where it went.
_LEFT = "M2 2H12V22H2Z"
# A small square in the middle, for the icon put over or cut out of another.
_DOT = "M10 10H14V14H10Z"


def _filled(data: str | None, *points: tuple[float, float]) -> list[bool]:
    """Return whether path data fills each point."""
    shape = pathops.Path()
    parse_path(data or "", shape.getPen())
    return [shape.contains(point) for point in points]


def _compose(
    steps: list[dict[str, Any]], base: str = _SQUARE, **others: str
) -> tuple[str, str | None]:
    """Return the paths a recipe makes from these drawings, as `mdi:` icons."""
    recipe = RECIPE_SCHEMA({"base": "mdi:base", "steps": steps})
    drawings = {"mdi:base": Drawing(base)} | {
        f"mdi:{name}": Drawing(path) for name, path in others.items()
    }
    composed = compose_icon(recipe, drawings)
    return composed.path, composed.secondary_path


def test_off_cuts_the_slash_with_its_gap_like_the_set() -> None:
    """The same slash and gap as the generator cuts Spook's own off icons."""
    path, secondary = _compose([{"type": "off"}])

    on_the_slash = (12, 12)
    in_the_gap = (13, 11)
    away_from_it = (5, 18)
    assert _filled(path, on_the_slash, in_the_gap, away_from_it) == [True, False, True]
    assert secondary is None

    drawing = pathops.Path()
    parse_path(_SQUARE, drawing.getPen())
    assert path == icon_drawing.path_data(icon_drawing.cut_off(pathops, drawing))


def test_a_badge_sits_in_its_corner_with_room_around_it() -> None:
    """The plus of `cloud-plus`, bottom right, cut out of the icon with a gap."""
    path, _ = _compose([{"type": "badge", "badge": "plus"}])

    middle_of_the_plus = (18, 18)
    between_its_arms = (15, 15)
    the_icon_further_away = (6, 6)
    assert _filled(
        path, middle_of_the_plus, between_its_arms, the_icon_further_away
    ) == [
        True,
        False,
        True,
    ]


def test_a_badge_goes_in_the_corner_asked() -> None:
    """Top left is the bottom right one, moved: the icon is cut there."""
    path, _ = _compose([{"type": "badge", "badge": "plus", "corner": "top-left"}])

    assert _filled(path, (6, 6), (3, 3), (18, 18)) == [True, False, True]


def test_an_alert_moves_the_icon_left_and_stands_on_the_right() -> None:
    """Like `database-alert`: two to the left, the mark at 20 to 22."""
    narrow = "M4 4H20V20H4Z"
    path, _ = _compose([{"type": "badge", "badge": "alert"}], base=narrow)

    moved_left_edge = (2.5, 12)
    the_bar = (21, 10)
    the_dot = (21, 16)
    between = (19, 12)
    assert _filled(path, moved_left_edge, the_bar, the_dot, between) == [
        True,
        True,
        True,
        False,
    ]


def test_an_alert_shrinks_what_still_reaches_too_far() -> None:
    """A wide icon makes room for the mark, and says so."""
    recipe = RECIPE_SCHEMA(
        {"base": "mdi:base", "steps": [{"type": "badge", "badge": "alert"}]}
    )
    composed = compose_icon(recipe, {"mdi:base": Drawing(_SQUARE)})

    assert [note.code for note in composed.notes] == ["alert_shrunk"]
    assert _filled(composed.path, (19, 12)) == [False]


@pytest.mark.parametrize(
    ("step", "filled", "empty"),
    [
        ({"type": "rotate", "angle": 90}, (12, 5), (12, 19)),
        ({"type": "rotate", "angle": 180}, (19, 12), (5, 12)),
        ({"type": "rotate", "angle": 270}, (12, 19), (12, 5)),
        ({"type": "mirror"}, (19, 12), (5, 12)),
    ],
    ids=["90", "180", "270", "mirror"],
)
def test_turning_and_mirroring_move_the_left_half(
    step: dict[str, Any], filled: tuple[float, float], empty: tuple[float, float]
) -> None:
    """Clockwise, around the middle of the grid."""
    path, _ = _compose([step], base=_LEFT)

    assert _filled(path, filled, empty) == [True, False]


def test_flip_turns_it_upside_down() -> None:
    """Top to bottom: a top half ends up at the bottom."""
    path, _ = _compose([{"type": "flip"}], base="M2 2H22V12H2Z")

    assert _filled(path, (12, 19), (12, 5)) == [True, False]


def test_beside_puts_two_icons_side_by_side_at_half_size() -> None:
    """Each in its half of the grid, with the gap of their padding between."""
    path, _ = _compose(
        [{"type": "combine", "icon": "mdi:dot", "how": "beside"}], dot=_DOT
    )

    first = (6, 12)
    second = (18, 12)
    between = (12, 12)
    above_the_second = (18, 9)
    assert _filled(path, first, second, between, above_the_second) == [
        True,
        True,
        False,
        False,
    ]


def test_cut_leaves_a_gap_around_the_second_icon() -> None:
    """The second drawn in a hole of the first, a gap all round it."""
    path, _ = _compose([{"type": "combine", "icon": "mdi:dot", "how": "cut"}], dot=_DOT)

    in_the_dot = (12, 12)
    in_the_gap = (9.5, 12)
    the_first = (4, 4)
    assert _filled(path, in_the_dot, in_the_gap, the_first) == [True, False, True]


def test_the_light_step_puts_what_is_there_on_the_light_layer() -> None:
    """A light icon with a solid badge, the way a duotone icon is drawn."""
    path, secondary = _compose([{"type": "light"}, {"type": "badge", "badge": "plus"}])

    assert _filled(path, (18, 18), (6, 6)) == [True, False]
    assert _filled(secondary, (18, 18), (6, 6)) == [False, True]


def test_only_a_light_layer_is_refused() -> None:
    """Home Assistant draws a light layer only on top of a solid one."""
    with pytest.raises(IconComposingError) as caught:
        _compose([{"type": "light"}])

    assert caught.value.code == "no_solid"


def test_an_icon_drawn_in_another_box_is_scaled_to_the_grid() -> None:
    """Like one of Font Awesome's, 512 wide: in the middle of the grid."""
    recipe = RECIPE_SCHEMA({"base": "fa:box"})
    drawing = Drawing("M0 0H512V512H0Z", view_box="0 0 512 512")
    composed = compose_icon(recipe, {"fa:box": drawing})

    # The whole grid is a unit over the edge: shrunk to fit, and said.
    assert [note.code for note in composed.notes] == ["shrunk"]
    assert _filled(composed.path, (1.5, 1.5), (0.5, 0.5)) == [True, False]


def test_what_comes_out_reads_back_as_an_icon() -> None:
    """Every step at once: the strict reader takes the file it makes."""
    recipe = RECIPE_SCHEMA(
        {
            "base": "mdi:base",
            "steps": [
                {"type": "off"},
                {"type": "rotate", "angle": 90},
                {"type": "mirror"},
                {"type": "flip"},
                {"type": "combine", "icon": "mdi:dot", "how": "over", "light": True},
                {"type": "badge", "badge": "clock", "corner": "top-right"},
            ],
        }
    )
    composed = compose_icon(
        recipe, {"mdi:base": Drawing(_SQUARE), "mdi:dot": Drawing(_DOT)}
    )

    read = parse_icon(composed.content)
    assert read.path == composed.path
    assert read.secondary_path == composed.secondary_path


@pytest.mark.parametrize(
    "recipe",
    [
        {"base": "bell"},
        {"base": "mdi:bell", "steps": [{"type": "scale", "by": 2}]},
        {"base": "mdi:bell", "steps": [{"type": "rotate", "angle": 45}]},
        {"base": "mdi:bell", "steps": [{"type": "badge", "badge": "heart"}]},
        {"base": "mdi:bell", "steps": [{"type": "badge", "badge": "plus", "x": 3}]},
        {"base": "mdi:bell", "steps": [{"type": "combine", "icon": "mdi:a"}]},
        {"base": "mdi:bell", "steps": [{"type": "off"}] * 13},
    ],
    ids=["no-set", "unknown", "free-angle", "badge", "nudge", "how", "too-many"],
)
def test_only_fixed_steps_are_taken(recipe: dict[str, Any]) -> None:
    """No sizes, no nudges, no free angles: anything finer is an upload."""
    with pytest.raises(vol.Invalid):
        RECIPE_SCHEMA(recipe)


def test_a_recipe_read_back_is_checked() -> None:
    """One from a later Spook, or by hand, does not open: the icon still draws."""
    assert read_recipe('{"base":"mdi:bell","steps":[{"type":"off"}]}') == {
        "base": "mdi:bell",
        "steps": [{"type": "off"}],
    }
    assert read_recipe('{"base":"mdi:bell","steps":[{"type":"sparkle"}]}') is None
    assert read_recipe("not json") is None
    assert read_recipe(None) is None


def test_the_reader_keeps_a_recipe_and_passes_over_a_broken_one() -> None:
    """In `<metadata>`, next to the keywords. A broken one is no broken icon."""
    content = icon_file_content(_SQUARE)
    written = with_words(
        content, keywords=(), aliases=(), recipe='{"base":"mdi:bell","steps":[]}'
    )
    assert parse_icon(written).recipe == '{"base":"mdi:bell","steps":[]}'

    broken = with_words(content, keywords=(), aliases=(), recipe="[" * 2000)
    assert parse_icon(broken).recipe is None
    assert parse_icon(broken).path == _SQUARE


# The commands, on a home with an icon folder.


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


async def _preview(hass: HomeAssistant, **fields: Any) -> dict[str, Any]:
    """Return what `spook/local_icons/compose` answers."""
    connection = await _ask(local_icons_compose.SpookWebSocketCommand, hass, **fields)
    connection.send_error.assert_not_called()
    return connection.send_result.call_args.args[1]


def test_composing_is_for_administrators() -> None:
    """It reads the configuration's icon files."""
    assert local_icons_compose.SpookWebSocketCommand.admin_only is True


async def test_compose_draws_an_mdi_icon_from_the_frontend(
    hass: HomeAssistant, folder: Path, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Spook reads the path itself: what the browser sends is not needed."""
    icons = install_frontend(monkeypatch, tmp_path, names=("bell", "lightbulb"))
    (icons / "chunk0.json").write_text(json.dumps({"bell": _SQUARE}))

    answer = await _preview(
        hass, recipe={"base": "mdi:bell", "steps": [{"type": "off"}]}
    )

    assert answer["icon"]["viewBox"] == "0 0 24 24"
    assert _filled(answer["icon"]["path"], (12, 12), (13, 11)) == [True, False]
    assert await hass.async_add_executor_job(lambda: list(folder.iterdir())) == []


@pytest.mark.usefixtures("folder")
async def test_compose_takes_another_set_from_the_browser(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A set only the browser has comes along, checked like path data."""
    uninstall_frontend(monkeypatch)

    answer = await _preview(
        hass,
        recipe={"base": "hue:bulb", "steps": [{"type": "mirror"}]},
        drawings={"hue:bulb": {"path": _LEFT}},
    )
    assert _filled(answer["icon"]["path"], (19, 12)) == [True]

    with pytest.raises(vol.Invalid):
        await _preview(
            hass,
            recipe={"base": "hue:bulb"},
            drawings={"hue:bulb": {"path": "<script>"}},
        )


@pytest.mark.usefixtures("folder")
async def test_compose_says_which_icon_it_has_no_drawing_of(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Answered with why, not as an error: the panel shows it by the steps."""
    uninstall_frontend(monkeypatch)

    answer = await _preview(hass, recipe={"base": "mdi:bell"})

    assert answer["refused"]["code"] == "unknown_icon"
    assert answer["refused"]["placeholders"] == {"icon": "mdi:bell"}


async def test_saving_composes_again_and_keeps_the_recipe(
    hass: HomeAssistant, folder: Path
) -> None:
    """From your own icon, by its file: the recipe opens in Compose again."""
    (folder / "shed.svg").write_bytes(icon_file_content(_SQUARE))
    recipe = {"base": "my:shed", "steps": [{"type": "badge", "badge": "clock"}]}

    connection = await _ask(
        local_icons_create.SpookWebSocketCommand,
        hass,
        recipe=recipe,
        name="shed-timer",
        keywords=["garden timer"],
    )

    connection.send_error.assert_not_called()
    assert connection.send_result.call_args.args[1] == {"icon": "my:shed-timer"}
    written = parse_icon((folder / "shed-timer.svg").read_bytes())
    assert written.keywords == ("garden-timer",)
    assert json.loads(written.recipe or "") == RECIPE_SCHEMA(recipe)

    inspect = MagicMock()
    await local_icons_inspect.SpookWebSocketCommand().async_handle(
        hass, inspect, {"id": 1}
    )
    answer = inspect.send_result.call_args.args[1]
    icons = {icon["name"]: icon for icon in answer["icons"]}
    assert icons["shed-timer"]["recipe"] == RECIPE_SCHEMA(recipe)
    assert "recipe" not in icons["shed"]


async def test_saving_over_itself_is_refused(hass: HomeAssistant, folder: Path) -> None:
    """An icon made from itself would lose what it is made from."""
    (folder / "shed.svg").write_bytes(icon_file_content(_SQUARE))

    connection = await _ask(
        local_icons_create.SpookWebSocketCommand,
        hass,
        recipe={"base": "my:shed", "steps": [{"type": "off"}]},
        name="shed",
        replace=True,
    )

    assert connection.send_error.call_args.args[1] == "own_base"
    assert parse_icon((folder / "shed.svg").read_bytes()).path == _SQUARE


async def test_changing_a_composed_icon_keeps_its_old_names(
    hass: HomeAssistant, folder: Path
) -> None:
    """Changed in Compose, what has an old name keeps drawing it."""
    (folder / "shed.svg").write_bytes(icon_file_content(_SQUARE))
    old = with_words(
        icon_file_content(_DOT),
        keywords=(),
        aliases=("garden-house",),
        recipe='{"base":"my:shed","steps":[]}',
    )
    (folder / "hut.svg").write_bytes(old)

    connection = await _ask(
        local_icons_create.SpookWebSocketCommand,
        hass,
        recipe={"base": "my:shed", "steps": [{"type": "flip"}]},
        name="hut",
        replace=True,
    )

    connection.send_error.assert_not_called()
    written = parse_icon((folder / "hut.svg").read_bytes())
    assert written.aliases == ("garden-house",)
    assert written.path != _DOT


async def test_the_tool_composes_and_never_replaces(
    hass: HomeAssistant, folder: Path
) -> None:
    """An AI agent gets the same steps, and a taken name is refused."""
    (folder / "shed.svg").write_bytes(icon_file_content(_SQUARE))
    args = {
        "base": "my:shed",
        "steps": [{"type": "off"}],
        "name": "shed-off",
        "keywords": ["shed"],
    }

    result = await tool.SpookTool()._async_run(hass, args, MagicMock())  # noqa: SLF001
    assert result.data["icon"] == "my:shed-off"
    assert parse_icon((folder / "shed-off.svg").read_bytes()).recipe

    again = await tool.SpookTool()._async_run(hass, args, MagicMock())  # noqa: SLF001
    assert "never replaces" in again.data["error"]

    nudged = await tool.SpookTool()._async_run(  # noqa: SLF001
        hass,
        {**args, "name": "shed-big", "steps": [{"type": "scale"}]},
        MagicMock(),
    )
    assert "cannot be composed" in nudged.data["error"]
