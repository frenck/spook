"""Tests for cleaning an SVG file from anywhere into an icon.

The corpus in `fixtures/icon_cleaning/` is real files: icon sets, exports of
Figma, Illustrator and Inkscape, and broken ones. The rest pins one thing
each, by looking at the geometry that came out: a point that should be
drawn is, a hole is a hole.
"""

# pylint: disable=protected-access,wrong-import-order
# ruff: noqa: SLF001
from __future__ import annotations

import json
from pathlib import Path
import sys

from custom_components.spook.icons import cleaning as icon_cleaning
from custom_components.spook.icons.cleaning import (
    MAX_ELEMENTS,
    MAX_SHAPES,
    MAX_UPLOAD_SIZE,
    CleanedIcon,
    IconCleaningError,
    clean_icon,
    icon_file_content,
    suggested_name,
)
from custom_components.spook.icons.local_icons import parse_icon
import pathops
import pytest

CORPUS = Path(__file__).parents[1] / "fixtures" / "icon_cleaning"
EXPECTED = json.loads((CORPUS / "expected.json").read_text())

_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">{}</svg>'


def _clean(body: str, *, fit: bool | None = None, svg: str = _SVG) -> CleanedIcon:
    """Clean a file of this body."""
    return clean_icon(svg.format(body).encode(), fit=fit)


def _refused(content: str | bytes) -> IconCleaningError:
    """Return why this file is refused."""
    with pytest.raises(IconCleaningError) as err:
        clean_icon(content.encode() if isinstance(content, str) else content)
    return err.value


def _shape(data: str) -> pathops.Path:
    """Return path data as a shape, to ask what it draws."""
    builder = icon_cleaning._PathBuilder(pathops, 0.01)
    assert icon_cleaning._read_path_data(builder, data)
    return builder.build(closed=True)


def _draws(icon: CleanedIcon, *points: tuple[float, float]) -> list[bool]:
    """Return whether the solid layer of an icon draws each point."""
    shape = _shape(icon.path)
    return [shape.contains(point) for point in points]


def _notes(icon: CleanedIcon) -> set[str]:
    """Return the codes of what was changed or guessed."""
    return {note.code for note in icon.notes}


@pytest.mark.parametrize("file", sorted(EXPECTED), ids=str)
def test_the_corpus_cleans_as_a_person_checked(file: str) -> None:
    """Every real file comes out the way it was looked at, or is refused."""
    content = (CORPUS / file).read_bytes()
    expected = EXPECTED[file]

    if "refused" in expected:
        assert _refused(content).code == expected["refused"]
        return

    icon = clean_icon(content)
    assert sorted(_notes(icon)) == expected["notes"]
    assert bool(icon.secondary_path) is expected["light_layer"]

    # Spook's own reader takes what Spook writes, and it is what it says.
    read = parse_icon(icon.content)
    assert read.path == icon.path
    assert read.secondary_path == icon.secondary_path
    assert read.view_box == "0 0 24 24"
    assert icon.content.startswith(b'<svg xmlns="http://www.w3.org/2000/svg"')


def test_every_file_of_the_corpus_has_its_expectation() -> None:
    """A file added to the corpus is looked at before it counts."""
    files = {str(file.relative_to(CORPUS)) for file in CORPUS.rglob("*.svg")}
    assert files == set(EXPECTED)


def test_nothing_of_the_file_survives_as_markup() -> None:
    """Scripts, links, pictures and handlers never make it into the result."""
    icon = clean_icon((CORPUS / "broken" / "scripts-and-pictures.svg").read_bytes())

    assert icon.content == icon_file_content(icon.path)
    for word in (b"script", b"alert", b"href", b"image", b"onload", b"onclick"):
        assert word not in icon.content
    assert _notes(icon) == {"dropped"}
    assert icon.notes[0].placeholders == {
        "elements": "animate, foreignObject, image, script"
    }


