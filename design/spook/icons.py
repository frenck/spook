# ruff: noqa: INP001
"""Draw Spook's icons: the ghost as one path in a 24 by 24 box.

    python3 design/spook/icons.py

Home Assistant draws an icon as one path, filled with the colour of the text
around it. No strokes, no second colour. So every part of the ghost here is
an outline that gets filled: a stroke from `spook.svg` becomes the shape it
covers, and what is drawn in ink there is a hole here. A hole is a part that
runs the other way round than the body: Home Assistant fills by the nonzero
rule, where a shape wound against the one it sits in cuts it out. A hole only
ever sits fully inside the body, or it fills whatever it sticks out into.

The ghost is `spook.svg`, with the poses of `spook.css`: the same body, the
same arms, moved the same way. The faces are drawn bigger and bolder than in
the drawing, or they vanish at 24 pixels.

Writes these, all generated, all committed:

    custom_components/spook/icon_sets/spook.json
        The names and their keywords. The dashboard bundle hands it to the
        icon picker, and Spook's repairs know the names from it.
    frontend/dashboard/src/icons/spook/paths.json
        The path of each icon, in a chunk the bundle loads when an icon shows.
    documentation/public/images/icons/spook/<name>.svg
        Each icon on its own, for the page on the website that lists them.

Needs nothing but Python. A test fails when what is committed is stale.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import json
import math
from pathlib import Path

HERE = Path(__file__).parent
ROOT = HERE.parents[1]

NAMES = ROOT / "custom_components" / "spook" / "icon_sets" / "spook.json"
PATHS = ROOT / "frontend" / "dashboard" / "src" / "icons" / "spook" / "paths.json"
PICTURES = ROOT / "documentation" / "public" / "images" / "icons" / "spook"

# The website's pictures are images, which take no colour from the page. The
# cyan Spook outlines himself with on light backgrounds holds on dark too.
PICTURE_COLOR = "#0e8393"

# The square of `spook.svg` that becomes the 24 by 24 icon: the ghost with
# his arms out, a pixel of room on each side, and in the middle from his head
# to his hem. The same for every icon, so he is the same size in all of them.
SIDE = 436.0
LEFT = 254.5 - SIDE / 2
TOP = 251.25 - SIDE / 2
SCALE = 24 / SIDE

# How thick a line of the face is, and how big an eye: about a pixel and a
# half, and two and a half across.
LINE = 26.0
EYE = 23.0

# The eyes, and the middle of the mouth.
EYE_Y = 180.0
LEFT_EYE = 193.5
RIGHT_EYE = 309.5
MIDDLE = 251.5

# The shoulders the arms turn around, as in `spook.css`.
LEFT_SHOULDER = (124.0, 290.0)
RIGHT_SHOULDER = (385.0, 290.0)

Point = tuple[float, float]


def number(value: float) -> str:
    """Return a coordinate in the icon, two decimals at most, nothing extra."""
    text = f"{value:.2f}".rstrip("0").rstrip(".")
    return "0" if text == "-0" else text


def to_icon(point: Point) -> str:
    """Return a point of the drawing as it lands in the icon."""
    x, y = point
    return f"{number((x - LEFT) * SCALE)} {number((y - TOP) * SCALE)}"


@dataclass
class Shape:
    """One closed outline. Clockwise fills, anticlockwise cuts a hole.

    Kept as points and arcs in the drawing's own coordinates, so a hole is
    the same outline walked backwards.
    """

    start: Point
    # Each step: ("L", end) or ("A", end, radius x, radius y, rotation,
    # large arc, clockwise).
    steps: list[tuple] = field(default_factory=list)

    def line(self, end: Point) -> Shape:
        """Go straight to a point."""
        self.steps.append(("L", end))
        return self

    def arc(  # noqa: PLR0913  # pylint: disable=too-many-arguments
        self,
        end: Point,
        radius_x: float,
        radius_y: float | None = None,
        *,
        rotation: float = 0.0,
        large: bool = False,
        clockwise: bool = True,
    ) -> Shape:
        """Go along an ellipse to a point."""
        self.steps.append(
            (
                "A",
                end,
                radius_x,
                radius_x if radius_y is None else radius_y,
                rotation,
                large,
                clockwise,
            )
        )
        return self

    def reversed(self) -> Shape:
        """Return the same outline, walked the other way round: a hole."""
        points = [self.start] + [step[1] for step in self.steps]
        shape = Shape(points[-1])
        for index in range(len(self.steps) - 1, -1, -1):
            step = self.steps[index]
            end = points[index]
            if step[0] == "L":
                shape.line(end)
            else:
                _, _, radius_x, radius_y, rotation, large, clockwise = step
                shape.arc(
                    end,
                    radius_x,
                    radius_y,
                    rotation=rotation,
                    large=large,
                    clockwise=not clockwise,
                )
        return shape

    def path(self) -> str:
        """Return the outline as path data of the icon."""
        parts = [f"M{to_icon(self.start)}"]
        for step in self.steps:
            if step[0] == "L":
                parts.append(f"L{to_icon(step[1])}")
                continue
            _, end, radius_x, radius_y, rotation, large, clockwise = step
            parts.append(
                f"A{number(radius_x * SCALE)} {number(radius_y * SCALE)} "
                f"{number(rotation)} {int(large)} {int(clockwise)} {to_icon(end)}"
            )
        return "".join(parts) + "Z"


def at_angle(center: Point, radius: float, degrees: float) -> Point:
    """Return the point on a circle at an angle, clockwise from three o'clock."""
    radians = math.radians(degrees)
    return (
        center[0] + radius * math.cos(radians),
        center[1] + radius * math.sin(radians),
    )


