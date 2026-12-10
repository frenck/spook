"""Tests for the icons in `spook/icons/`: reading them, handing them out, judging them.

A file is an icon when it is drawn with filled paths only. The browser gets
the path data and nothing else, so what is not path data never leaves.
"""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import TYPE_CHECKING
from unittest.mock import MagicMock

from homeassistant.core import callback

from custom_components.spook.icons import checking as icon_checking
from custom_components.spook.icons import local_icons
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.spook.repairs.unusable_icon_files import (
    SpookRepair,
)
from custom_components.spook.ectoplasms.spook.websocket import (
    local_icons_inspect,
)
from custom_components.spook.ectoplasms.spook.websocket.local_icons_list import (
    SpookWebSocketCommand,
)
from custom_components.spook.icons.local_icons import (
    DATA_LOCAL_ICONS,
    MAX_FILE_SIZE,
    LocalIcons,
    LocalIconReader,
    UnusableIconError,
    async_follow_local_icons,
    async_setup_local_icons,
    parse_icon,
)
from custom_components.spook.repairs import LookOutcome
import pytest
from tests.icons.icon_helpers import install_frontend

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">{}</svg>'
_BOAT = _SVG.format('<path d="M2 20h20l-3-6H5z"/>')
_SAIL = _SVG.format('<g fill="currentColor"><path d="M12 2v10h6z"/></g>')
_CIRCLE = _SVG.format('<circle cx="12" cy="12" r="10"/>')


def _reason(content: str | bytes) -> str:
    """Return why this content is no icon."""
    with pytest.raises(UnusableIconError) as err:
        parse_icon(content.encode() if isinstance(content, str) else content)
    return str(err.value)


def test_paths_become_one_icon() -> None:
    """Every path in the file, in one, drawn in the file's own box."""
    icon = parse_icon(
        _SVG.format('<path d="M1 1h2v2z"/><g><path d=" M5 5h2v2z "/></g>').encode()
    )

    assert icon.path == "M1 1h2v2z M5 5h2v2z"
    assert icon.view_box == "0 0 24 24"


def test_what_editors_add_is_passed_over() -> None:
    """Inkscape's own elements, metadata and styles that fill are fine."""
    icon = parse_icon(
        b'<svg xmlns="http://www.w3.org/2000/svg"'
        b' xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"'
        b' width="48px" height="32">'
        b"<title>Boat</title><sodipodi:namedview/><metadata><x/></metadata>"
        b"<defs><clipPath id='a'><rect width='4' height='4'/></clipPath></defs>"
        b'<path style="fill:#000000;stroke:none" d="M0 0h4v4z"/></svg>'
    )

    assert icon.path == "M0 0h4v4z"
    # Without a viewBox, the size is the box.
    assert icon.view_box == "0 0 48 32"


def test_a_fill_inside_an_unfilled_group_counts() -> None:
    """A path that fills itself inside a group without a fill is filled."""
    icon = parse_icon(
        _SVG.format('<g fill="none"><path fill="#000" d="M0 0z"/></g>').encode()
    )

    assert icon.path == "M0 0z"


