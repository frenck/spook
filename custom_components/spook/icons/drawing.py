"""Spook - Your homie. Drawing on the 24 grid: the slash of an off icon, and the fit.

One drawing for two writers. `design/icons/icons.py` cuts Spook's own off
icons with it, and the panel's Compose cuts yours. So both get the same
slash, with the same gap, the way Material Design Icons draws it.

`design/icons/icons.py` loads this file by its path, outside Home Assistant.
So it imports nothing of the integration, and skia-pathops is handed in by
whoever calls, never imported here: Spook loads without it, and writing the
set needs nothing but Python.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

if TYPE_CHECKING:
    from types import ModuleType

# The grid, and the live area in it: 20 by 20, 2 from every side. Material
# Design Icons goes over that edge by up to a unit, the slash of an off icon
# most of all, so a drawing may too. Not more.
GRID: Final = 24
LIVE: Final = (2.0, 22.0)
TOLERANCE: Final = 1.0

# The slash of an off icon, measured from 129 Material Design Icons drawn
# with today's slash, like `bell-off`, `power-plug-off` and `home-off`. A
# band 1.8 wide at 45 degrees, from the top left to the bottom right, with
# square ends. These are its corners, clockwise from the top left end.
SLASH: Final = ((1.11, 3.0), (2.39, 1.73), (22.11, 21.46), (20.84, 22.73))

# Its gap, as a band along the slash: what lies between these two lines,
# x - y = constant, goes. That is the slash itself, 1.27 below its middle
# line and 1.28 above it, and a gap of another 1.8 on the top right side
# only. On the bottom left side the drawing runs into the slash, no gap.
GAP: Final = (-1.89, 3.2)

# The smallest part of a cut worth keeping, in square units of the grid.
CRUMB: Final = 0.25

# How far the drawing reaches under the slash before the two are joined.
# Cut exactly on the edge of the slash, the drawing and the slash share that
# edge, and joining them can lose a whole part: the cushion of
# `car-seat-heater`, a headlight of `car-electric`. Overlapping them a hair
# joins them cleanly, and the slash covers the overlap.
OVERLAP: Final = 0.05

# The thinnest a cut may leave a shape, in units of the grid: a pixel at 24.
# An edge that meets the gap at a shallow angle is cut into a needle, which
# renders as a smudge. A needle is what an opening this wide wipes, and goes
# when it is bigger than the bit the opening rounds off a corner of 35
# degrees: sharper than that is a needle, blunter is a corner to keep.
NEEDLE: Final = 1.0
NEEDLE_AREA: Final = 0.5

# How much further an opening grows back than it shrank, so the two never
# share an edge.
REGROWTH: Final = 0.01

# The far line of the gap lies a hair off the grid. Right on it, it runs
# through the points and along the edges of curves Material Design Icons
# draws, and skia-pathops cuts those wrong without a word: the right half of
# the middle arc of `wifi` gone, or no cut at all for `wifi-refresh`. A hair
# off it, every drawing in `mdi/` cuts the way it should.
OFF_GRID: Final = 0.001


def number(value: float) -> str:
    """Return a coordinate, two decimals at most, nothing extra."""
    text = f"{value:.2f}".rstrip("0").rstrip(".")
    return "0" if text in {"-0", ""} else text


def path_data(path: Any, *, crumb: float = CRUMB) -> str:
    """Return a skia-pathops path as short path data, crumbs left out.

    A crumb is a part smaller than `crumb` square units: a speck too small
    to see, but not to render as a smudge.

    Read verb by verb, not by segment: a run of quadratic curves comes out
    of the segments with the points between them left out, which path data
    has no way to say.
    """
    parts: list[str] = []
    for contour in path.contours:
        if abs(contour.area) < crumb:
            continue

        current = start = ("0", "0")
        for verb, points in contour:
            rounded = [(number(x), number(y)) for x, y in points]
            name = verb.name
            if name == "CLOSE":
                parts.append("Z")
                current = start
                continue

            if name == "MOVE":
                start = rounded[0]
                parts.append(f"M{rounded[0][0]} {rounded[0][1]}")
            elif name == "LINE" and rounded[0][1] == current[1]:
                parts.append(f"H{rounded[0][0]}")
            elif name == "LINE" and rounded[0][0] == current[0]:
                parts.append(f"V{rounded[0][1]}")
            else:
                letter = {"LINE": "L", "CUBIC": "C", "QUAD": "Q"}[name]
                parts.append(letter + " ".join(f"{x} {y}" for x, y in rounded))
            current = rounded[-1]
    return "".join(parts)


def polygon(pathops: ModuleType, *points: tuple[float, float]) -> Any:
    """Return a closed polygon as a skia-pathops path."""
    shape = pathops.Path()
    shape.moveTo(*points[0])
    for point in points[1:]:
        shape.lineTo(*point)
    shape.close()
    return shape


def _band(pathops: ModuleType, low: float, high: float) -> Any:
    """Return where x - y lies between two numbers, far enough out for the grid."""
    return polygon(
        pathops, (-8, -8 - low), (32, 32 - low), (32, 32 - high), (-8, -8 - high)
    )


def _without_needles(pathops: ModuleType, cut: Any) -> Any:
    """Return a cut drawing without the needles the gap left on its far side."""
    op = pathops.PathOp
    radius = NEEDLE / 2

    def rim(shape: Any, width: float) -> Any:
        # A band along every edge. Stroking works in place.
        band = pathops.Path(shape)
        band.stroke(width, pathops.LineCap.BUTT_CAP, pathops.LineJoin.ROUND_JOIN, 4)
        # Round joins come out as conics, which the boolean operations
        # do not take.
        band.convertConicsToQuads()
        # A stroke overlaps itself at every join, and the boolean operations
        # give up on some of those: `weather-lightning`, `car-brake-parking`.
        # Its outline, without the overlaps, they take.
        return pathops.simplify(band, fix_winding=True)

    # An opening: shrink by the radius and grow back. What is thinner than
    # NEEDLE does not come back.
    # It grows back a hair further than it shrank: grown back exactly, its
    # edges lie on those of the cut, and taking one from the other fails on
    # the curves of a cloud, like `weather-snowy`.
    shrunk = pathops.op(cut, rim(cut, 2 * radius), op.DIFFERENCE)
    grown = pathops.op(shrunk, rim(shrunk, 2 * (radius + REGROWTH)), op.UNION)
    lost = pathops.op(cut, grown, op.DIFFERENCE)

    # Only what the gap made: a needle on the top right side of the gap,
    # touching it. On the other side the drawing runs into the slash, and a
    # point of the drawing away from the gap is drawn that way on purpose.
    edge = _band(pathops, GAP[1] - 0.01, GAP[1] + 0.05)
    for part in lost.contours:
        touches = pathops.op(part, edge, op.INTERSECTION)
        if abs(part.area) >= NEEDLE_AREA and len(touches):
            cut = pathops.op(cut, part, op.DIFFERENCE)
    return cut


def cut_gap(pathops: ModuleType, drawing: Any) -> Any:
    """Return a drawing with the gap of the slash cut out, the slash left out.

    What the light layer of an off icon gets: the gap, and no slash, which
    goes on the solid layer. The drawing must fit the grid already.
    """
    drawing = pathops.simplify(drawing, fix_winding=True)
    gap = _band(pathops, GAP[0] + OVERLAP, GAP[1] + OFF_GRID)
    cut = pathops.op(drawing, gap, pathops.PathOp.DIFFERENCE)
    return _without_needles(pathops, cut)


def cut_off(pathops: ModuleType, drawing: Any) -> Any:
    """Return the off twin of a drawing: the slash, and its gap.

    The drawing must fit the grid already. Needles the gap leaves are
    dropped, the rest is the way Material Design Icons cuts it. The crumbs
    are still there: `path_data` leaves those out.
    """
    cut = cut_gap(pathops, drawing)
    return pathops.op(cut, polygon(pathops, *SLASH), pathops.PathOp.UNION)


def fit_to_grid(drawing: Any) -> tuple[Any, float | None]:
    """Return a drawing that fits the grid, and how much it was shrunk.

    A few Material Design Icons go over the edge of the grid. One that does
    is shrunk around the middle until it fits, with thinner lines. One that
    fits stays as it is, and the scale is None.
    """
    left, top, right, bottom = drawing.bounds
    middle = GRID / 2
    high = LIVE[1] + TOLERANCE
    reach = max(middle - left, middle - top, right - middle, bottom - middle)
    if reach <= high - middle:
        return drawing, None

    scale = (high - middle) / reach
    shift = middle * (1 - scale)
    return drawing.transform(scale, 0, 0, scale, shift, shift), scale
