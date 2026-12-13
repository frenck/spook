# /// script
# requires-python = ">=3.13"
# dependencies = ["pillow", "playwright"]
# ///
"""Print files for one real sticker, for meetups.

    uv run design/spook/meetup.py

Spook as the logo, die-cut, with a printed backing paper. The PNGs are 2048
pixels square: about 690 dpi on a sticker of 7.5 cm.

    meetup/front.png        Spook, die-cut with a white border
    meetup/front.svg        the same, as vector
    meetup/front.pdf        the same, as a vector PDF at the size to order
    meetup/front-plain.pdf  Spook without the border, for printers that draw
                            the border and the cut line themselves
    meetup/back.png         for the backing paper: an issue Spook found
    meetup/back.pdf         the same, as a vector PDF at the size to order

    meetup/front-print.pdf  front-plain.pdf and back.pdf again, with Spook in a
    meetup/back-print.pdf   cyan that ink can reach: these are the ones to order

The back uses the brand fonts from Google Fonts, so rendering it needs a
network connection.
"""

from __future__ import annotations

import shutil
from typing import TYPE_CHECKING

from build import HERE, ghost
from export import FLATTEN, screenshot, show
from PIL import Image, ImageFilter
from playwright.sync_api import sync_playwright  # pylint: disable=import-error
from stickers import PRINT_BORDER, print_svg

if TYPE_CHECKING:
    from pathlib import Path

    from playwright.sync_api import Page  # pylint: disable=import-error

MEETUP = HERE / "meetup"

SIZE = 2048
BORDER = 72

# The sticker as ordered: 7.5 cm wide, border included. The ghost spans x 57
# to 455 in the viewBox, the print border adds PRINT_BORDER on both sides.
STICKER_MM = 75
MM_PER_UNIT = STICKER_MM / (455 - 57 + 2 * PRINT_BORDER)
WHITE = (255, 255, 255, 255)

# The brand cyan is brighter than CMYK ink can print, so a printer turns it into
# a pale blue. This one is darker, but stays saturated on paper.
PRINT_CYAN = "#00bcc7"

# Edge pixels above this, after a blur, count as part of a grown shape.
EDGE = 8


def grow(shape: Image.Image, by: int) -> Image.Image:
    """Return the shape grown outwards with round corners, as a mask."""
    solid = shape.point(lambda value: 255 if value else 0)
    blurred = solid.filter(ImageFilter.GaussianBlur(by * 0.6))
    grown = blurred.point(lambda value: 255 if value > EDGE else 0)
    return grown.filter(ImageFilter.GaussianBlur(2))


