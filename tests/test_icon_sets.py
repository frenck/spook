"""Tests for Spook's own icons: how they are made, and how repairs judge them.

The `spook:` icons are generated from the drawing of the ghost and the SVG
files in the family folders of `design/icons`, into the names the
integration reads and the paths the dashboard bundle draws, a file a family.
Both are committed, so the bundle builds without Python. They are only worth
something while they match what the script makes, and the drawings only
while they keep the rules, on their own and next to each other.
"""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

import functools
import importlib.util
import itertools
import json
from pathlib import Path
import sys
from typing import TYPE_CHECKING

from custom_components.spook.icons import checking as icon_checking
from custom_components.spook.repairs import CouldNotLook
from fontTools.svgLib.path import parse_path
import pathops
import pytest
from tests.icons.icon_helpers import install_frontend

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


@functools.cache
def _the_set() -> tuple[ModuleType, list]:
    """Return the generator and the drawings of the set, read once for all tests.

    At thousands of drawings a read takes seconds, and three tests want it.
    """
    generator = _generator()
    return generator, generator.drawings()


def test_icons_are_up_to_date() -> None:
    """Generating again changes nothing, so nobody forgot to run the script."""
    generator, drawings = _the_set()
    outputs = generator.outputs(drawings)

    stale = [
        str(path.relative_to(ROOT))
        for path, content in outputs.items()
        if not path.is_file() or path.read_text(encoding="utf-8") != content
    ]
    # A picture of an icon that is no longer made, or a family that moved,
    # left behind.
    stale += [str(path.relative_to(ROOT)) for path in generator.leftovers(outputs)]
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
    generator, drawings = _the_set()

    assert drawings
    broken = {
        drawing.name: drawing.problems for drawing in drawings if drawing.problems
    }
    assert not broken
    assert not generator.batch_problems(drawings)
    assert not generator.popular_problems(drawings)


def test_every_drawing_is_on_a_contact_sheet() -> None:
    """A drawing nobody listed on a sheet never got looked at next to its row."""
    generator, drawings = _the_set()
    listed = {name for names in generator.batches().values() for name in names}

    assert {drawing.name for drawing in drawings} <= listed


def _drawing(tmp_path: Path, name: str, svg: str) -> tuple[str, ...]:
    """Return what the lint says about one SVG file."""
    generator = _generator()
    file = tmp_path / f"{name}.svg"
    file.write_text(svg, encoding="utf-8")
    ghost = frozenset(icon.name for icon in generator.ghost_icons())
    return generator.read_drawing(file, ghost, generator.mdi_names()).problems