def test_a_stroke_becomes_its_outline() -> None:
    """A line of width 2 draws a band of 2, with the caps it says."""
    icon = _clean('<path d="M4 12H20" stroke="#000" stroke-width="2" fill="none"/>')

    assert _draws(icon, (12, 12), (12, 12.9), (12, 13.2), (3.5, 12)) == [
        True,
        True,
        False,
        False,
    ]
    assert _notes(icon) == {"outlined"}

    rounded = _clean(
        '<path d="M4 12H20" stroke="#000" stroke-width="2" stroke-linecap="round"/>'
    )
    assert _draws(rounded, (3.5, 12)) == [True]


def test_a_shape_with_a_fill_and_a_stroke_draws_both() -> None:
    """The stroke goes half outside the shape."""
    icon = _clean(
        '<rect x="6" y="6" width="12" height="12" stroke="#000" stroke-width="2"/>'
    )

    assert _draws(icon, (12, 12), (5.5, 12), (4.8, 12)) == [True, True, False]


def test_a_transform_is_applied_to_the_points() -> None:
    """A square turned by 45 degrees is a diamond, in the same place."""
    icon = _clean(
        '<rect x="7" y="7" width="10" height="10" transform="rotate(45 12 12)"/>',
        fit=False,
    )

    assert _draws(icon, (12, 12), (12, 5.2), (7.5, 7.5)) == [True, True, False]
    assert _notes(icon) == {"transformed"}


def test_transforms_of_groups_add_up() -> None:
    """Moved by the group, then scaled by the shape itself."""
    icon = _clean(
        '<g transform="translate(10 10)"><rect width="2" height="2" '
        'transform="scale(2)"/></g>',
        fit=False,
    )

    assert _draws(icon, (11, 11), (13.9, 13.9), (14.1, 12)) == [True, True, False]


def test_a_light_shape_on_top_is_cut_out() -> None:
    """White eyes on a black ghost are holes, and that is said to be a guess."""
    icon = _clean(
        '<circle cx="12" cy="12" r="10"/><rect x="8" y="8" width="8" height="8" fill="#fff"/>'
    )

    assert _draws(icon, (12, 12), (4, 12)) == [False, True]
    assert {"knocked_out", "colors"} <= _notes(icon)


def test_a_dark_shape_on_a_light_one_is_cut_out() -> None:
    """Black eyes on a white ghost are holes too."""
    icon = _clean(
        '<circle cx="12" cy="12" r="10" fill="#eee"/>'
        '<rect x="8" y="8" width="8" height="8" fill="#000"/>'
    )

    assert _draws(icon, (12, 12), (4, 12)) == [False, True]


def test_a_white_icon_is_the_drawing() -> None:
    """Made for a dark background: white on nothing is what it draws."""
    icon = _clean('<path d="M2 2h20v20H2z" fill="white"/>')

    assert _draws(icon, (12, 12)) == [True]
    assert "knocked_out" not in _notes(icon)


def test_shapes_of_about_one_color_join() -> None:
    """Two shades of grey on top of each other are one drawing."""
    icon = _clean(
        '<rect x="2" y="2" width="12" height="12" fill="#333"/>'
        '<rect x="8" y="8" width="12" height="12" fill="#555"/>'
    )

    assert _draws(icon, (5, 5), (11, 11), (17, 17)) == [True, True, True]


def test_a_background_is_left_out() -> None:
    """The frame Figma exports with, filled white, is no part of the icon."""
    icon = clean_icon((CORPUS / "exports" / "figma-fluent-lightbulb.svg").read_bytes())
    assert "background" not in _notes(icon)

    framed = _clean(
        '<rect width="24" height="24" fill="#f0f0f0"/><path d="M12 2L2 22h20z"/>'
    )
    assert "background" in _notes(framed)
    assert _draws(framed, (12, 15), (2, 4)) == [True, False]


def test_the_even_odd_rule_keeps_its_holes() -> None:
    """Rewound for the nonzero rule, the hole stays a hole."""
    icon = _clean('<path fill-rule="evenodd" d="M2 2h20v20H2zM6 6h12v12H6z"/>')

    assert _draws(icon, (4, 4), (12, 12)) == [True, False]
    assert _notes(icon) == set()


def test_a_clip_path_cuts() -> None:
    """Only what is inside the clip is drawn."""
    icon = _clean(
        '<defs><clipPath id="c"><rect width="12" height="24"/></clipPath></defs>'
        '<g clip-path="url(#c)"><rect x="2" y="2" width="20" height="20"/></g>',
        fit=False,
    )

    assert _draws(icon, (6, 12), (18, 12)) == [True, False]


