"""Tests for Spook's own icons: how they are made, and how repairs judge them.

The `spook:` icons are generated from the drawing of the ghost and the SVG
files in `design/icons`, into a list of names the integration reads and the
paths the dashboard bundle draws. Both are committed, so the bundle builds
without Python. They are only worth something while they match what the
script makes, and the drawings only while they keep the rules.
"""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import sys
from typing import TYPE_CHECKING

from custom_components.spook import icon_checking
from custom_components.spook.repairs import CouldNotLook
from fontTools.svgLib.path import parse_path
import pathops
import pytest
from tests.icon_helpers import install_frontend

if TYPE_CHECKING:
    from types import ModuleType

    from homeassistant.core import HomeAssistant

ROOT = Path(__file__).parents[1]

# The box Home Assistant draws an icon in.
BOX = 24


def _generator() -> ModuleType:
    """Load the generator, which lives next to the drawings, not in a package."""
    path = ROOT / "design" / "icons" / "icons.py"
    spec = importlib.util.spec_from_file_location("spook_icons", path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    # Its dataclasses look themselves up there.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def test_icons_are_up_to_date() -> None:
    """Generating again changes nothing, so nobody forgot to run the script."""
    generator = _generator()
    outputs = generator.outputs()

    stale = [
        str(path.relative_to(ROOT))
        for path, content in outputs.items()
        if not path.is_file() or path.read_text(encoding="utf-8") != content
    ]
    # A picture of an icon that is no longer made, left behind.
    stale += [
        str(path.relative_to(ROOT))
        for path in generator.PICTURES.iterdir()
        if path not in outputs
    ]
    assert not stale, (
        f"out of date, run `python3 design/icons/icons.py`: {', '.join(stale)}"
    )


def test_every_ghost_is_one_path_in_the_box() -> None:
    """Every path of the ghost starts somewhere, closes, and stays in the box."""
    generator = _generator()
    for icon in generator.ghost_icons():
        path = icon.path
        assert path.startswith("M")
        assert path.endswith("Z")

        # Every point a step ends at. Arcs carry their radii first, so only
        # the last two numbers of each step are a point.
        for step in path.replace("Z", "").split("M")[1:]:
            for part in step.replace("A", "L").split("L"):
                x, y = (float(value) for value in part.split()[-2:])
                assert 0 <= x <= BOX, (icon.name, part)
                assert 0 <= y <= BOX, (icon.name, part)


def test_every_drawing_keeps_the_rules() -> None:
    """Each SVG file in `design/icons` is a drawing the set can ship."""
    generator = _generator()
    drawings = generator.drawings()

    assert drawings
    broken = {
        drawing.name: drawing.problems for drawing in drawings if drawing.problems
    }
    assert not broken


def _drawing(tmp_path: Path, name: str, svg: str) -> tuple[str, ...]:
    """Return what the lint says about one SVG file."""
    generator = _generator()
    file = tmp_path / f"{name}.svg"
    file.write_text(svg, encoding="utf-8")
    ghost = frozenset(icon.name for icon in generator.ghost_icons())
    return generator.read_drawing(file, ghost, generator.mdi_names()).problems


def _svg(
    body: str,
    *,
    grid: int = 24,
    words: bool = True,
    root: str = "",
    group: str = "lights",
) -> str:
    """Return an SVG file of a drawing, with keywords, a neighbour and a group."""
    metadata = (
        "<metadata><keywords>test</keywords><next-to>heat-pump</next-to>"
        f"<group>{group}</group></metadata>"
        if words
        else ""
    )
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {grid} {grid}"{root}>'
        f"{metadata}{body}</svg>"
    )


_SQUARE = '<path d="M4 4H20V20H4Z"/>'


