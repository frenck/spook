"""Pin the libraries of the tests at the versions Home Assistant ships.

The tests set up Bluetooth, Philips Hue, Z-Wave JS and more, and each brings
libraries of its own. In a home, Home Assistant decides which version of those
runs. Testing on another one tests something nobody has.

So everything in the `dev` group of `pyproject.toml` that Home Assistant pins
follows Home Assistant, and Renovate is told to leave it alone. What it does
offer is `pytest-homeassistant`, which decides the Home Assistant the tests
run on. When that one moves, a test fails until this has run:

    uv run python script/home_assistant_pins.py
    uv lock
"""

from __future__ import annotations

import json
from pathlib import Path
import re
import tomllib

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name

import homeassistant

ROOT = Path(__file__).parents[1]
PYPROJECT = ROOT / "pyproject.toml"
RENOVATE = ROOT / ".github" / "renovate.json"

# How the rule in the Renovate settings is found again.
RULE_DESCRIPTION = (
    "These follow Home Assistant: script/home_assistant_pins.py writes this list"
)


def _exact_pin(line: str) -> tuple[str, str] | None:
    """Return the name and version of a requirement, if it is an exact pin."""
    requirement = Requirement(line)

    # A library for another platform is not what the tests run on.
    if requirement.marker and not requirement.marker.evaluate():
        return None

    specifiers = list(requirement.specifier)
    if len(specifiers) != 1 or specifiers[0].operator != "==":
        return None

    return canonicalize_name(requirement.name), specifiers[0].version


def shipped_versions(package: Path) -> dict[str, str]:
    """Return the version of every library this Home Assistant pins."""
    lines = [
        line
        for line in (package / "package_constraints.txt").read_text().splitlines()
        if line and not line.startswith("#")
    ]
    for manifest in sorted(package.glob("components/*/manifest.json")):
        lines += json.loads(manifest.read_text()).get("requirements", [])

    return dict(pin for line in lines if (pin := _exact_pin(line)))


def followed_pins(pyproject: str, shipped: dict[str, str]) -> dict[str, str]:
    """Return the libraries of the tests that Home Assistant pins too."""
    followed = {}
    for line in tomllib.loads(pyproject)["dependency-groups"]["dev"]:
        name = canonicalize_name(Requirement(line).name)
        if name in shipped:
            followed[name] = shipped[name]

    return followed


def update_pyproject(pyproject: str, followed: dict[str, str]) -> str:
    """Return `pyproject.toml` with every library at the version shipped."""

    def pinned(match: re.Match[str]) -> str:
        name = match["name"]
        version = followed.get(canonicalize_name(name), match["version"])
        return f'  "{name}=={version}"'

    return re.sub(
        r'^  "(?P<name>[\w.-]+)==(?P<version>[^"]+)"',
        pinned,
        pyproject,
        flags=re.MULTILINE,
    )


def update_renovate(renovate: str, followed: dict[str, str]) -> str:
    """Return the Renovate settings, leaving alone what follows Home Assistant."""
    settings = json.loads(renovate)
    rule = next(
        rule
        for rule in settings["packageRules"]
        if rule.get("description") == RULE_DESCRIPTION
    )
    if rule["matchPackageNames"] == sorted(followed):
        return renovate

    # Only the list is replaced, so the rest of the file keeps its layout.
    names = ",\n".join(f"        {json.dumps(name)}" for name in sorted(followed))
    start = renovate.index("[", renovate.index("matchPackageNames", _rule_at(renovate)))
    end = renovate.index("]", start)
    return f"{renovate[:start]}[\n{names}\n      {renovate[end:]}"


def _rule_at(renovate: str) -> int:
    """Return where the rule starts in the Renovate settings."""
    return renovate.index(json.dumps(RULE_DESCRIPTION))


def main() -> None:
    """Write the pins, and the list Renovate leaves alone."""
    shipped = shipped_versions(Path(homeassistant.__file__).parent)

    pyproject = PYPROJECT.read_text()
    followed = followed_pins(pyproject, shipped)

    PYPROJECT.write_text(update_pyproject(pyproject, followed))
    RENOVATE.write_text(update_renovate(RENOVATE.read_text(), followed))


if __name__ == "__main__":
    main()