def ellipse(
    center: Point, radius_x: float, radius_y: float, rotation: float = 0.0
) -> Shape:
    """Return a filled ellipse, turned by a number of degrees."""
    reach = at_angle((0.0, 0.0), radius_x, rotation)
    near = (center[0] + reach[0], center[1] + reach[1])
    far = (center[0] - reach[0], center[1] - reach[1])
    return (
        Shape(near)
        .arc(far, radius_x, radius_y, rotation=rotation)
        .arc(near, radius_x, radius_y, rotation=rotation)
    )


def circle(center: Point, radius: float) -> Shape:
    """Return a filled circle."""
    return ellipse(center, radius, radius)


def straight(start: Point, end: Point, width: float = LINE) -> Shape:
    """Return a straight line with round ends, as the shape it covers."""
    length = math.dist(start, end)
    # Half the width, square to the line.
    side_x = (end[1] - start[1]) / length * width / 2
    side_y = (start[0] - end[0]) / length * width / 2
    return (
        Shape((start[0] + side_x, start[1] + side_y))
        .line((end[0] + side_x, end[1] + side_y))
        .arc((end[0] - side_x, end[1] - side_y), width / 2)
        .line((start[0] - side_x, start[1] - side_y))
        .arc((start[0] + side_x, start[1] + side_y), width / 2)
    )


def circle_through(start: Point, through: Point, end: Point) -> tuple[Point, bool]:
    """Return the middle of the circle through three points, and the way round.

    True when going from the first point past the second to the third is
    clockwise.
    """
    (ax, ay), (bx, by), (cx, cy) = start, through, end
    turn = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
    center = (
        (
            (ax**2 + ay**2) * (by - cy)
            + (bx**2 + by**2) * (cy - ay)
            + (cx**2 + cy**2) * (ay - by)
        )
        / turn,
        (
            (ax**2 + ay**2) * (cx - bx)
            + (bx**2 + by**2) * (ax - cx)
            + (cx**2 + cy**2) * (bx - ax)
        )
        / turn,
    )
    return center, turn > 0


