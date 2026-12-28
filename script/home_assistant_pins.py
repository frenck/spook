# /// script
# requires-python = ">=3.14.2"
# dependencies = ["packaging"]
# ///
"""Pin the libraries of the tests at the versions Home Assistant ships.

The tests set up Bluetooth, Philips Hue, Z-Wave JS and more, and each brings
libraries of its own. In a home, Home Assistant decides which version of those
runs. Testing on another one tests something nobody has.

So everything in the `dev` group of `pyproject.toml` that Home Assistant pins
follows Home Assistant, and Renovate is told to leave it alone. What it does
offer is `pytest-homeassistant`, which decides the Home Assistant the tests
run on. When that one moves, run this. It refreshes `uv.lock` too:

    uv run script/home_assistant_pins.py

Without `python` in between: uv then runs it apart from the project. The new
`pytest-homeassistant` can ask for another version of a library than the one
still pinned here, and then the project does not install until this has run.
For the same reason it downloads that Home Assistant, instead of reading the
one that is installed.
"""

from __future__ import annotations

import json
from pathlib import Path
import re
import subprocess
import tempfile
import tomllib

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name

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


def _test_requirements(pyproject: str) -> list[str]:
    """Return what the tests need."""
    return tomllib.loads(pyproject)["dependency-groups"]["dev"]


def tested_version(pyproject: str) -> str:
    """Return the version of Home Assistant the tests run on."""
    pins = dict(
        pin for line in _test_requirements(pyproject) if (pin := _exact_pin(line))
    )
    return pins["pytest-homeassistant"]


def followed_pins(pyproject: str, shipped: dict[str, str]) -> dict[str, str]:
    """Return the libraries of the tests that Home Assistant pins too."""
    followed = {}
    for line in _test_requirements(pyproject):
        requirement = Requirement(line)
        name = canonicalize_name(requirement.name)
        if name not in shipped:
            continue

        # Anything else, like a range, would be left as it is and stay unseen.
        if not re.fullmatch(r"[\w.-]+==[^;*,]+", line):
            msg = f"Pin {requirement.name} at one version, Home Assistant does: {line}"
            raise ValueError(msg)

        followed[name] = shipped[name]

    return followed


def update_pyproject(pyproject: str, followed: dict[str, str]) -> str:
    """Return `pyproject.toml` with every library at the version shipped."""

    def pinned(match: re.Match[str]) -> str:
        name = match["name"]
        version = followed.get(canonicalize_name(name), match["version"])
        return f'  "{name}=={version}"'

    updated = re.sub(
        r'^  "(?P<name>[\w.-]+)==(?P<version>[^"]+)"',
        pinned,
        pyproject,
        flags=re.MULTILINE,
    )

    # A line written another way, like in single quotes, is not found above.
    pins = dict(
        pin for line in _test_requirements(updated) if (pin := _exact_pin(line))
    )
    if missed := [name for name in followed if pins.get(name) != followed[name]]:
        msg = f"Write these like the other lines in pyproject.toml: {', '.join(missed)}"
        raise ValueError(msg)

    return updated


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
    rule_at = renovate.index(json.dumps(RULE_DESCRIPTION))
    start = renovate.index("[", renovate.index('"matchPackageNames"', rule_at))
    end = renovate.index("]", start)
    updated = f"{renovate[:start]}[\n{names}\n      {renovate[end:]}"

    # With the keys in another order, that was the list of another rule.
    rule["matchPackageNames"] = sorted(followed)
    if json.loads(updated) != settings:
        msg = "Keep `description` above `matchPackageNames` in the Renovate settings"
        raise ValueError(msg)

    return updated


def _download(version: str, target: Path) -> Path:
    """Download a Home Assistant, without what it needs, and return its package."""
    subprocess.run(  # noqa: S603
        [
            *("uv", "pip", "install", "--quiet", "--no-deps"),
            *("--target", str(target), f"homeassistant=={version}"),
        ],
        check=True,
    )
    return target / "homeassistant"


def main() -> None:
    """Write the pins, the list Renovate leaves alone, and the lock file."""
    pyproject = PYPROJECT.read_text()

    with tempfile.TemporaryDirectory() as folder:
        package = _download(tested_version(pyproject), Path(folder))
        followed = followed_pins(pyproject, shipped_versions(package))

    PYPROJECT.write_text(update_pyproject(pyproject, followed))
    RENOVATE.write_text(update_renovate(RENOVATE.read_text(), followed))

    subprocess.run(["uv", "lock"], cwd=ROOT, check=True)  # noqa: S607


if __name__ == "__main__":
    main()