@pytest.mark.parametrize(
    ("content", "reason"),
    [
        (_CIRCLE, "it holds a `<circle>`, and only `<path>` can be used"),
        (
            _SVG.format("<script>alert(1)</script>"),
            "it holds a `<script>`, and only `<path>` can be used",
        ),
        (
            _SVG.format('<g transform="scale(2)"><path d="M0 0z"/></g>'),
            "a `<g>` in it is moved or scaled with a `transform`",
        ),
        (
            _SVG.format('<path fill-rule="evenodd" d="M0 0z"/>'),
            (
                "it uses the even-odd fill rule, and Home Assistant fills icons "
                "with the nonzero rule"
            ),
        ),
        (
            _SVG.format('<path style="fill-rule:evenodd" d="M0 0z"/>'),
            (
                "it uses the even-odd fill rule, and Home Assistant fills icons "
                "with the nonzero rule"
            ),
        ),
        (
            (
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" '
                'fill="none" stroke="currentColor"><path d="M1 1L5 5"/></svg>'
            ),
            (
                "a path in it is not filled, so it is drawn with a stroke, and Home "
                "Assistant fills icons"
            ),
        ),
        (
            _SVG.format('<g style="fill-opacity:50%"><path d="M0 0z"/></g>'),
            (
                "every path in it is see-through, and Home Assistant draws a "
                "see-through layer only on top of a solid one"
            ),
        ),
        (
            _SVG.format(
                '<path opacity="0.2" d="M0 0z"/><path opacity="0.6" d="M1 1z"/>'
                '<path d="M2 2z"/>'
            ),
            (
                "its paths are see-through in more than one way, and Home "
                "Assistant draws icons with one solid layer and one light one"
            ),
        ),
        (
            _SVG.format('<path fill="red" opacity="0.2" d="M0 0z"/><path d="M1 1z"/>'),
            (
                "its solid and see-through paths have different colors, and Home "
                "Assistant draws both layers of an icon in one color"
            ),
        ),
        (
            _SVG.format('<path fill="transparent" d="M0 0z"/>'),
            "it draws nothing: every path in it is fully see-through",
        ),
        (
            _SVG.format('<path stroke="black" stroke-width="4" d="M4 4h8v8z"/>'),
            (
                "a path in it has an outline as well, a `stroke`, and Home "
                "Assistant only fills icons"
            ),
        ),
        (
            (
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" '
                'stroke="black"><g><path d="M4 4h8v8z"/></g></svg>'
            ),
            (
                "a path in it has an outline as well, a `stroke`, and Home "
                "Assistant only fills icons"
            ),
        ),
        (
            _SVG.format('<path clip-path="url(#clip)" d="M0 0h24v24H0z"/>'),
            (
                "a `<path>` in it uses a `clip-path`, and an icon is its paths, "
                "nothing hidden or changed"
            ),
        ),
        (
            _SVG.format('<g style="mask:url(#mask)"><path d="M0 0z"/></g>'),
            (
                "a `<g>` in it uses a `mask`, and an icon is its paths, nothing "
                "hidden or changed"
            ),
        ),
        (
            (
                '<?xml version="1.0" encoding="UTF-16"?>'
                '<!DOCTYPE svg [<!ENTITY a "M0 0z ">]>'
                + _SVG.format('<path d="&a;&a;"/>')
            ).encode("utf-16"),
            "it defines XML entities, which an icon has no need for",
        ),
        (
            '<?xml version="1.0" encoding="not-a-codec"?>' + _BOAT,
            (
                "it cannot be read as SVG, its encoding is unknown: unknown "
                "encoding: not-a-codec"
            ),
        ),
        (
            _SVG.format('<path style="fill-opacity: 0.5 !important" d="M0 0z"/>'),
            (
                "every path in it is see-through, and Home Assistant draws a "
                "see-through layer only on top of a solid one"
            ),
        ),
        (
            _SVG.format(
                '<path style="fill-opacity: 0.5 !important; fill-opacity: 1" '
                'd="M0 0z"/>'
            ),
            (
                "every path in it is see-through, and Home Assistant draws a "
                "see-through layer only on top of a solid one"
            ),
        ),
        (
            _SVG.format('<path d="123"/>'),
            "a path in it holds something other than path data",
        ),
        (
            _SVG.format('<path d="M0 0 L"/>'),
            "a path in it holds something other than path data",
        ),
        (
            _SVG.format('<path d="M0 0C1 1 2 2 3 3 4 4"/>'),
            "a path in it holds something other than path data",
        ),
        (
            _SVG.format(
                "<defs><style>.outline { fill: none; stroke: black; }</style></defs>"
                '<path class="outline" d="M0 0h24v24H0z"/>'
            ),
            (
                "it has a stylesheet, a `<style>`, so Spook cannot tell how its "
                "paths are drawn"
            ),
        ),
        (
            _SVG.format('<g visibility="hidden"><path d="M0 0z"/></g>'),
            (
                "a `<g>` in it is hidden with `visibility`, and something inside "
                "it may show anyway"
            ),
        ),
        (
            _SVG.format("<g>" * 1100 + '<path d="M0 0z"/>' + "</g>" * 1100),
            "its groups are nested more than 32 deep",
        ),
        (
            _SVG.format('<path d="M0 0&quot; onload=&quot;x"/>'),
            "a path in it holds something other than path data",
        ),
        (
            '<!DOCTYPE svg [<!ENTITY a "aaaa">]>' + _BOAT,
            "it defines XML entities, which an icon has no need for",
        ),
        (
            '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0z"/></svg>',
            "it has no `viewBox`, nor a `width` and `height` in pixels",
        ),
        (
            (
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 24">'
                '<path d="M0 0z"/></svg>'
            ),
            "its `viewBox` is not four numbers with a size: `0 0 0 24`",
        ),
        (
            (
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 inf 24">'
                '<path d="M0 0z"/></svg>'
            ),
            "its `viewBox` is not four numbers with a size: `0 0 inf 24`",
        ),
        (
            (
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 nan nan">'
                '<path d="M0 0z"/></svg>'
            ),
            "its `viewBox` is not four numbers with a size: `0 0 nan nan`",
        ),
        (
            (
                '<svg xmlns="http://www.w3.org/2000/svg" width="1e999" height="24">'
                '<path d="M0 0z"/></svg>'
            ),
            "it has no `viewBox`, nor a `width` and `height` in pixels",
        ),
        (
            _SVG.format(
                '<defs><linearGradient id="fade"><stop offset="0"/>'
                '<stop offset="1" stop-opacity="0"/></linearGradient></defs>'
                '<path fill="url(#fade)" d="M0 0z"/>'
            ),
            (
                "a `<path>` in it is filled with a gradient or a pattern, and "
                "Home Assistant draws icons in one solid color"
            ),
        ),
        (
            _SVG.format('<g style="fill: URL(#fade) black"><path d="M0 0z"/></g>'),
            (
                "a `<g>` in it is filled with a gradient or a pattern, and "
                "Home Assistant draws icons in one solid color"
            ),
        ),
        (
            _SVG.format("<title>Empty</title>"),
            "it draws nothing: there is no `<path>` in it",
        ),
        ("<html/>", "it is not an SVG: there is no `<svg>` around it"),
    ],
)
def test_what_is_no_icon_says_why(content: str | bytes, reason: str) -> None:
    """Every way a file can fail has its own reason, with what to change."""
    assert _reason(content) == reason