def test_a_use_draws_what_it_points_at() -> None:
    """Moved by its x and y, inside the file only."""
    icon = _clean(
        '<defs><rect id="dot" width="4" height="4"/></defs>'
        '<use href="#dot"/><use href="#dot" x="10"/>',
        fit=False,
    )

    assert _draws(icon, (2, 2), (12, 2), (7, 2)) == [True, True, False]


def test_a_use_that_draws_itself_stops() -> None:
    """A loop of uses draws once, and never forever."""
    icon = _clean(
        '<g id="g"><rect width="4" height="4"/><use href="#g" x="5"/></g>',
        fit=False,
    )

    assert _draws(icon, (2, 2), (7, 2)) == [True, False]


def test_uses_that_multiply_are_capped() -> None:
    """Ten uses of ten uses of ten: a drawing, refused early."""
    defs = '<rect id="a" width="1" height="1"/>'
    for level in "bcd":
        previous = chr(ord(level) - 1)
        defs += f'<g id="{level}">' + f'<use href="#{previous}"/>' * 15 + "</g>"
    error = _refused(_SVG.format(f"<defs>{defs}</defs><use href='#d'/>"))

    assert error.code == "too_detailed"
    assert error.placeholders == {"limit": str(MAX_SHAPES)}


def test_a_stylesheet_of_simple_rules_is_applied() -> None:
    """Illustrator's classes, with the rule that picks most strongly winning."""
    icon = _clean(
        "<style>.st0{fill:none;stroke:#000;stroke-width:2} path{fill:#000}</style>"
        '<path class="st0" d="M4 12H20"/>'
    )

    assert _notes(icon) == {"outlined"}
    assert _draws(icon, (12, 12.5)) == [True]


def test_a_paint_a_browser_does_not_take_is_passed_over() -> None:
    """`stroke="null"`, as some editors write, is no stroke."""
    icon = _clean('<path stroke="null" d="M4 4h16v16H4z"/>', fit=False)

    assert _notes(icon) == set()
    assert _draws(icon, (3.8, 12)) == [False]


def test_dashes_of_no_length_draw_nothing() -> None:
    """Inkscape writes those, and they are no dashed line."""
    icon = _clean(
        '<path d="M2 2h20v20H2z"/>'
        '<path d="M2 12h20" stroke="#000" stroke-dasharray="0, 0.5"/>'
    )

    assert "outlined" not in _notes(icon)


def test_hidden_parts_are_left_out() -> None:
    """`display: none`, `visibility: hidden` and helpers nobody sees."""
    icon = _clean(
        '<path d="M0 0h24v24H0z" fill="none"/>'
        '<path d="M2 2h4v4H2z" style="display:none"/>'
        '<path d="M8 2h4v4H8z" visibility="hidden"/>'
        '<path d="M14 2h4v4h-4z" opacity="0.01"/>'
        '<path d="M2 14h20v8H2z"/>',
        fit=False,
    )

    assert _draws(icon, (4, 4), (10, 4), (16, 4), (12, 18)) == [
        False,
        False,
        False,
        True,
    ]
    assert _notes(icon) == {"faint"}


def test_see_through_parts_are_the_light_layer() -> None:
    """Drawn at half strength by Home Assistant, not where the solid one is."""
    icon = _clean(
        '<path d="M2 2h20v20H2z" opacity="0.2"/><path d="M8 8h8v8H8z"/>', fit=False
    )

    assert icon.secondary_path
    assert _shape(icon.secondary_path).contains((4, 4))
    assert not _shape(icon.secondary_path).contains((12, 12))
    assert _draws(icon, (12, 12), (4, 4)) == [True, False]
    assert _notes(icon) == {"light_layer"}


def test_see_through_parts_only_are_drawn_solid() -> None:
    """There is nothing to draw a light layer over."""
    icon = _clean('<path d="M2 2h20v20H2z" fill-opacity=".4"/>')

    assert icon.secondary_path is None
    assert _notes(icon) == set()