@pytest.mark.parametrize(
    ("name", "svg", "problem"),
    [
        ("Heat_Pump-off", _svg(_SQUARE), "lower case"),
        ("happy", _svg(_SQUARE), "the ghost"),
        ("heat-pump", _svg(_SQUARE), "Material Design Icons"),
        # An alias of `mdi:ev-plug-type2`.
        ("ev-plug-mennekes", _svg(_SQUARE), "Material Design Icons"),
        # Drawn by the frontend under `mdi:`, from its own code.
        ("matter", _svg(_SQUARE), "Material Design Icons"),
        (
            "test-two-paths",
            _svg('<path d="M4 4H20V12H4Z"/><path d="M4 14H20V20H4Z"/>'),
            "2 paths",
        ),
        (
            "test-circle",
            _svg('<path d="M4 4H20V12H4Z"/><circle cx="12" cy="16" r="2"/>'),
            "<circle>",
        ),
        ("test-stroke", _svg('<path d="M4 4H20V20H4Z" stroke="black"/>'), "stroke is"),
        (
            "test-transform",
            _svg('<path d="M4 4H20V20H4Z" transform="scale(2)"/>'),
            "transform is",
        ),
        (
            "test-fill-rule",
            _svg('<path d="M4 4H20V20H4Z" fill-rule="evenodd"/>'),
            "fill-rule is",
        ),
        (
            "test-opacity",
            _svg('<path d="M4 4H20V20H4Z" opacity="0.5"/>'),
            "opacity is",
        ),
        (
            "test-hidden",
            _svg(_SQUARE, root=' display="none"'),
            "display is",
        ),
        ("test-no-move", _svg('<path d="L4 4H20V20H4Z"/>'), "a move"),
        ("test-grid", _svg(_SQUARE, grid=48), "viewBox"),
        # A curve that bulges out of the live area between two points inside.
        ("test-bulge", _svg('<path d="M4 4C4 -2 20 -2 20 4V20H4Z"/>'), "outside"),
        # The long way round an arc, over the top.
        ("test-arc", _svg('<path d="M2 12A10.5 10.5 0 1 1 22 12Z"/>'), "outside"),
        ("test-no-words", _svg(_SQUARE, words=False), "no keywords"),
        ("test-no-group", _svg(_SQUARE, group=""), "the group is missing"),
        ("test-own-group", _svg(_SQUARE, group="lamps"), "the group is lamps"),
    ],
)
def test_the_lint_turns_a_drawing_down(
    tmp_path: Path, name: str, svg: str, problem: str
) -> None:
    """Each rule of the guide refuses a drawing that breaks it."""
    problems = _drawing(tmp_path, name, svg)

    assert any(problem in found for found in problems), problems


def test_the_lint_takes_a_drawing_on_the_edge(tmp_path: Path) -> None:
    """Out to the slash of an off icon is fine, as it is in Material Design Icons."""
    svg = _svg(
        '<path d="M1.11 3L2.39 1.73L22.11 21.46L20.84 22.73ZM12 7A5 5 0 1 1 11.99 7Z"/>'
    )

    assert _drawing(tmp_path, "test-edge", svg) == ()