def curve(start: Point, through: Point, end: Point, width: float = LINE) -> Shape:
    """Return a curved line with round ends, along the circle through three points.

    The drawing has its curved lines as curves of Bézier. A circle through
    the same three points is near enough at this size, and its outline is
    exact: two arcs around the same middle, and a round end at each side.
    """
    center, clockwise = circle_through(start, through, end)
    radius = math.dist(center, start)

    def angle(point: Point) -> float:
        return math.degrees(math.atan2(point[1] - center[1], point[0] - center[0]))

    # Walked clockwise from one end to the other, whichever end that starts at.
    first, last = angle(start), angle(end)
    if not clockwise:
        first, last = last, first
    long_way = (last - first) % 360 > 180  # noqa: PLR2004

    outer, inner = radius + width / 2, radius - width / 2
    return (
        Shape(at_angle(center, outer, first))
        .arc(at_angle(center, outer, last), outer, large=long_way)
        .arc(at_angle(center, inner, last), width / 2)
        .arc(at_angle(center, inner, first), inner, large=long_way, clockwise=False)
        .arc(at_angle(center, outer, first), width / 2)
    )


def wave(start: Point, bumps: int, radius: float, width: float = LINE) -> Shape:
    """Return a wobbly line of half circles, up and down, with round ends.

    Its outline is exact: on each side, every half circle is a smaller or a
    bigger one around the same middle, and they meet where the line crosses.
    """
    x, y = start
    half = width / 2
    shape = Shape((x - half, y))
    # Along the top, left to right.
    for bump in range(bumps):
        middle = x + radius + 2 * radius * bump
        up = bump % 2 == 0
        size = radius + half if up else radius - half
        shape.arc((middle + size, y), size, clockwise=up)
    # Round the far end, from wherever the top ended to the bottom, and back
    # along the bottom.
    end = x + 2 * radius * bumps
    last_up = (bumps - 1) % 2 == 0
    shape.arc((end - half if last_up else end + half, y), half)
    for bump in range(bumps - 1, -1, -1):
        middle = x + radius + 2 * radius * bump
        up = bump % 2 == 0
        size = radius - half if up else radius + half
        shape.arc((middle - size, y), size, clockwise=not up)
    shape.arc((x - half, y), half)
    return shape


def polygon(*points: Point) -> Shape:
    """Return a filled shape with straight sides, given clockwise."""
    shape = Shape(points[0])
    for point in points[1:]:
        shape.line(point)
    return shape


def drop(tip: Point, radius: float) -> Shape:
    """Return a drop of water hanging from its tip, like the sweat in the drawing."""
    center = (tip[0], tip[1] + radius * 2.4)
    # Where the sides leave the round bottom: a line from the tip that just
    # touches the circle, on either side.
    reach = math.degrees(math.acos(radius / math.dist(tip, center)))
    left = at_angle(center, radius, -90 - reach)
    right = at_angle(center, radius, -90 + reach)
    return Shape(tip).line(right).arc(left, radius, large=True).line(tip)


# The body, straight from `spook.svg`: a round head, straight sides, and a
# hem of four bumps.
BODY = (
    Shape((123.6, 211.4))
    .arc((385.4, 211.4), 130.9)
    .line((385.4, 421))
    .arc((322.05, 422), 32, clockwise=False)
    .line((319.35, 422))
    .arc((255.85, 422), 32, clockwise=False)
    .line((253.15, 422))
    .arc((189.65, 422), 32, clockwise=False)
    .line((186.95, 422))
    .arc((123.6, 421), 32, clockwise=False)
    .line((123.6, 211.4))
)


@dataclass(frozen=True)
class Pose:
    """Where an arm goes, as `spook.css` moves it: a shift, then a turn."""

    shift: Point = (0.0, 0.0)
    turn: float = 0.0


def arm(shoulder: Point, center: Point, tilt: float, pose: Pose) -> Shape:
    """Return an arm of `spook.svg`, moved by a pose around its shoulder."""
    radians = math.radians(pose.turn)
    away = (center[0] - shoulder[0], center[1] - shoulder[1])
    moved = (
        shoulder[0]
        + pose.shift[0]
        + away[0] * math.cos(radians)
        - away[1] * math.sin(radians),
        shoulder[1]
        + pose.shift[1]
        + away[0] * math.sin(radians)
        + away[1] * math.cos(radians),
    )
    return ellipse(moved, 43.2, 82.6, tilt + pose.turn)