def _svg(body: str, *, grid: int = 24, words: bool = True, root: str = "") -> str:
    """Return an SVG file of a drawing, with keywords and a neighbour."""
    metadata = (
        "<metadata><keywords>test</keywords><next-to>heat-pump</next-to></metadata>"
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
        # From before the family folder was the group.
        (
            "test-group",
            _svg(_SQUARE).replace("</metadata>", "<group>lights</group></metadata>"),
            "the family folder is the group",
        ),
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
    (tmp_path / "lights").mkdir()
    (tmp_path / "lights" / "test-lamp.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><metadata>'
        "<keywords>test lamp, light</keywords><next-to>lamp, floor-lamp</next-to>"
        '</metadata><path d="M4 4H20V20H4Z"/></svg>',
        encoding="utf-8",
    )

    path, metadata = generator.off_start("test-lamp")

    assert path == "M4 4H20V20H4Z"
    # Its own words, with the state, and its neighbours: the base itself is
    # not a Material Design Icon to stand next to.
    assert "<keywords>test lamp, light, off</keywords>" in metadata
    assert "<next-to>lamp, floor-lamp</next-to>" in metadata
    # The twin goes in the family of its base.
    assert generator.off_file("test-lamp") == tmp_path / "lights" / "test-lamp-off.svg"


def test_a_fetched_material_design_icon_is_read_right_after(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`off` on a base not in `mdi/` yet fetches it, then reads it in the same run."""
    generator = _generator()
    monkeypatch.setattr(generator, "ROOT", tmp_path)
    monkeypatch.setattr(generator, "MDI", tmp_path / "mdi")
    monkeypatch.setattr(
        generator,
        "_fetch",
        lambda _url: (
            b'<svg xmlns="http://www.w3.org/2000/svg"><path d="M4 4H20V20H4Z"/></svg>'
        ),
    )

    assert generator.mdi_path("test-base") is None
    generator.fetch_mdi(["test-base"])

    assert generator.mdi_path("test-base") == "M4 4H20V20H4Z"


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


@pytest.mark.parametrize(
    "name",
    [
        "weather-lightning",
        "weather-snowy",
        "weather-hail",
        "car-brake-parking",
        "wifi-refresh",
    ],
)
def test_the_cut_takes_curves_and_strokes(name: str) -> None:
    """These made `off` give up: the curves of a cloud, the arcs of a brake."""
    generator = _generator()
    drawing = generator.mdi_path(name)
    assert drawing is not None

    assert generator.cut_off(drawing)


def test_the_cut_keeps_what_lies_outside_the_gap() -> None:
    """The middle arc of `wifi` keeps its right half.

    With the far line of the gap right on the grid, the cut lost it.
    """
    generator = _generator()
    drawing = generator.mdi_path("wifi")
    assert drawing is not None

    right_half = [(16.6, 11.9), (17.1, 10.6)]
    assert _filled(generator.cut_off(drawing), *right_half) == [True, True]


def test_the_cut_keeps_corners_sharp() -> None:
    """A square is cut the way Material Design Icons cuts it, corners and all."""
    generator = _generator()

    assert generator.cut_off("M4 4H20V20H4Z") == (
        "M1.11 3L2.39 1.73L22.11 21.46L20.84 22.73L18.11 20H4V5.89ZM20 16.8L7.2 4H20Z"
    )


def test_every_family_is_a_group_of_the_icon_browser() -> None:
    """The browser on the website shows a family as a group, by its name there.

    A family without a name would be a button without a label. A family
    nobody drew in yet is no button at all, so the families can be there
    before their drawings.
    """
    generator, drawings = _the_set()
    site = json.loads(
        (ROOT / "documentation" / "locales" / "en.json").read_text(encoding="utf-8")
    )
    browser = json.loads(generator.BROWSER.read_text(encoding="utf-8"))
    drawn = {drawing.family for drawing in drawings}

    assert set(site["icons"]["groups"]) == set(generator.GROUPS)
    assert browser["groups"] == [
        family for family in generator.GROUPS if family in drawn
    ]


def _shape(data: str) -> pathops.Path:
    """Return path data as a shape, its windings settled."""
    shape = pathops.Path()
    parse_path(data, shape.getPen())
    return pathops.simplify(shape, fix_winding=True)


def _difference(first: str, second: str) -> float:
    """Return how much two drawings differ, in square units of the grid."""
    apart = pathops.op(_shape(first), _shape(second), pathops.PathOp.XOR)
    return sum(abs(part.area) for part in apart.contours)


def test_positions_are_what_the_step_draws() -> None:
    """Every position file of a cover is drawn by the step, none by hand."""
    generator = _generator()
    drawn = {drawing.name: drawing.path for drawing in generator.drawings()}

    stale = [
        f"{cover.series}-{position}"
        for cover in generator.COVERS
        for position in cover.positions
        if drawn.get(f"{cover.series}-{position}")
        != generator.draw_position(cover, position)
    ]
    assert not stale


@pytest.mark.parametrize(
    "name",
    [
        "garage",
        "garage-variant",
        "garage-double",
        "gate-sliding",
        "pergola",
        "zip-screen-closed",
    ],
)
def test_a_cover_rises_to_its_open_drawing(name: str) -> None:
    """Without a housing, the whole way up is the open icon of the cover."""
    generator = _generator()
    cover = next(cover for cover in generator.COVERS if cover.closed == name)

    assert _difference(
        generator.draw_position(cover, 0), generator.icon_path(cover.closed)
    ) == pytest.approx(0, abs=0.01)
    assert _difference(
        generator.draw_position(cover, 100), generator.icon_path(cover.open)
    ) == pytest.approx(0, abs=0.01)


def test_a_valve_turns_to_its_open_drawing() -> None:
    """A quarter turn later, the disc of a valve stands upright, like `valve-open`.

    Unlike the straight edges of a curtain, the round disc goes through
    curves rounded to two decimals: closed and open differ by a hair from
    the icons of Material Design Icons, not by a pixel.
    """
    generator = _generator()
    valve = next(cover for cover in generator.COVERS if cover.turns)

    assert _difference(
        generator.draw_position(valve, 0), generator.icon_path(valve.closed)
    ) == pytest.approx(0, abs=0.1)
    assert _difference(
        generator.draw_position(valve, 100), generator.icon_path(valve.open)
    ) == pytest.approx(0, abs=0.1)


def test_each_position_differs_from_the_next() -> None:
    """At 24 pixels, a step looks different from the steps next to it.

    Closed and open are the icons of the cover, where it has them. Between
    two steps, at least a row of pixels across the curtain changes. A cover
    with only some of the quarters, like just 50, is held to those.
    """
    generator = _generator()

    alike = []
    for cover in generator.COVERS:
        for steps in (generator.TENS, generator.QUARTERS):
            series = tuple(step for step in steps if step in cover.positions)
            if not series:
                continue
            fully_open = (
                generator.icon_path(cover.open)
                if cover.open
                else generator.draw_position(cover, 100)
            )
            fully_closed = (
                generator.icon_path(cover.closed)
                if cover.closed
                else generator.draw_position(cover, 0)
            )
            pictures = [
                fully_closed,
                *(generator.draw_position(cover, position) for position in series),
                fully_open,
            ]
            positions = (0, *series, 100)
            alike += [
                f"{cover.series} {first} and {second}"
                for (first, one), (second, other) in itertools.pairwise(
                    zip(positions, pictures, strict=True)
                )
                if _difference(one, other) < 8  # noqa: PLR2004
            ]
    assert not alike


def test_names_are_the_moods_of_the_sensor() -> None:
    """Each mood the sensor can be in has an icon, by the same name."""
    names = set(
        json.loads(
            (
                ROOT
                / "custom_components"
                / "spook"
                / "icon_sets"
                / "spook"
                / "ghost.json"
            ).read_text(encoding="utf-8")
        )
    )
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
    """Have the dashboard bundle built, or not."""

    async def _async_has_dashboard_bundle(_hass: HomeAssistant) -> bool:
        return enabled

    monkeypatch.setattr(
        icon_checking, "async_has_dashboard_bundle", _async_has_dashboard_bundle
    )


@pytest.mark.usefixtures("mdi_icons")
async def test_spook_icons_are_judged_when_the_bundle_is_built(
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
async def test_spook_icons_are_left_alone_without_the_bundle(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Without the bundle the prefix is like any set somebody added."""
    _bundle(monkeypatch, enabled=False)
    icons = await icon_checking.async_require_mdi_icons(hass)

    assert icons.unknown_name("spook:gohst") is None
    assert icons.unknown_name("mdi:ghost-bulb") == "ghost-bulb"


@pytest.mark.usefixtures("mdi_icons")
async def test_a_bundle_built_since_counts_from_the_next_round(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The icons are read once, the bundle is looked for every round."""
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


def _set(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, files: dict[str, str]
) -> ModuleType:
    """Return the generator, reading the drawings given by `family/name`."""
    generator = _generator()
    monkeypatch.setattr(generator, "HERE", tmp_path)
    monkeypatch.setattr(generator, "SHEETS", tmp_path / "sheets")
    for where, svg in files.items():
        file = tmp_path / f"{where}.svg"
        file.parent.mkdir(exist_ok=True)
        file.write_text(svg, encoding="utf-8")
    return generator


def _problems(generator: ModuleType) -> dict[str, tuple[str, ...]]:
    """Return what the lint says about each drawing."""
    return {drawing.name: drawing.problems for drawing in generator.drawings()}


def _words_svg(keywords: str, body: str, *, same_as: str = "") -> str:
    """Return a drawing with its own keywords, and what it says it looks like."""
    same = f"<same-as>{same_as}</same-as>" if same_as else ""
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><metadata>'
        f"<keywords>{keywords}</keywords><next-to>heat-pump</next-to>{same}"
        f"</metadata>{body}</svg>"
    )


def test_the_path_comes_in_parts() -> None:
    """A part starts at each move, and at a draw right after a close."""
    generator = _generator()

    assert generator.path_parts("M4 4H8V8ZM10 10h2v2zl1 1") == [
        [(4, 4), (8, 4), (8, 8), (4, 4)],
        [(10, 10), (12, 10), (12, 12), (10, 10)],
        [(10, 10), (11, 11)],
    ]


def test_coverage_fills_the_way_the_browser_does() -> None:
    """Inside by the nonzero rule: a part wound the other way is a hole."""
    generator = _generator()
    samples = generator.SAMPLES

    def filled(bits: int, x: float, y: float) -> bool:
        column, row = int(x * samples / 24), int(y * samples / 24)
        return bool(bits >> (row * samples + column) & 1)

    square = generator.coverage("M4 4H20V20H4Z")
    # Two samples a unit: 16 units wide and high.
    assert square.bit_count() == (16 * samples // 24) ** 2
    assert filled(square, 12, 12)
    assert not filled(square, 2, 12)

    ring = generator.coverage("M4 4H20V20H4ZM8 8V16H16V8Z")
    assert filled(ring, 5, 5)
    assert not filled(ring, 12, 12)

    # Wound the same way, the inner part fills rather than cuts.
    assert generator.coverage("M4 4H20V20H4ZM8 8H16V16H8Z") == square


def test_a_name_is_drawn_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Names are global: the family is where an icon is listed, not its name."""
    generator = _set(
        tmp_path,
        monkeypatch,
        {
            "lights/test-twice": _words_svg("light", _SQUARE),
            "rooms/test-twice": _words_svg("room", '<path d="M4 4H12V12H4Z"/>'),
        },
    )

    problems = _problems(generator)["test-twice"]
    assert any("drawn in lights, rooms" in problem for problem in problems)


@pytest.mark.parametrize(
    ("other", "flagged"),
    [
        # The same path.
        (_SQUARE, True),
        # The same shape, written another way round.
        ('<path d="M4 4V20H20V4Z"/>', True),
        # A speck more: a quarter unit by a quarter unit at one corner.
        ('<path d="M4 4H20V20H4ZM20 20H20.5V20.5H20Z"/>', True),
        # A detail more, the size a digit differs by.
        ('<path d="M4 4H20V20H4ZM20 10H22V12H20Z"/>', False),
    ],
)
def test_two_drawings_of_the_same_are_caught(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, other: str, *, flagged: bool
) -> None:
    """Two threads drawing the same thing under two names get told."""
    generator = _set(
        tmp_path,
        monkeypatch,
        {
            "lights/test-one": _words_svg("one", _SQUARE),
            "rooms/test-two": _words_svg("two", other),
        },
    )

    problems = _problems(generator)
    for name, other_name in (("test-one", "test-two"), ("test-two", "test-one")):
        said = any(
            f"draws the same as spook:{other_name}" in problem
            for problem in problems[name]
        )
        assert said is flagged


def test_a_drawing_says_what_it_looks_the_same_as(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Meant to look alike, like a quarter that looks like its step of ten."""
    generator = _set(
        tmp_path,
        monkeypatch,
        {
            "covers/test-20": _words_svg("shutter, 20", _SQUARE),
            "covers/test-25": _words_svg("shutter, 25", _SQUARE, same_as="test-20"),
            "covers/test-30": _words_svg(
                "shutter, 30", '<path d="M4 4H12V12H4Z"/>', same_as="test-20"
            ),
            "covers/test-40": _words_svg(
                "shutter, 40", '<path d="M4 4H12V20H4Z"/>', same_as="test-gone"
            ),
        },
    )

    problems = _problems(generator)
    assert problems["test-20"] == ()
    assert problems["test-25"] == ()
    assert problems["test-30"] == ("same as test-20, but draws differently",)
    assert problems["test-40"] == ("same as test-gone, which is not drawn",)


def test_a_drawing_of_material_design_icons_is_caught(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """What `mdi:` has already gets a keyword, not an icon."""
    generator = _generator()
    heat_pump = generator.mdi_path("heat-pump")
    generator = _set(
        tmp_path,
        monkeypatch,
        {"air-and-heat/test-pump": _words_svg("pump", f'<path d="{heat_pump}"/>')},
    )

    assert _problems(generator)["test-pump"] == (
        "draws the same as mdi:heat-pump: give that one a keyword instead",
    )


def test_two_drawings_a_search_cannot_tell_apart(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The same keywords, in any order, find both or neither."""
    generator = _set(
        tmp_path,
        monkeypatch,
        {
            "lights/test-one": _words_svg("lamp, light", _SQUARE),
            "rooms/test-two": _words_svg("light, lamp", '<path d="M4 4H12V12H4Z"/>'),
        },
    )

    problems = _problems(generator)
    assert problems["test-one"] == (
        "the same keywords as test-two: a search cannot tell them apart",
    )
    assert problems["test-two"] == (
        "the same keywords as test-one: a search cannot tell them apart",
    )


def test_a_drawing_goes_in_a_family(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A drawing left in the folder itself, from before families, says where to."""
    generator = _set(
        tmp_path,
        monkeypatch,
        {
            "test-loose": _words_svg("loose", _SQUARE),
            "Odd_Family/test-odd": _words_svg("odd", '<path d="M4 4H12V12H4Z"/>'),
            "ghost/test-boo": _words_svg("boo", '<path d="M4 4H12V20H4Z"/>'),
            # A folder the icon browser has no group for.
            "lamps/test-lamp": _words_svg("lamp", '<path d="M4 4H20V12H4Z"/>'),
        },
    )

    problems = _problems(generator)
    assert any("not in a family: git mv" in found for found in problems["test-loose"])
    for name in ("test-odd", "test-boo", "test-lamp"):
        assert any("which is not a family" in found for found in problems[name])


def test_a_family_is_one_icon_a_line(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two pull requests adding to a family change different lines."""
    generator = _set(
        tmp_path,
        monkeypatch,
        {
            "lights/test-b": _words_svg("bee", _SQUARE),
            "lights/test-a": _words_svg("ay", '<path d="M4 4H12V12H4Z"/>'),
        },
    )
    monkeypatch.setattr(generator, "ghost_icons", list)

    names = generator.outputs()[generator.NAMES / "lights.json"]
    lines = names.splitlines()
    assert lines[1:3] == ['  "test-a": ["ay"],', '  "test-b": ["bee"],']
    # The notice last, so a name added at the end changes no line before it.
    assert lines[3].startswith('  "_generated": ')
    assert json.loads(names)["test-b"] == ["bee"]


def test_a_contact_sheet_is_one_batch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A sheet shows the icons its list names, and says which it cannot."""
    generator = _set(
        tmp_path,
        monkeypatch,
        {
            "lights/test-one": _words_svg("one", _SQUARE),
            "rooms/test-two": _words_svg("two", '<path d="M4 4H12V12H4Z"/>'),
        },
    )
    sheets = tmp_path / "sheets"
    sheets.mkdir()
    (sheets / "test-batch.txt").write_text("test-two\n", encoding="utf-8")
    (sheets / "test-stale.txt").write_text("test-gone\n", encoding="utf-8")

    drawn = generator.drawings()
    sheet = generator.outputs(drawn)[sheets / "test-batch.svg"]
    assert "test-two" in sheet
    assert "test-one" not in sheet
    assert generator.batch_problems(drawn) == [
        "sheets/test-stale.txt: test-gone is not drawn"
    ]


def test_popular_names_only_what_is_drawn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The browser opens with the popular icons, so each one has to be there."""
    generator = _set(
        tmp_path, monkeypatch, {"lights/test-one": _words_svg("one", _SQUARE)}
    )
    popular = tmp_path / "popular.txt"
    popular.write_text(
        "# Why these.\ntest-one\n\ntest-gone\ntest-one\n", encoding="utf-8"
    )
    monkeypatch.setattr(generator, "POPULAR", popular)

    drawn = generator.drawings()
    assert generator.popular() == ["test-one", "test-gone", "test-one"]
    assert generator.popular_problems(drawn) == [
        "popular.txt: test-gone is not drawn",
        "popular.txt: test-one is listed twice",
    ]


def _twin_drawing(name: str, family: str, keywords: str = "") -> object:
    """Return a drawing with only what twins are found by: name and words."""
    words = tuple(word.strip() for word in keywords.split(",") if word.strip())
    return _generator().Drawing(name, family, words, (), (), "", ())


def test_twins_are_the_drawings_of_one_thing() -> None:
    """States, modes and positions of a thing are its twins, a thing of its own is not."""
    generator = _generator()
    drawn = [
        _twin_drawing("heat-pump-off", "air-and-heat", "heat pump, off"),
        _twin_drawing("heat-pump-off-outline", "air-and-heat", "heat pump, off"),
        _twin_drawing("heat-pump-cool", "air-and-heat", "heat pump, cool"),
        # Its whole name is a keyword: a fan on a desk, not a desk in fan mode.
        _twin_drawing("desk-fan", "air-and-heat", "desk fan, fan"),
        _twin_drawing("desk-fan-off", "air-and-heat", "desk fan, off"),
        # Shared by two, drawn nowhere: still one thing.
        _twin_drawing("fan-speed-4", "air-and-heat", "fan, speed"),
        _twin_drawing("fan-speed-5", "air-and-heat", "fan, speed"),
        _twin_drawing("window-shutter-40", "covers", "window shutter, 40"),
        _twin_drawing("window-shutter-hinged", "covers", "window shutter, hinged"),
        _twin_drawing("window-shutter-hinged-open", "covers", "shutter, open"),
        # Starts with a drawn name, without it as a keyword: no kind of food.
        _twin_drawing("food-dehydrator", "appliances", "dehydrator"),
    ]

    assert generator.twins(drawn) == {
        "heat-pump-off": "heat-pump",
        "heat-pump-off-outline": "heat-pump",
        "heat-pump-cool": "heat-pump",
        "desk-fan": "desk-fan",
        "desk-fan-off": "desk-fan",
        "fan-speed-4": "fan-speed",
        "fan-speed-5": "fan-speed",
        "window-shutter-40": "window-shutter",
        "window-shutter-hinged": "window-shutter-hinged",
        "window-shutter-hinged-open": "window-shutter-hinged",
        "food-dehydrator": "food-dehydrator",
    }


@pytest.mark.parametrize(
    ("name", "thing", "label"),
    [
        ("heat-pump-off", "heat-pump", "Heat pump, off"),
        ("window-shutter-40", "window-shutter", "Window shutter, 40%"),
        ("fan-speed-4", "fan-speed", "Fan speed, 4"),
        ("ev-wallbox-charging", "ev-wallbox", "EV wallbox, charging"),
        ("surround-sound-5-1", "surround-sound", "Surround sound, 5.1"),
        ("pm2-5", "pm2-5", "PM2.5"),
        ("pendant-lights", "pendant-lights", "Pendant lights"),
    ],
)
def test_a_label_is_the_thing_and_its_state(name: str, thing: str, label: str) -> None:
    """The name a person reads: the thing, then the state it is in."""
    assert _generator().readable_name(name, thing) == label


def test_have_says_who_has_a_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture
) -> None:
    """A drawing thread asks before it draws, and is told by whom."""
    generator = _set(
        tmp_path,
        monkeypatch,
        {"lights/test-coach": _words_svg("coach lamp, lantern", _SQUARE)},
    )
    monkeypatch.setattr(
        generator,
        "drawn_on_branches",
        lambda: {"test-busy": ["origin/frenck/icons-test"]},
    )

    generator.have(
        ["test-coach", "happy", "heat-pump", "test-busy", "lantern", "test-free"]
    )

    assert capsys.readouterr().out.splitlines() == [
        "test-coach: drawn, lights/test-coach.svg",
        "happy: the ghost's",
        f"heat-pump: Material Design Icons {generator.MDI_VERSION} has it",
        "test-busy: being drawn on origin/frenck/icons-test",
        "lantern: free, but a keyword of spook:test-coach: look at that first",
        "test-free: free",
    ]


@pytest.mark.parametrize(
    ("path", "name"),
    [
        ("design/icons/lights/pendant-lights.svg", "pendant-lights"),
        # From before families, on a branch that has not moved on.
        ("design/icons/pendant-lights.svg", "pendant-lights"),
        ("design/icons/contact-sheet.svg", None),
        ("design/icons/mdi/heat-pump.svg", None),
        ("design/icons/sheets/lights.svg", None),
        ("design/icons/icons.py", None),
        ("documentation/public/images/icons/spook/ghost.svg", None),
    ],
)
def test_a_drawing_is_known_by_its_path(path: str, name: str | None) -> None:
    """On a branch, or changed since main: which files are drawings."""
    assert _generator().drawing_name(path) == name


def test_an_off_twin_of_material_design_icons_names_its_family(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A base of `mdi:` is in no family of ours, so the family is given."""
    generator = _set(tmp_path, monkeypatch, {})

    assert (
        generator.off_file("air-and-heat/heat-pump")
        == tmp_path / "air-and-heat" / "heat-pump-off.svg"
    )
    with pytest.raises(SystemExit):
        generator.off_file("heat-pump")
