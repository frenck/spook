# ruff: noqa: S603
# /// script
# requires-python = ">=3.13"
# dependencies = ["pillow", "playwright"]
# ///
"""Export the ghost as sticker packs, for chat apps and for print.

    uv run design/spook/stickers.py

Stickers are seen at 120 to 160 pixels, so they wear the regular face, not
the chunky one emoji need. Each gets a white border, like a die-cut sticker,
so one set works on any background.

    stickers/telegram/   static: 512 px PNG, animated: WebM (VP9 with alpha)
    stickers/signal/     static: 512 px PNG, animated: APNG
    stickers/discord/    static: 320 px PNG, animated: APNG, a pick of five
    stickers/print/      vector SVG and a large PNG, a pick for meetups

Needs ffmpeg with libvpx-vp9 for the Telegram videos.
"""

from __future__ import annotations

from contextlib import contextmanager
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from typing import TYPE_CHECKING

from build import ALL_FACES, HERE, ghost
from export import FLATTEN, SEEK, screenshot, show
from PIL import Image, ImageFilter
from playwright.sync_api import Page, sync_playwright  # pylint: disable=import-error

if TYPE_CHECKING:
    from collections.abc import Iterator

STICKERS = HERE / "stickers"

# Room around the ghost for everything he holds or wears, and the border.
VIEW_BOX = "-12 -6 524 524"
CANVAS = 512
ART = 472
BORDER = 18

# Chat apps cap a sticker at three seconds.
FRAMES_PER_SECOND = 30
MAX_SECONDS = 3

DISCORD = ["boo", "love", "lol", "this-is-fine", "ty"]
PRINT = ["boo", "over-the-moon", "love", "cool", "this-is-fine", "peek"]

# The pack's face: Telegram's icon and Signal's cover.
ICON = "boo"
COVER = "waving"

# Telegram and Signal ask for an emoji with every sticker. Typing it suggests
# the sticker.
EMOJI = {
    "over-the-moon": "🤩",
    "happy": "😊",
    "content": "🙂",
    "uneasy": "😬",
    "spooked": "😱",
    "looking": "👀",
    "asleep": "😴",
    "celebrating": "🎉",
    "puzzled": "🤔",
    "waving": "👋",
    "this": "⬆️",
    "yes": "✅",
    "no": "❌",
    "ty": "🙏",
    "confused": "😕",
    "this-is-fine": "🔥",
    "done": "✔️",
    "plus-one": "➕",  # noqa: RUF001 (the emoji, on purpose)
    "facepalm": "🤦",
    "panic": "😰",
    "nice": "👏",
    "on-it": "🔍",
    "ack": "👍",
    "galaxy-brain": "🧠",
    "ghosted": "👻",
    "boo": "😮",
    "love": "😍",
    "lol": "😂",
    "wink": "😉",
    "blush": "☺️",
    "cool": "😎",
    "blep": "😛",
    "sweat-smile": "😅",
    "side-eye": "😒",
    "shrug": "🤷",
    "grumpy": "😠",
    "cry": "😢",
    "peek": "🫣",
}

# Blurred edge pixels above this become part of the border.
EDGE = 8

# Telegram's limit for a video sticker.
TELEGRAM_LIMIT = 256_000

SIGNAL_LIMIT = 300_000
DISCORD_LIMIT = 512_000

# Frames per second, colours and size to try, best first.
SIGNAL_LADDER = [
    (15, 256, 512),
    (12, 128, 448),
    (10, 128, 384),
    (10, 96, 320),
    (8, 64, 320),
    (8, 64, 256),
]
DISCORD_LADDER = [(15, 256, 320), (12, 128, 320), (10, 128, 320), (8, 64, 320)]

# Border for print, in viewBox units: about 3 mm on a 7.5 cm sticker.
PRINT_BORDER = 17


def sticker_svg(key: str, *, still: bool) -> str:
    """Return the ghost as a sticker shows him."""
    svg = ghost(key, ART, theme="light", label=f"Spook: {key}")
    svg = svg.replace('viewBox="0 0 512 512"', f'viewBox="{VIEW_BOX}"', 1)
    if still:
        svg = svg.replace("<svg ", "<svg data-still ", 1)
    return svg


def die_cut(art: Image.Image) -> Image.Image:
    """Return the art on a canvas, with a white border and a soft shadow."""
    canvas = Image.new("RGBA", (CANVAS, CANVAS))
    offset = (CANVAS - ART) // 2
    canvas.paste(art, (offset, offset))

    # A rounded offset of the silhouette: blur the shape, then cut it hard.
    shape = canvas.getchannel("A").point(lambda value: 255 if value else 0)
    grown = shape.filter(ImageFilter.GaussianBlur(BORDER * 0.6))
    border = grown.point(lambda value: 255 if value > EDGE else 0)
    border = border.filter(ImageFilter.GaussianBlur(1))

    # A soft shadow, a little lower, so the white edge shows on white chats.
    shadow = Image.new("L", canvas.size)
    shadow.paste(border, (0, 3))
    shadow = shadow.filter(ImageFilter.GaussianBlur(5)).point(
        lambda value: value * 3 // 10
    )
    result = Image.new("RGBA", canvas.size, (23, 25, 27, 0))
    result.putalpha(shadow)

    white = Image.new("RGBA", canvas.size, (255, 255, 255, 255))
    result = Image.composite(white, result, border)
    return Image.alpha_composite(result, canvas)