def test_an_off_twin_starts_from_our_own_base(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A base Material Design Icons never drew is read from this folder."""
    generator = _generator()
    monkeypatch.setattr(generator, "HERE", tmp_path)
    (tmp_path / "test-lamp.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><metadata>'
        "<keywords>test lamp, light</keywords><next-to>lamp, floor-lamp</next-to>"
        '<group>lights</group></metadata><path d="M4 4H20V20H4Z"/></svg>',
        encoding="utf-8",
    )

    path, metadata = generator.off_start("test-lamp")

    assert path == "M4 4H20V20H4Z"
    # Its own words, with the state, and its neighbours: the base itself is
    # not a Material Design Icon to stand next to.
    assert "<keywords>test lamp, light, off</keywords>" in metadata
    assert "<next-to>lamp, floor-lamp</next-to>" in metadata
    assert "<group>lights</group>" in metadata


def test_an_off_twin_starts_from_material_design_icons(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Without a drawing by that name, the base is the Material Design Icon."""
    generator = _generator()
    monkeypatch.setattr(generator, "HERE", tmp_path)

    path, metadata = generator.off_start("heat-pump")

    assert path == generator.mdi_path("heat-pump")
    assert "<keywords>heat pump, off</keywords>" in metadata
    assert "<next-to>heat-pump</next-to>" in metadata
    # Material Design Icons has no group of ours: the lint asks for one.
    assert "<group>" not in metadata


def _filled(data: str, *points: tuple[float, float]) -> list[bool]:
    """Return whether path data fills each point."""
    shape = pathops.Path()
    parse_path(data, shape.getPen())
    return [shape.contains(point) for point in points]


def test_the_cut_leaves_no_needle() -> None:
    """An edge that meets the gap at a shallow angle does not end in a needle.

    The long edge of this triangle crosses the far line of the gap at
    11.2,8, at five degrees to it. Cut as is, that leaves a needle from
    there to the bottom right, thinner than a pixel at 24 for most of its
    length. Its wide end stays.
    """
    generator = _generator()
    off = generator.cut_off("M4 2L22 17H4Z")

    needle = [(13, 9.65), (16, 12.4)]
    wide_end = [(21.5, 16.9)]
    assert _filled(off, *needle, *wide_end) == [False, False, True]


def test_the_cut_keeps_corners_sharp() -> None:
    """A square is cut the way Material Design Icons cuts it, corners and all."""
    generator = _generator()

    assert generator.cut_off("M4 4H20V20H4Z") == (
        "M4 5.89L1.11 3L2.39 1.73L22.11 21.46L20.84 22.73L18.11 20H4ZM20 16.8L7.2 4H20Z"
    )


def test_names_are_the_moods_of_the_sensor() -> None:
    """Each mood the sensor can be in has an icon, by the same name."""
    names = {
        icon["name"]
        for icon in json.loads(
            (
                ROOT / "custom_components" / "spook" / "icon_sets" / "spook.json"
            ).read_text(encoding="utf-8")
        )["icons"]
    }
    moods = json.loads(
        (ROOT / "custom_components" / "spook" / "translations" / "en.json").read_text(
            encoding="utf-8"
        )
    )["entity"]["sensor"]["happiness_mood"]["state"]

    assert {mood.replace("_", "-") for mood in moods} <= names


@pytest.fixture(name="mdi_icons")
async def fixture_mdi_icons(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Install a frontend with a few icons."""
    del hass
    install_frontend(monkeypatch, tmp_path)


def _bundle(monkeypatch: pytest.MonkeyPatch, *, enabled: bool) -> None:
    """Have the dashboard bundle switched on or off in Labs."""
    monkeypatch.setattr(
        icon_checking,
        "async_is_preview_feature_enabled",
        lambda _hass, _domain, _feature: enabled,
    )


@pytest.mark.usefixtures("mdi_icons")
async def test_spook_icons_are_judged_while_the_bundle_is_on(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A name Spook does not have is unknown; one it has is not."""
    _bundle(monkeypatch, enabled=True)
    icons = await icon_checking.async_require_mdi_icons(hass)

    assert icons.unknown_name("spook:ghost") is None
    assert icons.unknown_name("spook:over-the-moon") is None
    assert icons.unknown_name("spook:gohst") == "gohst"
    # Read like the frontend reads it: anything after a second colon is not
    # part of the name.
    assert icons.unknown_name("spook:ghost:old") is None
    assert icons.unknown_name("spook:") is None
    # Material Design Icons are judged as always.
    assert icons.unknown_name("mdi:ghost-bulb") == "ghost-bulb"


@pytest.mark.usefixtures("mdi_icons")
async def test_spook_icons_are_left_alone_while_the_bundle_is_off(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Without the bundle the prefix is like any set somebody added."""
    _bundle(monkeypatch, enabled=False)
    icons = await icon_checking.async_require_mdi_icons(hass)

    assert icons.unknown_name("spook:gohst") is None
    assert icons.unknown_name("mdi:ghost-bulb") == "ghost-bulb"


@pytest.mark.usefixtures("mdi_icons")
async def test_switching_the_bundle_counts_from_the_next_round(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The icons are read once, the switch is asked every round."""
    _bundle(monkeypatch, enabled=False)
    off = await icon_checking.async_require_mdi_icons(hass)
    _bundle(monkeypatch, enabled=True)
    on = await icon_checking.async_require_mdi_icons(hass)

    assert off.unknown_name("spook:gohst") is None
    assert on.unknown_name("spook:gohst") == "gohst"
    # One cache of suggestions for both: a round does not start over.
    assert on.suggestions is off.suggestions


@pytest.mark.usefixtures("mdi_icons")
async def test_an_unknown_spook_icon_says_whose_it_is(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The issue speaks of Material Design Icons, so a Spook one says so."""
    _bundle(monkeypatch, enabled=True)
    icons = await icon_checking.async_require_mdi_icons(hass)
    await icon_checking.async_suggest(
        hass, icons, ["spook:waveing", "spook:gohst", "spook:pumpkin"]
    )

    assert icons.describe("spook:waveing") == (
        "`spook:waveing` (not one of Spook's icons, did you mean `spook:waving`?)"
    )
    assert icons.describe("spook:gohst") == (
        "`spook:gohst` (not one of Spook's icons, did you mean `spook:ghost`?)"
    )
    assert icons.describe("spook:pumpkin") == (
        "`spook:pumpkin` (not one of Spook's icons)"
    )
    # Never measured against the Material Design Icons.
    assert "waveing" not in icons.suggestions


async def test_unreadable_spook_icons_mean_the_round_could_not_look(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Without the list nothing tells a name, so nothing is cleaned up either."""
    install_frontend(monkeypatch, tmp_path)
    monkeypatch.setattr(icon_checking, "_SPOOK_ICONS", tmp_path / "missing.json")

    _bundle(monkeypatch, enabled=True)
    with pytest.raises(CouldNotLook):
        await icon_checking.async_require_mdi_icons(hass)

    # Switched off, the prefix is left alone, so the list is not needed.
    _bundle(monkeypatch, enabled=False)
    icons = await icon_checking.async_require_mdi_icons(hass)
    assert icons.unknown_name("spook:gohst") is None
    assert icons.unknown_name("mdi:ghost-bulb") == "ghost-bulb"


def test_keywords_in_other_languages_are_one_string_an_icon() -> None:
    """Weblate's files have the shape the bundle and the website read.

    A name the set no longer has is fine: Weblate drops it on its next sync,
    and the readers skip it until then.
    """
    generator = _generator()
    files = list(generator.KEYWORDS.parent.glob("*.json"))
    assert generator.KEYWORDS in files

    for file in files:
        words = json.loads(file.read_text(encoding="utf-8"))

        assert isinstance(words, dict), file.name
        assert all(
            isinstance(name, str) and isinstance(keywords, str)
            for name, keywords in words.items()
        ), file.name