def test_a_gradient_is_drawn_solid() -> None:
    """And said so."""
    icon = _clean(
        '<defs><linearGradient id="g"><stop offset="0" stop-color="red"/>'
        '</linearGradient></defs><path d="M2 2h20v20H2z" fill="url(#g)"/>'
    )

    assert "gradient" in _notes(icon)
    assert _draws(icon, (12, 12)) == [True]


def test_a_drawing_is_fitted_into_the_live_area() -> None:
    """Any other canvas: the drawing fills 2 to 22, centred."""
    icon = clean_icon(
        b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">'
        b'<rect x="0" y="128" width="512" height="256"/></svg>'
    )

    assert icon.fitted is True
    assert _shape(icon.path).bounds == (2.0, 7.0, 22.0, 17.0)
    assert icon.notes[-1].code == "fitted"
    assert icon.notes[-1].placeholders == {"view_box": "0 0 512 512"}


def test_a_drawing_keeps_its_own_padding_when_asked() -> None:
    """Scaled with its canvas, the padding of the file stays."""
    icon = clean_icon(
        b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">'
        b'<rect x="12" y="12" width="24" height="24"/></svg>',
        fit=False,
    )

    assert icon.fitted is False
    assert _shape(icon.path).bounds == (6.0, 6.0, 18.0, 18.0)
    assert _notes(icon) == {"scaled"}


def test_a_drawing_on_the_grid_already_is_left_as_it_is() -> None:
    """A file on the 24 grid keeps where it draws, unless asked to fit."""
    icon = _clean('<path d="M8 8h8v8H8z"/>')
    assert icon.fitted is False
    assert icon.path == "M8 8H16V16H8Z"

    fitted = _clean('<path d="M8 8h8v8H8z"/>', fit=True)
    assert _shape(fitted.path).bounds == (2.0, 2.0, 22.0, 22.0)


def test_a_file_without_a_size_is_its_drawing() -> None:
    """No viewBox and no size: the drawing's own bounds are the canvas."""
    icon = clean_icon(
        b'<svg xmlns="http://www.w3.org/2000/svg"><path d="M100 100h50v50h-50z"/></svg>'
    )

    assert _shape(icon.path).bounds == (2.0, 2.0, 22.0, 22.0)


def test_arcs_go_the_way_their_flags_say() -> None:
    """The upper half of a circle, drawn with an arc, stays the upper half."""
    icon = _clean('<path d="M2 12A10 10 0 0 1 22 12Z"/>', fit=False)

    assert _draws(icon, (12, 6), (12, 18)) == [True, False]


def test_broken_path_data_draws_up_to_the_mistake() -> None:
    """Like a browser: what comes before it is drawn, and that is said."""
    icon = _clean('<path d="M2 2h10v10H2z M14 14 h x"/>', fit=False)

    assert _draws(icon, (6, 6)) == [True]
    assert _notes(icon) == {"broken_path"}


def test_the_original_is_described_in_its_colors() -> None:
    """For the preview, written by Spook: path data, a color, how solid."""
    icon = _clean(
        '<circle cx="12" cy="12" r="10" fill="#FF0000"/>'
        '<rect x="8" y="8" width="8" height="8" fill="currentColor" opacity=".5"/>'
    )

    assert [(part.color, part.opacity) for part in icon.original] == [
        ("#ff0000", 1.0),
        (None, 0.5),
    ]
    assert all(part.path.startswith("M") for part in icon.original)


def test_a_gradient_is_previewed_in_the_average_of_its_stops() -> None:
    """Not in the color of the text: the panel draws plain colors only."""
    icon = _clean(
        '<defs><linearGradient id="g">'
        '<stop offset="0" stop-color="#ff0000"/>'
        '<stop offset="1" style="stop-color:#0000ff"/>'
        '<stop offset="1" stop-color="#00ff00" stop-opacity="0"/>'
        '</linearGradient></defs><path d="M2 2h20v20H2z" style="fill:url(#g)"/>'
    )

    assert [part.color for part in icon.original] == ["#800080"]