def fit(art: Image.Image, room: int) -> Image.Image:
    """Return the art scaled to fit a square of room pixels, centred on SIZE."""
    art = art.crop(art.getchannel("A").getbbox())
    scale = room / max(art.size)
    art = art.resize(
        (round(art.width * scale), round(art.height * scale)), Image.Resampling.LANCZOS
    )
    canvas = Image.new("RGBA", (SIZE, SIZE))
    canvas.paste(art, ((SIZE - art.width) // 2, (SIZE - art.height) // 2))
    return canvas


def render_ghost(page: Page, css: str) -> Image.Image:
    """Return the ghost exactly as the logo: no outline, on transparent."""
    svg = ghost(None, SIZE).replace("<svg ", "<svg data-still ", 1)
    show(page, svg, SIZE, css)
    return screenshot(page)


def die_cut_front(art: Image.Image) -> Image.Image:
    """Return the ghost alone, with a white die-cut border."""
    art = fit(art, SIZE - 2 * 160)
    # About 3 mm on a 7.5 cm sticker: what printers keep as a safe margin.
    border = grow(art.getchannel("A"), BORDER)

    sticker = Image.new("RGBA", art.size)
    sticker.paste(WHITE, mask=border)
    return Image.alpha_composite(sticker, art)


# The back reads as an issue Spook found, with Spook winking above it.
BACK_FACE = "wink"

BACK = """<!doctype html>
<html><head><meta charset="utf-8">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Caveat:wght@700&family=Figtree:wght@500&family=Space+Grotesk:wght@700&display=block" rel="stylesheet">
<style>
  {css}
  html, body {{ margin: 0; background: #fff; }}
  .back {{
    width: {size}px; height: {size}px; box-sizing: border-box;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 56px; padding: 240px; text-align: center; color: #17191b;
  }}
  .back svg {{ width: 440px; height: 440px; }}
  .kicker {{ font: 700 96px/1 "Space Grotesk", sans-serif; color: #0e8393; }}
  .line {{ font: 500 96px/1.3 Figtree, sans-serif; color: #515862; max-width: 1500px; }}
  .address {{ font: 700 110px/1 "Space Grotesk", sans-serif; color: #0e8393; margin-top: 40px; }}
  .signature {{ font: 700 120px/1 Caveat, cursive; color: #17191b; }}
</style></head>
<body><div class="back">
  {ghost}
  <div class="kicker">Spook found an issue</div>
  <div class="line">Your laptop had too few stickers.</div>
  <div class="address">spook.boo</div>
  <div class="signature">by Frenck</div>
</div></body></html>
"""


def back(page: Page, css: str) -> Image.Image:
    """Return the backing paper print: an issue Spook found, and who made Spook."""
    happy = ghost(BACK_FACE, 440, theme="light").replace("<svg ", "<svg data-still ", 1)
    page.set_viewport_size({"width": SIZE, "height": SIZE})
    page.set_content(BACK.format(css=css, size=SIZE, ghost=happy))
    page.wait_for_load_state("networkidle")
    page.evaluate("() => document.fonts.ready")
    return screenshot(page)


def pdf_page(page: Page, body: str, width_mm: float, height_mm: float) -> bytes:
    """Return a one page vector PDF of the body, at an exact size."""
    page.set_content(
        '<!doctype html><html><head><meta charset="utf-8">'
        '<link href="https://fonts.googleapis.com/css2?family=Caveat:wght@700'
        '&family=Figtree:wght@500&family=Space+Grotesk:wght@700&display=block"'
        ' rel="stylesheet">'
        "<style>@page { margin: 0; } html, body { margin: 0; }"
        f" body {{ width: {width_mm}mm; height: {height_mm}mm; display: flex;"
        " align-items: center; justify-content: center; overflow: hidden; }"
        f"</style></head><body>{body}</body></html>"
    )
    page.wait_for_load_state("networkidle")
    page.evaluate("() => document.fonts.ready")
    return page.pdf(
        width=f"{width_mm}mm", height=f"{height_mm}mm", print_background=True
    )


def sized_pdf(page: Page, svg: str, target: Path) -> tuple[float, float]:
    """Write the SVG as a PDF at the sticker's scale. Return its size in mm."""
    view_box = svg.split('viewBox="')[1].split('"', maxsplit=1)[0]
    _, _, units_wide, units_high = (float(value) for value in view_box.split())
    width_mm = round(units_wide * MM_PER_UNIT, 1)
    height_mm = round(units_high * MM_PER_UNIT, 1)

    sized = svg.replace(
        "<svg ", f'<svg width="{width_mm}mm" height="{height_mm}mm" ', 1
    )
    target.write_bytes(pdf_page(page, sized, width_mm, height_mm))
    return width_mm, height_mm


def flat_ghost(page: Page, css: str) -> str:
    """Return the ghost without a border, as a flat SVG."""
    svg = ghost(None, 512).replace("<svg ", "<svg data-still ", 1)
    svg = svg.replace('viewBox="0 0 512 512"', 'viewBox="40 60 432 380"', 1)
    show(page, svg, 512, css)
    return page.evaluate(FLATTEN)


def write_front(page: Page, css: str, target: Path) -> tuple[float, float]:
    """Write the front as PNG, SVG and PDF. Return the PDF's size in mm."""
    die_cut_front(render_ghost(page, css)).save(target / "front.png", dpi=(690, 690))

    flat = flat_ghost(page, css)
    sized_pdf(page, flat, target / "front-plain.pdf")

    front = print_svg(flat)
    (target / "front.svg").write_text(front)
    return sized_pdf(page, front, target / "front.pdf")


def write_back_pdf(
    page: Page, css: str, target: Path, width_mm: float, height_mm: float
) -> None:
    """Write the backing paper as a PDF the size of the front."""
    happy = ghost(BACK_FACE, 440, theme="light").replace("<svg ", "<svg data-still ", 1)
    back_html = BACK.format(css=css, size=SIZE, ghost=happy)
    styles = back_html.split("<style>")[1].split("</style>")[0]
    content = back_html.split("<body>")[1].split("</body>")[0]

    # Scale the 2048 pixel layout down to the sticker's height.
    zoom = height_mm / (SIZE * 25.4 / 96)
    target.write_bytes(
        pdf_page(
            page,
            f'<style>{styles}</style><div style="zoom: {zoom:.4f}">{content}</div>',
            width_mm,
            height_mm,
        )
    )


def export() -> None:
    """Write the meetup folder."""
    css = (HERE / "spook.css").read_text()

    target = MEETUP.with_name("meetup.partial")
    if target.exists():
        shutil.rmtree(target)
    target.mkdir()

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="chrome")
        page = browser.new_page()

        width_mm, height_mm = write_front(page, css, target)
        back(page, css).convert("RGB").save(target / "back.png", dpi=(690, 690))
        write_back_pdf(page, css, target / "back.pdf", width_mm, height_mm)

        print_css = f"{css}\n:root {{ --spook-cyan-400: {PRINT_CYAN}; }}\n"
        sized_pdf(page, flat_ghost(page, print_css), target / "front-print.pdf")
        write_back_pdf(page, print_css, target / "back-print.pdf", width_mm, height_mm)

        browser.close()

    if MEETUP.exists():
        shutil.rmtree(MEETUP)
    target.rename(MEETUP)


if __name__ == "__main__":
    export()