def arms(left: Pose = Pose(), right: Pose = Pose()) -> list[Shape]:
    """Return both arms of the ghost, each in a pose. Without one, as in the logo."""
    return [
        arm(LEFT_SHOULDER, (108.4, 263.0), -25.6, left),
        arm(RIGHT_SHOULDER, (400.6, 263.0), 25.6, right),
    ]


# Poses from `spook.css`.
ARMS_UP = arms(Pose((-4, -48), -8), Pose((4, -48), 8))
# Not as far out as the 22 degrees of `spook.css`: those stick out of the box.
ARMS_RELAXED = arms(Pose(turn=-12), Pose(turn=12))
ARMS_IN = arms(Pose(turn=-118), Pose(turn=118))
ARMS_RAISED = arms(Pose((-16, -62), 2), Pose((16, -62), -2))
# Higher than in `spook.css`, where the arm moves: standing still, it has to
# be up there to wave.
ARM_WAVING = arms(right=Pose((-6, -96), 10))


# Faces: every part is a hole in the body.
def dot_eyes(shift: Point = (0.0, 0.0), radius: float = EYE) -> list[Shape]:
    """Return the eyes of the logo, round dots, looking a way if shifted."""
    return [
        circle((LEFT_EYE + shift[0], EYE_Y + shift[1]), radius),
        circle((RIGHT_EYE + shift[0], EYE_Y + shift[1]), radius),
    ]


def arc_eyes(rise: float) -> list[Shape]:
    """Return eyes drawn as a curved line: up for joy, down for sleep."""
    return [
        curve(
            (x - 21, EYE_Y + rise / 2),
            (x, EYE_Y - rise / 2),
            (x + 21, EYE_Y + rise / 2),
        )
        for x in (LEFT_EYE, RIGHT_EYE)
    ]


def open_mouth(top: float, half_width: float, depth: float) -> Shape:
    """Return a mouth open in a smile: a straight top and a round bottom."""
    left = (MIDDLE - half_width, top)
    right = (MIDDLE + half_width, top)
    return Shape(left).line(right).arc(left, half_width, depth)


def holes(*shapes: Shape) -> list[Shape]:
    """Return the shapes as holes."""
    return [shape.reversed() for shape in shapes]


@dataclass(frozen=True)
class Icon:
    """One icon: its name, what finds it in the picker, and its parts."""

    name: str
    keywords: tuple[str, ...]
    arms: list[Shape]
    face: list[Shape]
    extras: list[Shape] = field(default_factory=list)

    def path(self) -> str:
        """Return the icon as one path."""
        shapes = [BODY, *self.arms, *self.extras, *holes(*self.face)]
        return "".join(shape.path() for shape in shapes)


