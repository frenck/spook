# ruff: noqa: INP001
"""Build preview.html: one self-contained page to judge the ghost by eye.

    python3 design/spook/build.py

The exports are export.py's job.
"""

from __future__ import annotations

import html
from pathlib import Path
import re

HERE = Path(__file__).parent

# A square around the ghost and everything he wears, for emoji and avatars.
CROP = "16 4 480 480"

MOODS = [
    ("over-the-moon", "Over the moon"),
    ("happy", "Happy"),
    ("content", "Content"),
    ("uneasy", "Uneasy"),
    ("spooked", "Spooked"),
]

STATES = [
    ("looking", "Looking around"),
    ("asleep", "Asleep"),
    ("celebrating", "Celebrating"),
    ("puzzled", "Puzzled"),
    ("waving", "Waving"),
]

REACTIONS = [
    ("this", "This"),
    ("yes", "Yes"),
    ("no", "No"),
    ("ty", "TY"),
    ("confused", "Confused"),
    ("this-is-fine", "This is fine"),
    ("done", "Done"),
    ("plus-one", "+1"),
    ("facepalm", "Facepalm"),
    ("panic", "Panic"),
    ("nice", "Nice"),
    ("on-it", "On it"),
    ("ack", "Ack"),
    ("galaxy-brain", "Galaxy brain"),
    ("ghosted", "Ghosted"),
    ("boo", "Boo"),
    ("love", "Love"),
    ("lol", "LOL"),
    ("wink", "Wink"),
    ("blush", "Blush"),
    ("cool", "Cool"),
    ("blep", "Blep"),
    ("sweat-smile", "Sweat smile"),
    ("side-eye", "Side eye"),
    ("shrug", "Shrug"),
    ("grumpy", "Grumpy"),
    ("cry", "Cry"),
    ("peek", "Peek"),
]

ALL_FACES = MOODS + STATES + REACTIONS


def ghost(  # noqa: PLR0913  # pylint: disable=too-many-arguments
    mood: str | None = None,
    size: int = 160,
    *,
    small: bool = False,
    crop: bool = False,
    theme: str | None = None,
    label: str = "Spook",
) -> str:
    """Return the ghost SVG markup, with a face and a size."""
    svg = (HERE / "spook.svg").read_text()
    svg = re.sub(r"<!--.*?-->\s*", "", svg, flags=re.DOTALL)

    if crop:
        svg = svg.replace('viewBox="0 0 512 512"', f'viewBox="{CROP}"', 1)
    svg = svg.replace('aria-label="Spook"', f'aria-label="{html.escape(label)}"', 1)

    attributes = f'width="{size}" height="{size}"'
    if mood:
        attributes += f' data-mood="{mood}"'
    if small:
        attributes += ' data-size="small"'
    if theme:
        attributes += f' data-theme="{theme}"'

    return svg.replace("<svg ", f"<svg {attributes} ", 1)


def slot(
    mood: str | None = None,
    size: int = 160,
    *,
    small: bool = False,
    crop: bool = False,
    theme: str | None = None,
) -> str:
    """Return a placeholder the preview page fills with a copy of the ghost.

    Inlining the whole SVG for every face makes a page of a megabyte.
    """
    attributes = f'data-size-px="{size}"'
    if mood:
        attributes += f' data-mood="{mood}"'
    if small:
        attributes += ' data-small=""'
    if crop:
        attributes += ' data-crop=""'
    if theme:
        attributes += f' data-theme="{theme}"'
    return f'<i class="slot" {attributes}></i>'


def figures(faces: list[tuple[str, str]], size: int, **options: bool | str) -> str:
    """Return one captioned ghost per face."""
    return "\n".join(
        f"<figure>{slot(key, size, **options)}<figcaption>{label}</figcaption></figure>"
        for key, label in faces
    )


def chat_strip(theme: str) -> str:
    """Return every face at the size Slack and Discord use."""
    return "".join(
        f'<span title="{label}">{slot(key, 22, small=True, crop=True, theme=theme)}</span>'
        for key, label in ALL_FACES
    )


def preview() -> str:
    """Return the whole preview page."""
    css = (HERE / "spook.css").read_text()

    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Spook's ghost</title>
<style>
{css}

body {{ margin: 0; font: 15px/1.5 var(--font-sans, system-ui, sans-serif); }}
h1 {{ font-size: 20px; margin: 0 0 4px; }}
h2 {{ font-size: 13px; margin: 24px 0 8px; text-transform: uppercase; letter-spacing: .08em; opacity: .7; }}
p {{ margin: 0 0 8px; max-width: 60ch; }}
.row {{ display: flex; flex-wrap: wrap; gap: 12px 8px; }}
figure {{ margin: 0; text-align: center; width: 112px; }}
figcaption {{ font-size: 12px; margin-top: 2px; }}
.panel {{ padding: 16px; border-radius: var(--radius, 12px); justify-content: space-around; }}
.light {{ background: #ffffff; color: #17191b; }}
.light figcaption {{ color: #69717c; }}
.dark {{ background: #17191b; color: #eceef1; margin-top: 12px; }}
.dark figcaption {{ color: #8a929d; }}
.chat {{ display: flex; flex-wrap: wrap; gap: 6px; padding: 12px 16px; border-radius: var(--radius, 12px); }}
.chat.light {{ background: #ffffff; }}
.chat.dark {{ background: #1a1d21; margin-top: 8px; }}
.chat-label {{ font-size: 12px; opacity: .7; margin: 12px 0 4px; }}
</style>
</head>
<body>
<h1>Spook's ghost, round 4</h1>
<p>Moving now. Light gets an outline, dark does not. With reduced motion on, they stand still and keep their face.</p>

<h2>The five moods, best to worst</h2>
<div class="row panel light">{figures(MOODS, 104, theme="light")}</div>
<div class="row panel dark">{figures(MOODS, 104, theme="dark")}</div>

<h2>States in the panel</h2>
<div class="row panel light">{figures(STATES, 104, theme="light")}</div>
<div class="row panel dark">{figures(STATES, 104, theme="dark")}</div>

<h2>Reactions, for chat</h2>
<div class="row panel light">{figures(REACTIONS, 104, small=True, crop=True, theme="light")}</div>
<div class="row panel dark">{figures(REACTIONS, 104, small=True, crop=True, theme="dark")}</div>

<h2>At chat size, 22 pixels</h2>
<div class="chat light">{chat_strip("light")}</div>
<div class="chat dark">{chat_strip("dark")}</div>
<template id="ghost">{ghost()}</template>
<script>
  // Fill every slot with a copy of the one ghost on the page.
  const source = document.getElementById("ghost").content.firstElementChild;
  for (const slot of document.querySelectorAll(".slot")) {{
    const copy = source.cloneNode(true);
    const size = slot.dataset.sizePx;
    copy.setAttribute("width", size);
    copy.setAttribute("height", size);
    if (slot.dataset.mood) copy.dataset.mood = slot.dataset.mood;
    if ("small" in slot.dataset) copy.dataset.size = "small";
    if (slot.dataset.theme) copy.dataset.theme = slot.dataset.theme;
    if ("crop" in slot.dataset) copy.setAttribute("viewBox", "{CROP}");
    slot.replaceWith(copy);
  }}
</script>
</body>
</html>
"""


if __name__ == "__main__":
    (HERE / "preview.html").write_text(preview())
