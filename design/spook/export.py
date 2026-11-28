# /// script
# requires-python = ">=3.13"
# dependencies = ["pillow", "playwright"]
# ///
"""Export every face of the ghost: SVG, PNG and animated GIF, light and dark.

    uv run design/spook/export.py

Renders in the Chrome installed on this machine, so spook.css stays the one
source of truth: the browser applies it, and this script only records what
the browser shows.

    export/svg/<theme>/       flat SVG, no stylesheet needed (GitHub, docs)
    export/png/<theme>/128/   static emoji, for Slack and Discord
    export/png/<theme>/512/   static, for docs and release notes
    export/gif/<theme>/       animated emoji, for Slack and Discord

Light suits a white chat, dark a dark one. Names are spook_<face>: Discord
allows only letters, digits and underscores, Slack takes the same.
"""

from __future__ import annotations

from io import BytesIO
import shutil
from typing import TYPE_CHECKING

from build import ALL_FACES, HERE, ghost
from PIL import Image
from playwright.sync_api import Page, sync_playwright  # pylint: disable=import-error

if TYPE_CHECKING:
    from pathlib import Path

EXPORT = HERE / "export"
THEMES = ("light", "dark")
EMOJI = 128
LARGE = 512
FRAMES_PER_SECOND = 25

# GIF transparency is all or nothing. Edges are blended against the colour
# of the chat they will sit on, so they do not fringe.
# Softer edge pixels than this turn transparent, the rest solid.
SOLID_FROM = 96

MATTE = {"light": (255, 255, 255), "dark": (43, 45, 49)}

# Runs in the page. Keeps the shapes that show, writes their computed paint
# and position onto them, and drops everything else.
FLATTEN = """
() => {
  const svg = document.querySelector("svg");
  const toRoot = svg.getScreenCTM().inverse();
  const hex = (value) => {
    const rgb = value.match(/[\\d.]+/g);
    return "#" + rgb.slice(0, 3).map((n) => (+n).toString(16).padStart(2, "0")).join("");
  };
  const shown = (element) => {
    for (let node = element; node !== svg; node = node.parentElement) {
      if (parseFloat(getComputedStyle(node).opacity) === 0) return false;
    }
    return true;
  };
  const round = (n) => +n.toFixed(2);
  const shapes = [];
  for (const element of svg.querySelectorAll("path, circle, ellipse, rect")) {
    if (!shown(element)) continue;
    const style = getComputedStyle(element);
    const shape = element.cloneNode(false);
    for (const name of ["class", "opacity", "transform", "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin"]) {
      shape.removeAttribute(name);
    }
    shape.setAttribute("fill", style.fill === "none" ? "none" : hex(style.fill));
    if (style.stroke !== "none") {
      shape.setAttribute("stroke", hex(style.stroke));
      shape.setAttribute("stroke-width", parseFloat(style.strokeWidth));
      shape.setAttribute("stroke-linecap", style.strokeLinecap);
      shape.setAttribute("stroke-linejoin", style.strokeLinejoin);
    }
    if (element.localName === "circle") shape.setAttribute("r", parseFloat(style.r));
    const m = toRoot.multiply(element.getScreenCTM());
    const matrix = [m.a, m.b, m.c, m.d, m.e, m.f].map(round).join(" ");
    if (matrix !== "1 0 0 1 0 0") shape.setAttribute("transform", `matrix(${matrix})`);
    shapes.push(shape.outerHTML.replace(' xmlns="http://www.w3.org/2000/svg"', ""));
  }
  const label = svg.getAttribute("aria-label");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${svg.getAttribute("viewBox")}" role="img" aria-label="${label}">\\n${shapes.join("\\n")}\\n</svg>\\n`;
}
"""

# Runs in the page. Stops every animation at one moment of the loop.
SEEK = """
(milliseconds) => {
  for (const animation of document.getAnimations()) {
    animation.pause();
    animation.currentTime = milliseconds;
  }
}
"""