def frames_of(page: Page, key: str, css: str) -> list[Image.Image]:
    """Return one loop of the face, at most three seconds long."""
    show(page, sticker_svg(key, still=False), ART, css)
    loop = page.evaluate(
        "() => getComputedStyle(document.querySelector('svg'))"
        ".getPropertyValue('--ghost-loop')"
    )
    seconds = float(loop.strip().removesuffix("s"))

    # A longer loop plays a little faster, so all of it fits.
    count = round(min(seconds, MAX_SECONDS) * FRAMES_PER_SECOND)
    frames = []
    for index in range(count):
        page.evaluate(SEEK, index * seconds * 1000 / count)
        frames.append(die_cut(screenshot(page)))
    return frames


@contextmanager
def on_disk(frames: list[Image.Image]) -> Iterator[str]:
    """Write the frames as numbered PNGs, and yield the pattern ffmpeg reads."""
    with tempfile.TemporaryDirectory() as scratch:
        for index, frame in enumerate(frames):
            frame.save(Path(scratch) / f"{index:03}.png")
        yield str(Path(scratch) / "%03d.png")


def ffmpeg(pattern: str, arguments: list[str], target: Path) -> None:
    """Encode numbered frames with ffmpeg."""
    subprocess.run(
        [
            shutil.which("ffmpeg") or "ffmpeg",
            "-loglevel",
            "error",
            "-y",
            "-framerate",
            str(FRAMES_PER_SECOND),
            "-i",
            pattern,
            *arguments,
            str(target),
        ],
        check=True,
    )


def webm(pattern: str, target: Path) -> bool:
    """Write a Telegram video sticker: VP9 with alpha. Return whether it fits."""
    for quality in (34, 40, 46, 52):
        ffmpeg(
            pattern,
            [
                "-c:v",
                "libvpx-vp9",
                "-pix_fmt",
                "yuva420p",
                "-b:v",
                "0",
                "-crf",
                str(quality),
                "-an",
            ],
            target,
        )
        if target.stat().st_size < TELEGRAM_LIMIT:
            return True
    return False


def apng(
    pattern: str, target: Path, ladder: list[tuple[int, int, int]], limit: int
) -> bool:
    """Write an animated PNG. Return whether it fits under the limit.

    An APNG grows fast when the whole ghost moves, as he does when he floats.
    Each step down the ladder gives up frames, colours or size, in that order.
    """
    for fps, colours, size in ladder:
        ffmpeg(
            pattern,
            [
                "-vf",
                (
                    f"fps={fps},scale={size}:{size}:flags=lanczos,split[a][b];"
                    f"[a]palettegen=max_colors={colours}:reserve_transparent=1[p];"
                    "[b][p]paletteuse=dither=none:alpha_threshold=64"
                ),
                "-plays",
                "0",
                "-f",
                "apng",
                "-pred",
                "mixed",
            ],
            target,
        )
        if target.stat().st_size < limit:
            return True
    return False


def print_svg(flat: str) -> str:
    """Return the flat SVG with a white border, as one die-cut shape.

    Every shape gets a white copy behind it, stroked wide. Together the
    copies make the border, and its outline is the cut line.
    """
    shapes = re.findall(r"<(?:path|circle|ellipse|rect)\b[^>]*>(?:</\w+>)?", flat)
    border = []
    for shape in shapes:
        width = PRINT_BORDER * 2
        if match := re.search(r'stroke-width="([\d.]+)"', shape):
            width += float(match.group(1))
        copy = re.sub(
            r'\s(?:fill|stroke|stroke-width|stroke-linecap|stroke-linejoin)="[^"]*"',
            "",
            shape,
        )
        fill = "none" if 'fill="none"' in shape else "#ffffff"
        copy = copy.replace(
            " ",
            f' fill="{fill}" stroke="#ffffff" stroke-width="{width:g}"'
            ' stroke-linecap="round" stroke-linejoin="round" ',
            1,
        )
        border.append(copy)

    view_box = re.search(r'viewBox="([^"]*)"', flat).group(1)
    x, y, width, height = (float(value) for value in view_box.split())
    grown = (
        f"{x - PRINT_BORDER:g} {y - PRINT_BORDER:g}"
        f" {width + 2 * PRINT_BORDER:g} {height + 2 * PRINT_BORDER:g}"
    )
    flat = flat.replace(f'viewBox="{view_box}"', f'viewBox="{grown}"', 1)
    head, rest = flat.split(">", 1)
    return f'{head}>\n<g class="border">\n' + "\n".join(border) + "\n</g>" + rest