def test_a_gradient_takes_its_stops_from_the_one_it_points_at() -> None:
    """Inkscape writes the stops once, the gradients in use point at them."""
    icon = _clean(
        '<defs><linearGradient id="stops">'
        '<stop offset="0" stop-color="#ff8800"/></linearGradient>'
        '<linearGradient id="middle" xlink:href="#stops"/>'
        '<radialGradient id="g" href="#middle"/></defs>'
        '<path d="M2 2h20v20H2z" fill="url(#g)"/>',
        svg='<svg xmlns="http://www.w3.org/2000/svg" '
        'xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24">{}</svg>',
    )

    assert [part.color for part in icon.original] == ["#ff8800"]


def test_a_gradient_loop_has_no_color() -> None:
    """Two gradients pointing at each other end, in the color of the text."""
    icon = _clean(
        '<defs><linearGradient id="a" href="#b"/><linearGradient id="b" href="#a"/>'
        '</defs><path d="M2 2h20v20H2z" fill="url(#a)"/>'
    )

    assert [part.color for part in icon.original] == [None]


def test_a_pattern_keeps_the_color_of_the_text() -> None:
    """Not a gradient, nothing to average."""
    icon = _clean(
        '<defs><pattern id="p" width="2" height="2"><rect width="1" height="1"/>'
        '</pattern></defs><path d="M2 2h20v20H2z" fill="url(#p)"/>'
    )

    assert [part.color for part in icon.original] == [None]


def test_a_fill_pointing_at_nothing_is_left_out_of_the_original() -> None:
    """Like a browser, it paints nothing, so there is nothing to preview."""
    icon = _clean(
        '<path d="M2 2h20v20H2z" fill="url(#missing)"/><path d="M8 8h8v8H8z"/>'
    )

    assert [part.color for part in icon.original] == ["#000000"]


@pytest.mark.parametrize(
    ("body", "code"),
    [
        ('<path d="M2 12h20" stroke="#000" stroke-dasharray="2 2"/>', "dashes"),
        ("<text>Hi</text>", "text"),
        ("<g><text><tspan>Hi</tspan></text></g>", "text"),
        (
            '<path d="M2 2h20v20H2z" fill="url(https://example.com/a.svg#g)"/>',
            "external",
        ),
        ("<style>g path{fill:red}</style><path d='M0 0h1v1z'/>", "style"),
        (
            (
                '<defs><clipPath id="c" clipPathUnits="objectBoundingBox">'
                '<rect width=".5" height="1"/></clipPath></defs>'
                '<path clip-path="url(#c)" d="M0 0h24v24H0z"/>'
            ),
            "clip",
        ),
        ('<path d="M2 2h20v20H2z" fill="none"/>', "nothing"),
        ("", "nothing"),
    ],
)
def test_what_cannot_be_an_icon_is_refused(body: str, code: str) -> None:
    """Each with why, by a code the panel says it with."""
    assert _refused(_SVG.format(body)).code == code


def test_hidden_text_is_no_text() -> None:
    """A hidden label is passed over, not refused."""
    icon = _clean('<path d="M2 2h20v20H2z"/><text display="none">Hi</text>')

    assert _draws(icon, (12, 12)) == [True]


def test_a_file_too_big_is_refused_before_it_is_read() -> None:
    """With its size and the limit, in kilobytes."""
    error = _refused(_SVG.format("<!--" + "x" * MAX_UPLOAD_SIZE + "-->"))

    assert error.code == "too_big"
    assert error.placeholders == {"size": "256", "limit": "256"}


def test_too_many_elements_are_refused() -> None:
    """Counted before anything is drawn."""
    error = _refused(_SVG.format("<g/>" * MAX_ELEMENTS))

    assert error.code == "too_detailed"


def test_groups_nested_too_deep_are_refused() -> None:
    """Reading a file never runs out of stack."""
    body = "<g>" * 40 + '<path d="M0 0h1v1z"/>' + "</g>" * 40
    error = _refused(_SVG.format(body))

    assert error.code == "too_deep"


