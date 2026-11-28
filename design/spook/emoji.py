# /// script
# requires-python = ">=3.13"
# dependencies = ["pillow", "playwright"]
# ///
"""Export the ghost as custom emoji, per chat platform and in plain sizes.

    uv run design/spook/emoji.py

On Slack and Discord every reader picks a theme, but a server has one emoji.
So these use one universal look: the light theme's dark cyan outline, which
holds on white and on dark. GIF edges are blended into that same outline
colour, so no fringe shows on either.

    emoji/slack/      128 px GIF, at most 50 frames and 128 KB; PNG
    emoji/discord/    128 px GIF, at most 256 KB; PNG
    emoji/teams/      128 px GIF, at most 256 KB; PNG
    emoji/telegram/   100 px WebM (VP9 with alpha), at most 3 s and 256 KB
    emoji/sizes/      PNG at 32 to 512 px, animated WebP at 128 and 256 px

Needs ffmpeg with libvpx-vp9 for Telegram.
"""

from __future__ import annotations

import shutil
import sys
from typing import TYPE_CHECKING

from build import ALL_FACES, HERE, ghost
from export import SEEK, matted, screenshot, show
from PIL import Image
from playwright.sync_api import sync_playwright  # pylint: disable=import-error
from stickers import on_disk, webm

if TYPE_CHECKING:
    from pathlib import Path

    from playwright.sync_api import Page  # pylint: disable=import-error

EMOJI = HERE / "emoji"

# Frames are rendered once at this size and rate, then scaled and thinned.
RENDER = 256
RENDER_FPS = 30

# Blend GIF edges into the outline colour: cyan 700.
MATTE = (14, 131, 147)

KILOBYTE = 1000

# Per platform: frame cap to try, best first, and the size limit.
GIF_TARGETS = {
    "slack": ([50, 36, 25], 128 * KILOBYTE),
    "discord": ([75, 50, 36], 256 * KILOBYTE),
    "teams": ([75, 50, 36], 256 * KILOBYTE),
}

STATIC_SIZES = (32, 64, 128, 256, 512)

# The size chat platforms ask for.
CHAT_SIZE = 128
WEBP_SIZES = (128, 256)

TELEGRAM_SIZE = 100
TELEGRAM_SECONDS = 3


def universal(key: str, size: int, *, still: bool) -> str:
    """Return the ghost in the universal emoji look."""
    svg = ghost(key, size, small=True, crop=True, theme="light")
    if still:
        svg = svg.replace("<svg ", "<svg data-still ", 1)
    return svg


def loop_frames(page: Page, key: str, css: str) -> tuple[list[Image.Image], float]:
    """Return one loop at the render size and rate, and its length in seconds."""
    show(page, universal(key, RENDER, still=False), RENDER, css)
    loop = page.evaluate(
        "() => getComputedStyle(document.querySelector('svg'))"
        ".getPropertyValue('--ghost-loop')"
    )
    seconds = float(loop.strip().removesuffix("s"))

    frames = []
    for index in range(round(seconds * RENDER_FPS)):
        page.evaluate(SEEK, index * 1000 / RENDER_FPS)
        frames.append(screenshot(page))
    return frames, seconds


def thinned(frames: list[Image.Image], count: int) -> list[Image.Image]:
    """Return count frames, spread evenly over the loop."""
    count = min(count, len(frames))
    return [frames[index * len(frames) // count] for index in range(count)]


def scaled(frames: list[Image.Image], size: int) -> list[Image.Image]:
    """Return the frames at another size."""
    return [frame.resize((size, size), Image.Resampling.LANCZOS) for frame in frames]


def gif(
    frames: list[Image.Image], seconds: float, caps: list[int], limit: int, target: Path
) -> bool:
    """Write a looping 128 px GIF under the limit. Return whether it fits."""
    for cap in caps:
        picked = [
            matted(frame, MATTE) for frame in scaled(thinned(frames, cap), CHAT_SIZE)
        ]
        picked[0].save(
            target,
            save_all=True,
            append_images=picked[1:],
            duration=round(seconds * 1000 / len(picked)),
            loop=0,
            disposal=2,
            optimize=True,
        )
        if target.stat().st_size < limit:
            return True
    return False


def animated_webp(
    frames: list[Image.Image], seconds: float, size: int, target: Path
) -> None:
    """Write an animated WebP: soft edges and full transparency, unlike GIF."""
    picked = scaled(thinned(frames, round(seconds * 25)), size)
    picked[0].save(
        target,
        save_all=True,
        append_images=picked[1:],
        duration=round(seconds * 1000 / len(picked)),
        loop=0,
        quality=75,
        method=4,
    )


def telegram(frames: list[Image.Image], seconds: float, target: Path) -> bool:
    """Write a Telegram custom emoji. Return whether it fits under the limit.

    Telegram plays at most three seconds: a longer loop plays a little faster.
    """
    count = round(min(seconds, TELEGRAM_SECONDS) * RENDER_FPS)
    with on_disk(scaled(thinned(frames, count), TELEGRAM_SIZE)) as pattern:
        return webm(pattern, target)


def write_statics(page: Page, key: str, css: str, target: Path) -> None:
    """Write the still PNGs of one face, in every size and for every platform."""
    name = "spook_" + key.replace("-", "_")
    for size in STATIC_SIZES:
        show(page, universal(key, size, still=True), size, css)
        still = screenshot(page)
        still.save(target / "sizes" / str(size) / f"{name}.png", optimize=True)
        if size == CHAT_SIZE:
            for platform in GIF_TARGETS:
                still.save(target / platform / "static" / f"{name}.png", optimize=True)


def export_face(page: Page, key: str, css: str, target: Path) -> list[Path]:
    """Write every emoji file of one face. Return the ones over a limit."""
    too_big: list[Path] = []
    name = "spook_" + key.replace("-", "_")
    write_statics(page, key, css, target)

    frames, seconds = loop_frames(page, key, css)

    for platform, (caps, limit) in GIF_TARGETS.items():
        animated = target / platform / "animated" / f"{name}.gif"
        if not gif(frames, seconds, caps, limit, animated):
            too_big.append(animated)

    for size in WEBP_SIZES:
        animated_webp(
            frames,
            seconds,
            size,
            target / "sizes" / "webp" / str(size) / f"{name}.webp",
        )

    video = target / "telegram" / f"{name}.webm"
    if not telegram(frames, seconds, video):
        too_big.append(video)

    return too_big


def export() -> None:
    """Write the whole emoji folder."""
    css = (HERE / "spook.css").read_text()

    target = EMOJI.with_name("emoji.partial")
    if target.exists():
        shutil.rmtree(target)
    folders = ["telegram"]
    folders += [
        f"{platform}/{kind}"
        for platform in GIF_TARGETS
        for kind in ("static", "animated")
    ]
    folders += [f"sizes/{size}" for size in STATIC_SIZES]
    folders += [f"sizes/webp/{size}" for size in WEBP_SIZES]
    for folder in folders:
        (target / folder).mkdir(parents=True)

    too_big: list[Path] = []

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="chrome")
        page = browser.new_page()

        for key, _label in ALL_FACES:
            too_big += export_face(page, key, css, target)

        browser.close()

    if EMOJI.exists():
        shutil.rmtree(EMOJI)
    target.rename(EMOJI)

    # Say it out loud: an emoji over the limit fails at upload, not here.
    if too_big:
        names = "\n".join(f"  {path.relative_to(HERE)}" for path in too_big)
        sys.exit(f"Still over the size limit after the smallest step:\n{names}")


if __name__ == "__main__":
    export()