@pytest.mark.parametrize(
    "fill",
    [
        "#0003",
        "#00000033",
        "rgba(0, 0, 0, 0.2)",
        "rgb(0 0 0 / 20%)",
        "hsla(0, 0%, 0%, .5)",
    ],
)
def test_a_see_through_fill_color_counts(fill: str) -> None:
    """A color with transparency of its own is a light layer, like opacity."""
    assert _reason(_SVG.format(f'<path fill="{fill}" d="M0 0z"/>')) == (
        "every path in it is see-through, and Home Assistant draws a see-through "
        "layer only on top of a solid one"
    )


def test_a_duotone_icon_has_two_layers() -> None:
    """The way Phosphor draws one: the light layer first, the same color."""
    icon = parse_icon(
        b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" '
        b'fill="currentColor"><path d="M0 0h256v256z" opacity="0.2"/>'
        b'<path d="M8 8h240v240z"/><g fill-opacity=".2"><path d="M1 1z"/></g>'
        b"</svg>"
    )

    assert icon.path == "M8 8h240v240z"
    assert icon.secondary_path == "M0 0h256v256z M1 1z"


def test_one_color_written_two_ways_is_one_color() -> None:
    """Editors write black their own way, and leave the alpha in the color."""
    icon = parse_icon(
        _SVG.format(
            '<path fill="#00000033" d="M0 0z"/><path fill="#000" d="M1 1z"/>'
            '<path d="M2 2z"/>'
        ).encode()
    )

    assert icon.path == "M1 1z M2 2z"
    assert icon.secondary_path == "M0 0z"


@pytest.mark.parametrize(
    "light", ["rgba(0,0,0,0.2)", "rgb(0 0 0 / 20%)", "rgba(0%, 0%, 0%, .2)"]
)
def test_black_in_a_color_function_is_black(light: str) -> None:
    """The light layer in `rgba(...)` is the same black as the default."""
    icon = parse_icon(
        _SVG.format(f'<path fill="{light}" d="M0 0z"/><path d="M1 1z"/>').encode()
    )

    assert icon.secondary_path == "M0 0z"


def test_an_outline_without_a_width_from_around_is_none() -> None:
    """A width of nothing around a path counts, with the paint of its own."""
    icon = parse_icon(
        _SVG.format(
            '<g stroke-width="0"><path stroke="black" d="M4 4h8v8z"/></g>'
        ).encode()
    )

    assert icon.path == "M4 4h8v8z"


def test_a_width_of_its_own_brings_the_outline_around_it_back() -> None:
    """A path that sets a width shows the paint of the group around it."""
    assert _reason(
        _SVG.format(
            '<g stroke="black" stroke-width="0"><path stroke-width="2" '
            'd="M4 4h8v8z"/></g>'
        )
    ) == (
        "a path in it has an outline as well, a `stroke`, and Home Assistant "
        "only fills icons"
    )


def test_inherit_takes_what_is_around_it() -> None:
    """Written out or left out, `inherit` is the same: the group's paint."""
    icon = parse_icon(
        _SVG.format(
            '<g fill="#000" fill-opacity=".2" stroke="none">'
            '<path fill="inherit" fill-opacity="inherit" stroke="inherit" '
            'stroke-width="inherit" d="M0 0z"/></g><path d="M1 1z"/>'
        ).encode()
    )

    assert icon.path == "M1 1z"
    assert icon.secondary_path == "M0 0z"


@pytest.mark.parametrize(
    ("data", "fine"),
    [
        ("M0 0a1 1 0 011 1z", True),
        ("M0 0A1 1 0 0 1 2 2 1 1 0 1 0 4 4z", True),
        ("M0 0A1", False),
        ("M0 0A1 1 0 2 1 2 2z", False),
        ("M0 0A1 1 0 0 1 2 2 1z", False),
        ("M0 0A1,,1 0 0 1 2 2z", False),
        ("M0 0A1,1,0,0,1,2,2z", True),
        ("M0,,0z", False),
        ("M0 0,z", False),
        ("M0-1L1.5.5z", True),
    ],
)
def test_an_arc_needs_whole_arguments(data: str, fine: bool) -> None:  # noqa: FBT001
    """Seven numbers an arc, with flags that are a single `0` or `1`."""
    content = _SVG.format(f'<path d="{data}"/>')
    if fine:
        assert parse_icon(content.encode()).path == data
    else:
        assert _reason(content) == "a path in it holds something other than path data"


def test_upper_case_style_names_count() -> None:
    """CSS does not care how a property name is written, so neither does Spook."""
    assert _reason(_SVG.format('<path style="FILL:none;STROKE:black" d="M0 0z"/>')) == (
        "a path in it is not filled, so it is drawn with a stroke, and Home "
        "Assistant fills icons"
    )