# Names are a contract: people save them in their configuration, so a name
# that shipped never changes. The moods are the states of Spook's mood
# sensor, with hyphens, so `spook:` plus the state draws him in that mood.
ICONS = [
    Icon(
        "ghost",
        ("spook", "boo", "logo", "halloween"),
        arms(),
        [*dot_eyes(), ellipse((MIDDLE, 285), 40, 58)],
    ),
    Icon(
        "over-the-moon",
        ("mood", "happiness", "joy", "delighted", "great"),
        ARMS_UP,
        [*arc_eyes(26), open_mouth(240, 56, 70)],
    ),
    Icon(
        "happy",
        ("mood", "happiness", "smile", "good"),
        arms(),
        [*dot_eyes(), open_mouth(245, 42, 50)],
    ),
    Icon(
        "okay",
        ("mood", "happiness", "content", "calm", "fine"),
        ARMS_RELAXED,
        [*dot_eyes(), curve((216, 258), (MIDDLE, 282), (287, 258))],
    ),
    Icon(
        "uneasy",
        ("mood", "happiness", "worried", "nervous", "sweat"),
        ARMS_IN,
        [*dot_eyes((-12, 4)), wave((MIDDLE - 44, 272), 2, 22, 24)],
        [drop((420, 70), 26)],
    ),
    Icon(
        "spooked",
        ("mood", "happiness", "scared", "shocked", "afraid"),
        ARMS_RAISED,
        [*dot_eyes((0, -4), 31), ellipse((MIDDLE, 285), 26, 38)],
    ),
    Icon(
        "looking",
        ("searching", "watching", "busy", "scan"),
        arms(),
        [*dot_eyes((14, -8)), ellipse((MIDDLE, 275), 17, 20)],
    ),
    Icon(
        "asleep",
        ("sleeping", "snooze", "paused", "zzz", "night"),
        ARMS_IN,
        [*arc_eyes(-22), ellipse((MIDDLE, 275), 17, 20)],
        [
            straight((388, 62), (446, 62), 22),
            straight((446, 62), (388, 120), 22),
            straight((388, 120), (446, 120), 22),
        ],
    ),
    Icon(
        "puzzled",
        ("confused", "question", "unknown", "error"),
        # Without the hand scratching his head of the drawing: at this size
        # it is a bump on his head.
        arms(),
        [*dot_eyes(), straight((222, 270), (281, 270))],
        [
            curve((62, 88), (96, 56), (128, 90), 22),
            straight((128, 90), (98, 120), 22),
            straight((98, 120), (98, 128), 22),
            circle((98, 160), 13),
        ],
    ),
    Icon(
        "waving",
        ("hello", "hi", "greeting", "welcome", "wave"),
        ARM_WAVING,
        [*dot_eyes(), open_mouth(245, 42, 50)],
    ),
    Icon(
        "celebrating",
        ("party", "hat", "done", "success", "yay"),
        ARMS_UP,
        [*arc_eyes(26), open_mouth(240, 56, 70)],
        # Confetti in the corners above his arms. The party hat of the
        # drawing has no room above his head at this size.
        [
            straight((70, 96), (92, 66), 28),
            circle((136, 58), 18),
            straight((418, 66), (440, 96), 28),
            circle((374, 58), 18),
        ],
    ),
]

GENERATED = (
    "Generated by design/spook/icons.py from the drawing of the ghost. "
    "Do not edit by hand: change the script and run it."
)


def outputs() -> dict[Path, str]:
    """Return every file the icons are written to, with what goes in it."""
    # Laid out the way Prettier lays out JSON, which checks it: the keywords
    # of an icon on one line.
    icons = ",\n".join(
        "    {\n"
        f'      "name": {json.dumps(icon.name)},\n'
        f'      "keywords": {json.dumps(list(icon.keywords))}\n'
        "    }"
        for icon in ICONS
    )
    names = f'{{\n  "_generated": {json.dumps(GENERATED)},\n  "icons": [\n{icons}\n  ]\n}}\n'

    # Nothing but names and paths: the bundle looks a name up in there as is.
    paths = {icon.name: icon.path() for icon in ICONS}
    pictures = {
        PICTURES / f"{name}.svg": (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" '
            f'width="48" height="48" fill="{PICTURE_COLOR}"><path d="{path}"/></svg>\n'
        )
        for name, path in paths.items()
    }
    return {NAMES: names, PATHS: json.dumps(paths, indent=2) + "\n"} | pictures


def write() -> None:
    """Write the icons where the bundle, the repairs and the website read them."""
    outputs_by_path = outputs()

    # A picture of an icon no longer made goes, or the website keeps it.
    if PICTURES.is_dir():
        for picture in PICTURES.iterdir():
            if picture not in outputs_by_path:
                picture.unlink()

    for path, content in outputs_by_path.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
        print(f"Wrote {path.relative_to(ROOT)}")  # noqa: T201


if __name__ == "__main__":
    write()