def export_face(page: Page, key: str, css: str, target: Path) -> list[Path]:
    """Write every sticker file of one face. Return the ones over a limit."""
    too_big: list[Path] = []
    name = "spook_" + key.replace("-", "_")

    show(page, sticker_svg(key, still=True), ART, css)
    still = die_cut(screenshot(page))
    frames = frames_of(page, key, css)

    still.save(target / "telegram" / "static" / f"{name}.png", optimize=True)
    if key == ICON:
        still.resize((100, 100), Image.Resampling.LANCZOS).save(
            target / "telegram" / "icon.png", optimize=True
        )
    if key == COVER:
        still.save(target / "signal" / "cover.png", optimize=True)
    still.save(target / "signal" / "static" / f"{name}.png", optimize=True)
    if key in DISCORD:
        still.resize((320, 320), Image.Resampling.LANCZOS).save(
            target / "discord" / "static" / f"{name}.png", optimize=True
        )

    with on_disk(frames) as pattern:
        video = target / "telegram" / "animated" / f"{name}.webm"
        if not webm(pattern, video):
            too_big.append(video)

        animated = target / "signal" / "animated" / f"{name}.png"
        if not apng(pattern, animated, SIGNAL_LADDER, SIGNAL_LIMIT):
            too_big.append(animated)

        if key in DISCORD:
            animated = target / "discord" / "animated" / f"{name}.png"
            if not apng(pattern, animated, DISCORD_LADDER, DISCORD_LIMIT):
                too_big.append(animated)

    if key in PRINT:
        show(page, sticker_svg(key, still=True), 2048, css)
        die_cut_large(screenshot(page)).save(
            target / "print" / f"{name}.png", dpi=(600, 600)
        )
        (target / "print" / f"{name}.svg").write_text(print_svg(page.evaluate(FLATTEN)))

    return too_big


def write_pack(target: Path) -> None:
    """Write what an upload asks for: the title and each sticker's emoji.

    pack.json is for scripts, pack.md to tick off by hand.
    """
    stickers = [
        {
            "file": "spook_" + key.replace("-", "_"),
            "label": label,
            "emoji": EMOJI[key],
            "discord": key in DISCORD,
        }
        for key, label in ALL_FACES
    ]
    (target / "pack.json").write_text(
        json.dumps(
            {"title": "Spook", "author": "Spook", "stickers": stickers},
            ensure_ascii=False,
            indent=2,
        )
        + "\n"
    )

    rows = "\n".join(
        f"| `{sticker['file']}` | {sticker['label']} | {sticker['emoji']} |"
        for sticker in stickers
    )
    (target / "pack.md").write_text(
        "# Spook stickers\n\n"
        "Title: Spook. Telegram icon: `telegram/icon.png`."
        " Signal cover: `signal/cover.png`.\n\n"
        "| File | Face | Emoji |\n| --- | --- | --- |\n"
        f"{rows}\n"
    )


def export() -> None:
    """Write the whole stickers folder."""
    css = (HERE / "spook.css").read_text()

    missing = {key for key, _label in ALL_FACES} - EMOJI.keys()
    if missing:
        sys.exit(f"No emoji for: {', '.join(sorted(missing))}")

    target = STICKERS.with_name("stickers.partial")
    if target.exists():
        shutil.rmtree(target)
    for folder in (
        "telegram/static",
        "telegram/animated",
        "signal/static",
        "signal/animated",
        "discord/static",
        "discord/animated",
        "print",
    ):
        (target / folder).mkdir(parents=True)

    too_big: list[Path] = []

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="chrome")
        page = browser.new_page()

        for key, _label in ALL_FACES:
            too_big += export_face(page, key, css, target)

        browser.close()

    write_pack(target)

    if STICKERS.exists():
        shutil.rmtree(STICKERS)
    target.rename(STICKERS)

    # Say it out loud: a sticker over the limit fails at upload, not here.
    if too_big:
        names = "\n".join(f"  {path.relative_to(HERE)}" for path in too_big)
        sys.exit(f"Still over the size limit after the smallest step:\n{names}")


def die_cut_large(art: Image.Image) -> Image.Image:
    """Return print art with a white border and no shadow: the printer cuts."""
    size = art.width
    margin = size * PRINT_BORDER // 524
    canvas = Image.new("RGBA", (size + 2 * margin, size + 2 * margin))
    canvas.paste(art, (margin, margin))

    shape = canvas.getchannel("A").point(lambda value: 255 if value else 0)
    grown = shape.filter(ImageFilter.GaussianBlur(margin * 0.6))
    border = grown.point(lambda value: 255 if value > EDGE else 0)
    border = border.filter(ImageFilter.GaussianBlur(2))

    white = Image.new("RGBA", canvas.size, (255, 255, 255, 255))
    result = Image.new("RGBA", canvas.size)
    result = Image.composite(white, result, border)
    return Image.alpha_composite(result, canvas)


if __name__ == "__main__":
    export()
