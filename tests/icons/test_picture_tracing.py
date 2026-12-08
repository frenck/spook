"""Tests for tracing a picture into an icon.

The corpus in `fixtures/picture_tracing/` is real pictures: a logo, a
silhouette, screenshots of an icon, an animation and a photo. Each is
traced, cleaned into an icon, and compared with the picture the way a
raster would: point by point, with the plain point-in-shape test. Never
with the boolean operations of skia-pathops, which can go wrong on edges
two shapes share without a word.
"""

# pylint: disable=protected-access,wrong-import-order
# ruff: noqa: SLF001
from __future__ import annotations

from io import BytesIO
from pathlib import Path

from PIL import Image, ImageDraw

from custom_components.spook.icons import cleaning as icon_cleaning
from custom_components.spook.icons import picture_tracing
from custom_components.spook.icons.cleaning import (
    CleanedIcon,
    IconCleaningError,
    clean_icon,
)
from custom_components.spook.icons.uploads import _clean_picture
from custom_components.spook.icons.local_icons import parse_icon
from custom_components.spook.icons.picture_tracing import (
    MAX_PICTURE_SIZE,
    MAX_SHAPES,
    TRACE_SIZE,
    TraceSettings,
    trace_picture,
)
import pathops
import pytest

CORPUS = Path(__file__).parents[1] / "fixtures" / "picture_tracing"

# What each picture of the corpus says, besides that it was traced. Looked
# at by a person first: a photo is said to look like one, nothing else is.
EXPECTED_NOTES = {
    "logo.png": set(),
    "animated.gif": {"first_frame"},
    "silhouette-cat.png": set(),
    "screenshot-on-light.png": set(),
    "screenshot-on-dark.webp": set(),
    "photo-moon.jpg": {"busy", "specks"},
}

# How much of the ink of the picture and the icon is the same, at the
# least: the overlap of the two, of what either draws. A logo comes out
# over 0.95; smoothing rounds a little off, which is meant.
_SAME = 0.9
_SAME_THIN = 0.8

# How much two icons traced from the same drawing can differ, of the grid.
_SAME_ICON = 0.03

# Points the comparison looks at, on each side.
_SAMPLES = 96


def _picture(image: Image.Image, image_format: str = "PNG", **options: object) -> bytes:
    """Return a picture as a file of a format."""
    file = BytesIO()
    image.save(file, image_format, **options)
    return file.getvalue()