def test_a_result_that_came_out_wrong_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The boolean operations can go wrong without a word: the check sees it.

    Both ways of joining are made to lose a shape here, like skia-pathops
    does on some edges two shapes share.
    """

    def _losing(_pathops: object, shapes: list[pathops.Path]) -> pathops.Path:
        return pathops.simplify(shapes[-1], fix_winding=True)

    monkeypatch.setattr(icon_cleaning, "_union", _losing)
    monkeypatch.setattr(icon_cleaning, "_union_one_by_one", _losing)

    error = _refused(_SVG.format('<path d="M2 2h8v8H2z"/><path d="M14 14h8v8h-8z"/>'))

    assert error.code == "came_out_wrong"


def test_a_result_wrong_one_way_is_tried_the_other(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """All at once went wrong, one by one did not: that one is kept."""

    def _losing(_pathops: object, shapes: list[pathops.Path]) -> pathops.Path:
        return pathops.simplify(shapes[-1], fix_winding=True)

    monkeypatch.setattr(icon_cleaning, "_union", _losing)

    icon = _clean('<path d="M2 2h8v8H2z"/><path d="M14 14h8v8h-8z"/>', fit=False)

    assert _draws(icon, (6, 6), (18, 18)) == [True, True]


def test_a_point_of_the_check_on_an_edge_is_no_difference() -> None:
    """`mdi:lightbulb-outline`, the way Iconify hands it over.

    Eight points of the check are less than a thousandth outside its circle,
    so the rounding of what is written decides them. They were counted as
    differences, and the icon was refused.
    """
    icon = _clean(
        '<path fill="currentColor" d="M12 2a7 7 0 0 1 7 7c0 2.38-1.19 4.47-3 '
        "5.74V17a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1v-2.26C6.19 13.47 5 11.38 5 9a7 7 "
        "0 0 1 7-7M9 21v-1h6v1a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1m3-17a5 5 0 0 0-5 "
        '5c0 2.05 1.23 3.81 3 4.58V16h4v-2.42c1.77-.77 3-2.53 3-4.58a5 5 0 0 0-5-5"/>'
    )

    # The glass, its inside, the neck, and the base.
    assert _draws(icon, (12, 3), (12, 9), (12, 15), (12, 21)) == [
        True,
        False,
        False,
        True,
    ]


def test_an_edge_that_moved_is_still_a_difference(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Points on an edge are let go; an edge a quarter off is not."""

    def _moved(_pathops: object, shapes: list[pathops.Path]) -> pathops.Path:
        joined = pathops.Path()
        for shape in shapes:
            joined.addPath(shape)
        return pathops.simplify(joined, fix_winding=True).transform(
            1, 0, 0, 1, 0.25, 0.25
        )

    monkeypatch.setattr(icon_cleaning, "_union", _moved)
    monkeypatch.setattr(icon_cleaning, "_union_one_by_one", _moved)

    error = _refused(_SVG.format('<path d="M2 2h20v20H2z"/>'))

    assert error.code == "came_out_wrong"


def test_without_skia_pathops_only_cleaning_is_gone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A requirement that does not import costs the cleaner, not Spook."""
    monkeypatch.setitem(sys.modules, "pathops", None)

    assert _refused(_SVG.format('<path d="M0 0h1v1z"/>')).code == "unavailable"


def test_a_cleaned_icon_too_big_for_the_reader_is_refused() -> None:
    """The reader takes 16 KB at most, so the cleaner does too."""
    circles = "".join(
        f'<circle cx="{1 + (index % 22)}" cy="{1 + (index // 22)}" r="0.4"/>'
        for index in range(22 * 22)
    )
    error = _refused(_SVG.format(circles))

    assert error.code == "too_detailed"
    assert error.placeholders == {"limit": "16"}


@pytest.mark.parametrize(
    ("file_name", "name"),
    [
        ("Garden Shed.svg", "garden-shed"),
        ("ic_fluent_lightbulb_24_regular.svg", "ic-fluent-lightbulb-24-regular"),
        ("lucide:house.SVG", "lucide-house"),
        ("../../etc/passwd", "passwd"),
        ("Company Logo.PNG", "company-logo"),
        ("photo.from.phone.jpeg", "photo-from-phone"),
        ("archive.tar", "archive-tar"),
        ("✨.svg", "icon"),
        (None, "icon"),
    ],
)
def test_the_name_comes_from_the_file(file_name: str | None, name: str) -> None:
    """Made valid, and never empty."""
    assert suggested_name(file_name) == name
