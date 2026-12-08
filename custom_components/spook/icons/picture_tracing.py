"""Spook - Your homie. A picture, traced into a drawing an icon can be made of.

Most people have no SVG file. They have a PNG from a website, a screenshot,
a logo from a manual. This turns one of those into an SVG drawing, which the
cleaner of `icon_cleaning.py` then makes an icon of, the same way as an
uploaded SVG file. The strict reader stays the gate after that.

How: the picture is read with Pillow, and every pixel gets an amount of ink,
how much it differs from the background. A threshold makes that black and
white. The outlines of the black are followed pixel edge by pixel edge, the
staircase is straightened (Douglas-Peucker), and the corners that are no
real corners are rounded into curves. Specks are left out.

It works for silhouettes and logos on a plain background. It does not work
for photos, and it says so: a photo comes out as a heap of shapes.

A picture is hostile input. Its size is capped before it is read, its
pixels before they are decoded (a small file can unpack into gigabytes), and
only the first frame of an animation is read.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from io import BytesIO
import math
from typing import TYPE_CHECKING, Any, Final

from PIL import (
    Image,
    ImageChops,
    ImageFilter,
    ImageOps,
    UnidentifiedImageError,
)

from .icon_cleaning import (
    _MISMATCH_MIN,
    _MISMATCH_SHARE,
    CleaningNote,
    IconCleaningError,
    _import_pathops,
    path_data,
)

if TYPE_CHECKING:
    from collections.abc import Sequence

# The biggest picture taken in. A logo or a screenshot is far less.
MAX_PICTURE_SIZE: Final = 2 * 1024 * 1024

# The most pixels a picture can have, read from its header before anything
# is decoded. Sixteen megapixels is a big photo; past it is a trap.
MAX_PICTURE_PIXELS: Final = 4096 * 4096

# What Pillow is asked to read, and nothing else.
PICTURE_FORMATS: Final = ("PNG", "JPEG", "WEBP", "GIF")

# The size a picture is traced at, on its long side. An icon is 20 units of
# live area: this is over twelve pixels for each, more than enough.
TRACE_SIZE: Final = 256

# Under this, on its long side, a picture has too little to trace well.
SMALL_PICTURE: Final = 64

# More shapes than this, after the specks are gone, is a photo.
MAX_SHAPES: Final = 300

# What looks like a photo gone wrong: this many shapes, or this much of the
# picture on an edge. A logo has edges only around its shapes, a photo has
# texture everywhere: under a tenth against over a third, measured.
BUSY_SHAPES: Final = 40
BUSY_TEXTURE: Final = 0.2

# How much the ink changes from one pixel to the next, out of 255, to count
# as an edge.
_EDGE: Final = 32

# The threshold Spook picks never goes below this, out of 255: under it,
# the noise of a JPEG counts as ink.
_LOWEST_THRESHOLD: Final = 24

# Fully opaque, out of 255.
_OPAQUE: Final = 255

# An outline with this few corners is a box: nothing to straighten.
_BOX: Final = 4
_TRIANGLE: Final = 3

# How far the outlines move back, to the picture's own pixels: the row of
# white around it, less a quarter of a pixel. Off the grid, no straight edge
# lies right where the cleaner checks a point, and a rounding cannot flip it.
_MOVED: Final = 0.75

# One step along a pixel edge, by direction, clockwise: right, down, left, up.
_STEPS: Final = ((1, 0), (0, 1), (-1, 0), (0, -1))


@dataclass(frozen=True, slots=True)
class TraceSettings:
    """How a picture is traced: the sliders and the toggle of the preview."""

    # How much ink makes a pixel part of the drawing, 1 to 99. None lets
    # Spook pick, by the picture.
    threshold: int | None = None
    # How much the outline is straightened and rounded, 0 to 100.
    smoothing: int = 50
    # Trace the background instead of the drawing.
    invert: bool = False


@dataclass(frozen=True, slots=True)
class TracedPicture:
    """A picture, traced: an SVG drawing, and what was noticed on the way."""

    svg: bytes
    # The settings used, with the threshold Spook picked filled in.
    settings: TraceSettings
    notes: tuple[CleaningNote, ...]


def _refuse(message: str, code: str, **placeholders: str) -> IconCleaningError:
    """Return an error saying why a picture cannot be traced."""
    return IconCleaningError(message, code, placeholders)


def _open(content: bytes, notes: list[CleaningNote]) -> Any:
    """Return the picture's first frame, as RGBA, or say why it cannot be.

    The size is checked from the header, before a single pixel is decoded.
    """
    if len(content) > MAX_PICTURE_SIZE:
        msg = (
            f"it is {len(content) / 1024:.0f} KB, and a picture can be "
            f"{MAX_PICTURE_SIZE // 1024} KB at most"
        )
        raise _refuse(
            msg,
            "too_big",
            size=str(math.ceil(len(content) / 1024)),
            limit=str(MAX_PICTURE_SIZE // 1024),
        )

    try:
        picture = Image.open(BytesIO(content), formats=PICTURE_FORMATS)
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError) as err:
        msg = "I cannot read it as a PNG, JPEG, WebP or GIF picture"
        raise _refuse(msg, "picture_unreadable") from err

    width, height = picture.size
    if width * height > MAX_PICTURE_PIXELS:
        msg = (
            f"it is {width} by {height} pixels, and a picture can have "
            f"{MAX_PICTURE_PIXELS // 1_000_000} megapixels at most"
        )
        raise _refuse(
            msg,
            "picture_too_large",
            width=str(width),
            height=str(height),
            limit=str(MAX_PICTURE_PIXELS // 1_000_000),
        )

    if getattr(picture, "n_frames", 1) > 1:
        notes.append(CleaningNote("first_frame"))
    if max(width, height) < SMALL_PICTURE:
        notes.append(CleaningNote("small_picture", {"size": str(SMALL_PICTURE)}))

    try:
        # A JPEG can be decoded at a fraction of its size, which is cheaper.
        picture.draft("RGB", (TRACE_SIZE, TRACE_SIZE))
        picture.seek(0)
        picture.load()
        # A phone writes how it was held, not the pixels turned.
        picture = ImageOps.exif_transpose(picture)
        return picture.convert("RGBA")
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError) as err:
        msg = "I cannot read it as a PNG, JPEG, WebP or GIF picture"
        raise _refuse(msg, "picture_unreadable") from err


def _ink(picture: Any) -> Any:
    """Return how much ink every pixel has: how far it is from the background.

    The background of a see-through picture is what is see-through. All the
    rest is ink, at least half, and more the darker or the lighter it is: by
    default its shape comes out, outline and all, and a higher threshold
    keeps only its darkest and lightest parts, like the lines of a logo.

    The background of any other picture is what most of its border is.
    """
    alpha = picture.getchannel("A")
    gray = picture.convert("L")
    if alpha.getextrema()[0] < _OPAQUE:
        strength = gray.point(lambda value: max(value, _OPAQUE - value))
        return ImageChops.multiply(strength, alpha)

    background = Image.new("L", gray.size, _border_gray(gray))
    return ImageChops.difference(gray, background)


def _border_gray(gray: Any) -> int:
    """Return the gray most of a picture's border has: its background."""
    width, height = gray.size
    pixels = gray.load()
    border = [pixels[x, 0] for x in range(width)]
    border += [pixels[x, height - 1] for x in range(width)]
    border += [pixels[0, y] for y in range(height)]
    border += [pixels[width - 1, y] for y in range(height)]
    border.sort()
    return int(border[len(border) // 2])


def _otsu(histogram: Sequence[int]) -> int:
    """Return the threshold that splits a histogram best into two (Otsu)."""
    total = sum(histogram)
    weighted = sum(level * count for level, count in enumerate(histogram))
    best_level, best_spread = 128, -1.0
    below = below_weighted = 0
    for level in range(255):
        below += histogram[level]
        below_weighted += level * histogram[level]
        above = total - below
        if not below or not above:
            continue
        mean_below = below_weighted / below
        mean_above = (weighted - below_weighted) / above
        spread = below * above * (mean_below - mean_above) ** 2
        if spread > best_spread:
            best_level, best_spread = level + 1, spread
    return best_level


def _scaled(ink: Any) -> Any:
    """Return the ink at the size it is traced at, its long side `TRACE_SIZE`.

    A small picture is scaled up too: its staircase would be the outline.
    """
    width, height = ink.size
    scale = TRACE_SIZE / max(width, height)
    size = (max(1, round(width * scale)), max(1, round(height * scale)))
    resample = Image.Resampling.LANCZOS if scale < 1 else Image.Resampling.BICUBIC
    return ink.resize(size, resample)


def _edges(cells: bytes, width: int, height: int) -> dict[int, list[int]]:
    """Return the edges between black and white, by the corner they start at.

    `cells` has a row of white around it. Every black pixel gives the edges
    it shares with a white one, clockwise, black on the right. A corner is
    `y * (width + 1) + x`; an edge is the direction it goes, from `_STEPS`.
    """
    stride = width + 1
    edges: dict[int, list[int]] = {}
    for y in range(1, height - 1):
        row = y * width
        for x in range(1, width - 1):
            if not cells[row + x]:
                continue
            for direction, neighbour, corner in (
                (0, row - width + x, (x, y)),
                (1, row + x + 1, (x + 1, y)),
                (2, row + width + x, (x + 1, y + 1)),
                (3, row + x - 1, (x, y + 1)),
            ):
                if not cells[neighbour]:
                    edges.setdefault(corner[1] * stride + corner[0], []).append(
                        direction
                    )
    return edges


def _follow(edges: dict[int, list[int]], stride: int) -> list[tuple[int, int]]:
    """Return one outline, its corners, taking its edges out of `edges`.

    Where two black pixels only touch at a corner, the walk turns right:
    they are two shapes, never one joined by a point.
    """
    start, directions = next(iter(edges.items()))
    first = directions.pop()
    if not directions:
        del edges[start]

    x, y = start % stride, start // stride
    points = [(x, y)]
    direction = first
    while True:
        step_x, step_y = _STEPS[direction]
        x, y = x + step_x, y + step_y
        corner = y * stride + x
        choices = [*edges.get(corner, ()), *([first] if corner == start else [])]
        # Right, straight on, left: never back.
        turn = next(
            (direction + offset) % 4
            for offset in (1, 0, 3)
            if (direction + offset) % 4 in choices
        )
        if corner == start and turn == first:
            break

        edges[corner].remove(turn)
        if not edges[corner]:
            del edges[corner]
        if turn != direction:
            points.append((x, y))
        direction = turn

    if first == direction and len(points) > 1:
        # The start was no corner: it lies on the last edge.
        points.pop(0)
    return points


def _outlines(cells: bytes, width: int, height: int) -> list[list[tuple[int, int]]]:
    """Return the outlines of the black, pixel edge by pixel edge.

    Clockwise around the black, so holes come out the other way around,
    and the nonzero rule cuts them.
    """
    edges = _edges(cells, width, height)
    outlines: list[list[tuple[int, int]]] = []
    while edges:
        outlines.append(_follow(edges, width + 1))
    return outlines


def _area(points: Sequence[tuple[float, float]]) -> float:
    """Return the signed area of a closed outline: clockwise is positive."""
    total = 0.0
    for index, (x, y) in enumerate(points):
        next_x, next_y = points[(index + 1) % len(points)]
        total += x * next_y - next_x * y
    return total / 2


def _distance(
    point: tuple[float, float], start: tuple[float, float], end: tuple[float, float]
) -> float:
    """Return how far a point is from the line through start and end."""
    dx, dy = end[0] - start[0], end[1] - start[1]
    length = math.hypot(dx, dy)
    if length == 0:
        return math.hypot(point[0] - start[0], point[1] - start[1])
    return abs(dy * (point[0] - start[0]) - dx * (point[1] - start[1])) / length


def _straightened(
    points: list[tuple[float, float]], tolerance: float
) -> list[tuple[float, float]]:
    """Return a closed outline with its staircase straightened (Douglas-Peucker).

    Split at the point farthest from the first, so both halves are open
    lines. Done with a stack, not recursion: an outline can be long.
    """
    if len(points) <= _BOX:
        return points

    far = max(
        range(len(points)),
        key=lambda index: math.dist(points[0], points[index]),
    )
    ring = [*points, points[0]]
    keep = [False] * len(ring)
    keep[0] = keep[far] = keep[-1] = True
    pending = [(0, far), (far, len(ring) - 1)]
    while pending:
        first, last = pending.pop()
        if last - first <= 1:
            continue
        index, distance = max(
            (
                (index, _distance(ring[index], ring[first], ring[last]))
                for index in range(first + 1, last)
            ),
            key=lambda found: found[1],
        )
        if distance > tolerance:
            keep[index] = True
            pending += [(first, index), (index, last)]

    kept = [point for point, wanted in zip(ring[:-1], keep[:-1], strict=True) if wanted]
    # A line is no outline: keep the staircase then.
    return kept if len(kept) >= _TRIANGLE else points


def _turn(
    before: tuple[float, float], at: tuple[float, float], after: tuple[float, float]
) -> float:
    """Return how sharply an outline turns at a point, in degrees, 0 is straight."""
    heading_in = math.atan2(at[1] - before[1], at[0] - before[0])
    heading_out = math.atan2(after[1] - at[1], after[0] - at[0])
    turn = abs(heading_out - heading_in) % (2 * math.pi)
    return math.degrees(min(turn, 2 * math.pi - turn))


def _outline_shape(
    pathops: Any, points: list[tuple[float, float]], corner: float
) -> Any:
    """Return an outline as a shape, with its soft corners rounded.

    Every side is cut in half. A point that turns less than `corner` is
    rounded: a curve from the middle of one side to the middle of the next,
    pulled by the point. A sharper one stays a corner.
    """

    def middle(index: int) -> tuple[float, float]:
        (x, y), (next_x, next_y) = points[index], points[(index + 1) % len(points)]
        return (x + next_x) / 2, (y + next_y) / 2

    count = len(points)
    shape = pathops.Path()
    shape.moveTo(*middle(count - 1))
    for index, point in enumerate(points):
        if _turn(points[index - 1], point, points[(index + 1) % count]) < corner:
            shape.quadTo(*point, *middle(index))
        else:
            shape.lineTo(*point)
            shape.lineTo(*middle(index))
    shape.close()
    return shape


def _combined(pathops: Any, outlines: list[tuple[float, Any]], speck: float) -> Any:
    """Return the outlines as one shape: the drawing, with its holes cut.

    Rounded one by one, the two sides of a thin line can cross, and a hole
    would stick out of its shape. So the outlines are laid down from the
    biggest to the smallest, a shape added and a hole cut out: what holds
    another is always bigger, and a hole cuts nothing outside its shape.

    Where that leaves crumbs, like where two shapes touch at a corner, they
    go too: what is written is exactly what is checked.
    """
    drawing = pathops.Path()
    for area, shape in sorted(outlines, key=lambda outline: -abs(outline[0])):
        operation = pathops.PathOp.UNION if area > 0 else pathops.PathOp.DIFFERENCE
        drawing = pathops.op(drawing, shape, operation, fix_winding=True)

    kept = pathops.Path()
    for contour in drawing.contours:
        if abs(contour.area) >= speck:
            kept.addPath(contour)
    return kept


def _differs(drawing: Any, black: Any, margin: int) -> bool:
    """Return whether the drawing differs from the black of the picture.

    Checked the way a raster would, point by point with the plain point
    test, not with the boolean operations that made it: those can go wrong
    on edges two shapes share, without a word. Only where the picture is
    the same all around: on an edge, smoothing differs on purpose.
    """
    size = 2 * margin + 1
    solid = black.filter(ImageFilter.MinFilter(size)).load()
    touched = black.filter(ImageFilter.MaxFilter(size)).load()
    width, height = black.size

    differ = checked = 0
    for y in range(0, height, 2):
        for x in range(0, width, 2):
            if solid[x, y] == touched[x, y]:
                checked += 1
                # The pixel's middle, where the drawing has it: a row of
                # white less, moved back by `_MOVED`.
                point = (x + 0.5 - 1 + _MOVED, y + 0.5 - 1 + _MOVED)
                differ += drawing.contains(point) != bool(solid[x, y])
    return differ > max(_MISMATCH_MIN, checked * _MISMATCH_SHARE)


def _threshold(ink: Any, settings: TraceSettings) -> tuple[int, TraceSettings]:
    """Return the ink a pixel needs, out of 255, and the settings with it.

    The threshold asked, or one Spook picks by the picture (Otsu), said as
    1 to 99 for the slider.
    """
    if settings.threshold is not None:
        return round(settings.threshold * 2.55), settings

    level = max(_LOWEST_THRESHOLD, _otsu(ink.histogram()))
    threshold = max(1, min(99, round(level / 2.55)))
    return level, replace(settings, threshold=threshold)


def trace_picture(  # pylint: disable=too-many-locals
    content: bytes, settings: TraceSettings | None = None
) -> TracedPicture:
    """Return a picture traced into an SVG drawing, or say why it cannot be.

    The drawing is on a canvas of the picture's shape, its long side
    `TRACE_SIZE`, for the cleaner to fit to the 24 grid like any SVG file.

    Runs in the executor: it is all arithmetic.
    """
    pathops = _import_pathops()
    settings = settings or TraceSettings()
    notes: list[CleaningNote] = [CleaningNote("traced")]

    ink = _scaled(_ink(_open(content, notes)))
    if settings.invert:
        ink = ImageOps.invert(ink)

    level, settings = _threshold(ink, settings)
    edges = ink.filter(ImageFilter.FIND_EDGES).histogram()
    texture = sum(edges[_EDGE:]) / sum(edges)
    canvas_width, canvas_height = ink.size

    # A row of white around it, so every outline closes.
    black = ImageOps.expand(
        ink.point(lambda value: _OPAQUE if value >= level else 0), 1, 0
    )
    width, height = black.size

    smoothing = settings.smoothing / 100
    tolerance = 0.5 + 2 * smoothing
    corner = 30 + 50 * smoothing
    speck = 4 + 40 * smoothing

    outlines: list[tuple[float, Any]] = []
    specks = 0
    for outline in _outlines(black.tobytes(), width, height):
        area = _area(outline)
        if abs(area) < speck:
            specks += 1
            continue
        # Back to the picture's own pixels, without the row around it.
        moved = [(x - _MOVED, y - _MOVED) for x, y in outline]
        outlines.append(
            (area, _outline_shape(pathops, _straightened(moved, tolerance), corner))
        )

    refusal: IconCleaningError | None = None
    if not outlines:
        msg = "at this threshold, nothing of it is left to trace"
        refusal = _refuse(msg, "picture_nothing")
    elif len(outlines) > MAX_SHAPES:
        msg = (
            f"it traces into {len(outlines)} shapes, too many for an icon: it "
            "looks like a photo, and a logo or a silhouette works best"
        )
        refusal = _refuse(msg, "picture_too_busy", count=str(len(outlines)))
    else:
        drawing = _combined(pathops, outlines, speck)
        if _differs(drawing, black, margin=math.ceil(tolerance) + 1):
            msg = (
                "tracing it came out different from the picture, and I do not "
                "save what I cannot vouch for"
            )
            refusal = _refuse(msg, "picture_came_out_wrong")
    if refusal:
        # Another threshold may do: the preview keeps its sliders.
        refusal.traced = settings
        raise refusal

    if specks:
        notes.append(CleaningNote("specks", {"count": str(specks)}))
    if len(outlines) > BUSY_SHAPES or texture > BUSY_TEXTURE:
        notes.append(CleaningNote("busy", {"count": str(len(outlines))}))

    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" '
        f'viewBox="0 0 {canvas_width} {canvas_height}">'
        f'<path d="{path_data(drawing)}"/></svg>'
    ).encode()
    return TracedPicture(svg, settings, tuple(notes))