def _square_on_white(size: int = 128) -> Image.Image:
    """Return a black square in the middle of a white picture."""
    image = Image.new("RGB", (size, size), "white")
    ImageDraw.Draw(image).rectangle(
        (size // 4, size // 4, size * 3 // 4 - 1, size * 3 // 4 - 1), fill="black"
    )
    return image


def _shape(data: str) -> pathops.Path:
    """Return path data as a shape, to ask what it draws."""
    builder = icon_cleaning._PathBuilder(pathops, 0.01)
    assert icon_cleaning._read_path_data(builder, data)
    return builder.build(closed=True)


def _black(content: bytes, settings: TraceSettings) -> Image.Image:
    """Return the picture the way the tracer sees it: black and white."""
    ink = picture_tracing._scaled(
        picture_tracing._ink(picture_tracing._open(content, []))
    )
    if settings.invert:
        ink = picture_tracing.ImageOps.invert(ink)
    assert settings.threshold is not None
    level = round(settings.threshold * 2.55)
    return ink.point(lambda value: 255 if value >= level else 0)


def _overlap(content: bytes, icon: CleanedIcon) -> float:  # pylint: disable=too-many-locals
    """Return how much the icon and the picture draw the same, 0 to 1.

    The icon keeps the picture's canvas (not fitted), so a point of the
    24 grid is a known point of the picture.
    """
    assert icon.traced is not None
    black = _black(content, icon.traced)
    width, height = black.size
    scale, _, _, _, offset_x, offset_y = icon_cleaning._keep((0, 0, width, height))
    shape = _shape(icon.path)

    both = either = 0
    for row in range(_SAMPLES):
        for column in range(_SAMPLES):
            x = (column + 0.5) * width / _SAMPLES
            y = (row + 0.5) * height / _SAMPLES
            in_picture = black.getpixel((int(x), int(y))) > 0
            in_icon = shape.contains((x * scale + offset_x, y * scale + offset_y))
            both += in_picture and in_icon
            either += in_picture or in_icon
    return both / either


def _refused(
    content: bytes, settings: TraceSettings | None = None
) -> IconCleaningError:
    """Return why this picture is refused."""
    with pytest.raises(IconCleaningError) as err:
        _clean_picture(content, fit=None, trace=settings)
    return err.value


@pytest.mark.parametrize("file_name", sorted(EXPECTED_NOTES))
def test_the_corpus_traces_into_icons_like_the_pictures(file_name: str) -> None:
    """Every picture of the corpus is an icon the reader takes, and looks like it."""
    content = (CORPUS / file_name).read_bytes()
    icon = _clean_picture(content, fit=False, trace=None)

    codes = {note.code for note in icon.notes}
    assert codes - {"traced"} == EXPECTED_NOTES[file_name]
    assert "traced" in codes
    # The canvas scaled is the tracer's, which says nothing to a person.
    assert not codes & {"fitted", "scaled"}
    assert not icon.original

    assert parse_icon(icon.content).path == icon.path
    if file_name != "photo-moon.jpg":
        assert _overlap(content, icon) >= _SAME


@pytest.mark.parametrize("file_name", sorted(EXPECTED_NOTES))
def test_a_traced_picture_is_fitted_by_default(file_name: str) -> None:
    """Like any file not drawn on the 24 grid, a picture fills the live area."""
    icon = _clean_picture((CORPUS / file_name).read_bytes(), fit=None, trace=None)

    assert icon.fitted
    left, top, right, bottom = _shape(icon.path).bounds
    assert max(right - left, bottom - top) == pytest.approx(20, abs=0.05)


def test_screenshots_on_light_and_on_dark_trace_the_same_icon() -> None:
    """The background is found by the border: light on dark is no negative."""
    light = _clean_picture(
        (CORPUS / "screenshot-on-light.png").read_bytes(), fit=True, trace=None
    )
    dark = _clean_picture(
        (CORPUS / "screenshot-on-dark.webp").read_bytes(), fit=True, trace=None
    )

    light_shape, dark_shape = _shape(light.path), _shape(dark.path)
    differ = 0
    for row in range(_SAMPLES):
        for column in range(_SAMPLES):
            point = ((column + 0.5) * 24 / _SAMPLES, (row + 0.5) * 24 / _SAMPLES)
            differ += light_shape.contains(point) != dark_shape.contains(point)
    assert differ / _SAMPLES**2 < _SAME_ICON


def test_the_threshold_picked_is_said() -> None:
    """Left to Spook, the threshold is picked, and said, for the slider."""
    traced = trace_picture((CORPUS / "silhouette-cat.png").read_bytes())

    assert traced.settings == TraceSettings(threshold=traced.settings.threshold)
    assert traced.settings.threshold in range(1, 100)


def test_a_threshold_asked_is_used() -> None:
    """A higher threshold leaves only the inkiest part: the logo's outline."""
    content = (CORPUS / "logo.png").read_bytes()
    picked = _clean_picture(content, fit=False, trace=None)
    outline = _clean_picture(content, fit=False, trace=TraceSettings(threshold=80))

    assert outline.traced == TraceSettings(threshold=80)
    # The middle of the ghost is filled by default, and empty as an outline.
    middle = (12.0, 9.0)
    assert _shape(picked.path).contains(middle)
    assert not _shape(outline.path).contains(middle)
    # A line a few pixels wide is mostly edge, and smoothing moves edges.
    assert _overlap(content, outline) >= _SAME_THIN


def test_smoothing_makes_fewer_points() -> None:
    """More smoothing straightens more of the staircase."""
    content = (CORPUS / "silhouette-cat.png").read_bytes()
    rough = trace_picture(content, TraceSettings(smoothing=0))
    smooth = trace_picture(content, TraceSettings(smoothing=100))

    assert len(smooth.svg) < len(rough.svg)


def test_invert_traces_the_background() -> None:
    """Inverted, a black square on white is a white square cut out of a frame."""
    content = _picture(_square_on_white())
    icon = _clean_picture(content, fit=False, trace=TraceSettings(invert=True))

    shape = _shape(icon.path)
    assert not shape.contains((12.0, 12.0))
    assert shape.contains((2.0, 2.0))
    assert _overlap(content, icon) >= _SAME


def test_a_square_stays_square() -> None:
    """Straight sides and sharp corners are not rounded off."""
    icon = _clean_picture(_picture(_square_on_white()), fit=False, trace=None)

    assert _shape(icon.path).bounds == pytest.approx((6.0, 6.0, 18.0, 18.0), abs=0.05)
    assert "Q" not in icon.path


def test_a_white_drawing_on_nothing_is_traced() -> None:
    """A light drawing on a see-through picture is laid on black, not white."""
    image = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    ImageDraw.Draw(image).ellipse((32, 32, 95, 95), fill=(255, 255, 255, 255))
    content = _picture(image)
    icon = _clean_picture(content, fit=False, trace=None)

    assert _shape(icon.path).contains((12.0, 12.0))
    assert _overlap(content, icon) >= _SAME


def test_only_the_first_frame_of_an_animation_is_traced() -> None:
    """A square, then a frame of nothing but a dot: the square is the icon."""
    square = _square_on_white()
    dot = Image.new("RGB", (128, 128), "white")
    ImageDraw.Draw(dot).ellipse((60, 60, 67, 67), fill="black")
    content = _picture(square, "GIF", save_all=True, append_images=[dot])

    icon = _clean_picture(content, fit=False, trace=None)

    assert "first_frame" in {note.code for note in icon.notes}
    assert _shape(icon.path).bounds == pytest.approx((6.0, 6.0, 18.0, 18.0), abs=0.05)


def test_a_small_picture_is_said_to_be_small() -> None:
    """Under 64 pixels, there is little to trace, and the preview says so."""
    icon = _clean_picture(_picture(_square_on_white(32)), fit=False, trace=None)

    assert "small_picture" in {note.code for note in icon.notes}


def test_a_picture_too_big_is_refused_before_it_is_read() -> None:
    """Over the size, nothing is read at all."""
    err = _refused(b"\x89PNG" + bytes(MAX_PICTURE_SIZE))

    assert err.code == "too_big"
    assert err.placeholders["limit"] == str(MAX_PICTURE_SIZE // 1024)


def test_a_picture_of_too_many_pixels_is_refused_before_it_is_decoded() -> None:
    """A few kilobytes that unpack into 25 megapixels: a trap, refused by its header."""
    content = _picture(Image.new("1", (5000, 5000)), optimize=True)
    assert len(content) < MAX_PICTURE_SIZE

    err = _refused(content)

    assert err.code == "picture_too_large"
    assert err.placeholders == {"width": "5000", "height": "5000", "limit": "16"}


@pytest.mark.parametrize(
    "content",
    [
        b'<svg xmlns="http://www.w3.org/2000/svg"/>',
        b"not a picture at all",
        _picture(_square_on_white(), "BMP"),
        _picture(_square_on_white(), "TIFF"),
        _picture(_square_on_white())[:200],
    ],
    ids=["svg", "text", "bmp", "tiff", "cut_off"],
)
def test_what_is_no_picture_spook_reads_is_refused(content: bytes) -> None:
    """Only PNG, JPEG, WebP and GIF are read, and only whole."""
    assert _refused(content).code == "picture_unreadable"


def test_nothing_left_at_a_threshold_is_refused_with_the_settings() -> None:
    """A light gray picture at the highest threshold: nothing, and the sliders stay."""
    image = Image.new("RGB", (128, 128), "white")
    ImageDraw.Draw(image).rectangle((32, 32, 95, 95), fill=(200, 200, 200))

    err = _refused(_picture(image), TraceSettings(threshold=99))

    assert err.code == "picture_nothing"
    assert err.traced == TraceSettings(threshold=99)


def test_a_heap_of_shapes_is_refused() -> None:
    """A picture of hundreds of dots is no icon, whatever the threshold."""
    image = Image.new("RGB", (TRACE_SIZE, TRACE_SIZE), "white")
    draw = ImageDraw.Draw(image)
    for row in range(20):
        for column in range(20):
            x, y = 8 + column * 12, 8 + row * 12
            draw.rectangle((x, y, x + 6, y + 6), fill="black")

    err = _refused(_picture(image), TraceSettings(smoothing=0))

    assert err.code == "picture_too_busy"
    assert int(err.placeholders["count"]) > MAX_SHAPES
    assert err.traced is not None


def test_the_drawing_the_tracer_writes_is_plain() -> None:
    """One path, black, on the picture's canvas: the cleaner has nothing to guess."""
    traced = trace_picture(_picture(_square_on_white(64)))

    assert traced.svg.startswith(
        b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><path d="'
    )
    assert traced.svg.count(b"<path") == 1
    icon = clean_icon(traced.svg)
    assert {note.code for note in icon.notes} == {"fitted"}
