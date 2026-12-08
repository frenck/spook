"""Check the documentation links of the guide against the website's source.

Every line of the guide, and every rule of the linter, names the page of
Home Assistant's documentation it comes from, down to the heading. A link
to a heading that was renamed still opens the page, at the top, and nobody
notices. This looks each one up in a checkout of the website and says which
pages and headings are not there.

It needs that checkout, so it runs by hand, not in CI:

    uv run python script/check_guide_links.py ~/code/home-assistant.io

It reads the branch the website is built from, `origin/current`, straight
from git. Another one with `--ref`.
"""

from __future__ import annotations

import argparse
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).parents[1]
SPOOK = ROOT / "custom_components" / "spook"

WEBSITE = "https://www.home-assistant.io"

# Where the pages of each part of the website live in its source. The
# dashboards have two homes: one page per card, and the pages about them.
_SOURCES = {
    "docs": ("source/_docs",),
    "triggers": ("source/_triggers",),
    "conditions": ("source/_conditions",),
    "actions": ("source/_actions",),
    "building-blocks": ("source/_building_blocks",),
    "dashboards": ("source/_dashboards", "source/dashboards"),
    "integrations": ("source/_integrations",),
    "template-functions": ("source/_template_functions",),
    "voice_control": ("source/voice_control",),
}

_LINK = re.compile(rf"{re.escape(WEBSITE)}/[^\s\"'<>)]*")
_HEADING = re.compile(r"^#{2,6}\s+(?P<title>.+?)\s*#*\s*$", re.MULTILINE)
_FENCE = re.compile(r"^\s*(?P<fence>`{3,}|~{3,})(?P<rest>.*)$")
_EXPLICIT = re.compile(r"""<a\s+(?:id|name)=["'](?P<id>[^"']+)["']""")
_INCLUDE = re.compile(r"{%-?\s*include\s+(?P<file>[\w./-]+)")


def links() -> dict[str, list[str]]:
    """Return every link to the website, with the files that hold it."""
    found: dict[str, list[str]] = {}
    files = [
        *sorted((SPOOK / "guides").glob("*.yaml")),
        *sorted((SPOOK / "guides" / "cards").glob("*.yaml")),
        ROOT / "custom_components/spook/writing/lint_rules.py",
    ]

    for file in files:
        for link in _LINK.findall(file.read_text(encoding="utf-8")):
            found.setdefault(link.rstrip(".,"), []).append(file.name)

    return found


class Website:
    """The source of the website at one ref, read straight from git."""

    def __init__(self, checkout: Path, ref: str) -> None:
        """Remember where the website is, and which version of it to read."""
        self.checkout = checkout
        self.ref = ref

        # A page is linked to many times, and asking git is the slow part.
        self._files: dict[str, str | None] = {}

    def read(self, path: str) -> str | None:
        """Return a file of the website, or None when it is not there."""
        if path not in self._files:
            shown = subprocess.run(  # noqa: S603
                ["git", "-C", str(self.checkout), "show", f"{self.ref}:{path}"],  # noqa: S607
                capture_output=True,
                text=True,
                check=False,
            )
            self._files[path] = shown.stdout if shown.returncode == 0 else None

        return self._files[path]

    def page(self, path: str) -> str | None:
        """Return the source of the page at a path of the website."""
        section, _, rest = path.strip("/").partition("/")
        for source in _SOURCES.get(section, ()):
            name = f"{source}/{rest}" if rest else f"{source}/index"

            for candidate in (
                f"{name}.markdown",
                f"{name}.md",
                f"{name}/index.markdown",
            ):
                if (text := self.read(candidate)) is not None:
                    return self._with_includes(text)

        return None

    def _with_includes(self, text: str, depth: int = 0) -> str:
        """Return a page with the files it includes: those bring headings too."""
        # Includes of includes, not a loop.
        if depth > 3:  # noqa: PLR2004
            return text

        def included(match: re.Match[str]) -> str:
            source = self.read(f"source/_includes/{match['file']}")
            return self._with_includes(source or "", depth + 1)

        return _INCLUDE.sub(included, text)


def _as_read(title: str) -> str:
    """Return a heading as the text a reader sees, without its markup."""
    title = re.sub(r"{%\s*\w+\s+([^%]*?)\s*%}", r"\1", title)
    title = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", title)
    title = re.sub(r"[`*]", "", title)
    return title.replace("&nbsp;", " ")


def without_code(page: str) -> str:
    """Return a page without its fenced code.

    A comment in an example starts with a hash too. Read as a heading it
    makes an anchor the website does not have, and it shifts the number of
    a heading that comes back further down. An anchor written out in an
    example is no anchor either.
    """
    kept = []
    open_fence: str | None = None

    for line in page.splitlines():
        fence = _FENCE.match(line)

        if open_fence is None:
            if fence:
                open_fence = fence["fence"]
            else:
                kept.append(line)
            continue

        # A fence closes on the same character, at least as long, with
        # nothing after it. Anything else is a line of the example.
        if (
            fence
            and fence["fence"].startswith(open_fence)
            and not fence["rest"].strip()
        ):
            open_fence = None

    return "\n".join(kept)


def anchors(page: str) -> set[str]:
    """Return the anchors a page has, the way the website makes them.

    Its `plugins/output_modder.rb` turns each heading into one: lowercase,
    spaces to hyphens, and everything that is not a letter, a digit, an
    underscore or a hyphen dropped. The second heading of the same name
    gets `-1`, the third `-2`.
    """
    # An anchor written out in an example is shown as code, not made.
    page = without_code(page)

    found = set(_EXPLICIT.findall(page))
    seen: dict[str, int] = {}

    for match in _HEADING.finditer(page):
        text = _as_read(match["title"]).lower().strip()
        slug = re.sub(r"[^\w-]", "", text.replace(" ", "-"))

        count = seen.get(slug, 0)
        seen[slug] = count + 1
        found.add(slug if count == 0 else f"{slug}-{count}")

    return found


def problems(website: Website) -> list[str]:
    """Return what is wrong with the links, one line each."""
    wrong = []

    for link, files in sorted(links().items()):
        path, _, anchor = link.removeprefix(WEBSITE).partition("#")
        where = ", ".join(sorted(set(files)))

        # A release post has a date in its path and no source to match.
        if path.startswith("/blog/"):
            continue

        if (page := website.page(path)) is None:
            wrong.append(f"{link}: no such page ({where})")
        elif anchor and anchor not in anchors(page):
            wrong.append(f"{link}: no such heading ({where})")

    return wrong


def main() -> int:
    """Check the links, and say what is wrong with them."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("checkout", type=Path, help="A checkout of the website.")
    parser.add_argument("--ref", default="origin/current", help="The version to read.")
    arguments = parser.parse_args()

    wrong = problems(Website(arguments.checkout.expanduser(), arguments.ref))
    for line in wrong:
        print(line)  # noqa: T201

    print(f"{len(links())} links, {len(wrong)} wrong.")  # noqa: T201
    return 1 if wrong else 0


if __name__ == "__main__":
    sys.exit(main())