def show(page: Page, svg: str, size: int, css: str) -> None:
    """Load one ghost into the page, filling it."""
    page.set_viewport_size({"width": size, "height": size})
    page.set_content(
        '<!doctype html><html><head><meta charset="utf-8"><style>'
        f"{css} html, body {{ margin: 0; background: transparent; }}"
        f" svg {{ display: block; width: {size}px; height: {size}px; }}"
        f"</style></head><body>{svg}</body></html>"
    )


def screenshot(page: Page) -> Image.Image:
    """Return what the page shows, with a transparent background."""
    return Image.open(BytesIO(page.screenshot(omit_background=True))).convert("RGBA")


def matted(frame: Image.Image, matte: tuple[int, int, int]) -> Image.Image:
    """Return the frame with soft edges blended into the matte colour.

    A pixel is either fully shown or fully transparent afterwards, as a GIF
    needs.
    """
    background = Image.new("RGBA", frame.size, (*matte, 255))
    blended = Image.alpha_composite(background, frame)
    alpha = frame.getchannel("A").point(lambda value: 255 if value >= SOLID_FROM else 0)
    blended.putalpha(alpha)
    return blended


def write_gif(frames: list[Image.Image], target: Path) -> None:
    """Write the frames as a looping GIF."""
    frames[0].save(
        target,
        save_all=True,
        append_images=frames[1:],
        duration=round(1000 / FRAMES_PER_SECOND),
        loop=0,
        disposal=2,
        optimize=True,
    )


def export_face(page: Page, key: str, theme: str, css: str, target: Path) -> None:
    """Write one face in one theme: flat SVG, PNGs and a looping GIF."""
    name = "spook_" + key.replace("-", "_")
    label = dict(ALL_FACES)[key]

    # Chat shows these at about 22 pixels: the small face reads best.
    options = {"small": True, "crop": True, "theme": theme, "label": f"Spook: {label}"}

    still = ghost(key, LARGE, **options).replace("<svg ", "<svg data-still ", 1)
    show(page, still, LARGE, css)
    (target / "svg" / theme / f"{name}.svg").write_text(page.evaluate(FLATTEN))
    screenshot(page).save(target / "png" / theme / str(LARGE) / f"{name}.png")

    show(page, still, EMOJI, css)
    screenshot(page).save(
        target / "png" / theme / str(EMOJI) / f"{name}.png", optimize=True
    )

    show(page, ghost(key, EMOJI, **options), EMOJI, css)
    loop = page.evaluate(
        "() => getComputedStyle(document.querySelector('svg'))"
        ".getPropertyValue('--ghost-loop')"
    )
    seconds = float(loop.strip().removesuffix("s"))
    frames = []
    for index in range(round(seconds * FRAMES_PER_SECOND)):
        page.evaluate(SEEK, index * 1000 / FRAMES_PER_SECOND)
        frames.append(matted(screenshot(page), MATTE[theme]))
    write_gif(frames, target / "gif" / theme / f"{name}.gif")


def export() -> None:
    """Write the whole export folder."""
    css = (HERE / "spook.css").read_text()

    # Build next to the old export and swap at the end, so a run that fails
    # halfway leaves the last good export in place.
    target = EXPORT.with_name("export.partial")
    if target.exists():
        shutil.rmtree(target)
    for theme in THEMES:
        for folder in (
            f"svg/{theme}",
            f"png/{theme}/{EMOJI}",
            f"png/{theme}/{LARGE}",
            f"gif/{theme}",
        ):
            (target / folder).mkdir(parents=True)

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="chrome")
        page = browser.new_page()

        for key, _label in ALL_FACES:
            for theme in THEMES:
                export_face(page, key, theme, css, target)

        browser.close()

    if EXPORT.exists():
        shutil.rmtree(EXPORT)
    target.rename(EXPORT)


if __name__ == "__main__":
    export()