def test_opacity_inherit_takes_the_one_of_the_group() -> None:
    """Not left out, that is solid: the group's own opacity, once more.

    Half of half is a quarter, the same as the path next to it, so the two
    make one light layer. Read as solid inside the group, it would be half,
    and two light layers.
    """
    icon = parse_icon(
        _SVG.format(
            '<g opacity=".5"><path opacity="inherit" d="M0 0z"/></g>'
            '<path opacity=".25" d="M2 2z"/><path d="M1 1z"/>'
        ).encode()
    )

    assert icon.secondary_path == "M0 0z M2 2z"


def test_a_hidden_drawing_draws_nothing() -> None:
    """With the whole of it hidden, there is nothing to make an icon of."""
    assert (
        _reason(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" '
            'display="none"><path d="M0 0h24v24z"/></svg>'
        )
        == "it draws nothing: all of it is hidden, with `display` set to none"
    )


def test_a_folder_that_cannot_be_looked_at_says_so(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Not the same as no folder: the issues about its files stay."""
    folder = tmp_path / "spook" / "icons"
    folder.mkdir(parents=True)
    real_stat = Path.stat

    def _stat(self: Path, *args: object, **kwargs: object) -> object:
        if self == folder:
            raise PermissionError(13, "Permission denied")
        return real_stat(self, *args, **kwargs)

    monkeypatch.setattr(Path, "stat", _stat)

    with pytest.raises(PermissionError):
        LocalIconReader(folder).read()


def test_a_path_with_neither_fill_nor_outline_is_left_out() -> None:
    """The way Material icons keep their size: a box nobody sees."""
    icon = parse_icon(
        _SVG.format('<path d="M0 0h24v24H0z" fill="none"/><path d="M1 1z"/>').encode()
    )

    assert icon.path == "M1 1z"


@pytest.mark.parametrize("width", ["0.0", "0px", "0e0", ".0"])
def test_an_outline_of_no_width_written_any_way_is_none(width: str) -> None:
    """Zero is zero, however it is written."""
    icon = parse_icon(
        _SVG.format(f'<path stroke="black" stroke-width="{width}" d="M0 0z"/>').encode()
    )

    assert icon.path == "M0 0z"


def test_keywords_count_in_any_case() -> None:
    """`display:NONE` hides a path in a browser, so it is left out here too."""
    icon = parse_icon(
        _SVG.format('<path style="display:NONE" d="M0 0z"/><path d="M1 1z"/>').encode()
    )

    assert icon.path == "M1 1z"


def test_a_big_view_box_keeps_every_digit() -> None:
    """Not `1.23457e+06`: that would move the drawing."""
    icon = parse_icon(
        b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="1234567 0 24 24">'
        b'<path d="M1234567 0h24v24z"/></svg>'
    )

    assert icon.view_box == "1234567 0 24 24"


def test_a_broken_exponent_is_no_path_data() -> None:
    """An `e` with nothing after it stops a browser drawing the rest."""
    assert _reason(_SVG.format('<path d="M0 0e"/><path d="M1 1z"/>')) == (
        "a path in it holds something other than path data"
    )


@pytest.mark.parametrize("name", ["boat\n", "Boat"])
def test_the_whole_name_has_to_fit(tmp_path: Path, name: str) -> None:
    """Not only how it starts: a line break before `.svg` is no name."""
    (tmp_path / f"{name}.svg").write_text(_BOAT)

    found = LocalIconReader(tmp_path).read()

    assert not found.icons
    assert list(found.unusable) == [f"{name}.svg"]


def test_a_file_grown_since_it_was_looked_at_is_too_big(tmp_path: Path) -> None:
    """The size is checked on what is read, not only on what the folder said."""
    _write(tmp_path, {"boat.svg": _BOAT})
    reader = LocalIconReader(tmp_path)
    file = tmp_path / "boat.svg"

    read = reader._read_file(file, (0, 0, 0, 0))  # noqa: SLF001
    assert read.icon is not None

    file.write_text(_SVG.format(f'<path d="M0 0z"/><!-- {"x" * 16384} -->'))
    read = reader._read_file(file, (0, 0, 0, 0))  # noqa: SLF001
    assert read.reason == "it is over 16 KB, and an icon can be 16 KB at most"


def test_a_file_put_in_place_with_an_old_date_is_read_again(tmp_path: Path) -> None:
    """Same size, same date, another file: the cache does not fool itself."""
    _write(tmp_path, {"boat.svg": _BOAT})
    reader = LocalIconReader(tmp_path)
    file = tmp_path / "boat.svg"
    before = file.stat()
    assert reader.read().icons["boat"].path == "M2 20h20l-3-6H5z"

    other = tmp_path / "other.tmp"
    other.write_text(_BOAT.replace("M2 20h20l-3-6H5z", "M2 20h20l-3-6H6z"))
    os.utime(other, ns=(before.st_atime_ns, before.st_mtime_ns))
    other.replace(file)

    assert reader.read().icons["boat"].path == "M2 20h20l-3-6H6z"


def test_a_solid_icon_has_no_light_layer() -> None:
    """Without a see-through path, there is nothing to draw lighter."""
    assert parse_icon(_BOAT.encode()).secondary_path is None


def test_a_path_nobody_can_see_is_left_out() -> None:
    """Fully see-through, it draws nothing, in the file or as an icon."""
    icon = parse_icon(
        _SVG.format(
            '<path opacity="0" fill="red" d="M0 0z"/><path d="M1 1z"/>'
        ).encode()
    )

    assert icon.path == "M1 1z"
    assert icon.secondary_path is None


@pytest.mark.parametrize(
    "fill", ["black", "currentColor", "#000", "#000f", "#000000ff", "rgba(0,0,0,1)"]
)
def test_a_solid_fill_color_is_fine(fill: str) -> None:
    """Any solid color is fine: Home Assistant picks the color anyway."""
    assert parse_icon(_SVG.format(f'<path fill="{fill}" d="M0 0z"/>').encode())


def test_solid_opacity_is_fine() -> None:
    """An opacity of one, or a hundred percent, is as solid as none."""
    icon = parse_icon(
        _SVG.format('<path opacity="1" fill-opacity="100%" d="M0 0z"/>').encode()
    )

    assert icon.path == "M0 0z"


def test_an_outline_of_nothing_is_fine() -> None:
    """A stroke that is switched off, or has no width, draws no outline."""
    icon = parse_icon(
        _SVG.format(
            '<path stroke="none" d="M0 0z"/><path stroke="black" stroke-width="0" '
            'd="M1 1z"/>'
        ).encode()
    )

    assert icon.path == "M0 0z M1 1z"


def test_joined_paths_keep_their_place() -> None:
    """A path that starts with a relative move starts from the corner.

    Joined behind another path, it would otherwise move from where that one
    ended. Its first point becomes absolute, the pairs after it stay lines.
    """
    icon = parse_icon(
        _SVG.format('<path d="M1 1h2z"/><path d="m5 5 2 0 0 2z"/>').encode()
    )

    assert icon.path == "M1 1h2z M5 5l2 0 0 2z"


def test_path_data_in_every_shape_is_fine() -> None:
    """Repeated numbers, arcs with flags run together, and no spaces at all."""
    icon = parse_icon(
        _SVG.format(
            '<path d="M0,0L1,1 2,2C1 1 2 2 3 3Q1 1 2 2T4 4a1 1 0 011 1z"/>'
        ).encode()
    )

    assert icon.path == "M0,0L1,1 2,2C1 1 2 2 3 3Q1 1 2 2T4 4a1 1 0 011 1z"


def test_a_hidden_layer_is_left_out() -> None:
    """A layer an editor hid is not drawn, so it is not part of the icon."""
    icon = parse_icon(
        _SVG.format(
            '<g style="display:none"><path d="M0 0h24v24H0z"/></g><path d="M1 1z"/>'
        ).encode()
    )

    assert icon.path == "M1 1z"


def test_a_doctype_without_entities_is_fine() -> None:
    """Illustrator writes the SVG DOCTYPE, which defines nothing."""
    icon = parse_icon(
        (
            '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" '
            '"http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">' + _BOAT
        ).encode()
    )

    assert icon.path == "M2 20h20l-3-6H5z"


def test_nesting_up_to_the_limit_is_fine() -> None:
    """Groups in groups are fine, as deep as an editor goes."""
    icon = parse_icon(
        _SVG.format("<g>" * 32 + '<path d="M0 0z"/>' + "</g>" * 32).encode()
    )

    assert icon.path == "M0 0z"


def test_what_is_not_xml_says_so() -> None:
    """The parser's own words follow, to find the spot."""
    assert _reason("not an svg").startswith("it cannot be read as SVG: ")


def _write(folder: Path, files: dict[str, str | bytes]) -> None:
    """Write these files into the folder."""
    folder.mkdir(parents=True, exist_ok=True)
    for name, content in files.items():
        path = folder / name
        if isinstance(content, bytes):
            path.write_bytes(content)
        else:
            path.write_text(content, encoding="utf-8")


def test_the_folder_becomes_a_set(tmp_path: Path) -> None:
    """Icons by their file name; files that cannot be one, with why."""
    _write(
        tmp_path,
        {
            "boat.svg": _BOAT,
            "sail-2.svg": _SAIL,
            "ball.svg": _CIRCLE,
            "My Boat.svg": _BOAT,
            "big.svg": _SVG.format(f'<path d="M0 0{" h1" * MAX_FILE_SIZE}z"/>'),
            # Not an SVG, hidden, or not a file: none of the set's business.
            "notes.txt": "hello",
            ".boat.svg": _CIRCLE,
        },
    )
    (tmp_path / "old.svg").mkdir()

    found = LocalIconReader(tmp_path).read()

    assert found.folder_exists
    assert set(found.icons) == {"boat", "sail-2"}
    assert found.icons["boat"].path == "M2 20h20l-3-6H5z"
    assert found.unusable == {
        "My Boat.svg": "`My Boat` is not a name an icon can have: lower case "
        "letters, digits, and hyphens between words, like `my-boat.svg`",
        "ball.svg": "it holds a `<circle>`, and only `<path>` can be used",
        "big.svg": "it is 48 KB, and an icon can be 16 KB at most",
    }
    assert found.unusable_names == {"My Boat", "ball", "big"}


def test_a_name_that_is_not_utf8_can_be_stored(tmp_path: Path) -> None:
    """Its bytes are written out, so the issue about it can be saved."""
    folder = tmp_path / "spook" / "icons"
    folder.mkdir(parents=True)
    (folder / os.fsdecode(b"boat\xff.svg")).write_text(_BOAT)
    # One really called that, to tell apart from it.
    (folder / "boat\\xff.svg").write_text(_BOAT)

    found = LocalIconReader(folder).read()

    assert sorted(found.unusable) == ["boat\\\\xff.svg", "boat\\xff.svg"]
    json.dumps(found.unusable, ensure_ascii=False).encode()


def test_a_name_twice_keeps_the_first(tmp_path: Path) -> None:
    """`boat.SVG` next to `boat.svg` would be the same icon: first by name wins."""
    _write(tmp_path, {"boat.svg": _BOAT, "boat.SVG": _SAIL})

    found = LocalIconReader(tmp_path).read()

    assert found.icons["boat"].path == "M12 2v10h6z"
    assert found.unusable == {"boat.svg": "another file is called `boat` as well"}


def test_the_set_has_a_limit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Past the limit, the rest by name are not icons, and say so."""
    monkeypatch.setattr(local_icons, "MAX_ICONS", 2)
    _write(tmp_path, {"a.svg": _BOAT, "b.svg": _BOAT, "c.svg": _BOAT})

    found = LocalIconReader(tmp_path).read()

    assert set(found.icons) == {"a", "b"}
    assert found.unusable == {
        "c.svg": "there are more than 2 icons in the folder, and this one "
        "comes after those by name"
    }


def test_no_folder_is_no_set(tmp_path: Path) -> None:
    """Nobody asked for one."""
    found = LocalIconReader(tmp_path / "missing").read()

    assert not found.folder_exists
    assert not found.icons


def test_only_what_changed_is_read_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A file is parsed again once it changed, not every time."""
    _write(tmp_path, {"boat.svg": _BOAT})
    reader = LocalIconReader(tmp_path)
    reader.read()

    parsed: list[bytes] = []
    real = local_icons.parse_icon

    def _counting(content: bytes) -> local_icons.LocalIcon:
        parsed.append(content)
        return real(content)

    monkeypatch.setattr(local_icons, "parse_icon", _counting)
    reader.read()
    assert not parsed

    (tmp_path / "boat.svg").write_text(_SAIL, encoding="utf-8")
    # Changed in the same moment would look the same: move the clock on.
    stat = (tmp_path / "boat.svg").stat()
    os.utime(tmp_path / "boat.svg", ns=(stat.st_atime_ns, stat.st_mtime_ns + 10**9))
    assert reader.read().icons["boat"].path == "M12 2v10h6z"
    assert len(parsed) == 1


def test_a_file_that_could_not_be_read_is_read_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A file Spook could not read is tried again, even when it did not change."""
    _write(tmp_path, {"boat.svg": _BOAT})
    reader = LocalIconReader(tmp_path)
    real = Path.open

    def _no_access(_self: Path, *_args: object, **_kwargs: object) -> object:
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr(Path, "open", _no_access)
    assert reader.read().unusable == {
        "boat.svg": "it cannot be read: Permission denied"
    }

    monkeypatch.setattr(Path, "open", real)
    assert reader.read().icons["boat"].path == "M2 20h20l-3-6H5z"


def test_a_file_that_cannot_be_looked_at_is_not_gone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Its icon stays as it was, and a new one says it could not be read."""
    _write(tmp_path, {"boat.svg": _BOAT, "sail.svg": _SAIL})
    reader = LocalIconReader(tmp_path)
    assert set(reader.read().icons) == {"boat", "sail"}
    (tmp_path / "ball.svg").write_text(_CIRCLE)
    real_stat = Path.stat

    def _stat(self: Path, *args: object, **kwargs: object) -> object:
        if self.parent == tmp_path and self.name != tmp_path.name:
            raise PermissionError(13, "Permission denied")
        return real_stat(self, *args, **kwargs)

    monkeypatch.setattr(Path, "stat", _stat)
    found = reader.read()

    assert set(found.icons) == {"boat", "sail"}
    assert found.unusable == {"ball.svg": "it cannot be read: Permission denied"}

    monkeypatch.setattr(Path, "stat", real_stat)
    assert reader.read().icons["boat"].path == "M2 20h20l-3-6H5z"


async def test_a_folder_that_cannot_be_read_does_not_stop_spook(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A folder Spook may not list leaves the set empty, and Spook loading."""

    def _no_access(_self: LocalIconReader) -> LocalIcons:
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr(LocalIconReader, "read", _no_access)

    unload = await async_setup_local_icons(hass)

    assert not hass.data[DATA_LOCAL_ICONS].current.icons
    unload()


async def test_a_change_is_announced(hass: HomeAssistant, tmp_path: Path) -> None:
    """The repairs hear when an icon came, went or broke, and only then."""
    hass.config.config_dir = str(tmp_path)
    folder = tmp_path / "spook" / "icons"
    await hass.async_add_executor_job(_write, folder, {"boat.svg": _BOAT})

    unload = await async_setup_local_icons(hass)
    heard: list[None] = []

    @callback
    def _hear() -> None:
        heard.append(None)

    stop = async_follow_local_icons(hass, _hear)

    reader = hass.data[local_icons.DATA_LOCAL_ICONS]
    await reader.async_read(hass)
    await hass.async_block_till_done()
    assert not heard

    await hass.async_add_executor_job(_write, folder, {"ball.svg": _CIRCLE})
    found = await reader.async_read(hass)
    await hass.async_block_till_done()
    assert heard == [None]
    assert "ball.svg" in found.unusable

    stop()
    unload()
    assert local_icons.DATA_LOCAL_ICONS not in hass.data


async def test_the_command_hands_out_path_data_only(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    """Every icon, by name, with its path and box. Nothing of the broken ones."""
    hass.config.config_dir = str(tmp_path)
    await hass.async_add_executor_job(
        _write,
        tmp_path / "spook" / "icons",
        {
            "sail.svg": _SAIL,
            "boat.svg": _BOAT,
            "ball.svg": _CIRCLE,
            "duo.svg": _SVG.format('<path opacity=".2" d="M0 0z"/><path d="M1 1z"/>'),
        },
    )
    unload = await async_setup_local_icons(hass)

    connection = MagicMock()
    await SpookWebSocketCommand().async_handle(hass, connection, {"id": 7})

    connection.send_result.assert_called_once_with(
        7,
        {
            "icons": [
                {"name": "boat", "path": "M2 20h20l-3-6H5z", "viewBox": "0 0 24 24"},
                {
                    "name": "duo",
                    "path": "M1 1z",
                    "viewBox": "0 0 24 24",
                    "secondaryPath": "M0 0z",
                },
                {"name": "sail", "path": "M12 2v10h6z", "viewBox": "0 0 24 24"},
            ]
        },
    )
    # A dashboard is seen by everybody, and so are its icons.
    assert SpookWebSocketCommand.admin_only is False
    unload()


async def test_the_command_without_a_folder_hands_out_nothing(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    """No folder, no icons, no error."""
    hass.config.config_dir = str(tmp_path)
    unload = await async_setup_local_icons(hass)

    connection = MagicMock()
    await SpookWebSocketCommand().async_handle(hass, connection, {"id": 1})

    connection.send_result.assert_called_once_with(1, {"icons": []})
    unload()


async def test_inspect_hands_out_the_icons_and_why_the_rest_fail(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    """The panel gets both: what draws, and each file that does not, with why."""
    hass.config.config_dir = str(tmp_path)
    await hass.async_add_executor_job(
        _write,
        tmp_path / "spook" / "icons",
        {
            "boat.svg": _BOAT,
            "duo.svg": _SVG.format('<path opacity=".2" d="M0 0z"/><path d="M1 1z"/>'),
            "ball.svg": _CIRCLE,
            "Big Boat.svg": _BOAT,
        },
    )
    unload = await async_setup_local_icons(hass)

    connection = MagicMock()
    await local_icons_inspect.SpookWebSocketCommand().async_handle(
        hass, connection, {"id": 3}
    )

    connection.send_result.assert_called_once()
    message_id, answer = connection.send_result.call_args.args
    assert message_id == 3  # noqa: PLR2004
    assert answer["folder"] == "spook/icons"
    assert answer["folder_exists"] is True
    assert answer["icons"] == [
        {"name": "boat", "path": "M2 20h20l-3-6H5z", "viewBox": "0 0 24 24"},
        {
            "name": "duo",
            "path": "M1 1z",
            "viewBox": "0 0 24 24",
            "secondaryPath": "M0 0z",
        },
    ]
    # Sorted by file, each with the icon it is meant to be, and the
    # reason the repair gives.
    found = await local_icons.async_get_local_icons(hass)
    assert answer["unusable"] == [
        {
            "file": "Big Boat.svg",
            "icon": "my:big-boat",
            "reason": found.unusable["Big Boat.svg"],
        },
        {
            "file": "ball.svg",
            "icon": "my:ball",
            "reason": found.unusable["ball.svg"],
        },
    ]
    assert "big-boat.svg" in answer["unusable"][0]["reason"]
    unload()


async def test_inspect_without_a_folder_says_so(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    """No folder: nothing to show, and the panel can tell where to put one."""
    hass.config.config_dir = str(tmp_path)
    unload = await async_setup_local_icons(hass)

    connection = MagicMock()
    await local_icons_inspect.SpookWebSocketCommand().async_handle(
        hass, connection, {"id": 1}
    )

    connection.send_result.assert_called_once_with(
        1,
        {"folder": "spook/icons", "folder_exists": False, "icons": [], "unusable": []},
    )
    unload()


def test_inspect_is_for_administrators() -> None:
    """A file name and why it fails is about the configuration."""
    assert local_icons_inspect.SpookWebSocketCommand.admin_only is True


def _bundle(monkeypatch: pytest.MonkeyPatch, *, enabled: bool) -> None:
    """Have the dashboard bundle built, or not."""

    async def _async_has_dashboard_bundle(_hass: HomeAssistant) -> bool:
        return enabled

    monkeypatch.setattr(
        icon_checking, "async_has_dashboard_bundle", _async_has_dashboard_bundle
    )


@pytest.fixture(name="icon_folder")
async def fixture_icon_folder(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> Path:
    """Install a frontend, and a configuration with an icon folder in it."""
    install_frontend(monkeypatch, tmp_path / "frontend")
    hass.config.config_dir = str(tmp_path / "config")
    folder = tmp_path / "config" / "spook" / "icons"
    await hass.async_add_executor_job(
        _write, folder, {"sailboat.svg": _BOAT, "ball.svg": _CIRCLE}
    )
    unload = await async_setup_local_icons(hass)
    yield folder
    unload()


async def test_local_icons_are_judged_when_the_bundle_is_built(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, icon_folder: Path
) -> None:
    """A file that is there is drawn; one that is not, or is broken, is not."""
    del icon_folder
    _bundle(monkeypatch, enabled=True)
    icons = await icon_checking.async_require_mdi_icons(hass)

    assert icons.unknown_name("my:sailboat") is None
    assert icons.unknown_name("my:sailbaot") == "sailbaot"
    assert icons.unknown_name("my:ball") == "ball"

    assert icons.describe("my:sailbaot") == (
        "`my:sailbaot` (there is no `sailbaot.svg` in `spook/icons`, "
        "did you mean `my:sailboat`?)"
    )
    assert icons.describe("my:ball") == (
        "`my:ball` (its file in `spook/icons` cannot be used, Spook "
        "raised a repair about it)"
    )
    assert icons.describe("my:pumpkin") == (
        "`my:pumpkin` (there is no `pumpkin.svg` in `spook/icons`)"
    )


async def test_local_icons_are_left_alone_without_the_bundle(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, icon_folder: Path
) -> None:
    """Nothing draws them then, like any set somebody added."""
    del icon_folder
    _bundle(monkeypatch, enabled=False)
    icons = await icon_checking.async_require_mdi_icons(hass)

    assert icons.unknown_name("my:pumpkin") is None


async def test_local_icons_are_left_alone_without_a_folder(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Without the folder, nobody asked for the set: the prefix is not ours."""
    install_frontend(monkeypatch, tmp_path / "frontend")
    hass.config.config_dir = str(tmp_path / "config")
    unload = await async_setup_local_icons(hass)
    _bundle(monkeypatch, enabled=True)

    icons = await icon_checking.async_require_mdi_icons(hass)

    assert icons.unknown_name("my:pumpkin") is None
    unload()


async def _async_inspect(hass: HomeAssistant) -> SpookRepair:
    """Run one inspection, cleanup included, and return the repair."""
    repair = SpookRepair(hass)
    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    return repair


def _issue(issue_registry: ir.IssueRegistry, file: str) -> ir.IssueEntry | None:
    """Return the issue about this file, if there is one."""
    return issue_registry.async_get_issue(DOMAIN, f"spook_unusable_icon_files_{file}")


async def test_a_broken_file_raises_a_repair_until_fixed(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, icon_folder: Path
) -> None:
    """One issue per file, with why and the icon it would be; gone once fixed."""
    await _async_inspect(hass)

    issue = _issue(issue_registry, "ball.svg")
    assert issue
    assert issue.translation_key == "spook_unusable_icon_files"
    assert issue.translation_placeholders == {
        "file": "ball.svg",
        "folder": "spook/icons",
        "icon": "my:ball",
        "reason": "it holds a `<circle>`, and only `<path>` can be used",
    }
    assert _issue(issue_registry, "sailboat.svg") is None

    await hass.async_add_executor_job(_write, icon_folder, {"ball.svg": _BOAT})
    stat = (icon_folder / "ball.svg").stat()
    os.utime(icon_folder / "ball.svg", ns=(stat.st_atime_ns, stat.st_mtime_ns + 10**9))
    await _async_inspect(hass)

    assert _issue(issue_registry, "ball.svg") is None


async def test_no_folder_is_nothing_to_look_at(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    """Not a pass: there was nothing to look at."""
    hass.config.config_dir = str(tmp_path)
    unload = await async_setup_local_icons(hass)

    repair = await _async_inspect(hass)

    assert repair.last_look
    assert repair.last_look.outcome == LookOutcome.NOTHING_TO_LOOK_AT
    unload()


async def test_a_bad_name_names_the_icon_it_would_be(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, icon_folder: Path
) -> None:
    """`My Boat` can be no icon, so the issue speaks of `my-boat`."""
    await hass.async_add_executor_job(_write, icon_folder, {"My Boat.svg": _BOAT})

    await _async_inspect(hass)

    issue = _issue(issue_registry, "My Boat.svg")
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["icon"] == "my:my-boat"
